#!/usr/bin/env bash
# Linux equivalent of the Windows local-server layout (ADR-0022, deploy/local-server).
#
# Mirrors install.ps1 / run-api.ps1 / stop.ps1 on a DISPOSABLE PostgreSQL server:
#   config/ (erp.env with generated secrets, pgpass.conf; mode 600), logs/, run/
#   owner login (migrations, pgpass) + runtime login (API), a fresh *_test database,
#   migrations, runtime grants, first Owner, demo data, production builds of backend
#   and frontend, then ONE node process: API + notification worker + built web app on one port.
# Checks: web app, deep link, assets (cache, compression), JSON 404 under /api, path
# traversal, /api/health (+ details for the Owner only), login and refresh cookie for
# plain HTTP, a live stream with live data and a notification, graceful stop by STOP_FILE.
#
# Usage (superuser of a disposable test server; nothing else is touched):
#   PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres [PGPASSWORD=...] deploy/local-server/test/smoke-local-server.sh
# Options: --skip-build (reuse backend/dist and frontend/dist), --keep (keep the temp folder and database).
# SMOKE_HOOK='python3 deploy/local-server/test/browser-csp-check.py' runs a real browser against it (optional).
# Creates database itp_smoke_<random>_test and roles itp_smoke_{own,rt}_<random>; drops them at the end.
set -euo pipefail

SKIP_BUILD=0
KEEP=0
for arg in "$@"; do
  case "$arg" in
    --skip-build) SKIP_BUILD=1 ;;
    --keep) KEEP=1 ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) echo "unknown option $arg" >&2; exit 2 ;;
  esac
done
: "${PGHOST:?set PGHOST (disposable test server)}"
: "${PGUSER:?set PGUSER (superuser of the disposable test server)}"
PGPORT="${PGPORT:-5432}"
export PGHOST PGPORT PGUSER

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
BACKEND="$REPO/backend"
FRONTEND="$REPO/frontend"
SUFFIX="$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
DB="itp_smoke_${SUFFIX}_test"
OWNER_ROLE="itp_smoke_own_${SUFFIX}"
RUNTIME_ROLE="itp_smoke_rt_${SUFFIX}"
ROOT="$(mktemp -d -t itp-local-server-XXXXXX)"
CONFIG="$ROOT/config"; LOGS="$ROOT/logs"; RUN="$ROOT/run"; CONTROL="$ROOT/control"
mkdir -p "$CONFIG" "$LOGS" "$RUN" "$CONTROL"
chmod 700 "$ROOT" "$CONFIG"
API_PID=""
STREAM_PID=""
PASSED=0

log() { printf '%s  %s\n' "$(date +%H:%M:%S)" "$*"; }
pass() { PASSED=$((PASSED + 1)); printf '  PASS  %s\n' "$*"; }
fail() { printf '  FAIL  %s\n' "$*" >&2; exit 1; }
super_sql() { psql -X -q -A -t -v ON_ERROR_STOP=1 -d postgres "$@"; }

cleanup() {
  local code=$?
  # Only the processes this script started.
  if [ -n "$STREAM_PID" ] && kill -0 "$STREAM_PID" 2>/dev/null; then kill "$STREAM_PID" 2>/dev/null || true; fi
  if [ -n "$API_PID" ] && kill -0 "$API_PID" 2>/dev/null; then kill "$API_PID" 2>/dev/null || true; wait "$API_PID" 2>/dev/null || true; fi
  if [ "$KEEP" = 1 ]; then
    log "kept: $ROOT, database $DB, roles $OWNER_ROLE / $RUNTIME_ROLE"
  else
    super_sql -c "DROP DATABASE IF EXISTS ${DB}_restore_check WITH (FORCE)" >/dev/null 2>&1 || true
    super_sql -c "DROP DATABASE IF EXISTS ${DB}_restored WITH (FORCE)" >/dev/null 2>&1 || true
    super_sql -c "DROP DATABASE IF EXISTS ${DB}_before WITH (FORCE)" >/dev/null 2>&1 || true
    super_sql -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" >/dev/null 2>&1 || true
    super_sql -c "DROP ROLE IF EXISTS $RUNTIME_ROLE" >/dev/null 2>&1 || true
    super_sql -c "DROP ROLE IF EXISTS $OWNER_ROLE" >/dev/null 2>&1 || true
    rm -rf "$ROOT"
  fi
  if [ "$code" = 0 ]; then log "SMOKE TEST PASS ($PASSED checks)"; else log "SMOKE TEST FAIL (exit $code; API log: $LOGS)"; fi
}
trap cleanup EXIT

