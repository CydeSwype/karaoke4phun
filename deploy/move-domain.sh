#!/usr/bin/env bash
# Moves karaokefun to a new domain on the CloudPanel server and turns the old address into a redirect. Run as root
# (Hetzner Cloud Console), after the new domain's DNS points at this server:
#
#   curl -sLO https://raw.githubusercontent.com/CydeSwype/karaoke4phun/main/deploy/move-domain.sh
#   bash move-domain.sh
#
# What it does (safe to run again; it skips what's already done):
#   1. Checks the new domain (and www, if it has a record) resolves to this server.
#   2. Creates a CloudPanel reverse-proxy site for the new domain, pointing at the running app (same port).
#   3. Issues its Let's Encrypt certificate and makes sure nginx passes WebSockets through.
#   4. Sets PUBLIC_URL in the app's .env to the new domain and restarts the app (this ends any party in progress).
#   5. Makes the old domain answer every request with a permanent redirect to the same path on the new domain,
#      leaving its Let's Encrypt challenge path alone so its certificate keeps renewing.
# The app itself, its site user and its folder stay where they are. It never touches other sites.
set -euo pipefail

NEW="${NEW_DOMAIN:-karaokefun.app}"
OLD="${OLD_DOMAIN:-karaoke.iandmiller.com}"
APP_USER="${APP_USER:-karaoke}"
PROXY_USER="${PROXY_USER:-karaokefun}"
PORT="${PORT:-3000}"
APP_DIR="/home/$APP_USER/karaoke4phun"
step() { printf '\n==> %s\n' "$*"; }
die() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }
vhost_for() { grep -lsE "server_name[^;]*[[:space:]]$1([[:space:]]|;)" /etc/nginx/sites-enabled/* | grep -v '\.bak' | head -1 || true; }
# Backups go outside sites-enabled, because nginx loads every file in there.
BACKUPS=/root/karaokefun-backups
resolves_here() { getent ahostsv4 "$1" | awk '{print $1}' | sort -u | grep -qxF "$SERVER_IP"; }

[ "$(id -u)" = 0 ] || die "run this as root"
command -v clpctl >/dev/null || die "clpctl (CloudPanel) not found"
[ -f "$APP_DIR/.env" ] || die "no app at $APP_DIR (run setup-server.sh first)"
mkdir -p "$BACKUPS"

step "DNS"
SERVER_IP="$(hostname -I | tr ' ' '\n' | grep -E '^[0-9.]+$' | grep -vE '^(10|127|172\.(1[6-9]|2[0-9]|3[01])|192\.168)\.' | head -1)"
[ -n "$SERVER_IP" ] || die "couldn't work out this server's public IPv4 address"
resolves_here "$NEW" || die "$NEW doesn't resolve to $SERVER_IP yet. Set its A record (and remove the registrar's parking records), wait a few minutes, rerun."
echo "$NEW -> $SERVER_IP"
SAN=()
if resolves_here "www.$NEW"; then SAN=(--subjectAlternativeName="www.$NEW"); echo "www.$NEW -> $SERVER_IP (included in the certificate)"
else echo "www.$NEW doesn't point here; skipping www"; fi

step "CloudPanel site for $NEW"
if [ -n "$(vhost_for "$NEW")" ]; then
  echo "site already exists"
else
  id "$PROXY_USER" >/dev/null 2>&1 && die "user $PROXY_USER exists but has no site for $NEW; rerun with PROXY_USER=<new name>"
  PASS="$(openssl rand -hex 16)Kq7"
  clpctl site:add:reverse-proxy --domainName="$NEW" --reverseProxyUrl="http://127.0.0.1:$PORT" \
    --siteUser="$PROXY_USER" --siteUserPassword="$PASS"
  unset PASS
fi

step "HTTPS certificate for $NEW"
if clpctl lets-encrypt:install:certificate --domainName="$NEW" "${SAN[@]}"; then
  echo "certificate installed"
elif [ ${#SAN[@]} -gt 0 ] && clpctl lets-encrypt:install:certificate --domainName="$NEW"; then
  echo "certificate installed for $NEW only (www failed; rerun later to add it)"
else
  die "certificate failed for $NEW. Check DNS, then rerun."
fi

step "nginx: WebSocket pass-through for $NEW"
# Done after the certificate, because issuing it can rewrite the vhost file.
VHOST="$(vhost_for "$NEW")"
[ -n "$VHOST" ] || die "couldn't find the nginx vhost for $NEW in /etc/nginx/sites-enabled"
NEW_BAK="$BACKUPS/$(basename "$VHOST").before-websockets"
if grep -q 'http_upgrade' "$VHOST"; then
  echo "already passes WebSockets ($VHOST)"
else
  cp "$VHOST" "$NEW_BAK"
  ADD='    proxy_set_header Upgrade $http_upgrade;\n    proxy_set_header Connection "upgrade";'
  grep -q 'proxy_http_version' "$VHOST" || ADD="    proxy_http_version 1.1;\n$ADD"
  grep -q 'proxy_read_timeout' "$VHOST" || ADD="$ADD\n    proxy_read_timeout 3600s;"
  grep -q 'proxy_send_timeout' "$VHOST" || ADD="$ADD\n    proxy_send_timeout 3600s;"
  awk -v add="$ADD" -v port="$PORT" '
    { print }
    $0 ~ "proxy_pass http://127\\.0\\.0\\.1:" port "/*;" { gsub(/\\n/, "\n", add); print add }
  ' "$NEW_BAK" > "$VHOST"
  grep -q 'http_upgrade' "$VHOST" || die "couldn't add WebSocket headers to $VHOST (no 'proxy_pass http://127.0.0.1:$PORT;' line?)"
  echo "added WebSocket headers to $VHOST (backup: $NEW_BAK)"
fi

step "Redirect $OLD -> $NEW"
OLD_VHOST="$(vhost_for "$OLD")"
OLD_BAK=""
if [ -z "$OLD_VHOST" ]; then
  echo "no vhost for $OLD; nothing to redirect"
elif grep -q "return 301 https://$NEW" "$OLD_VHOST"; then
  echo "already redirects ($OLD_VHOST)"
else
  OLD_BAK="$BACKUPS/$(basename "$OLD_VHOST").before-redirect"
  cp "$OLD_VHOST" "$OLD_BAK"
  # Swap each proxy_pass to the app for a redirect. Other locations, such as /.well-known/acme-challenge for
  # certificate renewal, keep working.
  sed -E "s#proxy_pass http://127\.0\.0\.1:$PORT/?;#return 301 https://$NEW\$request_uri;#" "$OLD_BAK" > "$OLD_VHOST"
  grep -q "return 301 https://$NEW" "$OLD_VHOST" || die "couldn't find 'proxy_pass http://127.0.0.1:$PORT;' in $OLD_VHOST"
  echo "redirecting ($OLD_VHOST, backup: $OLD_BAK)"
fi

step "Reload nginx"
if nginx -t 2>/dev/null; then
  systemctl reload nginx
  echo "nginx reloaded"
else
  [ -f "$NEW_BAK" ] && grep -q http_upgrade "$VHOST" && cp "$NEW_BAK" "$VHOST"
  [ -n "$OLD_BAK" ] && cp "$OLD_BAK" "$OLD_VHOST"
  nginx -t || true
  die "nginx config test failed; restored the backups"
fi

step "App address"
if grep -qxF "PUBLIC_URL=https://$NEW" "$APP_DIR/.env"; then
  echo "PUBLIC_URL already https://$NEW"
else
  if grep -q '^PUBLIC_URL=' "$APP_DIR/.env"; then sed -i "s#^PUBLIC_URL=.*#PUBLIC_URL=https://$NEW#" "$APP_DIR/.env"
  else echo "PUBLIC_URL=https://$NEW" >> "$APP_DIR/.env"; fi
  systemctl restart karaoke4phun
  echo "PUBLIC_URL=https://$NEW; app restarted"
fi

step "Checking"
sleep 3
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://$NEW/api/config" || true)"
echo "https://$NEW/api/config -> HTTP $code"
loc="$(curl -sI --max-time 10 "https://$OLD/privacy" | tr -d '\r' | awk 'tolower($1)=="location:"{print $2}')"
echo "https://$OLD/privacy -> ${loc:-no redirect}"
[ "$code" = 200 ] || die "the new domain isn't serving the app yet (HTTP $code)"

step "Done"
cat <<EOF
Live at:    https://$NEW
Redirects:  https://$OLD/* -> https://$NEW/*
Next:       update DEPLOY_URL in GitHub and the Cast receiver URL (Claude can do the first).
EOF
