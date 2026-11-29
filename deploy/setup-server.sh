#!/usr/bin/env bash
# One-time server setup for karaoke4phun on the CloudPanel server. Run as root:
#
#   curl -sLO https://raw.githubusercontent.com/CydeSwype/karaoke4phun/main/deploy/setup-server.sh
#   bash setup-server.sh
#
# What it does (safe to run again; it skips what's already done):
#   1. Creates a CloudPanel reverse-proxy site for the domain, with its own site user (no sudo).
#   2. Lets the deploy key (and only that key) SSH in as that user, for GitHub Actions.
#   3. Creates the app folder, data folder and a .env (the YouTube key is filled in afterwards, over SSH).
#   4. Issues the Let's Encrypt certificate, then makes sure nginx passes WebSockets through.
#   5. Installs the systemd service and the restart-on-deploy path unit.
# It never touches other sites or users.
set -euo pipefail

DOMAIN="${DOMAIN:-karaoke.iandmiller.com}"
SITE_USER="${SITE_USER:-karaoke}"
PORT="${PORT:-3000}"
DEPLOY_PUBKEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBs5tHqIkwk26hKzwJxBBFXIRZjONKx/x78ObULqhLek karaoke4phun GitHub Actions deploy"
RAW="https://raw.githubusercontent.com/CydeSwype/karaoke4phun/main/deploy"

APP_DIR="/home/$SITE_USER/karaoke4phun"
step() { printf '\n==> %s\n' "$*"; }
die() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "run this as root"
command -v clpctl >/dev/null || die "clpctl (CloudPanel) not found"

step "Checking Node"
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || die "node is not installed"
NODE_VER="$("$NODE_BIN" -p 'process.versions.node')"
"$NODE_BIN" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>20||(a===20&&b>=6)?0:1)' \
  || die "node $NODE_VER is too old; need 20.6 or newer"
case "$(readlink -f "$NODE_BIN")" in
  /root/*) die "node lives under /root ($NODE_BIN), which the site user can't run. Install a system-wide node." ;;
esac
echo "node $NODE_VER at $NODE_BIN"

step "Checking port $PORT is free"
if ss -ltn "sport = :$PORT" | grep -q LISTEN; then
  ss -ltnp "sport = :$PORT" | grep -q '"node"' && systemctl is-active -q karaoke4phun \
    && echo "already used by karaoke4phun (fine)" \
    || die "port $PORT is already in use by something else; rerun with PORT=<free port>"
else
  echo "free"
fi

step "Site and site user"
if id "$SITE_USER" >/dev/null 2>&1; then
  echo "user $SITE_USER already exists, skipping site creation"
else
  # Random password; logins use the SSH key, so nobody needs to know it.
  PASS="$(openssl rand -hex 16)Kq7"
  clpctl site:add:reverse-proxy --domainName="$DOMAIN" --reverseProxyUrl="http://127.0.0.1:$PORT" \
    --siteUser="$SITE_USER" --siteUserPassword="$PASS"
  unset PASS
fi
id "$SITE_USER" >/dev/null 2>&1 || die "site user $SITE_USER was not created"
SHELL_OF_USER="$(getent passwd "$SITE_USER" | cut -d: -f7)"
case "$SHELL_OF_USER" in
  */nologin|*/false) usermod -s /bin/bash "$SITE_USER"; echo "gave $SITE_USER a login shell" ;;
esac

step "Deploy key"
install -d -m 700 -o "$SITE_USER" -g "$SITE_USER" "/home/$SITE_USER/.ssh"
AUTH="/home/$SITE_USER/.ssh/authorized_keys"
touch "$AUTH"
grep -qF "$DEPLOY_PUBKEY" "$AUTH" || echo "$DEPLOY_PUBKEY" >> "$AUTH"
chown "$SITE_USER:$SITE_USER" "$AUTH"
chmod 600 "$AUTH"
echo "deploy key can log in as $SITE_USER"