secret() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }

# --- install.ps1 step 4: settings and secrets ------------------------------------------
OWNER_PW="$(secret 32)"; RUNTIME_PW="$(secret 32)"; JWT="$(secret 48)"
PORT="$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")"
# P1b: a throw-away push key pair, so the push delivery loop runs in this smoke test and the STOP_FILE
# shutdown at the end must stop it too (exit code 0). The real installer leaves these empty (push off).
read -r VAPID_PUB VAPID_PRIV <<<"$(node -e "const c=require('node:crypto').createECDH('prime256v1');c.generateKeys();console.log(c.getPublicKey().toString('base64url')+' '+c.getPrivateKey().toString('base64url'))")"
umask 077
printf '%s:%s:*:%s:%s\n' "$PGHOST" "$PGPORT" "$OWNER_ROLE" "$OWNER_PW" > "$CONFIG/pgpass.conf"
cat > "$CONFIG/erp.env" <<EOF
# ITP ERP API settings (smoke test of the local-server layout).
DATABASE_URL=postgres://$RUNTIME_ROLE:$RUNTIME_PW@$PGHOST:$PGPORT/$DB
AUTH_JWT_SECRET=$JWT
AUTH_COOKIE_SECURE=false
NODE_ID=main
NOTIFICATION_WORKER=on
HOST=127.0.0.1
PORT=$PORT
FRONTEND_DIST=$FRONTEND/dist
STOP_FILE=$CONTROL/stop.flag
VAPID_PUBLIC_KEY=$VAPID_PUB
VAPID_PRIVATE_KEY=$VAPID_PRIV
VAPID_SUBJECT=mailto:smoke@example.com
EOF
umask 022
log "layout in $ROOT (port $PORT, database $DB)"

