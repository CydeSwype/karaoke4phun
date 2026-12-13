# Deploying karaokefun

Runs as one Node process (Express + Socket.IO) behind nginx on the same Hetzner/CloudPanel server as iandmiller.com,
at `https://karaokefun.app` (it started at `https://karaoke.iandmiller.com`, which now redirects there). After the one-time setup below, **merging to `main`
tests and deploys automatically** (`.github/workflows/deploy.yml`).

HTTPS matters here: it lets phones reach the party from anywhere (not just the home Wi-Fi) and unlocks the
one-tap "install app" prompt on Android.

## How it works

- CI runs `npm test`, then `scripts/deploy.sh` installs production dependencies (all pure JavaScript, so the server
  needs no npm) and rsyncs `server/`, `public/`, `package*.json` and `node_modules/` to the app directory.
- The script then replaces a `RELEASE` file, and a systemd path unit restarts the app (same trick as the portfolio).
- `.env` (secrets) and `data/` (the search cache, saved parties and stats) live on the server and are never overwritten.
- Parties are saved to `data/rooms.json`, so a deploy restarts the app but keeps queues and singers. Phones reconnect
  on their own. Parties idle for about 12 hours are dropped at startup.

## One-time server setup

**Quick path:** after the DNS record (step 1), run `deploy/setup-server.sh` as root on the server. It does steps
2 to 5 with CloudPanel's `clpctl` (no CloudPanel web UI needed), using site user `karaoke`:

```bash
curl -sLO https://raw.githubusercontent.com/CydeSwype/karaoke4phun/main/deploy/setup-server.sh
bash setup-server.sh
```

Then put the YouTube key in `/home/karaoke/karaoke4phun/.env` and do step 6. The manual steps below are what the
script automates.

Steps 1 to 3 and 6 need your accounts (Cloudflare, CloudPanel, Hetzner console for root, GitHub).

1. **DNS (Cloudflare):** add an `A` record, `karaoke` pointing at the server's IP. Either proxy mode works, but if it
   is proxied (orange cloud) also do the real-IP step in the nginx snippet or the rate limits will see every
   visitor as Cloudflare.
2. **CloudPanel site:** create a *Reverse Proxy* site for `karaokefun.app` with proxy URL
   `http://127.0.0.1:3000`, and issue its Let's Encrypt certificate. Note the site user CloudPanel creates
   (`SITEUSER` below). In the site's *Vhost* editor, use `deploy/nginx-vhost.conf` for the `location /` block. The
   WebSocket upgrade headers are required or phones will not connect.
3. **Deploy user:** in CloudPanel > the site > SSH/FTP, create an SSH user for CI and add the deploy public key
   (generate a new keypair just for this; never reuse a personal key). It needs write access to the app directory.
4. **App directory and config:** as `SITEUSER`:

   ```bash
   mkdir -p ~/karaoke4phun/data
   cat > ~/karaoke4phun/.env <<'EOF'
   PORT=3000
   PUBLIC_URL=https://karaokefun.app
   TRUST_PROXY=1
   YOUTUBE_API_KEY=...
   EOF
   chmod 600 ~/karaoke4phun/.env
   ```

   The Node version on the server must be 20.6 or newer (`node -v`).
5. **systemd (needs root; Hetzner Cloud Console, since root SSH is disabled):** copy the three files in `deploy/`
   to `/etc/systemd/system/`, replace `SITEUSER` in each, then:

   ```bash
   systemctl daemon-reload
   systemctl enable --now karaoke4phun.service karaoke4phun-restart.path
   ```

   The service is not running until the first deploy puts the code in place; run
   `systemctl restart karaoke4phun` after that deploy if it is not up yet.
6. **GitHub repo settings (Settings > Secrets and variables > Actions):**
   - Secrets: `DEPLOY_SSH_KEY` (the private key from step 3) and `DEPLOY_KNOWN_HOSTS`
     (output of `ssh-keyscan -t ed25519 <server ip>`).
   - Variables: `DEPLOY_HOST` (server IP), `DEPLOY_USER` (the deploy user from step 3),
     `DEPLOY_PATH` (e.g. `/home/SITEUSER/karaoke4phun`), `DEPLOY_URL` (`https://karaokefun.app`).

