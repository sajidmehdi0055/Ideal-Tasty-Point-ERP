#!/usr/bin/env bash
# Automated test of backup.sh and restore-test.sh (ADR-0017 D-03).
#
# Needs a disposable PostgreSQL server reachable through PGHOST / PGPORT / PGUSER /
# PGPASSWORD (a superuser, e.g. a local test server). It creates and drops ONLY the
# databases bk_test_src and bk_test_src_restore_check, and works in a new
# temporary folder. Never point it at a server with real data.
#
#   PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=... bash backend/scripts/backup/test/backup-scripts.test.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPTS="$(cd "$HERE/.." && pwd)"
REPO_BACKEND="$(cd "$SCRIPTS/../.." && pwd)"
BACKUP="$SCRIPTS/backup.sh"
RESTORE="$SCRIPTS/restore-test.sh"
DB="bk_test_src"
CHECK_DB="${DB}_restore_check"

: "${PGHOST:?set PGHOST}" "${PGUSER:?set PGUSER}"
export PGDATABASE=postgres

WORK="$(mktemp -d)"
OUT="$WORK/backups"
SHIMS="$WORK/shims"
mkdir -p "$OUT" "$SHIMS"

passed=0
failed=0
ok() { echo "  ok   - $1"; passed=$((passed + 1)); }
no() { echo "  FAIL - $1"; failed=$((failed + 1)); }
check() { if eval "$2"; then ok "$1"; else no "$1"; fi; }
sql() { psql -w -X -q -At -v ON_ERROR_STOP=1 "$@"; }
db_exists() { [[ "$(sql -d postgres -c "SELECT 1 FROM pg_database WHERE datname = '$1'")" == "1" ]]; }

cleanup() {
  sql -d postgres -c "DROP DATABASE IF EXISTS $CHECK_DB WITH (FORCE)" >/dev/null 2>&1
  sql -d postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" >/dev/null 2>&1
  rm -rf -- "$WORK"
}
trap cleanup EXIT

sql -d postgres -c "DROP DATABASE IF EXISTS $CHECK_DB WITH (FORCE)" >/dev/null
sql -d postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" >/dev/null
sql -d postgres -c "CREATE DATABASE $DB"
sql -d "$DB" -c "CREATE TABLE item (id int PRIMARY KEY, name text NOT NULL);
  CREATE TABLE movement (id bigserial PRIMARY KEY, item_id int REFERENCES item(id), qty numeric);
  INSERT INTO item SELECT g, 'Item ' || g FROM generate_series(1, 40) g;
  INSERT INTO movement (item_id, qty) SELECT 1 + g % 40, g FROM generate_series(1, 500) g;"

echo "1. Parameter checks"
for args in "--database $DB" "--folder $OUT --retention-days 0" "--folder $OUT --retention-days 366" \
            "--folder $OUT --retention-days abc" "--folder $OUT --mode remote" "--folder $OUT --database bad-name" "--folder $OUT --database Erp_Local"; do
  # shellcheck disable=SC2086
  if "$BACKUP" --mode local $args >/dev/null 2>&1; then no "refused: $args"; else ok "refused: $args"; fi
done

echo "2. Backup folder inside the Git working tree is refused (and not created)"
INSIDE="$REPO_BACKEND/bk-test-backups-must-not-exist/sub"
"$BACKUP" --mode local --database "$DB" --folder "$INSIDE" >"$WORK/inside.log" 2>&1
check "non-zero exit" "[[ \$? -ne 0 ]]"
check "message names the Git working tree" "grep -q 'inside the Git working tree' '$WORK/inside.log'"
check "folder was not created" "[[ ! -e '$REPO_BACKEND/bk-test-backups-must-not-exist' ]]"

echo "3. Uncreatable folder is refused"
touch "$WORK/a-file"
if "$BACKUP" --mode local --database "$DB" --folder "$WORK/a-file/sub" >"$WORK/uncreatable.log" 2>&1; then
  no "uncreatable folder refused"; else ok "uncreatable folder refused"; fi
check "message says cannot be created" "grep -q 'cannot be created' '$WORK/uncreatable.log'"