# --- install.ps1 step 5: logins and database (same SQL as install.ps1, through stdin) ----------
if [ "$(super_sql -c "SELECT count(*) FROM pg_database WHERE datname = '$DB'")" != "0" ]; then fail "database $DB exists"; fi
super_sql >/dev/null <<EOF
\\set VERBOSITY terse
SET log_min_messages = panic;
SET log_min_error_statement = panic;
SET log_statement = 'none';
CREATE ROLE $OWNER_ROLE WITH LOGIN NOSUPERUSER CREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$OWNER_PW';
CREATE ROLE $RUNTIME_ROLE WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD '$RUNTIME_PW';
SELECT format('CREATE DATABASE %I OWNER %I ENCODING %L TEMPLATE template0', '$DB', '$OWNER_ROLE', 'UTF8') \\gexec
EOF
export PGPASSFILE="$CONFIG/pgpass.conf"
owner_psql() { env -u PGPASSWORD psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$OWNER_ROLE" -d "$DB" "$@"; }
owner_psql -c "GRANT CONNECT ON DATABASE $DB TO $RUNTIME_ROLE" >/dev/null
OWNER_URL="postgres://$OWNER_ROLE@$PGHOST:$PGPORT/$DB"
pass "owner and runtime logins, database $DB owned by $OWNER_ROLE (password from pgpass.conf only)"

# --- step 6: builds ------------------------------------------------------------------------------
if [ "$SKIP_BUILD" = 0 ]; then
  log "building backend and frontend"
  (cd "$BACKEND" && npm run build >"$LOGS/build-backend.log" 2>&1) || fail "backend build (see $LOGS/build-backend.log)"
  (cd "$FRONTEND" && npm run build >"$LOGS/build-frontend.log" 2>&1) || fail "frontend build (see $LOGS/build-frontend.log)"
fi
[ -f "$BACKEND/dist/server.js" ] || fail "backend/dist/server.js missing"
[ -f "$FRONTEND/dist/index.html" ] || fail "frontend/dist/index.html missing"
pass "production builds present"

# --- step 7: migrations as the owner (pgpass), grants for the runtime login -----------------------
(cd "$BACKEND" && env -u PGPASSWORD DATABASE_URL="$OWNER_URL" npm run migrate >"$LOGS/migrate.log" 2>&1) || fail "migrations (see $LOGS/migrate.log)"
owner_psql -v runtime_role="$RUNTIME_ROLE" -v schema_name=public -f "$BACKEND/scripts/runtime-grants.sql" >/dev/null
pass "migrations ($(owner_psql -c 'SELECT count(*) FROM pgmigrations')) and runtime grants"

# --- step 8: first Owner, then demo data -----------------------------------------------------------
OWNER_USER="smoke.owner"; OWNER_PASS="Smoke-owner-$(secret 6)"
(cd "$BACKEND" && env -u PGPASSWORD DATABASE_URL="$OWNER_URL" SMOKE_OWNER_USERNAME="$OWNER_USER" SMOKE_OWNER_PASSWORD="$OWNER_PASS" \
  node_modules/.bin/tsx "$REPO/deploy/local-server/test/smoke-owner.mts" >"$LOGS/owner.log" 2>&1) || fail "create owner (see $LOGS/owner.log)"
(cd "$BACKEND" && env -u PGPASSWORD DATABASE_URL="$OWNER_URL" npm run demo:load -- --owner "$OWNER_USER" >"$LOGS/demo.log" 2>&1) || fail "demo data (see $LOGS/demo.log)"
pass "first Owner and demo data"

# --- run-api.ps1: one process, settings from erp.env ------------------------------------------------
rm -f "$CONTROL/stop.flag"
(cd "$BACKEND" && exec env -i PATH="$PATH" HOME="$ROOT" node --env-file="$CONFIG/erp.env" "$BACKEND/dist/server.js" >"$LOGS/api.log" 2>"$LOGS/api.err.log") &
API_PID=$!
BASE="http://127.0.0.1:$PORT"
for _ in $(seq 1 60); do
  if curl -fsS "$BASE/api/health" >/dev/null 2>&1; then break; fi
  kill -0 "$API_PID" 2>/dev/null || fail "API exited at start (see $LOGS/api.err.log)"
  sleep 0.5
done

# --- checks --------------------------------------------------------------------------------------------
H="$ROOT/h.txt"; B="$ROOT/b.txt"
get() { curl -sS -o "$B" -D "$H" -w '%{http_code}' "$@"; }
header() { grep -i "^$1:" "$H" | head -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ //'; }

[ "$(get "$BASE/api/health")" = 200 ] || fail "health status code"
[ "$(cat "$B")" = '{"status":"ok"}' ] || fail "health body: $(cat "$B")"
[ "$(header cache-control)" = "no-store" ] || fail "health cache-control"
pass "GET /api/health without login: {\"status\":\"ok\"} only"

[ "$(get "$BASE/")" = 200 ] || fail "GET /"
grep -q '<div id="root">' "$B" || fail "index.html content"
[ "$(header cache-control)" = "no-cache" ] || fail "index cache-control"
[ "$(get "$BASE/inventory/items")" = 200 ] && grep -q '<div id="root">' "$B" || fail "deep link"
CSP="$(header content-security-policy)"
case "$CSP" in *"default-src 'self'"*"script-src 'self' 'sha256-"*"frame-ancestors 'none'"*) ;; *) fail "Content-Security-Policy on the page: $CSP";; esac
case "$CSP" in *"script-src"*unsafe-inline*"style-src"*) fail "script-src must not allow unsafe-inline";; esac
case "$CSP" in *"worker-src 'self'"*"manifest-src 'self'"*) ;; *) fail "CSP must name the service worker and manifest: $CSP";; esac
pass "web app at / and deep links (index.html, no-cache, Content-Security-Policy with the inline script's hash)"

