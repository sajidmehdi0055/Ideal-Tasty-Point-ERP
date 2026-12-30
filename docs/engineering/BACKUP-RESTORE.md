# Backup and restore of the ERP database

Decision: ADR-0017 D-03. Defaults (daily at 23:30, keep 14 days, weekly off-site copy) are open question Q-022; change them only when the owner decides.

**On the restaurant's server PC (ADR-0022)** the backups run by themselves: the task "ITP ERP nightly backup" uses these same scripts in local mode, with an optional checked copy to a USB drive. See [LOCAL-SERVER.md](LOCAL-SERVER.md) sections 6 and 10. Use `deploy/local-server/restore-test.ps1` there instead of the commands in section 4. The steps below describe the Docker development setup.

Scripts are in `backend/scripts/backup/`:

| Script | What it does |
| --- | --- |
| `backup.ps1` (Windows) / `backup.sh` (Linux) | Makes one backup file and removes old backups of this script. |
| `restore-test.ps1` / `restore-test.sh` | Checks one backup by restoring it into a separate test database, compares, and deletes the test database again. It never changes the real database. |

## Read this first: backups are private

- A backup file contains **all business data and the password hashes of all ERP users**.
- Keep backups only on this computer, on your own USB drive, or in your own private cloud folder.
- Never email a backup, never put it in a shared folder, never send it in WhatsApp.
- The backup folder must be **outside the project folder**. The scripts refuse a folder inside the project.
- `backup.ps1` makes the backup files (and the backup folder, if the script creates it) readable only by your Windows user. The backup folder must be on a normal NTFS drive (like `C:` or `D:` inside the computer).
- **Restore or test only backups from your own backup folder or your own USB copy.** Never restore a backup file someone sent you or that was in a shared place. A restore runs with full database administrator rights, so a changed backup file could do anything in the database. The `.sha256` file only finds accidental damage (a broken copy); whoever can change a backup can also change its `.sha256` file.

In the steps below:

- `PROJECT` means the folder where the ERP project is, for example `C:\Users\Owner\ideal-tasty-point-erp`. Write your real folder instead.
- `D:\ITP-ERP-Backups` is the backup folder. You may choose another folder, but it must not be inside `PROJECT`.
- Commands are typed in **Windows PowerShell** (Start menu, type "PowerShell", open it).

## 1. One-time setup

1. Make sure Docker Desktop starts when you sign in to Windows (Docker Desktop, Settings, General, "Start Docker Desktop when you sign in"). The database runs inside Docker, so the backup needs Docker running.
2. Create the backup folder. In PowerShell type:

   ```powershell
   New-Item -ItemType Directory -Path D:\ITP-ERP-Backups
   ```

3. Only your Windows user should open this folder. Do not share it on the network.

## 2. Make a backup by hand

