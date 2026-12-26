#!/usr/bin/env bash
# Installs the ERP on a VPS: Ubuntu 22.04 or 24.04, 64-bit, empty (ADR-0028, docs/engineering/VPS-SERVER.md).
#
# Usage, as root on the VPS:
#   bash deploy/vps/install.sh --domain erp.example.com --commit <40-character commit id>
#
#   --domain    The name staff open in the browser. Its DNS A record must point to this server.
#   --commit    The version to install. It must be on the main branch on GitHub.
#   --database  Database name (default erp_demo). A name ending in _demo or _test marks a TEST server.
#   --unmerged  Allow a commit that is not on main yet. TEST server only.
#   --repo URL  Where the program comes from (default: the project on GitHub).
#   --tls internal   Self-made certificate instead of a public one. For the automatic test only.
#
# Safe to run again: it keeps the database, the passwords and the settings, and repairs the rest.
# It never changes how you sign in to the VPS; that is `itp-erp secure-ssh`, a separate step.
set -euo pipefail
umask 022
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

DOMAIN=""; COMMIT=""; DATABASE="erp_demo"; TLS="public"; UNMERGED=""
REPO_URL="https://github.com/sajidmehdi0055/Ideal-Tasty-Point-ERP.git"
NODE_VERSION="24.24.0"
PORT=8080
BASE=/opt/itp-erp; ETC=/etc/itp-erp; DATA=/var/lib/itp-erp; BACKUPS=/var/backups/itp-erp

fail() { printf '\nINSTALL FAILED: %s\nNothing was deleted. Fix the cause and run the same command again.\n' "$*" >&2; exit 1; }
trap 'fail "line $LINENO: $BASH_COMMAND"' ERR
step() { printf '\n[%s/9] %s\n' "$1" "$2"; }
ok() { printf '  OK    %s\n' "$*"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2-}"; shift 2 ;;
    --commit) COMMIT="${2-}"; shift 2 ;;
    --database) DATABASE="${2-}"; shift 2 ;;
    --repo) REPO_URL="${2-}"; shift 2 ;;
    --tls) TLS="${2-}"; shift 2 ;;
    --unmerged) UNMERGED="--unmerged"; shift ;;
    -h|--help) sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "unknown option $1 (see --help)" ;;
  esac
done