# P1b: the service worker and web app manifest are served by the same server.
[ "$(get "$BASE/sw.js")" = 200 ] || fail "GET /sw.js"
case "$(header content-type)" in text/javascript*) ;; *) fail "sw.js content-type: $(header content-type)";; esac
[ "$(header cache-control)" = "no-cache" ] || fail "sw.js must not be cached long"
[ "$(header service-worker-allowed)" = "/" ] || fail "sw.js Service-Worker-Allowed"
grep -q "notificationclick" "$B" || fail "sw.js content"
[ "$(get "$BASE/manifest.webmanifest")" = 200 ] || fail "GET /manifest.webmanifest"
case "$(header content-type)" in application/manifest+json*) ;; *) fail "manifest content-type: $(header content-type)";; esac
[ "$(get "$BASE/icons/icon-192.png")" = 200 ] || fail "GET /icons/icon-192.png"
pass "service worker /sw.js (JavaScript, no-cache, scope /), manifest and icons served"

ASSET="$(grep -o '/assets/[^"]*\.js' "$FRONTEND/dist/index.html" | head -1)"
[ -n "$ASSET" ] || fail "no script asset in index.html"
[ "$(get -H 'Accept-Encoding: br' "$BASE$ASSET")" = 200 ] || fail "asset"
[ "$(header cache-control)" = "public, max-age=31536000, immutable" ] || fail "asset cache-control"
[ "$(header content-encoding)" = "br" ] || fail "asset not compressed"
[ "$(get -H 'Accept-Encoding: gzip' --compressed "$BASE$ASSET")" = 200 ] && cmp -s "$B" "$FRONTEND/dist$ASSET" || fail "asset content after gzip"
pass "hashed assets: immutable, compressed (br / gzip) by the unchanged rules, content identical"

[ "$(get "$BASE/api/does-not-exist")" = 404 ] || fail "api 404"
grep -q '"statusCode":404' "$B" || fail "api 404 not JSON"
[ "$(get "$BASE/assets/missing-file.js")" = 404 ] || fail "missing asset not 404"
for url in "/../../etc/passwd" "/%2e%2e/%2e%2e/etc/passwd" "/assets/..%2f..%2f..%2fetc%2fpasswd"; do
  code="$(get --path-as-is "$BASE$url")"
  { [ "$code" = 404 ] || [ "$code" = 400 ]; } && ! grep -q 'root:' "$B" || fail "traversal $url -> $code"
done
pass "unknown /api is a JSON 404; missing asset 404; traversal refused"

login() { curl -sS -c "$ROOT/cookies-$1" -D "$H" -H 'Content-Type: application/json' -d "{\"username\":\"$1\",\"password\":\"$2\"}" "$BASE/api/auth/login"; }
OWNER_TOKEN="$(login "$OWNER_USER" "$OWNER_PASS" | jq -r '.access_token')"
[ -n "$OWNER_TOKEN" ] && [ "$OWNER_TOKEN" != null ] || fail "owner login"
COOKIE="$(header set-cookie)"
case "$COOKIE" in *HttpOnly*) ;; *) fail "refresh cookie not HttpOnly";; esac
case "$COOKIE" in *SameSite=Strict*) ;; *) fail "refresh cookie not SameSite=Strict";; esac
case "$COOKIE" in *"Path=/api/auth"*) ;; *) fail "refresh cookie path";; esac
case "$COOKIE" in *Secure*) fail "refresh cookie has Secure on plain HTTP (AUTH_COOKIE_SECURE=false expected)";; esac
REFRESH_CODE="$(curl -sS -o /dev/null -w '%{http_code}' -b "$ROOT/cookies-$OWNER_USER" -X POST "$BASE/api/auth/refresh")"
[ "$REFRESH_CODE" = 200 ] || fail "refresh over plain HTTP: $REFRESH_CODE"
pass "login on plain HTTP: refresh cookie HttpOnly, SameSite=Strict, Path=/api/auth, no Secure; refresh works"