1. Open PowerShell.
2. Type (one line):

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "PROJECT\backend\scripts\backup\backup.ps1" -BackupFolder "D:\ITP-ERP-Backups"
   ```

3. Wait until you see `BACKUP OK`. A small database takes a few seconds.
4. In `D:\ITP-ERP-Backups` you now see two new files, for example:
   - `itp-erp-erp_local-20261209-233000.dump` (the backup)
   - `itp-erp-erp_local-20261209-233000.dump.sha256` (a check number for the backup)
5. If you see `BACKUP FAILED`, read the message. The most common reason is that Docker Desktop is not running. Start it, wait one minute and try again. A failed run never leaves a half-written backup file.

The ERP may stay open during a backup. The backup is a consistent copy of one moment.

Old backups: each run removes backups that are older than 14 days. It removes only files named like `itp-erp-erp_local-<date>-<time>.dump` and their `.sha256` file, and it prints each file it removes. Other files in the folder are never touched. To keep backups longer, add `-RetentionDays 30` (any number from 1 to 365).

## 3. Daily backup at 23:30 with Windows Task Scheduler

1. Open the Start menu, type **Task Scheduler** and open it.
2. On the right side click **Create Task...** (not "Create Basic Task").
3. Tab **General**:
   - Name: `ITP ERP daily backup`
   - Choose **Run only when user is logged on**. (Docker Desktop runs only while you are signed in.)
4. Tab **Triggers**: click **New...**
   - Begin the task: **On a schedule**
   - **Daily**, Start: today, time **23:30:00**, Recur every **1** days
   - **Enabled** is ticked. Click OK.
5. Tab **Actions**: click **New...**
   - Action: **Start a program**
   - Program/script: `powershell.exe`
   - Add arguments (one line, use your real `PROJECT` folder):

     ```text
     -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "PROJECT\backend\scripts\backup\backup.ps1" -BackupFolder "D:\ITP-ERP-Backups"
     ```

   - Start in: leave empty. Click OK.

   The full command the task runs is:

   ```text
   powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "PROJECT\backend\scripts\backup\backup.ps1" -BackupFolder "D:\ITP-ERP-Backups"
   ```

6. Tab **Conditions**: remove the tick from **Start the task only if the computer is on AC power** (important on a laptop).
7. Tab **Settings**: tick **Run task as soon as possible after a scheduled start is missed**, and tick **Stop the task if it runs longer than** 1 hour. Click OK.
8. Test it now: in the task list, right-click **ITP ERP daily backup**, click **Run**. After a minute press F5. **Last Run Result** must say **The operation completed successfully. (0x0)**, and a new file must be in `D:\ITP-ERP-Backups`.
9. Every few days, look in `D:\ITP-ERP-Backups` and check that there is a backup from last night. If the last result is not `0x0`, run the backup by hand (section 2) to see the message.

If the computer is switched off or nobody is signed in at 23:30, the backup runs as soon as possible after you sign in again.

## 4. Check a backup (restore test)

Do this once a week, best when nobody is using the ERP (for example before opening). The test makes a separate test database, restores the backup into it, compares the number of rows of every table with the real database, prints **PASS** or **FAIL**, and deletes the test database again. The real database is only read.

1. Make a fresh backup by hand (section 2). Note the file name.
2. Right after it, type (one line, use the real file name):

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "PROJECT\backend\scripts\backup\restore-test.ps1" -DumpFile "D:\ITP-ERP-Backups\itp-erp-erp_local-20261209-233000.dump"
   ```

3. You see a table (TABLE, SOURCE, RESTORED, RESULT) and at the end **RESTORE TEST PASS**. Then the backup is good.
4. **RESTORE TEST FAIL** means:
   - `SHA-256 mismatch`: the backup file is damaged. Do not use it. Make a new backup.
   - Some tables `DIFFERENT`: the ERP was used between backup and test. Make a new backup when nobody uses the ERP and test again. If it still fails, tell the Master.
   - `already exists`: an old test database was left over. Tell the Master; do not delete anything yourself.

## 5. Weekly off-site copy

A fire or a broken computer destroys the computer and the backups on it. So once a week:

1. Plug in your USB drive (or open your private cloud folder, for example your own Google Drive or OneDrive folder).
2. Copy the **newest** `.dump` file **and** its `.sha256` file from `D:\ITP-ERP-Backups` to the USB drive.
3. Check the copy. In PowerShell (use your USB drive letter and the real file name):

   ```powershell
   Get-FileHash E:\itp-erp-erp_local-20261209-233000.dump
   Get-Content E:\itp-erp-erp_local-20261209-233000.dump.sha256
   ```

   The long number in both lines must be the same (upper or lower case does not matter).
4. Keep the USB drive at another place (for example at home), locked away. It contains private data. If possible, protect the USB drive with BitLocker (right-click the drive, "Turn on BitLocker").
5. Keep the last 4 weekly copies; delete older copies from the USB drive yourself.

## 6. Full restore over the real database (needs owner approval every time)

> **STOP. This replaces ALL data in the real ERP database with the data in the backup.** Everything entered after that backup is lost. Do this only when the owner has approved it for this one time, with the exact backup file named. Best: let the Master guide you step by step.

Use these steps only when the real database is broken or lost. Commands are typed in PowerShell in the folder `PROJECT\backend`:

```powershell
cd "PROJECT\backend"
```

Compose wants the database password even for the commands below. Best: if the file `backend\.env.docker` (with your real local database password) is on this computer, write `--env-file .env.docker` right after `docker compose` in every `docker compose` command below, for example:

```powershell
docker compose --env-file .env.docker exec -T postgres psql -U postgres -d postgres -c "SELECT 1"
```

