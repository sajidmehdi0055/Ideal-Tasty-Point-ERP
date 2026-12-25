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
on "$INSTALL --commit $V1" || fail install
is 'the ERP answers over HTTPS' "$(health)" '{"status":"ok"}'
is 'version 1 runs' "$(version)" "${V1:0:12}"
is 'the app does not run as root' "$(on 'ps -o user= -p $(systemctl show -p MainPID --value itp-erp)')" itp
is 'settings readable by root only' "$(on 'stat -c %a%U /etc/itp-erp /etc/itp-erp/erp.env /etc/itp-erp/pgpass | paste -sd,')" '700root,600root,600root'
is 'database and app listen on this server only' "$(on "ss -Hltn | awk '{print \$4}' | grep -E ':(5432|8080)\$' | grep -vE '^(127.0.0.1|\\[::1\\]):' | wc -l")" 0
is 'firewall: only 22, 80, 443' "$(on "ufw status | awk '/ALLOW/ && !/v6/{print \$1}' | sort | paste -sd,")" '22/tcp,443/tcp,80/tcp'
is 'temporary tables refused to the app login' "$(db "SELECT has_database_privilege('itp_runtime', '$DB', 'TEMPORARY')")" f
is 'no secret in the logs' "$(on '. /etc/itp-erp/secrets; journalctl --no-pager | grep -cE "$OWNER_PW|$RUNTIME_PW|$JWT" || true')" 0
is 'http goes to https' "$(on "curl -s -o /dev/null -w '%{http_code}' -H 'Host: $DOMAIN' http://127.0.0.1/")" 308
on "$INSTALL --commit $V1" >/dev/null && is 'install again: still fine' "$(health)" '{"status":"ok"}'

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
refused 'no new deploy before recover' "itp-erp deploy release-20990101-2" 'itp-erp recover'
on 'itp-erp recover' >/dev/null || fail recover
is 'recovered with its data' "$(health):$(db 'SELECT count(*) FROM fake_good')" '{"status":"ok"}:2'
docker restart -t 20 "$NAME" >/dev/null; for _ in $(seq 40); do [[ "$(health)" == *ok* ]] && break; sleep 1; done
is 'a normal restart: everything starts by itself' "$(health)" '{"status":"ok"}'

echo "== releases by themselves, one step back"
on 'itp-erp auto-run' || fail auto-run
is 'the newest release was installed' "$(version)" "${V3:0:12}"
on 'itp-erp rollback' || fail rollback
is 'one step back' "$(version):$(health)" "${V2:0:12}:{\"status\":\"ok\"}"
on "itp-erp deploy release-20990101-2 >/dev/null"
refused 'SSH without a password: not without a key' 'echo YES | itp-erp secure-ssh on' 'lock yourself out'
on 'cp /var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt /usr/local/share/ca-certificates/fake-vps.crt && update-ca-certificates' >/dev/null 2>&1
status="$(on 'itp-erp status' || true)"; echo "$status"
[[ "$status" == *'STATUS OK'* ]] && pass 'status says OK' || fail 'status'
on 'systemctl stop itp-erp'; status="$(on 'itp-erp status' || true)"
[[ "$status" == *'FAIL  ERP'* && "$status" != *'STATUS OK'* ]] && pass 'status says so when the ERP is off' || fail 'status with the ERP off'
on 'systemctl stop postgresql@17-main'; status="$(on 'itp-erp status' || true)"
[[ "$status" == *'FAIL  Database'* && "$status" == *'needs attention'* ]] && pass 'status says so when the database is off' || fail 'status with the database off'