auth() { curl -sS -H "Authorization: Bearer $1" -H 'Content-Type: application/json' "${@:2}"; }
[ "$(get "$BASE/api/health/details")" = 401 ] || fail "details without login"
DETAILS="$(auth "$OWNER_TOKEN" "$BASE/api/health/details")"
[ "$(jq -r '.status' <<<"$DETAILS")" = ok ] || fail "details status: $DETAILS"
[ "$(jq -r '.worker.running and .worker.listener_connected and .database.ok' <<<"$DETAILS")" = true ] || fail "details worker: $DETAILS"
pass "/api/health/details: 401 without login; Owner sees database ok, worker running, listener connected"

# A second user (Manager) makes a change; the Owner gets live data and a notification.
MGR_USER="smoke.manager"; MGR_TEMP="Temp-pass-$(secret 4)"; MGR_PASS="Manager-pass-$(secret 4)"
code="$(auth "$OWNER_TOKEN" -o "$B" -w '%{http_code}' -d "{\"username\":\"$MGR_USER\",\"display_name\":\"Smoke Manager\",\"role\":\"MANAGER\",\"temporary_password\":\"$MGR_TEMP\"}" "$BASE/api/users")"
[ "$code" = 201 ] || fail "create manager: $code $(cat "$B")"
MGR_TOKEN="$(login "$MGR_USER" "$MGR_TEMP" | jq -r '.access_token')"
MGR_TOKEN="$(auth "$MGR_TOKEN" -d "{\"current_password\":\"$MGR_TEMP\",\"new_password\":\"$MGR_PASS\"}" "$BASE/api/auth/change-password" | jq -r '.access_token')"
[ -n "$MGR_TOKEN" ] && [ "$MGR_TOKEN" != null ] || fail "manager password change"
[ "$(get -H "Authorization: Bearer $MGR_TOKEN" "$BASE/api/health/details")" = 403 ] || fail "details for a Manager must be 403"
pass "/api/health/details: 403 for a Manager"

STREAM="$ROOT/stream.txt"
curl -sS -N -H "Authorization: Bearer $OWNER_TOKEN" -H 'X-Live-Topics: TRANSFER,REQUISITION,COUNT,STOCK_POSITION' \
  "$BASE/api/notifications/stream" >"$STREAM" 2>/dev/null &
STREAM_PID=$!
for _ in $(seq 1 20); do grep -q '^event: hello' "$STREAM" 2>/dev/null && break; sleep 0.25; done
grep -q '^event: hello' "$STREAM" || fail "stream: no hello"
KITCHEN_ID="$(auth "$MGR_TOKEN" "$BASE/api/inventory/locations" | jq -r '(if type == "array" then . else .rows end) | map(select(.location_type == "KITCHEN")) | .[0].id')"
ITEM_ID="$(auth "$MGR_TOKEN" "$BASE/api/inventory/items?limit=5" | jq -r '(if type == "array" then . else .rows end) | map(select(.needs_kitchen_approval == false)) | .[0].id')"
[ -n "$KITCHEN_ID" ] && [ "$KITCHEN_ID" != null ] && [ -n "$ITEM_ID" ] && [ "$ITEM_ID" != null ] || fail "demo kitchen / item not found"
code="$(auth "$MGR_TOKEN" -o "$B" -w '%{http_code}' -d "{\"kitchen_location_id\":\"$KITCHEN_ID\",\"lines\":[{\"item_id\":\"$ITEM_ID\",\"quantity\":\"2\"}]}" "$BASE/api/inventory/requisitions")"
[ "$code" = 201 ] || fail "demand by manager: $code $(cat "$B")"
REQ_ID="$(jq -r '.id' "$B")"
for _ in $(seq 1 40); do grep -q '^event: notification' "$STREAM" && grep -q '^event: data$' "$STREAM" && break; sleep 0.25; done
grep -q '^event: data$' "$STREAM" || fail "stream: no live data event"
grep -q "$REQ_ID" "$STREAM" || fail "stream: the demand id is not in the live data"
grep -q '^event: notification' "$STREAM" || fail "stream: no notification event"
pass "live stream through the one port: hello, live data for the new demand, notification event"

NOTES="$(auth "$OWNER_TOKEN" "$BASE/api/notifications")"
[ "$(jq --arg id "$REQ_ID" '[.items[] | select(.entity_id == $id)] | length' <<<"$NOTES")" -ge 1 ] || fail "notification list: $NOTES"
pass "GET /api/notifications lists the Owner's notification for the demand"
kill "$STREAM_PID" 2>/dev/null || true; wait "$STREAM_PID" 2>/dev/null || true; STREAM_PID=""