Only if that file is not there and a `docker compose` command says `POSTGRES_PASSWORD` is missing, type the line below once in this window. These commands do not use the value; Compose only wants the name to be set.

```powershell
$env:POSTGRES_PASSWORD = 'not-used-by-compose-exec'
```

While this placeholder is set:

- **Never run `docker compose up` in this window.** If the database storage were empty (for example on a new computer), Compose would create a new database administrator with this publicly known password.
- When the restore is finished, remove it with the line below, or simply close the PowerShell window:

  ```powershell
  Remove-Item Env:POSTGRES_PASSWORD
  ```

1. **Approval.** The owner approves the restore and names the backup file, for example `D:\ITP-ERP-Backups\itp-erp-erp_local-20261209-233000.dump`. Write down date, time and reason.
2. **Check the backup file.** Use only a backup from your own backup folder or your own USB copy (see "Read this first"). Compare `Get-FileHash` of the file with its `.sha256` file (as in section 5, step 3). They must be the same. If possible, also run the restore test (section 4) on this file; differences in counts are expected here because the real database changed.
3. **Stop the API.** Close the window where the ERP API runs (or press Ctrl+C in it). Tell all users to stop using the ERP.
4. **Back up the current database first**, even if it looks broken (section 2). This is the way back if something goes wrong. Wait for `BACKUP OK`.
5. **Drop and recreate the database:**

   ```powershell
   docker compose exec -T postgres psql -U postgres -d postgres -c "DROP DATABASE erp_local WITH (FORCE)"
   docker compose exec -T postgres psql -U postgres -d postgres -c "CREATE DATABASE erp_local"
   ```

6. **Restore the backup.** Copy the file into the database container, restore it in one transaction (all or nothing), then remove the copy:

   ```powershell
   docker compose cp "D:\ITP-ERP-Backups\itp-erp-erp_local-20261209-233000.dump" postgres:/tmp/restore.dump
   docker compose exec -T postgres pg_restore -U postgres -d erp_local --single-transaction /tmp/restore.dump
   docker compose exec -T postgres rm /tmp/restore.dump
   ```

   The restore must finish without any `error` line. If it shows an error, nothing was restored: stop here and tell the Master. (The backup from step 4 is still safe.)
