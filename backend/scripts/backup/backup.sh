#!/usr/bin/env bash
# Backup of the ERP PostgreSQL database (ADR-0017 D-03).
#
# Usage:
#   backup.sh --folder DIR [--database NAME] [--retention-days N] [--mode docker|local] [--bill-files-folder DIR]
#
#   --folder          Backup folder (required). Must be OUTSIDE the Git working tree:
#                     backups contain password hashes and business data.
#   --database        Database name (default: erp_local).
#   --retention-days  Remove this script's own backup files older than N days
#                     (default 14, allowed 1-365). Only files named exactly
#                     itp-erp-<database>-<yyyyMMdd-HHmmss>.dump (and their .sha256)
#                     in the backup folder are ever removed.
#   --mode docker     (default) pg_dump inside the Compose service "postgres":
#                     docker compose -f <backend>/compose.yaml exec -T postgres pg_dump ...
#   --mode local      local pg_dump; connection from PGHOST, PGPORT, PGUSER and
#                     PGPASSWORD (or a .pgpass file). No password is ever passed on
#                     the command line.
#   --bill-files-folder    Mahir 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md 5.5; restored from PUR-1 7.7 point 5): after a
#                     successful dump, mirrors the bill file folder into
#                     <folder>/bill-files with rsync --ignore-existing (a file
#                     already in the mirror is never overwritten; nothing is deleted
#                     there; the _probe subfolder is skipped). Never pruned by retention.
#
# Output: itp-erp-<database>-<yyyyMMdd-HHmmss>.dump and .dump.sha256 (sha256sum format).
# Exit code 0 = backup written; anything else = no new backup (message on stderr).
set -euo pipefail
export LC_ALL=C  # predictable character ranges in the name checks
umask 077  # backups hold password hashes and business data: owner-only files

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
COMPOSE_FILE="$BACKEND_DIR/compose.yaml"

DATABASE="erp_local"
FOLDER=""
RETENTION_DAYS="14"
MODE="docker"
BILL_FILES_FOLDER=""

fail() {
  echo "BACKUP FAILED: $*" >&2
  exit 1
}

usage() {
  sed -n '2,26p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --folder) FOLDER="${2-}"; shift 2 || fail "--folder needs a value" ;;
    --database) DATABASE="${2-}"; shift 2 || fail "--database needs a value" ;;
    --retention-days) RETENTION_DAYS="${2-}"; shift 2 || fail "--retention-days needs a value" ;;
    --mode) MODE="${2-}"; shift 2 || fail "--mode needs a value" ;;
    --bill-files-folder) BILL_FILES_FOLDER="${2-}"; shift 2 || fail "--bill-files-folder needs a value" ;;
    -h|--help) usage; exit 0 ;;
    *) fail "unknown argument: $1 (use --help)" ;;
  esac
done

# --- Validate parameters -----------------------------------------------------
[[ -n "$FOLDER" ]] || fail "--folder is required (a folder outside the project, e.g. /srv/itp-erp-backups)"
# Plain identifier only: keeps file names, the name pattern and SQL safe.
[[ "$DATABASE" =~ ^[a-z_][a-z0-9_]{0,48}$ ]] \
  || fail "database name '$DATABASE' is not allowed (lower-case letters, digits, underscore; max 49 characters)"