# Optional: a command run against the live server (e.g. test/browser-csp-check.py), with
# SMOKE_BASE, SMOKE_OWNER_USER and SMOKE_OWNER_PASS in its environment.
if [ -n "${SMOKE_HOOK:-}" ]; then
  SMOKE_BASE="$BASE" SMOKE_OWNER_USER="$OWNER_USER" SMOKE_OWNER_PASS="$OWNER_PASS" bash -c "$SMOKE_HOOK" || fail "SMOKE_HOOK failed"
  pass "SMOKE_HOOK: $SMOKE_HOOK"
fi

# update.ps1 / install.ps1 -ExpectedCommit: 'git bundle list-heads' prints '<40 hex> refs/heads/<branch>'.
HEAD_COMMIT="$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" bundle create "$ROOT/test.bundle" HEAD "$(git -C "$REPO" rev-parse --abbrev-ref HEAD)" >/dev/null 2>&1
git bundle list-heads "$ROOT/test.bundle" | grep -Eq "^$HEAD_COMMIT refs/heads/[A-Za-z0-9/_.-]+$" || fail "git bundle list-heads format"
pass "bundle head readable as '<commit> refs/heads/<branch>' (the -ExpectedCommit check)"

# update.ps1 step 2: the new version is prepared in a separate copy (staging) while the ERP runs:
# clone of the installed program at an older commit, fetch from the bundle, fast-forward only.
OLD_COMMIT="$(git -C "$REPO" rev-parse HEAD~1)"
BRANCH_NAME="$(git -C "$REPO" rev-parse --abbrev-ref HEAD)"
git clone --quiet --no-hardlinks "$REPO" "$ROOT/app-old" && git -C "$ROOT/app-old" checkout --quiet -B "$BRANCH_NAME" "$OLD_COMMIT"
git clone --quiet --no-hardlinks --branch "$BRANCH_NAME" "$ROOT/app-old" "$ROOT/staging"
git -C "$ROOT/staging" fetch --quiet --no-tags "$ROOT/test.bundle" "refs/heads/$BRANCH_NAME"
[ "$(git -C "$ROOT/staging" rev-parse FETCH_HEAD)" = "$HEAD_COMMIT" ] || fail "staging fetch"
git -C "$ROOT/staging" merge-base --is-ancestor "$OLD_COMMIT" "$HEAD_COMMIT" || fail "fast-forward check"
git -C "$ROOT/staging" merge --quiet --ff-only "$HEAD_COMMIT"
[ "$(git -C "$ROOT/staging" rev-parse HEAD)" = "$HEAD_COMMIT" ] && [ "$(git -C "$ROOT/app-old" rev-parse HEAD)" = "$OLD_COMMIT" ] || fail "staging at the new commit, installed copy untouched"
mv "$ROOT/app-old" "$ROOT/app.previous" && mv "$ROOT/staging" "$ROOT/app-new" && [ "$(git -C "$ROOT/app-new" rev-parse HEAD)" = "$HEAD_COMMIT" ] || fail "folder swap"
pass "update flow in git: staging copy fast-forwarded from the bundle, installed copy untouched, swap by rename"

# --- stop.ps1: graceful stop by the stop file -------------------------------------------------------------
date -Is > "$CONTROL/stop.flag"
EXIT_CODE=""
for _ in $(seq 1 30); do
  if ! kill -0 "$API_PID" 2>/dev/null; then wait "$API_PID" && EXIT_CODE=0 || EXIT_CODE=$?; break; fi
  sleep 0.5
done
[ "$EXIT_CODE" = 0 ] || fail "API did not stop cleanly by STOP_FILE (exit '$EXIT_CODE')"
API_PID=""
pass "graceful stop by STOP_FILE: exit code 0 (worker and push delivery loop stopped)"