7. **Grants for the API login.** Run the grant file again. `RUNTIME_ROLE` is the database login the API uses (the user name in the API's `DATABASE_URL`, for example `inv_s01_runtime`):

   ```powershell
   docker compose cp scripts\runtime-grants.sql postgres:/tmp/runtime-grants.sql
   docker compose exec -T postgres psql -U postgres -d erp_local -v ON_ERROR_STOP=1 -v runtime_role=RUNTIME_ROLE -v schema_name=public -f /tmp/runtime-grants.sql
   docker compose exec -T postgres rm /tmp/runtime-grants.sql
   ```

   Then refresh PostgreSQL's table statistics (a restored database has none, and the POS selling menu is slow until it has them):

   ```powershell
   docker compose exec -T postgres psql -U postgres -d erp_local -c "ANALYZE"
   ```

8. **Start the API** again as usual. Log in, open the item list and the stock screens, and check that the data is as on the backup date.
9. Tell the Master that the restore was done (date, backup file, reason). The Master records it.

Notes for the Master:

- Step 6 keeps the original owners and grants (no `--no-owner`), because the restore is on the same PostgreSQL server where those roles exist. Restoring on a new computer needs the roles to be created first; that is a separate task (installation, Q-020).
- A single-database dump does not contain database-level settings (for example `GRANT CONNECT` on the database). The default allows connecting. If the setup had revoked `CONNECT` from `PUBLIC`, grant it again to the runtime login.
- `backup.ps1` streams the dump byte by byte through `docker compose exec`; never redirect `pg_dump` output with `>` in Windows PowerShell 5.1, it corrupts the file.

## 7. Bill photos (PUR-1)

The purchaser's bill photos ([pur-1-contract.md](pur-1-contract.md) section 7) are **files**, not database rows: the database holds one record per photo (who, when, type, size and the SHA-256 of the stored file), the picture itself is in the photo folder.

- **Where they are.** On the restaurant server: `C:\ITP-ERP\data\purchaser-photos\<YYYY>\<MM>\<photo id>.<jpg/png/webp>` (`PURCHASER_PHOTO_DIR`). The metadata (GPS, camera data) is removed before a photo is stored. About 10 GB a year at the expected volume.
- **They are private like the dumps.** A bill shows shops, prices and amounts. The photo mirror is in the same protected backup folder, and the weekly USB copy carries it too: protect the drive with BitLocker To Go.
- **Nightly copy.** `backup-nightly.ps1` copies new photos **after** the database dump succeeded into `<backup folder>\purchaser-photos` (and into `<copy folder>\purchaser-photos` on the USB drive) with `robocopy /E /XJ /XC /XN /XO /XD _probe`: only files not yet in the mirror are copied; junctions and symbolic links are never followed or copied (`/XJ`), and the count of new photos is taken without entering a link; a file already there is **never overwritten**, whether the source is changed, newer or older; nothing is ever deleted in the mirror and it is never pruned by retention. Dump first, then photos: every photo a dump references was on disk before its row was saved, and photos are never deleted, so it is in the copy. A photo copy failure gives exit code 2 (backup written, copy failed), `last-backup.json` gains `photos_ok`, `photos_copied`, `photos_message`, and `status.ps1` shows **Photos WARN**.
- **Weekly USB copy.** It includes the `purchaser-photos` folder (the nightly task fills it when the USB drive is connected as the copy folder; for a manual copy, copy that folder with `robocopy /E /XJ /XC /XN /XO`, never with a mirror option).
- **Restore test.** `restore-test.ps1` checks **every** photo row of the restored backup on every run: the file must be in `<backup folder>\purchaser-photos` with the row's size and SHA-256. It prints `Photos: n present, m missing, k changed` and fails when a photo is missing or changed (a changed copy is restored from an older USB copy; tell the Master).
- **Full restore** (section 6, and [LOCAL-SERVER.md section 10](LOCAL-SERVER.md#10-full-restore-over-the-real-database-needs-the-owners-approval-every-time)): before the ERP starts on the restored database, `restore-photos.ps1` copies missing photos back from the mirror and **replaces** any live photo whose SHA-256 differs from its row by the backup copy that matches (the old file is moved aside to `data\purchaser-photos-replaced\<date>\`); a photo without a matching copy is listed for the Master.
- **Development (Docker).** `backup.ps1 -PhotoFolder <dir>` and `backup.sh --photo-folder <dir>` mirror a photo folder next to the dumps the same way (`robocopy /XJ /XC /XN /XO`; `rsync --ignore-existing`, or a copy that skips existing files where rsync is missing). `restore-test.ps1 -PhotoFolder <mirror>` runs the photo check.

## Advanced: local mode and Linux

- `-Mode local` (PowerShell) or `--mode local` (bash) uses a locally installed `pg_dump` / `pg_restore` / `psql` instead of Docker. The connection comes from the environment variables `PGHOST`, `PGPORT`, `PGUSER` and `PGPASSWORD`, or from a `pgpass` file. No password is ever written on the command line or in the scripts. The local `pg_dump` must be the same or a newer major version than the server (PostgreSQL 17).
- Linux: `backend/scripts/backup/backup.sh --folder /path/outside/project` and `backend/scripts/backup/restore-test.sh --file /path/to/itp-erp-erp_local-<date>-<time>.dump`. Use `--help` for all options. The bash scripts create backup files that only the owner of the files can read.
- Automated test of the bash scripts (disposable test server only; it creates and drops only `bk_test_src` and `bk_test_src_restore_check`):
  `PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=... bash backend/scripts/backup/test/backup-scripts.test.sh`

## Backups made before migration 202612310755

A backup of a database that already had a discount, made before this migration, does not restore by itself: it stops at the table `pos_discount` with "function pos_bill_tax ... does not exist". Nothing is lost in it. Restore it into an empty database in three commands (`FILE` is the backup file, `DB` the empty database):

1. `pg_restore --no-owner --no-privileges --exit-on-error --section=pre-data -d DB FILE`
2. `psql -d DB -c "ALTER FUNCTION public.pos_discount_amount(numeric, text, numeric) SET search_path = public, pg_temp"`
3. `pg_restore --no-owner --no-privileges --exit-on-error --single-transaction --section=data --section=post-data -d DB FILE`

Then run the migrations and the runtime grants as after every restore. Ask the Master before doing this on real data. Backups made after the migration restore as described above.
