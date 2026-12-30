#!/usr/bin/env bash
# Runs deploy/vps for real on a throw-away "VPS": a Docker container with Ubuntu 24.04 and systemd.
# Installs, deploys, breaks things on purpose and checks that the ERP comes back. Needs Docker and the
# internet; about 15 minutes. Nothing outside the container is changed.
#
#   deploy/vps/test/fake-vps.sh [--keep]
# FAKE_VPS_SETUP=<script>: optional, run in the container first (for example a company proxy).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; REPO="$(cd "$HERE/../../.." && pwd)"
NAME=itp-fake-vps; DOMAIN=erp.example.com; DB=erp_demo; WORK="$(mktemp -d)"; PASSED=0; PW='fake-vps-owner-password-1'
cleanup() { local c=$?; [[ "${1:-}" == --keep || "${KEEP:-}" == 1 ]] || docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; (( c == 0 )) && echo "FAKE VPS PASS ($PASSED checks)" || echo "FAKE VPS FAIL"; }
[[ "${1:-}" == --keep ]] && KEEP=1; trap cleanup EXIT
pass() { PASSED=$((PASSED + 1)); printf '  PASS  %s\n' "$*"; }
fail() { printf '  FAIL  %s\n' "$*" >&2; exit 1; }
on() { docker exec -i "$NAME" bash -lc "$1"; }
db() { on "sudo -u postgres psql -XqAt -d ${2:-$DB} -c \"$1\""; }
version() { on 'basename $(readlink -f /opt/itp-erp/current)'; }
health() { on "curl -ks -m 5 --resolve $DOMAIN:443:127.0.0.1 https://$DOMAIN/api/health"; }
is() { [[ "$2" == "$3" ]] && pass "$1" || fail "$1: expected '$3', got '$2'"; }
refused() { local out; if out="$(on "$2" 2>&1)"; then fail "$1: was not refused"; fi; grep -q -- "$3" <<<"$out" && pass "$1" || { echo "$out" | tail -15; fail "$1: another message"; }; }

# --- versions: the current commit as main, then a good one, three broken ones and one that is not on main
git clone -q --no-hardlinks "$REPO" "$WORK/src" && cd "$WORK/src"
git checkout -q -B main; git config user.name test; git config user.email test@example.com
git for-each-ref --format='%(refname)' refs/remotes refs/tags | xargs -r -n1 git update-ref -d
M=backend/migrations
save() { git add -A; git commit -q -m "$1"; git rev-parse HEAD; }
migration() { printf -- '-- Up Migration\n%s\n-- Down Migration\n' "$2" > "$M/$1.sql"; }
V1="$(git rev-parse HEAD)"
migration 209901010001_fake_good 'CREATE TABLE fake_good (id int PRIMARY KEY); INSERT INTO fake_good VALUES (1);'; V2="$(save good)"; git tag release-20990101-1
git checkout -q -b crash; migration 209901020001_fake_crash 'CREATE TABLE fake_crash (id int PRIMARY KEY); DROP TABLE fake_good;'
sed -i '1i if (process.env.PORT) { console.error("broken on purpose"); process.exit(1); }' backend/src/server.ts; V_CRASH="$(save crash)"
git checkout -q -b badsql "$V2"; migration 209901030001_fake_bad 'CREATE TABLE fake_bad (id int); SELECT 1/0;'; V_SQL="$(save badsql)"
git checkout -q -b badbuild "$V2"; echo 'const x: number = "no";' >> backend/src/errors.ts; V_BUILD="$(save badbuild)"
git checkout -q main; echo >> README.md; V3="$(save small)"; git tag release-20990101-2
migration 209901040001_fake_copy 'CREATE TABLE copy_new (id int PRIMARY KEY);'; V4="$(save copy)"
cd /; git clone -q --bare "$WORK/src" "$WORK/src.git"