# --- backup-nightly.ps1 / restore-test.ps1: the same backup scripts in local mode, as the OWNER login (pgpass) ---
BACKUPS="$ROOT/backups"
(env -u PGPASSWORD PGUSER="$OWNER_ROLE" "$BACKEND/scripts/backup/backup.sh" --folder "$BACKUPS" --database "$DB" --mode local >"$LOGS/backup.log" 2>&1) \
  || fail "backup as the owner login (see $LOGS/backup.log)"
DUMP="$(ls "$BACKUPS"/itp-erp-"$DB"-*.dump | head -1)"
[ -s "$DUMP" ] && [ -f "$DUMP.sha256" ] || fail "backup files"
(env -u PGPASSWORD PGUSER="$OWNER_ROLE" "$BACKEND/scripts/backup/restore-test.sh" --file "$DUMP" --mode local >"$LOGS/restore-test.log" 2>&1) \
  || fail "restore test as the owner login (see $LOGS/restore-test.log)"
grep -q 'RESTORE TEST PASS' "$LOGS/restore-test.log" || fail "restore test did not pass"
pass "backup and restore test with the owner login only (no superuser): $(basename "$DUMP")"

# LOCAL-SERVER.md section 10 (full restore) with the owner login only: restore into a NEW database,
# check it, swap by renaming; the old database is kept.
owner_pg() { env -u PGPASSWORD psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$OWNER_ROLE" -d postgres "$@"; }
owner_pg -c "CREATE DATABASE ${DB}_restored OWNER $OWNER_ROLE ENCODING 'UTF8' TEMPLATE template0"
env -u PGPASSWORD pg_restore -U "$OWNER_ROLE" -d "${DB}_restored" --no-owner --single-transaction --exit-on-error "$DUMP" >"$LOGS/full-restore.log" 2>&1 \
  || fail "restore into the new database (see $LOGS/full-restore.log)"
env -u PGPASSWORD psql -X -q -v ON_ERROR_STOP=1 -U "$OWNER_ROLE" -d "${DB}_restored" -v runtime_role="$RUNTIME_ROLE" -v schema_name=public -f "$BACKEND/scripts/runtime-grants.sql" >/dev/null
ITEMS_OLD="$(owner_psql -c 'SELECT count(*) FROM item_master')"
ITEMS_NEW="$(env -u PGPASSWORD psql -X -q -A -t -U "$OWNER_ROLE" -d "${DB}_restored" -c 'SELECT count(*) FROM item_master')"
[ "$ITEMS_NEW" = "$ITEMS_OLD" ] && [ "$ITEMS_NEW" -gt 0 ] || fail "restored item count $ITEMS_NEW, expected $ITEMS_OLD"
owner_pg -c "ALTER DATABASE $DB RENAME TO ${DB}_before"
owner_pg -c "ALTER DATABASE ${DB}_restored RENAME TO $DB"
owner_pg -c "GRANT CONNECT ON DATABASE $DB TO $RUNTIME_ROLE"
[ "$(env -u PGPASSWORD PGPASSWORD="$RUNTIME_PW" psql -X -q -A -t -U "$RUNTIME_ROLE" -d "$DB" -c 'SELECT count(*) FROM item_master')" = "$ITEMS_OLD" ] || fail "runtime login on the restored database"
[ "$(super_sql -c "SELECT count(*) FROM pg_database WHERE datname = '${DB}_before'")" = 1 ] || fail "old database not kept"
pass "full restore by the owner login: new database, checked, swapped by rename, old one kept, runtime login works"

# A start while the stop file still exists is refused (run-api.ps1 / start.ps1 remove it first).
set +e
(cd "$BACKEND" && env -i PATH="$PATH" node --env-file="$CONFIG/erp.env" "$BACKEND/dist/server.js" >/dev/null 2>"$LOGS/second.err.log")
SECOND=$?
set -e
[ "$SECOND" = 1 ] && grep -q 'STOP_FILE exists' "$LOGS/second.err.log" || fail "start with stop file present: exit $SECOND"
pass "start refused while the stop file exists"

grep -qi "$JWT\|$RUNTIME_PW\|$OWNER_PW" "$LOGS"/api*.log && fail "a secret appears in the API log" || true
pass "no secret in the API logs"