[[ "$RETENTION_DAYS" =~ ^[0-9]{1,3}$ ]] && (( 10#$RETENTION_DAYS >= 1 && 10#$RETENTION_DAYS <= 365 )) \
  || fail "--retention-days must be a whole number from 1 to 365 (got '$RETENTION_DAYS')"
RETENTION_DAYS=$((10#$RETENTION_DAYS))
[[ "$MODE" == "docker" || "$MODE" == "local" ]] || fail "--mode must be 'docker' or 'local' (got '$MODE')"

# --- Backup folder: never inside a Git working tree ------------------------------
# Absolute path; symlinks of existing parts resolved; the folder may not exist yet.
FOLDER_ABS="$(realpath -m -- "$FOLDER")" || fail "cannot resolve folder '$FOLDER'"
dir="$FOLDER_ABS"
while :; do
  if [[ -e "$dir/.git" ]]; then
    fail "backup folder '$FOLDER_ABS' is inside the Git working tree '$dir'. Backups contain password hashes and business data; choose a folder outside the project."
  fi
  [[ "$dir" == "/" ]] && break
  dir="$(dirname -- "$dir")"
done
if [[ ! -d "$FOLDER_ABS" ]]; then
  mkdir -p -- "$FOLDER_ABS" 2>/dev/null || fail "backup folder '$FOLDER_ABS' does not exist and cannot be created"
  echo "Created backup folder $FOLDER_ABS"
fi
[[ -w "$FOLDER_ABS" ]] || fail "backup folder '$FOLDER_ABS' is not writable"

# --- Dump --------------------------------------------------------------------
STAMP="$(date +%Y%m%d-%H%M%S)"
BASE="itp-erp-${DATABASE}-${STAMP}.dump"
FINAL="$FOLDER_ABS/$BASE"
TMP="$FOLDER_ABS/.${BASE}.partial"
[[ ! -e "$FINAL" ]] || fail "'$FINAL' already exists (another backup in the same second?)"

cleanup() {
  # Removes only this run's own temporary files.
  rm -f -- "$TMP" "$TMP.sha256"
}
trap cleanup EXIT

echo "Backing up database '$DATABASE' ($MODE mode) to $FINAL"
dump_ok=1
if [[ "$MODE" == "docker" ]]; then
  [[ -f "$COMPOSE_FILE" ]] || fail "compose file not found: $COMPOSE_FILE"
  command -v docker >/dev/null || fail "'docker' command not found"
  # compose.yaml requires POSTGRES_PASSWORD to be set when the file is read, even
  # for 'exec'. 'exec' runs inside the already-running container and does not use
  # it, so if it is not set a non-secret placeholder is supplied to docker only.
  POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-not-used-by-compose-exec}" \
    docker compose -f "$COMPOSE_FILE" exec -T postgres \
    pg_dump -U postgres -Fc "$DATABASE" > "$TMP" || dump_ok=0
else
  command -v pg_dump >/dev/null || fail "'pg_dump' command not found (install the PostgreSQL client tools)"
  # -w: never prompt for a password (a scheduled run would hang); use PGPASSWORD or .pgpass.
  pg_dump -w -Fc -d "$DATABASE" -f "$TMP" || dump_ok=0
fi
if (( dump_ok == 0 )); then
  hint=""
  [[ "$MODE" == "docker" ]] && hint=" Is Docker running and the database container started (docker compose up -d postgres)?"
  fail "pg_dump did not succeed; partial file removed, no backup was written.$hint"
fi
[[ -s "$TMP" ]] || fail "pg_dump produced an empty file; it was removed, no backup was written"

# --- Checksum, then publish under the final name ------------------------------
HASH="$(sha256sum -- "$TMP" | cut -d' ' -f1)" || fail "could not compute SHA-256"
printf '%s  %s\n' "$HASH" "$BASE" > "$TMP.sha256" || fail "could not write checksum file"
mv -- "$TMP" "$FINAL" || fail "could not rename temporary file to $FINAL"
# Never leave a dump under its final name without its .sha256: if the checksum
# cannot be published, this run's dump is removed again.
if ! mv -- "$TMP.sha256" "$FINAL.sha256"; then
  rm -f -- "$FINAL"
  fail "could not write $FINAL.sha256; the dump was removed, no backup was written"
fi
SIZE="$(stat -c %s -- "$FINAL")"
echo "Backup written: $FINAL ($SIZE bytes)"
echo "SHA-256: $HASH"

# --- Retention (only after a successful backup) ------------------------------
# Only regular files directly in the backup folder whose name matches exactly
# itp-erp-<database>-<8 digits>-<6 digits>.dump, and their .sha256 file.
PATTERN="^itp-erp-${DATABASE}-[0-9]{8}-[0-9]{6}\\.dump$"
NOW="$(date +%s)"
LIMIT=$(( NOW - RETENTION_DAYS * 86400 ))
removed=0
shopt -s nullglob
for f in "$FOLDER_ABS"/itp-erp-"$DATABASE"-*.dump; do
  name="$(basename -- "$f")"
  [[ "$name" =~ $PATTERN ]] || continue
  [[ -f "$f" && ! -L "$f" ]] || continue
  [[ "$f" != "$FINAL" ]] || continue
  mtime="$(stat -c %Y -- "$f")"
  if (( mtime < LIMIT )); then
    rm -f -- "$f"
    echo "Retention: removed $f"
    if [[ -f "$f.sha256" && ! -L "$f.sha256" ]]; then
      rm -f -- "$f.sha256"
      echo "Retention: removed $f.sha256"
    fi
    removed=$((removed + 1))
  fi
done
echo "Retention: $removed old backup(s) removed (keep $RETENTION_DAYS days)."

# --- Bill files (Mahir 4.2 5.5, as PUR-1 7.7 point 5): dump first, then bill files ---------------------
if [[ -n "$BILL_FILES_FOLDER" ]]; then
  [[ -d "$BILL_FILES_FOLDER" ]] || fail "bill file folder '$BILL_FILES_FOLDER' does not exist (the database backup above was written)"
  mkdir -p -- "$FOLDER_ABS/bill-files"
  if command -v rsync >/dev/null; then
    rsync -a --ignore-existing --exclude '_probe/' -- "${BILL_FILES_FOLDER%/}/" "$FOLDER_ABS/bill-files/" \
      || fail "copying the bill files failed (the database backup above was written)"
  else
    # No rsync: a file that is already in the mirror is skipped, never overwritten.
    (cd -- "$BILL_FILES_FOLDER" && find . -path ./_probe -prune -o -type f -print0 \
      | while IFS= read -r -d '' f; do
          target="$FOLDER_ABS/bill-files/$f"
          [[ -e "$target" ]] && continue
          mkdir -p -- "$(dirname -- "$target")" && cp -p -- "$f" "$target" || exit 1
        done) \
      || fail "copying the bill files failed (the database backup above was written)"
  fi
  echo "Bill files: mirrored into $FOLDER_ABS/bill-files (existing files never overwritten)"
fi
echo "BACKUP OK"