step "App folder and .env"
install -d -m 750 -o "$SITE_USER" -g "$SITE_USER" "$APP_DIR" "$APP_DIR/data"
if [ ! -f "$APP_DIR/.env" ]; then
  cat > "$APP_DIR/.env" <<EOF
PORT=$PORT
PUBLIC_URL=https://$DOMAIN
TRUST_PROXY=1
YOUTUBE_API_KEY=
EOF
  echo "created .env (YouTube key still empty; it gets filled in over SSH)"
else
  echo ".env already exists, left as is"
fi
chown "$SITE_USER:$SITE_USER" "$APP_DIR/.env"
chmod 600 "$APP_DIR/.env"
command -v rsync >/dev/null || { apt-get update -qq && apt-get install -y -qq rsync; }

step "HTTPS certificate"
if clpctl lets-encrypt:install:certificate --domainName="$DOMAIN"; then
  echo "certificate installed"
else
  echo "WARNING: certificate failed. Check that $DOMAIN points at this server, then rerun this script." >&2
fi

step "nginx: WebSocket pass-through"
# Done after the certificate, because issuing it can rewrite the vhost file.
VHOST="$(grep -lsE "server_name[^;]*\b$DOMAIN\b" /etc/nginx/sites-enabled/* | head -1 || true)"
[ -n "$VHOST" ] || die "couldn't find the nginx vhost for $DOMAIN in /etc/nginx/sites-enabled"
if grep -q 'http_upgrade' "$VHOST"; then
  echo "already passes WebSockets ($VHOST)"
else
  cp "$VHOST" "$VHOST.bak-karaoke4phun"
  # Add only the directives that are missing; nginx rejects duplicates.
  ADD='    proxy_set_header Upgrade $http_upgrade;\n    proxy_set_header Connection "upgrade";'
  grep -q 'proxy_http_version' "$VHOST" || ADD="    proxy_http_version 1.1;\n$ADD"
  grep -q 'proxy_read_timeout' "$VHOST" || ADD="$ADD\n    proxy_read_timeout 3600s;"
  grep -q 'proxy_send_timeout' "$VHOST" || ADD="$ADD\n    proxy_send_timeout 3600s;"
  awk -v add="$ADD" -v port="$PORT" '
    { print }
    $0 ~ "proxy_pass http://127\\.0\\.0\\.1:" port "/*;" { gsub(/\\n/, "\n", add); print add }
  ' "$VHOST.bak-karaoke4phun" > "$VHOST"
  grep -q 'http_upgrade' "$VHOST" || die "couldn't add WebSocket headers to $VHOST (no 'proxy_pass http://127.0.0.1:$PORT;' line?)"
  echo "added WebSocket headers to $VHOST (backup: $VHOST.bak-karaoke4phun)"
fi
if nginx -t 2>/dev/null; then
  systemctl reload nginx
  echo "nginx reloaded"
else
  [ -f "$VHOST.bak-karaoke4phun" ] && cp "$VHOST.bak-karaoke4phun" "$VHOST"
  nginx -t || true
  die "nginx config test failed; restored the vhost backup"
fi

step "systemd units"
for unit in karaoke4phun.service karaoke4phun-restart.service karaoke4phun-restart.path; do
  curl -fsSL "$RAW/$unit" | sed "s/SITEUSER/$SITE_USER/g" > "/etc/systemd/system/$unit"
done
# Use the exact node binary found above, in case it isn't on systemd's default PATH.
sed -i "s#/usr/bin/env node#$NODE_BIN#" /etc/systemd/system/karaoke4phun.service
systemctl daemon-reload
systemctl enable karaoke4phun.service >/dev/null 2>&1
systemctl enable --now karaoke4phun-restart.path >/dev/null 2>&1
echo "installed; the app starts on the first deploy"

step "Done"
cat <<EOF
Site:        https://$DOMAIN
Site user:   $SITE_USER (SSH with the deploy key only)
App folder:  $APP_DIR
Next:        Claude fills in the YouTube key and runs the first deploy.
EOF