echo "== the fake VPS"
docker build -q -t "$NAME" ${FAKE_VPS_BUILD_ARGS:-} - >/dev/null <<'D'
FROM ubuntu:24.04
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd systemd-sysv dbus openssh-server sudo curl ca-certificates iproute2 iptables >/dev/null
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
D
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --hostname fakevps --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /tmp "$NAME" >/dev/null
for _ in $(seq 30); do on 'systemctl is-system-running' 2>/dev/null | grep -qE 'running|degraded' && break; sleep 1; done
[[ -z "${FAKE_VPS_SETUP:-}" ]] || docker exec -i "$NAME" bash < "$FAKE_VPS_SETUP"
docker cp -q "$WORK/src.git" "$NAME:/srv/src.git"; docker cp -q "$REPO/deploy/vps" "$NAME:/root/vps"; on 'chown -R root:root /srv/src.git /root/vps'
INSTALL="bash /root/vps/install.sh --domain $DOMAIN --database $DB --repo file:///srv/src.git --tls internal"

echo "== install"
on 'python3 -c 1 2>/dev/null; (exec 3<>/dev/tcp/127.0.0.1/80) 2>/dev/null' && fail 'port 80 in use at the start' || true
# Every command line of the machine, about a hundred times a second, until the end: no password may ever be on one.
on 'cat > /usr/local/bin/watch-args; chmod +x /usr/local/bin/watch-args' <<'W'
#!/usr/bin/perl
use strict; my %seen; $| = 1; open(my $out, '>>', '/var/tmp/args') or die; select($out); $| = 1;
while (1) {
  for my $f (glob '/proc/[0-9]*/cmdline') { open(my $h, '<', $f) or next; local $/; my $c = <$h> // ''; $c =~ tr/\0\n/  /; print "$c\n" unless $seen{$c}++; }
  select(undef, undef, undef, .01);
}
W
watch() { on 'systemctl is-active -q watch-args || systemd-run -q --unit=watch-args /usr/local/bin/watch-args'; }; watch
# The passwords as a pattern file, so that the search itself puts none on a command line.
on 'cat > /usr/local/bin/secrets-in; chmod +x /usr/local/bin/secrets-in' <<'S'
#!/bin/bash
. /etc/itp-erp/secrets
grep -cFf <(printf '%s\n' "$OWNER_PW" "$RUNTIME_PW" "$JWT" ${COPY_PW:-} shop-password-1) || true
S
on "$INSTALL --commit $V1" || fail install
is 'the ERP answers over HTTPS' "$(health)" '{"status":"ok"}'
is 'version 1 runs' "$(version)" "${V1:0:12}"
is 'the app does not run as root' "$(on 'ps -o user= -p $(systemctl show -p MainPID --value itp-erp)')" itp
is 'settings readable by root only' "$(on 'stat -c %a%U /etc/itp-erp /etc/itp-erp/erp.env /etc/itp-erp/pgpass | paste -sd,')" '700root,600root,600root'
is 'database and app listen on this server only' "$(on "ss -Hltn | awk '{print \$4}' | grep -E ':(5432|8080)\$' | grep -vE '^(127.0.0.1|\\[::1\\]):' | wc -l")" 0
is 'firewall: only 22, 80, 443' "$(on "ufw status | awk '/ALLOW/ && !/v6/{print \$1}' | sort | paste -sd,")" '22/tcp,443/tcp,80/tcp'
is 'temporary tables refused to the app login' "$(db "SELECT has_database_privilege('itp_runtime', '$DB', 'TEMPORARY')")" f
is 'the running program is ours, not the build user'"'"'s' "$(on 'find /opt/itp-erp/releases -not -user root | wc -l; ls /opt/itp-erp/releases | grep -cE "build|partial" || true' | paste -sd:)" 0:0
is 'no secret in the logs' "$(on 'journalctl --no-pager | secrets-in')" 0
is 'http goes to https' "$(on "curl -s -o /dev/null -w '%{http_code}' -H 'Host: $DOMAIN' http://127.0.0.1/")" 308
refused 'backup-test before the first backup says so' 'itp-erp backup-test' 'there is no backup yet'
on 'systemctl stop itp-erp'
on "$INSTALL --commit $V1" >/dev/null && is 'install again: starts a stopped ERP: still fine' "$(health)" '{"status":"ok"}'

echo "== first Owner, dummy data, sign-in"
python3 - "$NAME" "$PW" <<'P' || fail 'create-owner / demo'
import pty, os, sys, time, select
name, pw = sys.argv[1:]
def run(cmd, answers):
    pid, fd = pty.fork()
    if pid == 0: os.execvp('docker', ['docker', 'exec', '-it', name, 'bash', '-lc', cmd])
    out = b''; sent = 0; seen = 0; end = time.time() + 300
    while time.time() < end:
        if select.select([fd], [], [], 1)[0]:
            try: chunk = os.read(fd, 4096)
            except OSError: break
            if not chunk: break
            out += chunk
        if sent < len(answers) and answers[sent][0].encode() in out[seen:].lower():
            seen = len(out); time.sleep(.4); os.write(fd, answers[sent][1].encode() + b'\r'); sent += 1
    code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    if code or pw.encode() in out: print(out.decode(errors='replace')[-1500:]); sys.exit(1)
run('itp-erp create-owner', [('username', 'malik'), ('name', 'Malik'), ('branch', ''), ('password', pw), (':', pw)])
run('itp-erp demo malik', [('staff', pw), ('again', pw)])
P
is 'one Owner' "$(db "SELECT count(*) FROM app_user WHERE role = 'OWNER' AND active")" 1
is 'guessed prices on every dummy item' "$(db 'SELECT count(*) FROM item_master WHERE default_price IS NULL')" 0
(( $(db 'SELECT count(*) FROM menu_item') >= 30 )) && pass 'dummy menu' || fail 'dummy menu'
login="$(on "curl -ksi --resolve $DOMAIN:443:127.0.0.1 https://$DOMAIN/api/auth/login -H 'content-type: application/json' -H 'x-forwarded-for: 6.6.6.6' -d '{\"username\":\"malik\",\"password\":\"$PW\"}'")"
grep -q '^HTTP/2 200' <<<"$login" && grep -i '^set-cookie: itp_refresh' <<<"$login" | grep -qi secure && pass 'sign-in, cookie for HTTPS only' || fail 'sign-in'
is 'a client cannot invent its address' "$(db "SELECT count(*) FROM identity_audit WHERE ip = '6.6.6.6'")" 0

echo "== backup"
on 'itp-erp backup && itp-erp backup-test' | grep -q PASS && pass 'backup, opened and compared' || fail backup

echo "== a good version, and back"
refused 'a commit that is not on main' "itp-erp deploy $V_CRASH" 'not on main'
on "itp-erp deploy release-20990101-1" || fail 'deploy release 1'
is 'release 1 runs' "$(version):$(db 'SELECT count(*) FROM fake_good')" "${V2:0:12}:1"
on 'mv /var/backups/itp-erp/deploy /var/backups/itp-erp/away'
refused 'no way back without its backup, and nothing stops' 'itp-erp rollback --restore-data' 'the ERP keeps running'
is '  still running' "$(health):$(on 'ls /etc/itp-erp/deploy-unfinished 2>/dev/null | wc -l')" '{"status":"ok"}:0'
on 'mv /var/backups/itp-erp/away /var/backups/itp-erp/deploy'
buttons() { on "curl -s -o /dev/null -w '%{http_code}' $1 http://127.0.0.1:8080/api/auth/quick-login/users"; }
on 'itp-erp test-login on' >/dev/null || fail 'test-login on'
is 'test login buttons: not for a visitor' "$(buttons '')" 404
is '  but for the Owner, through the web server, until he logs out' "$(on "cat > /tmp/o.sh; bash /tmp/o.sh; rm -f /tmp/o.sh /tmp/jar" <<<"c() { curl -ks -b /tmp/jar -c /tmp/jar -o /dev/null -w '%{http_code} ' --resolve $DOMAIN:443:127.0.0.1 \"\$@\"; }
u=https://$DOMAIN/api/auth; c \$u/login -H 'content-type: application/json' -d '{\"username\":\"malik\",\"password\":\"$PW\"}'; c \$u/quick-login/users; c -X POST \$u/logout; c \$u/quick-login/users")" '200 200 204 404 '
is '  status says they are on' "$(on 'itp-erp status | grep -c "login buttons are on" || true')" 1
on 'itp-erp test-login off' >/dev/null
is '  off again' "$(on 'grep -c TEST_OWNER_LOGIN /etc/itp-erp/erp.env || true')" 0
on 'itp-erp test-login on' >/dev/null   # stays on until the server becomes a copy
refused 'an older version over a newer database' "itp-erp deploy $V1" 'database is newer'
db "INSERT INTO fake_good VALUES (2)"

echo "== broken versions: the ERP must come back with all its data"
refused 'does not build' "itp-erp deploy $V_BUILD --unmerged" 'nothing was changed'
is '  still running' "$(version):$(health)" "${V2:0:12}:{\"status\":\"ok\"}"
refused 'migration fails' "itp-erp deploy $V_SQL --unmerged" 'failed on the copy'
is '  still running' "$(version):$(health):$(db "SELECT to_regclass('fake_bad') IS NULL")" "${V2:0:12}:{\"status\":\"ok\"}:t"
refused 'changes the database, then does not start' "itp-erp deploy $V_CRASH --unmerged" 'previous version runs again'
is '  previous version, all data' "$(version):$(health):$(db 'SELECT count(*) FROM fake_good')" "${V2:0:12}:{\"status\":\"ok\"}:2"

echo "== power cut in the middle of a deploy"
on "systemctl kill -s KILL itp-erp; systemctl stop itp-erp; f=\$(ls -1t /var/backups/itp-erp/deploy/*.dump | head -1); printf 'OLD=%q\nDUMP=%q\n' \$(readlink -f /opt/itp-erp/current) \$f > /etc/itp-erp/deploy-unfinished"
db "DROP TABLE fake_good"
docker restart -t 20 "$NAME" >/dev/null; sleep 15
is 'after the restart the ERP waits' "$(on 'systemctl is-active itp-erp || true')" inactive
watch
refused 'no new deploy before recover' "itp-erp deploy release-20990101-2" 'itp-erp recover'
on 'itp-erp recover' >/dev/null || fail recover
is 'recovered with its data' "$(health):$(db 'SELECT count(*) FROM fake_good')" '{"status":"ok"}:2'
docker restart -t 20 "$NAME" >/dev/null; for _ in $(seq 40); do [[ "$(health)" == *ok* ]] && break; sleep 1; done
watch
is 'a normal restart: everything starts by itself' "$(health)" '{"status":"ok"}'

echo "== releases by themselves, one step back"
on 'itp-erp auto-run' || fail auto-run
is 'the newest release was installed' "$(version)" "${V3:0:12}"
on 'itp-erp rollback' || fail rollback
is 'one step back' "$(version):$(health)" "${V2:0:12}:{\"status\":\"ok\"}"
# As on the owner's test server: it ran the heartbeat change under its first number, and a newer number is still missing.
db "UPDATE pgmigrations SET name = '202612310710_platform_sync_heartbeat' WHERE name = '202612310730_platform_sync_heartbeat'; DELETE FROM pgmigrations WHERE name = '202612310735_identity_store_keeper_item_create'; DELETE FROM role_permission WHERE role = 'STORE_KEEPER' AND permission_code = 'item.create'"
on "itp-erp deploy release-20990101-2 >/dev/null" || fail 'deploy with a renumbered change'
is 'a change that got another number runs once, a lower number still runs' "$(db "SELECT string_agg(name, ' ' ORDER BY name) FROM pgmigrations WHERE name ~ '2026123107[1-9]'"):$(db "SELECT count(*) FROM role_permission WHERE role = 'STORE_KEEPER' AND permission_code = 'item.create'")" '202612310730_platform_sync_heartbeat 202612310735_identity_store_keeper_item_create:1'
refused 'SSH without a password: not without a key' 'echo YES | itp-erp secure-ssh on' 'lock yourself out'
on 'mkdir -p -m 700 /root/.ssh; ssh-keygen -q -t ed25519 -N "" -f /root/k; cat /root/k.pub >> /root/.ssh/authorized_keys; echo YES | itp-erp secure-ssh on' >/dev/null || fail 'secure-ssh on'
is 'SSH with a key only' "$(on 'sshd -T | grep -cE "^(password|kbdinteractive)authentication no"')" 2

echo "== the live copy: a second database server plays the restaurant"
on "set -e; pg_createcluster 17 shop --port 5433 -e UTF8 --locale C.UTF-8 >/dev/null
  printf \"wal_level = logical\npassword_encryption = 'scram-sha-256'\n\" >> /etc/postgresql/17/shop/postgresql.conf; systemctl start postgresql@17-shop; sleep 2
  sudo -u postgres psql -Xq -p 5433 -v ON_ERROR_STOP=1 -f -
  sudo -u postgres pg_dump -Fc $DB | sudo -u postgres pg_restore -p 5433 -d erp_local --no-acl
  sudo -u postgres psql -Xq -p 5433 -d erp_local -v publication=itp_copy -v schema_name=public -f - < /opt/itp-erp/current/backend/scripts/sync/source.sql" <<<"SET log_min_error_statement = panic; CREATE ROLE itp_owner; CREATE ROLE itp_sync LOGIN REPLICATION PASSWORD 'shop-password-1'; GRANT pg_read_all_data TO itp_sync;
CREATE DATABASE erp_local;" || fail 'the restaurant stand-in'
shop() { on "sudo -u postgres psql -XqAt -p 5433 -d erp_local -c \"$1\""; }
beat() { shop 'INSERT INTO sync_heartbeat VALUES (1, clock_timestamp()) ON CONFLICT (id) DO UPDATE SET written_at = EXCLUDED.written_at'; }
copy_db() { on '. /etc/itp-erp/config; echo $DATABASE'; }
start_copy() { printf 'localhost\n5433\n\n\n%s\n' "$1" | on 'itp-erp copy start'; }
start_copy wrong-password >/dev/null 2>&1 && fail 'a wrong password was accepted' || is 'wrong password: everything runs as before' "$(health):$(copy_db)" "{\"status\":\"ok\"}:$DB"
start_copy shop-password-1 || fail 'copy start'
C="$(copy_db)"; beat; sleep 1
refused 'no way back to the data from before the copy' 'itp-erp rollback --restore-data' 'no earlier version'
is 'a copy has no test login buttons' "$(on 'grep -c TEST_OWNER_LOGIN /etc/itp-erp/erp.env || true')" 0
refused '  and takes none' 'itp-erp test-login on' 'its users are the real ones'
is 'only the read-only login may open the copy' "$(db "SELECT has_database_privilege('itp_runtime', '$C', 'CONNECT')" "$C")" f
# Another VPS copying the same restaurant, switched off for the moment: its changes must stay kept.
shop "SELECT pg_create_logical_replication_slot('erp_copy_20990101000000', 'pgoutput')" >/dev/null
db 'CREATE DATABASE erp_copy_20000101000000' postgres   # left behind by an interrupted rebuild
is 'the copy runs' "$(health):$(shop 'SELECT count(*) FROM pos_customer' | grep -c .)" '{"status":"ok"}:1'
shop "UPDATE item_master SET item_name = 'Changed at the restaurant' WHERE id = (SELECT id FROM item_master ORDER BY id LIMIT 1)"; sleep 1
is 'a change arrives' "$(db "SELECT count(*) FROM item_master WHERE item_name = 'Changed at the restaurant'" "$C")" 1
is 'the app login of the copy cannot write' "$(on '. /etc/itp-erp/secrets; PGPASSWORD=$COPY_PW psql -XqAt -h localhost -U itp_copy -d '"$C"' -c "UPDATE item_master SET active = false" 2>&1 | grep -c "permission denied"')" 1
code="$(on "curl -ks -o /dev/null -w '%{http_code}' --resolve $DOMAIN:443:127.0.0.1 https://$DOMAIN/api/auth/login -H 'content-type: application/json' -d '{\"username\":\"malik\",\"password\":\"$PW\"}'")"; is 'the Owner signs in on the copy' "$code" 200
code="$(on "curl -ks -w '%{http_code}' --resolve $DOMAIN:443:127.0.0.1 https://$DOMAIN/api/users -X POST -H 'content-type: application/json' -d '{}'")"; [[ "$code" == *COPY_READ_ONLY*503 ]] && pass 'a change is refused' || fail "a change is refused: $code"
is 'status: live' "$(on 'itp-erp status' 2>/dev/null | grep -c '^OK    Copy       live')" 1
on 'itp-erp nightly' >/dev/null && pass 'nightly backup and comparison' || fail nightly
echo "== the restaurant goes away and comes back"
on 'systemctl stop postgresql@17-shop'
is 'the copy still answers' "$(health)" '{"status":"ok"}'
db "UPDATE itp_local.sync_state SET received_at = clock_timestamp() - interval '12 minutes'" "$C"
is 'status says since when' "$(on 'itp-erp status' 2>/dev/null | grep -c 'FAIL  Copy       the restaurant server was last here 12 minutes ago')" 1
on 'itp-erp copy rebuild' >/dev/null 2>&1 && fail 'rebuild without the restaurant' || is 'no new copy without the restaurant; the old one stays' "$(copy_db):$(health)" "$C:{\"status\":\"ok\"}"
on 'systemctl start postgresql@17-shop'; sleep 2
shop "INSERT INTO uom_master (id, name, unit_type) SELECT gen_random_uuid(), 'after' || g, 'COUNT' FROM generate_series(1, 500) g"; beat
for _ in $(seq 30); do [[ "$(db "SELECT count(*) FROM uom_master WHERE name LIKE 'after%'" "$C")" == 500 ]] && break; sleep 1; done
is 'everything missed arrives by itself' "$(db "SELECT count(*) FROM uom_master WHERE name LIKE 'after%'" "$C")" 500
db "SET session_replication_role = replica; DELETE FROM uom_master WHERE name = 'after7'" "$C"
refused 'a missing row is found' 'itp-erp copy check' 'uom_master'
on 'itp-erp copy rebuild' >/dev/null || fail 'copy rebuild'; beat; sleep 1
is 'a new copy repairs it; the old one is gone at both ends' "$(on 'itp-erp copy check' | grep -c 'CHECK OK'):$(shop 'SELECT count(*) FROM pg_replication_slots'):$(on "sudo -u postgres psql -XqAt -c \"SELECT count(*) FROM pg_database WHERE datname LIKE 'erp_copy_%'\"")" '1:2:1'
is "  another server's copy was left alone" "$(shop "SELECT count(*) FROM pg_replication_slots WHERE slot_name = 'erp_copy_20990101000000'")" 1
echo "== a release that changes the database, on the copy"
refused 'the restaurant goes first' "itp-erp deploy $V4" 'Update the restaurant first'
shop 'CREATE TABLE copy_new (id int PRIMARY KEY); INSERT INTO copy_new VALUES (7)' ; shop "INSERT INTO pgmigrations (name, run_on) VALUES ('209901040001_fake_copy', now())"
on "itp-erp deploy $V4" || fail 'deploy on the copy'
is 'program and copy changed together' "$(version):$(db 'SELECT id FROM copy_new' "$(copy_db)"):$(health)" "${V4:0:12}:7:{\"status\":\"ok\"}"

echo "== passwords"
on 'systemctl is-active -q watch-args && bash -c "sleep .1; :" seen-by-the-watch && systemctl stop watch-args && grep -q seen-by-the-watch /var/tmp/args' || fail 'the watch over the command lines did not run'
is 'no password on any command line' "$(on 'secrets-in < /var/tmp/args')" 0
is 'none in the logs, PostgreSQL included' "$(on '{ journalctl --no-pager; cat /var/log/postgresql/*; } | secrets-in')" 0

echo "== status"
beat; sleep 1
on 'cp /var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt /usr/local/share/ca-certificates/fake-vps.crt && update-ca-certificates' >/dev/null 2>&1
status="$(on 'itp-erp status' || true)"; echo "$status"
[[ "$status" == *'STATUS OK'* ]] && pass 'status says OK' || fail 'status'
on 'systemctl stop itp-erp'; status="$(on 'itp-erp status' || true)"
[[ "$status" == *'FAIL  ERP'* && "$status" != *'STATUS OK'* ]] && pass 'status says so when the ERP is off' || fail 'status with the ERP off'
on 'systemctl stop postgresql@17-main'; status="$(on 'itp-erp status' || true)"
[[ "$status" == *'FAIL  Database'* && "$status" == *'needs attention'* ]] && pass 'status says so when the database is off' || fail 'status with the database off'