echo "4. Local-mode backup"
"$BACKUP" --mode local --database "$DB" --folder "$OUT" >"$WORK/backup1.log" 2>&1
check "exit 0" "[[ \$? -eq 0 ]]"
DUMP="$(ls "$OUT"/itp-erp-"$DB"-*.dump 2>/dev/null | head -n1)"
check "dump file name matches itp-erp-<db>-<yyyyMMdd-HHmmss>.dump" \
  "[[ \"\$(basename \"$DUMP\")\" =~ ^itp-erp-${DB}-[0-9]{8}-[0-9]{6}\\.dump\$ ]]"
check "dump is non-empty" "[[ -s '$DUMP' ]]"
check ".sha256 verifies with sha256sum -c" "(cd '$OUT' && sha256sum -c --quiet \"\$(basename '$DUMP').sha256\")"
check "no temporary file left" "[[ -z \"\$(ls -A '$OUT' | grep -v -E '^itp-erp-')\" ]]"
check "dump file is private (mode 600)" "[[ \"\$(stat -c %a '$DUMP')\" == 600 ]]"

echo "5. Restore test PASS (local mode)"
"$RESTORE" --mode local --file "$DUMP" >"$WORK/restore1.log" 2>&1
check "exit 0" "[[ \$? -eq 0 ]]"
check "prints PASS" "grep -q 'RESTORE TEST PASS' '$WORK/restore1.log'"
check "movement count 500 in both" "grep -E '^movement +500 +500 +ok' -q '$WORK/restore1.log'"
check "check database dropped" "! db_exists $CHECK_DB"

echo "6. Restore test FAIL when counts differ; check database still dropped"
sql -d "$DB" -c "INSERT INTO item VALUES (41, 'Added after backup')"
"$RESTORE" --mode local --file "$DUMP" >"$WORK/restore2.log" 2>&1
check "non-zero exit" "[[ \$? -ne 0 ]]"
check "prints FAIL and the different table" "grep -q 'RESTORE TEST FAIL' '$WORK/restore2.log' && grep -qE '^item +41 +40 +DIFFERENT' '$WORK/restore2.log'"
check "check database dropped" "! db_exists $CHECK_DB"
check "source database untouched (41 items)" "[[ \"\$(sql -d $DB -c 'SELECT count(*) FROM item')\" == 41 ]]"

echo "7. Restore test refuses an existing check database and leaves it alone"
sql -d postgres -c "CREATE DATABASE $CHECK_DB"
sql -d "$CHECK_DB" -c "CREATE TABLE marker (x int)"
"$RESTORE" --mode local --file "$DUMP" >"$WORK/restore3.log" 2>&1
check "non-zero exit" "[[ \$? -ne 0 ]]"
check "message says already exists" "grep -q 'already exists' '$WORK/restore3.log'"
check "existing database not dropped" "db_exists $CHECK_DB && [[ \"\$(sql -d $CHECK_DB -c \"SELECT to_regclass('marker') IS NOT NULL\")\" == t ]]"
sql -d postgres -c "DROP DATABASE $CHECK_DB"

echo "8. Restore test refuses a damaged file (checksum) before creating anything"
cp "$DUMP" "$WORK/$(basename "$DUMP")"
cp "$DUMP.sha256" "$WORK/$(basename "$DUMP").sha256"
printf 'x' >> "$WORK/$(basename "$DUMP")"
"$RESTORE" --mode local --file "$WORK/$(basename "$DUMP")" >"$WORK/restore4.log" 2>&1
check "non-zero exit" "[[ \$? -ne 0 ]]"
check "message says SHA-256 mismatch" "grep -q 'SHA-256 mismatch' '$WORK/restore4.log'"
check "no check database" "! db_exists $CHECK_DB"
rm -f "$WORK/$(basename "$DUMP").sha256"
"$RESTORE" --mode local --file "$WORK/$(basename "$DUMP")" >/dev/null 2>&1
check "missing .sha256 refused" "[[ \$? -ne 0 ]]"