step 1 "Checking this server"
[[ $EUID -eq 0 ]] || fail "run it as root (sudo -i first)"
. /etc/os-release
[[ "${ID:-}" == ubuntu && "${VERSION_ID:-}" =~ ^(22|24)\.04$ ]] || fail "this is ${PRETTY_NAME:-unknown}; Ubuntu 22.04 or 24.04 is needed"
case "$(uname -m)" in x86_64) NODE_ARCH=x64 ;; aarch64) NODE_ARCH=arm64 ;; *) fail "processor $(uname -m) is not supported" ;; esac
[[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || fail "--domain must be a name such as erp.example.com (lower case, no https://)"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || fail "--commit must be the full 40-character commit id"
[[ "$DATABASE" =~ ^[a-z][a-z0-9_]{0,40}$ ]] || fail "--database: lower-case letters, digits and _ only"
[[ "$TLS" == public || "$TLS" == internal ]] || fail "--tls must be public or internal"
[[ "$REPO_URL" =~ ^(https|file)://[^[:space:]\'\"]+$ ]] || fail "--repo must be an https:// address"
(( $(df --output=avail -k / | tail -1) > 10*1024*1024 )) || fail "less than 10 GB free on the disk"
if [[ ! -f "$BASE/.itp-erp" ]]; then
  # Never move in with someone else's programs: only an empty server or our own (also half-finished) installation.
  busy="$(ss -Hltn '( sport = :80 or sport = :443 or sport = :5432 )' | awk '{print $4}' | paste -sd' ')"
  [[ -z "$busy" ]] || fail "something already runs here ($busy). This server is not empty; nothing was changed."
fi
install -d -m 755 "$BASE"; : > "$BASE/.itp-erp"
ok "$PRETTY_NAME, $(uname -m), $(( $(awk '/MemTotal/{print $2}' /proc/meminfo) / 1024 )) MB memory"

step 2 "System packages (PostgreSQL 17, Caddy, firewall)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg git rsync ufw unattended-upgrades xz-utils openssl >/dev/null
install -d -m 755 /etc/apt/keyrings
curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /etc/apt/keyrings/postgresql.asc
curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key -o /etc/apt/keyrings/caddy.asc
# The well-known fingerprints of both signing keys: another key is refused.
key_is() { [[ "$(gpg --show-keys --with-colons "$1" 2>/dev/null | awk -F: '/^fpr/ && !n++ {print $10}')" == "$2" ]]; }
key_is /etc/apt/keyrings/postgresql.asc B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8 || fail "the PostgreSQL signing key is not the known one"
key_is /etc/apt/keyrings/caddy.asc 65760C51EDEA2017CEA2CA15155B6D79CA56EA34 || fail "the Caddy signing key is not the known one"
echo "deb [signed-by=/etc/apt/keyrings/postgresql.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list
echo "deb [signed-by=/etc/apt/keyrings/caddy.asc] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main" > /etc/apt/sources.list.d/caddy.list
apt-get update -qq
apt-get install -y -qq postgresql-17 postgresql-client-17 caddy >/dev/null
ok "PostgreSQL $(/usr/lib/postgresql/17/bin/postgres --version | awk '{print $3}'), Caddy $(caddy version | awk '{print $1}')"
if (( $(awk '/MemTotal/{print $2}' /proc/meminfo) < 3500000 )) && [[ -z "$(swapon --noheadings 2>/dev/null)" && ! -f /swapfile ]]; then
  # The build of the web pages needs about 2 GB.
  if fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap -q /swapfile && swapon /swapfile; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab; ok "2 GB swap file (this server has little memory)"
  else rm -f /swapfile; echo "  WARN  no swap file could be made; the build may run out of memory"; fi
fi

step 3 "Node.js $NODE_VERSION"
NODE_DIR="$BASE/node-v$NODE_VERSION"
install -d -m 755 "$BASE" "$BASE/bin" "$BASE/releases"
if [[ ! -x "$NODE_DIR/bin/node" ]]; then
  tmp="$(mktemp -d)"; tar="node-v$NODE_VERSION-linux-$NODE_ARCH.tar.xz"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$tar" -o "$tmp/$tar"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " $tar\$" SHASUMS256.txt | sha256sum -c --quiet) || fail "the Node.js download is damaged"
  rm -rf "$NODE_DIR.partial"; mkdir "$NODE_DIR.partial"
  tar -xJf "$tmp/$tar" -C "$NODE_DIR.partial" --strip-components=1 --no-same-owner
  mv "$NODE_DIR.partial" "$NODE_DIR"; rm -rf "$tmp"
fi
ln -sfn "$NODE_DIR" "$BASE/node"
ok "$("$BASE/node/bin/node" --version)"

step 4 "Accounts and folders"
# itp runs the ERP. itp-build downloads packages and builds, and never gets a password. itp-db changes the database.
id itp &>/dev/null || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin itp
id itp-build &>/dev/null || useradd --system --home-dir /var/cache/itp-build --shell /usr/sbin/nologin itp-build
id itp-db &>/dev/null || useradd --system --home-dir /var/cache/itp-db --shell /usr/sbin/nologin itp-db
# itp owns its data folder and could put a link there; root must not follow it.
[[ ! -L "$DATA" && ! -L "$DATA/bill-files" ]] || fail "$DATA or its bill-files is a link; it must be a real folder"
install -d -m 700 -o root -g root "$ETC" "$BACKUPS"
install -d -m 750 -o itp -g itp "$DATA" "$DATA/bill-files"
install -d -m 700 -o itp-build -g itp-build /var/cache/itp-build
install -d -m 700 -o itp-db -g itp-db /var/cache/itp-db
# The link itself, not timedatectl: that one may also move the clock of the machine.
ln -sfn /usr/share/zoneinfo/Asia/Karachi /etc/localtime; echo Asia/Karachi > /etc/timezone
ok "itp, itp-build; time zone Asia/Karachi"

step 5 "Settings and passwords"
if [[ ! -f "$ETC/secrets" ]]; then
  ( umask 077; printf 'OWNER_PW=%s\nRUNTIME_PW=%s\nJWT=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" "$(openssl rand -hex 48)" > "$ETC/secrets.partial" )
  mv "$ETC/secrets.partial" "$ETC/secrets"
fi
. "$ETC/secrets"
if [[ -f "$ETC/config" ]]; then
  [[ "$(. "$ETC/config"; echo "${MODE:-}")" != copy ]] || fail "this server is the live copy of the restaurant; use itp-erp"
  old="$(. "$ETC/config"; echo "$DATABASE")"
  [[ "$old" == "$DATABASE" ]] || fail "this server is installed with database $old, not $DATABASE"
fi
printf 'DOMAIN=%q\nDATABASE=%q\nPORT=%q\nREPO_URL=%q\n' "$DOMAIN" "$DATABASE" "$PORT" "$REPO_URL" > "$ETC/config"
( umask 077
  printf 'localhost:5432:*:itp_owner:%s\n' "$OWNER_PW" > "$ETC/pgpass"
  # Phone push keys, once added here, survive a second run of this script.
  push="$(grep -E '^(VAPID_|PUSH_)' "$ETC/erp.env" 2>/dev/null || true)"
  cat > "$ETC/erp.env" <<ENV
# Made by deploy/vps/install.sh. Secret: never copy, send or commit this file.
DATABASE_URL=postgres://itp_runtime:$RUNTIME_PW@localhost:5432/$DATABASE
AUTH_JWT_SECRET=$JWT
AUTH_COOKIE_SECURE=true
TRUST_PROXY=loopback
HOST=127.0.0.1
PORT=$PORT
NODE_ENV=production
NODE_ID=main
FRONTEND_DIST=$BASE/current/frontend/dist
BILL_FILES_DIR=$DATA/bill-files
$push
ENV
)
ok "$ETC (readable by root only)"

step 6 "Database"
systemctl enable -q --now postgresql
sudo -u postgres psql -XqAt -c "ALTER SYSTEM SET listen_addresses = 'localhost'"
systemctl restart postgresql@17-main
for _ in $(seq 30); do pg_isready -q -h localhost && break; sleep 1; done
# Passwords go in through the input, never on a command line.
sudo -u postgres psql -Xq -v ON_ERROR_STOP=1 >/dev/null <<SQL
SELECT 'CREATE ROLE itp_owner' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'itp_owner') \gexec
SELECT 'CREATE ROLE itp_runtime' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'itp_runtime') \gexec
SET password_encryption = 'scram-sha-256';
ALTER ROLE itp_owner LOGIN CREATEDB NOSUPERUSER NOCREATEROLE NOREPLICATION PASSWORD '$OWNER_PW';
ALTER ROLE itp_runtime LOGIN NOCREATEDB NOSUPERUSER NOCREATEROLE NOREPLICATION PASSWORD '$RUNTIME_PW';
SELECT 'CREATE DATABASE $DATABASE OWNER itp_owner ENCODING ''UTF8'' TEMPLATE template0' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '$DATABASE') \gexec
SQL
ok "database $DATABASE; reachable from this server only"

step 7 "Programs that start by themselves"
install -m 755 "$HERE/itp-erp" "$BASE/bin/itp-erp"
ln -sfn "$BASE/bin/itp-erp" /usr/local/sbin/itp-erp
install -m 644 "$HERE"/files/*.service "$HERE"/files/*.timer /etc/systemd/system/
tls_line=""; [[ "$TLS" == internal ]] && tls_line="tls internal"
sed -e "s/{{DOMAIN}}/$DOMAIN/" -e "s/{{PORT}}/$PORT/" -e "s/{{TLS}}/$tls_line/" "$HERE/files/Caddyfile" > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || fail "the web server settings are wrong"
systemctl daemon-reload
systemctl enable -q itp-erp.service caddy.service
systemctl enable -q --now itp-erp-backup.timer
systemctl restart caddy
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'APT'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT
ok "ERP, web server, backup every night at 03:00, security updates"

step 8 "Firewall"
# The port SSH really uses stays open, whatever it is: nobody is locked out.
# Asked in three places, because Ubuntu 24.04 starts SSH through a socket: the SSH settings, that socket, this very connection.
ssh_ports="$({ sshd -T 2>/dev/null | awk '$1 == "port" {print $2}'
  systemctl show ssh.socket -p Listen --value 2>/dev/null | grep -oE ':[0-9]+ ' | tr -d ': '
  awk '{print $4}' <<<"${SSH_CONNECTION:-}"; } | grep -E '^[0-9]+$' | sort -un | paste -sd' ' || true)"
for p in ${ssh_ports:-22}; do ufw allow "$p/tcp" >/dev/null; done
ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
ufw default deny incoming >/dev/null; ufw default allow outgoing >/dev/null
ufw --force enable >/dev/null
ok "open: SSH (${ssh_ports:-22}), 80, 443. Closed: everything else, the database too"

step 9 "The ERP itself (a few minutes)"
trap - ERR
if [[ -L "$BASE/current" ]]; then
  echo "  Already installed. For another version use: itp-erp deploy <commit>"
  systemctl restart itp-erp
  for i in $(seq 40); do curl -fsS -m 5 "http://127.0.0.1:$PORT/api/health" 2>/dev/null | grep '"ok"' >/dev/null && break; sleep 1; done
  (( i < 40 )) || { itp-erp logs | tail -20 >&2; echo "INSTALL FAILED: the ERP does not answer (above)" >&2; exit 1; }
else "$BASE/bin/itp-erp" deploy "$COMMIT" $UNMERGED || exit 1; fi

cat <<TXT

INSTALL OK
Address:       https://$DOMAIN
First Owner:   itp-erp create-owner
Dummy data:    itp-erp demo <owner username>      (test server only)
Everything OK? itp-erp status
TXT