Then merge to `main` (or run the workflow manually) and open the URL.

## Moving to a new domain

`deploy/move-domain.sh` moves the app to a new domain on the same server and turns the old address into a
permanent redirect (every path, so old QR codes, installed phone apps and the Cast receiver keep working). The app,
its site user and its folder stay where they are.

1. **DNS:** point the new domain's `A` record (and `www`, optionally) at the server's IP, and delete the
   registrar's default parking records.
2. **Run the script as root** (Hetzner Cloud Console). Defaults: `NEW_DOMAIN=karaokefun.app`,
   `OLD_DOMAIN=karaoke.iandmiller.com`.

   ```bash
   curl -sLO https://raw.githubusercontent.com/CydeSwype/karaoke4phun/main/deploy/move-domain.sh
   bash move-domain.sh
   ```

   It creates a CloudPanel reverse-proxy site for the new domain (site user `karaokefun`, nginx only), issues the
   certificate, adds the WebSocket headers, swaps the old site's `proxy_pass` for a `return 301`, sets `PUBLIC_URL`
   and restarts the app (ending any party in progress). Vhost backups go to `/root/karaokefun-backups/`.
3. **GitHub:** set the `DEPLOY_URL` variable to the new address. (The deploy check follows redirects, so a
   deploy still passes before you do.)
4. **Google Cast:** in the Cast SDK Developer Console, change the receiver URL to `https://<new domain>/cast`.

## Admin page

`https://karaokefun.app/admin` shows live parties (phones connected, how long each has run, queue sizes), today's
YouTube quota use and blocked requests, plus a history view (parties and people per day, party length, growth versus
the previous period, new and returning TVs, parties per network address). It is off until you set the
`ADMIN_PASSWORD` GitHub secret, and signing in is rate-limited.

To set or change the password, update the secret and deploy (push to `main`, or re-run the workflow). Each deploy
writes it into the server's `.env` over SSH, keeping the other lines and mode 600, then restarts the app. It must be
16+ characters of letters, digits and `_ . ~ + / = -`; otherwise the deploy stops with a message. Changing it signs
every browser out.

```bash
openssl rand -hex 16                                  # make one, save it in your password manager
gh secret set ADMIN_PASSWORD --repo CydeSwype/karaoke4phun   # paste it when prompted
```

GitHub can't show a secret again after you save it, so keep your own copy. If the secret is unset, deploys leave the
server's `.env` as it is (so a password set by hand there keeps working).

Stats are written to `data/stats.json` next to the search cache (one-way hashes and counts only, kept 400 days), so
they survive deploys. Back that file up if you care about long-term history.

## Checking on it

```bash
systemctl status karaoke4phun karaoke4phun-restart.path
journalctl -u karaoke4phun -n 50
```

## Limits built into the app

Because this is public with no login, the app limits abuse: 30 searches/minute and 60 QR images/minute per
address, 10 new parties/hour per address, and 500 parties at once. Over the limit, requests get HTTP 429 or the TV
shows "Too many new parties right now".

YouTube's default API quota is 10,000 units a day, and each uncached search costs 100, so about 100 new searches
a day across everyone. Results are cached for a week in `data/search-cache.json`, and pasted YouTube links do not
use search quota. When the quota runs out, search pauses until midnight Pacific and phones show the paste-a-link
box. If you run out regularly, request a higher quota in Google Cloud, then set `YOUTUBE_DAILY_QUOTA` in `.env`.

## Manual deploy (fallback)

```bash
DEPLOY_HOST=... DEPLOY_USER=... DEPLOY_PATH=... DEPLOY_URL=https://karaokefun.app \
DEPLOY_KEY=~/path/to/private_key ./scripts/deploy.sh
```

## Rollback

Re-run the workflow on an older commit (the server keeps no previous copies).