echo "9. Failing pg_dump leaves no partial file and no new backup"
cat > "$SHIMS/pg_dump" <<'EOF'
#!/usr/bin/env bash
# Fake pg_dump: writes some bytes to the -f file, then fails.
while [[ $# -gt 0 ]]; do [[ "$1" == "-f" ]] && out="$2"; shift; done
printf 'PGDMP partial data' > "$out"
echo "pg_dump: error: simulated failure" >&2
exit 1
EOF
chmod +x "$SHIMS/pg_dump"
before="$(ls -A "$OUT" | sort)"
PATH="$SHIMS:$PATH" "$BACKUP" --mode local --database "$DB" --folder "$OUT" >"$WORK/fail.log" 2>&1
check "non-zero exit" "[[ \$? -ne 0 ]]"
check "clear message" "grep -q 'BACKUP FAILED: pg_dump did not succeed' '$WORK/fail.log'"
check "folder unchanged (partial removed)" "[[ \"\$(ls -A '$OUT' | sort)\" == \"\$before\" ]]"
cat > "$SHIMS/pg_dump" <<'EOF'
#!/usr/bin/env bash
# Fake pg_dump: succeeds but writes an empty file.
while [[ $# -gt 0 ]]; do [[ "$1" == "-f" ]] && out="$2"; shift; done
: > "$out"
EOF
PATH="$SHIMS:$PATH" "$BACKUP" --mode local --database "$DB" --folder "$OUT" >"$WORK/empty.log" 2>&1
check "empty dump refused" "[[ \$? -ne 0 ]] && grep -q 'empty file' '$WORK/empty.log'"
check "folder unchanged (empty file removed)" "[[ \"\$(ls -A '$OUT' | sort)\" == \"\$before\" ]]"
rm -f "$SHIMS/pg_dump"

echo "10. Retention removes only old files with the exact name pattern"
old() { touch -d '20 days ago' "$OUT/$1"; }
old "itp-erp-${DB}-20200101-000000.dump"; old "itp-erp-${DB}-20200101-000000.dump.sha256"
old "itp-erp-${DB}-20200102-000000.dump"                                   # without .sha256
old "itp-erp-${DB}-2020010-000000.dump"                                    # 7 digits
old "itp-erp-${DB}-20200101-000000.dump.bak"
old "itp-erp-${DB}x-20200101-000000.dump"                                  # other database
old "itp-erp-other_db-20200101-000000.dump"
old "ITP-ERP-${DB}-20200101-000000.dump"
old "notes.txt"
old "itp-erp-${DB}-20200103-000000.dump.sha256"                            # lone .sha256
mkdir -p "$OUT/itp-erp-${DB}-20200104-000000.dump"; touch -d '20 days ago' "$OUT/itp-erp-${DB}-20200104-000000.dump"
touch -d '13 days ago' "$OUT/itp-erp-${DB}-20200105-000000.dump"          # recent enough
"$BACKUP" --mode local --database "$DB" --folder "$OUT" --retention-days 14 >"$WORK/ret.log" 2>&1
check "exit 0" "[[ \$? -eq 0 ]]"
check "old matching dump removed" "[[ ! -e '$OUT/itp-erp-${DB}-20200101-000000.dump' ]]"
check "its .sha256 removed" "[[ ! -e '$OUT/itp-erp-${DB}-20200101-000000.dump.sha256' ]]"
check "old matching dump without .sha256 removed" "[[ ! -e '$OUT/itp-erp-${DB}-20200102-000000.dump' ]]"
check "removals are printed" "grep -q 'Retention: removed .*20200101-000000.dump\$' '$WORK/ret.log' && grep -q 'Retention: 2 old backup' '$WORK/ret.log'"
for keep in "itp-erp-${DB}-2020010-000000.dump" "itp-erp-${DB}-20200101-000000.dump.bak" \
            "itp-erp-${DB}x-20200101-000000.dump" "itp-erp-other_db-20200101-000000.dump" \
            "ITP-ERP-${DB}-20200101-000000.dump" "notes.txt" "itp-erp-${DB}-20200103-000000.dump.sha256" \
            "itp-erp-${DB}-20200104-000000.dump" "itp-erp-${DB}-20200105-000000.dump" "$(basename "$DUMP")"; do
  check "kept: $keep" "[[ -e '$OUT/$keep' ]]"
done

echo "11. Docker mode (simulated: fake 'docker' runs the command locally)"
cat > "$SHIMS/docker" <<EOF
#!/usr/bin/env bash
# Fake docker: expects 'compose -f <backend>/compose.yaml exec -T postgres CMD...'
# and runs CMD against the test server. Records that POSTGRES_PASSWORD was set.
[[ "\$1 \$2 \$3 \$4 \$5 \$6" == "compose -f $REPO_BACKEND/compose.yaml exec -T postgres" ]] || { echo "fake docker: unexpected args: \$*" >&2; exit 99; }
[[ -n "\${POSTGRES_PASSWORD:-}" ]] && echo seen >> "$WORK/docker-pw-seen"
shift 6
exec "\$@"
EOF
chmod +x "$SHIMS/docker"
sql -d postgres -c "DROP DATABASE $DB WITH (FORCE)"; sql -d postgres -c "CREATE DATABASE $DB"
sql -d "$DB" -c "CREATE TABLE t (id int); INSERT INTO t SELECT generate_series(1, 77);"
sleep 1
(unset POSTGRES_PASSWORD; PATH="$SHIMS:$PATH" "$BACKUP" --database "$DB" --folder "$OUT" >"$WORK/docker-backup.log" 2>&1)
check "docker-mode backup exit 0" "[[ \$? -eq 0 ]]"
DDUMP="$(ls -t "$OUT"/itp-erp-"$DB"-*.dump | head -n1)"
check "docker-mode dump is a custom-format archive" "[[ \"\$(head -c5 '$DDUMP')\" == PGDMP ]]"
(unset POSTGRES_PASSWORD; PATH="$SHIMS:$PATH" "$RESTORE" --file "$DDUMP" >"$WORK/docker-restore.log" 2>&1)
check "docker-mode restore test PASS" "[[ \$? -eq 0 ]] && grep -qE '^t +77 +77 +ok' '$WORK/docker-restore.log'"
check "placeholder POSTGRES_PASSWORD given to docker" "[[ -s '$WORK/docker-pw-seen' ]]"
check "check database dropped" "! db_exists $CHECK_DB"

echo "12. A dump is never left without its .sha256"
REAL_PG_DUMP="$(command -v pg_dump)"
REAL_MV="$(command -v mv)"
before="$(ls -A "$OUT" | sort)"
cat > "$SHIMS/pg_dump" <<EOF
#!/usr/bin/env bash
# Real pg_dump, then a folder where the temporary checksum file would go, so writing it fails.
"$REAL_PG_DUMP" "\$@" || exit \$?
while [[ \$# -gt 0 ]]; do [[ "\$1" == "-f" ]] && out="\$2"; shift; done
mkdir -- "\$out.sha256"
EOF
chmod +x "$SHIMS/pg_dump"
sleep 1
PATH="$SHIMS:$PATH" "$BACKUP" --mode local --database "$DB" --folder "$OUT" >"$WORK/sha-write.log" 2>&1
check "checksum cannot be written: non-zero exit" "[[ \$? -ne 0 ]]"
check "checksum cannot be written: clear message" "grep -q 'BACKUP FAILED: could not write checksum file' '$WORK/sha-write.log'"
rmdir -- "$OUT"/.itp-erp-"$DB"-*.dump.partial.sha256
check "checksum cannot be written: no dump published, temporary dump removed" "[[ \"\$(ls -A '$OUT' | sort)\" == \"\$before\" ]]"
rm -f "$SHIMS/pg_dump"
cat > "$SHIMS/mv" <<EOF
#!/usr/bin/env bash
# Fake mv: renaming a .sha256 file fails; everything else is the real mv.
[[ "\${@: -2:1}" == *.sha256 ]] && { echo "mv: simulated failure" >&2; exit 1; }
exec "$REAL_MV" "\$@"
EOF
chmod +x "$SHIMS/mv"
sleep 1
PATH="$SHIMS:$PATH" "$BACKUP" --mode local --database "$DB" --folder "$OUT" >"$WORK/sha-move.log" 2>&1
check "checksum cannot be published: non-zero exit" "[[ \$? -ne 0 ]]"
check "checksum cannot be published: says the dump was removed" "grep -q 'BACKUP FAILED: could not write .*sha256; the dump was removed' '$WORK/sha-move.log'"
check "checksum cannot be published: folder unchanged (no dump without .sha256, no temporary files)" "[[ \"\$(ls -A '$OUT' | sort)\" == \"\$before\" ]]"
rm -f "$SHIMS/mv"
echo
echo "passed: $passed, failed: $failed"
[[ $failed -eq 0 ]]
