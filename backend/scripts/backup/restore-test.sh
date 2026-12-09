#!/usr/bin/env bash
# Restore test of an ERP backup (ADR-0017 D-03).
#
# Usage:
#   restore-test.sh --file DUMP [--database NAME] [--mode docker|local]
#
#   --file      The .dump file to check. Its .sha256 file must be next to it.
#   --database  Source database to compare with. Default: taken from the file name
#               itp-erp-<database>-<yyyyMMdd-HHmmss>.dump.
#   --mode      docker (default, Compose service "postgres") or local (psql /
#               pg_restore with PGHOST, PGPORT, PGUSER, PGPASSWORD or .pgpass).
#
# Steps: verify SHA-256 -> create the NEW database <database>_restore_check
# (refuses if it already exists) -> pg_restore --no-owner into it -> compare the
# row count of every table in schema public with the source database -> print
# PASS or FAIL -> drop <database>_restore_check (always, also on failure).
# The source database is only read (row counts). Nothing is restored over it.
# Run it soon after the backup: rows added to the source since the backup show
# up as differences.
# Exit code 0 = PASS; anything else = FAIL.
#
# TRUST BOUNDARY: restore only backups from the owner's own protected backup
# folder (or the owner's own off-site copy). pg_restore runs as the database
# superuser, so a changed dump can do anything in the database server. The
# .sha256 file only detects accidental damage; whoever can change the dump can
# also change its .sha256 file.
set -euo pipefail
export LC_ALL=C  # predictable character ranges in the name checks

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
COMPOSE_FILE="$BACKEND_DIR/compose.yaml"

FILE=""
DATABASE=""
MODE="docker"
CHECK_DB=""
CHECK_DB_CREATED=0

fail() {
  echo "RESTORE TEST FAIL: $*" >&2
  exit 1
}

usage() {
  sed -n '2,26p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --file) FILE="${2-}"; shift 2 || fail "--file needs a value" ;;
    --database) DATABASE="${2-}"; shift 2 || fail "--database needs a value" ;;
    --mode) MODE="${2-}"; shift 2 || fail "--mode needs a value" ;;
    -h|--help) usage; exit 0 ;;
    *) fail "unknown argument: $1 (use --help)" ;;
  esac
done

[[ -n "$FILE" ]] || fail "--file is required"
[[ -f "$FILE" ]] || fail "dump file not found: $FILE"
[[ "$MODE" == "docker" || "$MODE" == "local" ]] || fail "--mode must be 'docker' or 'local' (got '$MODE')"
NAME="$(basename -- "$FILE")"
if [[ -z "$DATABASE" ]]; then
  if [[ "$NAME" =~ ^itp-erp-([a-z_][a-z0-9_]*)-[0-9]{8}-[0-9]{6}\.dump$ ]]; then
    DATABASE="${BASH_REMATCH[1]}"
  else
    fail "cannot read the database name from '$NAME'; pass --database"
  fi
fi
[[ "$DATABASE" =~ ^[a-z_][a-z0-9_]{0,48}$ ]] \
  || fail "database name '$DATABASE' is not allowed (lower-case letters, digits, underscore; max 49 characters)"
CHECK_DB="${DATABASE}_restore_check"

# --- Database helpers (docker or local) -----------------------------------------
if [[ "$MODE" == "docker" ]]; then
  [[ -f "$COMPOSE_FILE" ]] || fail "compose file not found: $COMPOSE_FILE"
  command -v docker >/dev/null || fail "'docker' command not found"
  # compose.yaml requires POSTGRES_PASSWORD when the file is read, even for 'exec',
  # which does not use it; a non-secret placeholder is supplied if it is not set.
  export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-not-used-by-compose-exec}"
  pg_exec() { docker compose -f "$COMPOSE_FILE" exec -T postgres "$@"; }
  run_psql() { pg_exec psql -U postgres -X -v ON_ERROR_STOP=1 "$@" < /dev/null; }
  run_restore() { pg_exec pg_restore -U postgres --no-owner -d "$1" < "$2"; }
else
  command -v psql >/dev/null || fail "'psql' command not found"
  command -v pg_restore >/dev/null || fail "'pg_restore' command not found"
  run_psql() { psql -w -X -v ON_ERROR_STOP=1 "$@"; }
  run_restore() { pg_restore -w --no-owner -d "$1" "$2"; }
fi

# Exact row count of every ordinary / partitioned table in schema public.
COUNT_SQL="SELECT c.relname || '|' || (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I', c.relname), false, true, '')))[1]::text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
ORDER BY c.relname;"

counts() { run_psql -d "$1" -At -c "$COUNT_SQL"; }
db_exists() { [[ "$(run_psql -d postgres -At -c "SELECT 1 FROM pg_database WHERE datname = '$1'")" == "1" ]]; }

drop_check_db() {
  if (( CHECK_DB_CREATED == 1 )); then
    echo "Dropping check database $CHECK_DB"
    if run_psql -d postgres -q -c "DROP DATABASE IF EXISTS \"$CHECK_DB\" WITH (FORCE)"; then
      CHECK_DB_CREATED=0
    else
      echo "WARNING: could not drop $CHECK_DB; drop it by hand." >&2
    fi
  fi
}
trap drop_check_db EXIT

# --- 1. Checksum ---------------------------------------------------------------
[[ -f "$FILE.sha256" ]] || fail "checksum file not found: $FILE.sha256"
EXPECTED="$(head -n1 -- "$FILE.sha256" | cut -d' ' -f1 | tr 'A-F' 'a-f')"
ACTUAL="$(sha256sum -- "$FILE" | cut -d' ' -f1)"
[[ "$EXPECTED" =~ ^[0-9a-f]{64}$ ]] || fail "checksum file $FILE.sha256 is not valid"
[[ "$EXPECTED" == "$ACTUAL" ]] || fail "SHA-256 mismatch: the file is damaged or changed (expected $EXPECTED, got $ACTUAL)"
echo "SHA-256 OK: $ACTUAL"

# --- 2. Source database must exist; check database must NOT exist ------------
db_exists "$DATABASE" || fail "source database '$DATABASE' does not exist"
if db_exists "$CHECK_DB"; then
  fail "database '$CHECK_DB' already exists. It is not touched; check it and drop it by hand if it is a leftover."
fi

# --- 3. Create and restore ------------------------------------------------------
echo "Creating check database $CHECK_DB"
run_psql -d postgres -q -c "CREATE DATABASE \"$CHECK_DB\"" || fail "could not create database '$CHECK_DB'"
CHECK_DB_CREATED=1
echo "Restoring $NAME into $CHECK_DB (pg_restore --no-owner)"
restore_ok=1
run_restore "$CHECK_DB" "$FILE" || restore_ok=0

# --- 4. Compare row counts --------------------------------------------------------
SRC="$(counts "$DATABASE")" || fail "could not read row counts from '$DATABASE'"
DST="$(counts "$CHECK_DB")" || fail "could not read row counts from '$CHECK_DB'"

declare -A src_n dst_n
while IFS='|' read -r t n; do [[ -n "$t" ]] && src_n["$t"]="$n"; done <<< "$SRC"
while IFS='|' read -r t n; do [[ -n "$t" ]] && dst_n["$t"]="$n"; done <<< "$DST"

mapfile -t TABLES < <(printf '%s\n' "${!src_n[@]}" "${!dst_n[@]}" | sort -u)
diffs=0
printf '%-40s %12s %12s  %s\n' "TABLE" "SOURCE" "RESTORED" "RESULT"
for t in "${TABLES[@]}"; do
  s="${src_n[$t]-missing}"
  d="${dst_n[$t]-missing}"
  if [[ "$s" == "$d" ]]; then r="ok"; else r="DIFFERENT"; diffs=$((diffs + 1)); fi
  printf '%-40s %12s %12s  %s\n' "$t" "$s" "$d" "$r"
done
echo "Tables: ${#TABLES[@]}, different: $diffs"

if (( restore_ok == 0 )); then
  fail "pg_restore reported errors (see above)"
fi
if (( ${#TABLES[@]} == 0 )); then
  fail "no tables found in schema public"
fi
if (( diffs > 0 )); then
  fail "$diffs table(s) have different row counts (if the ERP was used after the backup, run a new backup and test again)"
fi
echo "RESTORE TEST PASS"
