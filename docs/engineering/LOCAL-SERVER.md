# The ERP on the restaurant's own server PC

Decision: [ADR-0022](../decisions/ADR-0022-local-server-first.md) (owner, 2026-12-10). One restaurant PC, on the UPS, is the **ERP server**. The other PCs, and phones and tablets on the restaurant WiFi, open the ERP in a web browser. Nothing is installed on them. Later the ERP moves to an online server (VPS).

Scripts: `deploy/local-server/`. Backups: [BACKUP-RESTORE.md](BACKUP-RESTORE.md) explains backups in general; this page shows how they run on the server PC.

> **Status:** the package is written and tested on Linux (see [section 13](#13-what-was-tested-and-what-was-not)). **Nothing has been installed on any restaurant PC yet.** Before anything is installed, the owner approves the software in [section 2](#2-what-the-owner-approves-before-installation) (ADR-0022 D-03). The Windows scripts have **not been run on Windows yet**: the first installation is the first real test. The Master should be with you (on a call) for it.

## 1. How it works, and why this way

On the server PC run three things:

1. **PostgreSQL 17**, the database. It runs as a Windows service. It starts by itself when Windows starts, even before anyone signs in.
2. **The ERP program** (Node.js 24). It is the API, the notification worker and the web pages, all on **one port** (8080). Windows Task Scheduler starts it when Windows starts. If it ever stops, it is started again within seconds.
3. **The nightly backup**, a Task Scheduler task at 23:30.

Staff open `http://<server address>:8080` in Chrome or Edge.

### Choice: install directly on Windows, not Docker Desktop

| | Docker Desktop (containers) | Direct on Windows (chosen) |
|---|---|---|
| Licence | Free only for small businesses: "fewer than 250 employees AND less than $10 million in annual revenue". Bigger companies and government bodies must pay ([Docker Desktop license agreement](https://docs.docker.com/subscription/desktop-license/), read 2026-12-09; the page was last updated 2026-09-28). The restaurant qualifies today, but the terms can change. | PostgreSQL, Node.js and Git are free open-source software. No licence fee and no subscription terms. |
| Start after a power cut | Docker Desktop is a desktop app. It starts only after a Windows user **signs in**. It also needs WSL 2 and virtualization switched on in the BIOS, and its first start takes 1–3 minutes. After a hard power loss its virtual disk sometimes needs repair. | PostgreSQL is a Windows service and the ERP is a startup task. Both start **without anyone signing in**. PostgreSQL recovers automatically after a sudden power loss. |
| Memory | About 2 GB extra for the Linux virtual machine | No virtual machine |
| Updates | Docker Desktop updates itself often, with prompts | Only when we decide (the update script) |
| Same as the later VPS | Yes | Yes. The same PostgreSQL 17 and Node.js 24 run the same build. On the VPS they run on Linux (the Linux test in section 13 uses exactly this layout). Moving is copy + restore (section 12). |

Docker stays a good choice for the **VPS later** (Linux, where Docker Engine is free). For this one Windows PC, the direct installation is more reliable and needs no licence.

**Windows service wrapper:** not needed. Tools such as NSSM or WinSW would be new third-party programs. Windows Task Scheduler does the same job here: it starts at boot, runs under a low-rights account, and the small PowerShell supervisor in `run-api.ps1` restarts the program. **No new npm dependency** was added.

## 2. What the owner approves before installation

These programs are installed once on the server PC. Each needs the owner's OK. They are free.

| Program | Why | Where from |
|---|---|---|
| PostgreSQL 17 for Windows x86-64 (the EDB installer) | the database, as a Windows service | postgresql.org, "Download", "Windows" |
| Node.js 24 LTS, Windows Installer (.msi), 64-bit | runs the ERP program | nodejs.org |
| Git for Windows | brings the program and its updates (from a "bundle" file the Master gives you) | git-scm.com |

Also needed:

- **The internet on the first installation and on updates.** The packages listed in the project's `package-lock.json` are downloaded, at exactly those versions.
- **A USB drive or a second disk** for backups.

Everything else is built into Windows: PowerShell, Task Scheduler and Windows Firewall.

## 3. Hardware checklist for the server PC

| Item | Minimum | Recommended |
|---|---|---|
| Windows | Windows 10 or 11, 64-bit | Windows 10/11 Pro, kept up to date |
| Processor | any 4-core from the last 8 years | — |
| Memory (RAM) | 4 GB (the installer refuses less) | **8 GB or more** |
| Disk | 20 GB free | **SSD**, 50 GB or more free |
| Backup disk | USB drive (NTFS) | a **second internal disk** (D:) for the nightly backups, **plus** a USB drive for the copy that goes home |
| UPS | already there (owner) | connect it to the PC with its USB cable, so Windows shuts down cleanly when the battery is almost empty |
| Network | cable (Ethernet) to the router | cable, not WiFi. **The router and the WiFi access points are on the UPS too**, otherwise no other device can reach the server during a power cut |
| BIOS | — | "Restore on AC power loss" = **Power On**, so the PC starts by itself when the power returns |
| Fixed address | **required** (section 4) | router "DHCP reservation" |

The server PC can still be used as a normal PC, with these rules:

- Never switch it off.
- Staff use a **standard** Windows account on it, never the administrator account.
- Do not browse the internet or open email attachments on it as administrator.

## 4. Network: fixed address and how staff open the ERP

1. **Fixed address.** In the router's settings (usually `192.168.1.1` or `192.168.0.1` in a browser), find "DHCP reservation" (or "Address reservation" / "Static lease"). Reserve one address for the server PC, for example `192.168.1.10`. The router screen shows the server PC by its name. Restart the server PC once. Now its address never changes. (Setting a fixed IP inside Windows also works, but the router reservation is safer: there is no clash with another device.)
2. **Network type "Private".** On the server PC: Settings, Network & Internet, the network you use, Properties, **Private**. The ERP's firewall rule opens port 8080 only on Private networks and only for devices on the restaurant network. The installer warns if the network is "Public".
3. **Staff PCs:** open Chrome or Edge and go to `http://192.168.1.10:8080`. Press **Ctrl+D** to bookmark it. In Chrome you can also add a desktop icon: menu, "Cast, save and share", "Create shortcut", tick "Open as window".
4. **Phones and tablets** on the restaurant WiFi: open `http://192.168.1.10:8080` in Chrome, then menu, **Add to Home screen**.
5. Windows PCs can often also use the PC's name (for example `http://ITP-SERVER:8080`). Phones usually cannot. Use the address in bookmarks.

Nothing is reachable from outside the restaurant. Do not set up "port forwarding" on the router (ADR-0022 D-01).

## 5. Installation (the Master guides you, step by step)

You need the three programs from section 2, and a USB drive from the Master with the file `itp-erp-<date>.bundle` (the ERP program; it contains no passwords).

1. Install **PostgreSQL 17**: next, next. When it asks for a **password for the "postgres" account**, choose a strong one and **write it on paper**; keep the paper locked away. Keep the port `5432`. You do not need "Stack Builder" at the end.
2. Install **Node.js 24 LTS** (all defaults) and **Git for Windows** (all defaults).
3. Open the Start menu, type **PowerShell**, right-click **Windows PowerShell**, **Run as administrator**.
4. Get the program. In this example the USB drive is `E:`:

   ```powershell
   git clone --branch main E:\itp-erp-20261215.bundle C:\ITP-ERP\app
   ```

5. Run the installer. Use your own backup folders. `D:\ITP-ERP-Backups` is on the second disk. `-CopyFolder` is the USB drive for the extra copy; leave it out if you have none.

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\install.ps1 -BackupFolder D:\ITP-ERP-Backups -CopyFolder E:\ITP-ERP-Backups
   ```

6. The installer goes through 11 steps. It asks you twice:
   - the **PostgreSQL "postgres" password** from step 1. It is used once and not stored. Typing it shows nothing on screen.
   - the **first Owner** of the ERP: username, display name, branch (press Enter for `branch-main`), password twice. Typing the password shows nothing on screen.
7. At the end it shows **INSTALL OK** and the staff address, for example `http://192.168.1.10:8080/`. It also makes the first backup.
8. On another PC, open that address and sign in as the Owner. Create the staff users in the ERP (Users screen).

If it shows **INSTALL FAILED**, read the line after it. Nothing has been deleted. Fix the cause (or tell the Master) and run the same command again. It continues where it can and keeps the passwords it already made.

What the installer does, in order:

1. checks the PC;
2. creates folders `C:\ITP-ERP\config`, `logs`, `run` with locked-down permissions;
3. gets the program;
4. makes settings and **secrets** (generated, never shown);
5. sets up the database, logins and database, and makes PostgreSQL accept connections only from this PC;
6. downloads packages and builds;
7. runs database migrations and grants;
8. creates the first Owner;
9. adds the firewall rule;
10. creates the start-at-boot task and the nightly backup task, and switches off sleep;
11. starts the ERP and makes the first backup.

## 6. Daily operations

All commands below are typed in **PowerShell opened as administrator**. The folder is `C:\ITP-ERP\app\deploy\local-server`, so a command looks like this:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\status.ps1
```

| Task | Script | When |
|---|---|---|
| Is everything OK? | `status.ps1` | every morning, or when something seems wrong. Each line says OK, WARN or FAIL: database, ERP program, notification worker, free disk space, age of the last backup, USB copy, firewall. The last line is **STATUS OK** when everything is fine. |
| Stop the ERP | `stop.ps1` | rarely; it starts again at the next Windows start. `stop.ps1 -Disable` keeps it stopped until `start.ps1`. |
| Start the ERP | `start.ps1` | after a stop. It waits until the ERP is healthy. |
| Backup now | `backup-nightly.ps1` | before anything unusual. It runs by itself every night at 23:30. |
| Check a backup | `restore-test.ps1` | **once a week**, before opening. It checks the newest backup in a separate test database and shows **RESTORE TEST PASS**. The real data is only read. |
| Update the ERP | `update.ps1 -Bundle E:\itp-erp-<date>.bundle` | when the Master sends an update (section 7) |

**Backups:**

- Every night at 23:30 the ERP makes a backup into the backup folder (kept 14 days). If `-CopyFolder` was given, it also makes a checked copy there; leave that USB drive connected.
- **Once a week, take a copy home.** This could be the USB drive itself, or the newest `.dump` and `.sha256` files copied to a second USB drive, as in [BACKUP-RESTORE.md section 5](BACKUP-RESTORE.md#5-weekly-off-site-copy). A fire or theft destroys the PC and the disks in it.
- Backups contain all business data and the password hashes. Never send them by WhatsApp or email.
- The times (23:30, 14 days, weekly off-site copy) are the defaults of open question Q-022. They change only when the owner decides.

**Logs**, for the Master, are in `C:\ITP-ERP\logs`:

- `supervisor.log`: starts and stops;
- `api-<time>.log` and `.err.log`: the ERP program, kept 30 days;
- `backup-<month>.log`;
- `install-…` and `update-…` logs;
- `last-backup.json`.

They contain no passwords.

## 7. Updating the ERP

The Master gives you a new `.bundle` file. When nobody is using the ERP (it is off for a few minutes):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\update.ps1 -Bundle E:\itp-erp-20261220.bundle
```

What it does:

1. checks the file;
2. makes a backup (**no backup, no update**);
3. stops the ERP;
4. moves the program forward to the new version (never backwards, never a rewrite);
5. builds;
6. updates the database (migrations and grants);
7. starts the ERP and checks its health.

What you see at the end:

- **UPDATE OK**: done.
- **UPDATE NOT DONE**: nothing was changed; the old version is running.
- **UPDATE FAILED - OLD VERSION RUNNING**: the new version did not work. The database was not changed yet, so the old version was put back and started. Tell the Master.
- **UPDATE FAILED - ERP STOPPED**: the new version had already changed the database. The old version is not started on a changed database. The screen shows the name of the backup made just before the update. **Call the Master.** Going back means restoring that backup (section 10), which needs your approval.

## 8. Power cut and PC problems

| What happens | What it means | What to do |
|---|---|---|
| Power cut, UPS running | Server, router and WiFi keep running (if they are on the UPS). Staff PCs without a UPS go off. | Nothing. When the power is back, staff open the bookmark again. Everything that was **saved** is safe. Only a form being typed and not yet saved is lost. |
| Long power cut, UPS empty | With the UPS USB cable, Windows shuts down cleanly. Without it, the PC just goes off. PostgreSQL repairs itself at the next start in both cases. | When the power is back, the PC starts by itself (BIOS setting). After 1–3 minutes the database and the ERP run again, without anyone signing in. Open the bookmark, or run `status.ps1`. |
| ERP page does not open | | On the server: run `status.ps1`. It says which part is wrong. Then `start.ps1`. If that does not help, restart the server PC. Then call the Master with the `status.ps1` output. |
| "Live alerts paused", or the bell does not update | The notification worker or the live connection is down. `status.ps1` shows **Worker FAIL**. | `stop.ps1`, then `start.ps1`. |
| Disk almost full | `status.ps1` shows **Disk WARN** | Free space (not in `C:\ITP-ERP` or the backup folder), or tell the Master. |
| No backup last night | `status.ps1` shows **Backup WARN** or **FAIL** | Run `backup-nightly.ps1` and read the message. Is the backup disk there? |
| **Server PC broken** (disk dead, PC stolen) | The data is in the backups (second disk, USB copy, the copy at home). Everything entered after the last backup is lost (at most about one day). | Take another PC (one of the other 9 can do it for a while). Install as in section 5 with the same bundle. Restore the newest backup (section 10). In the router, move the address reservation to the new PC, so every bookmark works again. Call the Master. |

## 9. What works on the restaurant network now, and what waits for HTTPS hosting

| Works now, on the LAN (plain `http://`) | Waits until the ERP is online with HTTPS (VPS, ADR-0022 D-02) |
|---|---|
| Everything built so far: store, stock, purchasing, transfers, kitchen demands, counts, users, import | Phone **push notifications when the app is closed** and **Approve from the lock screen**. Browsers allow push only over HTTPS. P1b is built and tested with stubs; real phones need HTTPS. |
| **Live screens**: lists update by themselves | Installing the ERP as a real phone app (PWA) |
| **In-app notifications**: the bell, and approve inside the app (phone or PC), while the ERP page is open | Using the ERP from outside the restaurant |
| Sign-in, sessions, permissions (plain HTTP on the LAN: the login cookie works without the "Secure" flag; ADR-0014, `AUTH_COOKIE_SECURE=false`) | Customer website and customer app |

On a phone, live alerts arrive while the ERP page is open. When the phone locks or the browser is in the background, they pause. When the page is opened again, everything missed is shown at once.

## 10. Full restore over the real database (needs the owner's approval every time)

> **STOP.** This replaces all data in the ERP with the data in the backup. Everything entered after that backup is lost. Only with the owner's approval for this one time, with the exact backup file named. Best with the Master on a call.

Use these steps only for a backup made by this installation, or by a later VPS set up the same way: the same database logins `itp_owner` and `itp_runtime`. A backup from the older Docker development setup uses other logins; the Master handles that case.

1. Check the file. Compare `Get-FileHash <file>` with the `.sha256` file next to it (as in [BACKUP-RESTORE.md section 5](BACKUP-RESTORE.md#5-weekly-off-site-copy)). Use only backups from your own folders or your own USB drive.
2. Stop the ERP and keep it stopped: `stop.ps1 -Disable`.
3. Make a backup of the current state anyway: `backup-nightly.ps1`. This is your way back.
4. In PowerShell as administrator, replace the database. Use your real file name. You are asked for the **postgres** password (the paper from the installation):

   ```powershell
   $pg = 'C:\Program Files\PostgreSQL\17\bin'
   & "$pg\psql.exe" -h localhost -U postgres -d postgres -c "DROP DATABASE erp_local WITH (FORCE)"
   & "$pg\psql.exe" -h localhost -U postgres -d postgres -c "CREATE DATABASE erp_local OWNER itp_owner"
   $env:PGPASSFILE = 'C:\ITP-ERP\config\pgpass.conf'
   & "$pg\pg_restore.exe" -h localhost -U itp_owner -d erp_local --no-owner --single-transaction "D:\ITP-ERP-Backups\itp-erp-erp_local-20261215-233000.dump"
   & "$pg\psql.exe" -h localhost -U itp_owner -d erp_local -v ON_ERROR_STOP=1 -v runtime_role=itp_runtime -v schema_name=public -f C:\ITP-ERP\app\backend\scripts\runtime-grants.sql
   & "$pg\psql.exe" -h localhost -U itp_owner -d erp_local -c "GRANT CONNECT ON DATABASE erp_local TO itp_runtime"
   Remove-Item Env:PGPASSFILE
   ```

   `pg_restore` must finish without any `error` line. With `--single-transaction` a failed restore changes nothing; then stop and call the Master.
5. `start.ps1`, sign in, and check the item list and the stock screens.
6. Tell the Master the date, the file and the reason, so that it is recorded.

## 11. Security in short

- **Secrets** are generated by the installer and never shown or printed:
  - the login signing key `AUTH_JWT_SECRET` and the two database passwords;
  - they are stored in `C:\ITP-ERP\config\erp.env` and `pgpass.conf`;
  - only SYSTEM and Administrators can open these files, plus LOCAL SERVICE (which runs the ERP) for `erp.env`.
  - Never copy or send these files.
- **The database** accepts connections only from the server PC itself (`listen_addresses = 'localhost'`). The ERP uses a login with limited rights (`itp_runtime`, the project's runtime grants). Migrations and backups use the owner login (`itp_owner`, which can create databases, for the restore test). The `postgres` superuser password stays on paper.
- **The ERP program** runs as the built-in low-rights account **LOCAL SERVICE**, not as an administrator.
- **The firewall** opens port 8080 for the Private network profile and the local subnet only.
- **The health check** `/api/health` needs no login and says only `ok` / `degraded` / `down`. The details (database, worker, notification backlog) are shown only to an Owner, at `/api/health/details`.

## 12. Moving to a VPS later

When the owner decides to go online (ADR-0022 D-02; P3 hosting, then P4 sync):

1. On the VPS (Linux), install the same PostgreSQL 17 and Node.js 24, with the same logins `itp_owner` and `itp_runtime`. Add HTTPS in front of the ERP (a web server or proxy, P3; that is a new component for the owner to approve). Set `AUTH_COOKIE_SECURE=true`. Configure the proxy as `backend/README.md` describes for streams.
2. Stop the local ERP (`stop.ps1 -Disable`) and make a final backup (`backup-nightly.ps1`).
3. Copy that `.dump` and `.sha256` to the VPS and check the SHA-256.
4. Restore it as in section 10 (same commands on Linux), apply the runtime grants, and start.
5. Staff change their bookmark to the new `https://` address.

It is the same program, database and backup format, so the move is copy + restore, not a rewrite. Phone push and lock-screen approve start working once HTTPS is there.

## 13. What was tested and what was not

**Tested here (Linux, PostgreSQL 16.15, Node.js 24):**

- **Backend:** `npm run typecheck`, `npm run lint`, all unit tests (917) and all integration tests (389). The new unit tests in `backend/tests/unit/local-server.test.ts` cover:
  - web pages, deep links, cache headers and compression;
  - JSON 404 under `/api`;
  - path traversal, links leading outside, dot-files;
  - `/api/health`: ok, degraded, down, timeout, and no error text;
  - `/api/health/details`: Owner only.
- **`deploy/local-server/test/smoke-local-server.sh`:** the same layout as on Windows, run end to end against a fresh `_test` database. The test server required passwords (scram-sha-256) for the ERP logins, so the passwords in `pgpass.conf` and `erp.env` were really used. It covers:
  - config files and logins, with the owner password only from `pgpass.conf`;
  - migrations, grants, first Owner and demo data;
  - production builds;
  - one process on one port: web app, deep link, assets compressed, JSON 404, traversal refused;
  - `/api/health` and its details (401 without login, 403 for a Manager, Owner sees worker and listener);
  - login and refresh on plain HTTP: cookie without `Secure`;
  - a live stream with a live data event and a notification (a Manager makes a demand; the Owner receives it);
  - the notification list;
  - graceful stop by the stop file (exit 0), and a start refused while the stop file exists;
  - backup and restore test with the owner login only;
  - no secret in the logs.
- **`deploy/local-server/test/check-powershell.mjs`:** static checks of every `.ps1` without running PowerShell:
  - ASCII only, balanced brackets, strings closed;
  - no PowerShell-7-only syntax, `-UseBasicParsing`;
  - no writes to automatic variables;
  - help, strict mode, exit codes;
  - every helper function defined;
  - no password on a command line or in output.
  It also passes on the existing `backend/scripts/backup/*.ps1`.

**Not tested (no Windows here). The first installation is the first run of:**

- every `.ps1` script;
- Task Scheduler with LOCAL SERVICE and SYSTEM, start at boot, and restart;
- Windows Firewall cmdlets and network profiles;
- the folder permissions;
- `npm ci` and the builds on Windows;
- the PostgreSQL Windows installer's defaults;
- PostgreSQL 17 itself (16 was used here);
- a real browser on another PC or phone;
- behaviour on a real power cut.

The installer is written to stop with a clear message and to be safe to run again.

## 14. Technical reference (for the Master)

**Folders** (`-InstallRoot`, default `C:\ITP-ERP`):

| Folder | Holds | Permissions |
|---|---|---|
| `app\` | Git copy of the repository; `backend\dist`, `frontend\dist` are built here | SYSTEM and Administrators full; LOCAL SERVICE read |
| `config\` | `settings.json` (no secrets), `erp.env`, `pgpass.conf` | same; `pgpass.conf`: SYSTEM and Administrators only |
| `logs\` | see section 6 | LOCAL SERVICE may write |
| `run\` | `api.pid`, `stop.flag` | LOCAL SERVICE may write |
| backup folder | dumps (`backup.ps1` makes each file readable by its writer; the nightly wrapper adds read for Administrators) | created SYSTEM and Administrators only |

**API settings** (`erp.env`, read with `node --env-file`):

- `DATABASE_URL`: the runtime login.
- `AUTH_JWT_SECRET`: generated, 96 hex characters.
- `AUTH_COOKIE_SECURE=false`: plain HTTP on the LAN (ADR-0014). It becomes `true` with HTTPS.
- `HOST=0.0.0.0`: new; the default stays `127.0.0.1`.
- `PORT`.
- `FRONTEND_DIST`: new. An absolute path; the API then serves the built web app.
- `STOP_FILE`: new. An absolute path; the API shuts down in order when the file appears, because Windows gives a background process no SIGTERM.
- `NODE_ID=main`, `NOTIFICATION_WORKER=on`.
- The other `AUTH_*` and `LIVE_*` settings keep their defaults (owner rules, ADR-0014).
- Phone push (P1b) settings are not part of this build. Push needs HTTPS in any case.

**Serving** (`backend/src/http/static-frontend.ts`, no new dependency):

- GET and HEAD outside `/api`.
- Files inside `FRONTEND_DIST` only: `..`, encoded slashes, NUL, dot-files and links leading outside are refused.
- Paths without an extension get `index.html` (the app's router); a missing file with an extension is a 404.
- `/assets/*`: `public, max-age=31536000, immutable`; everything else: `no-cache`.
- `nosniff`; `X-Frame-Options: DENY` and `Referrer-Policy: same-origin` on the page.
- Compression comes from the unchanged hook in `performance-hooks.ts`: HTML, CSS and JS of 1 KB or more. The notification stream is never compressed or buffered.
- Same origin: no CORS. No proxy on the LAN, so `trustProxy` stays off and the audited IP is the device's own.

**Health** (`backend/src/platform/health/health-routes.ts`):

- `GET /api/health`, no login:
  - `200 {"status":"ok"}`: database answers, and the worker and its LISTEN connection run;
  - `200 {"status":"degraded"}`: database answers, the worker or listener is down;
  - `503 {"status":"down"}`: database does not answer within 3 s;
  - always `Cache-Control: no-store`.
- `GET /api/health/details`: 401 without a login, 403 for any role but OWNER. It adds:
  - database latency;
  - worker `enabled` / `running` / `listener_connected`;
  - outbox `pending` / `overdue` / `failing` / `oldest_pending_seconds`;
  - open streams, uptime, Node version.
  - Never settings, connection strings or error texts.

**Tasks** (Task Scheduler):

- `ITP ERP API`:
  - at startup, as LOCAL SERVICE, no time limit, restarted by Task Scheduler if it ends;
  - runs `run-api.ps1`, which restarts `node` after 5 s, backing off up to 60 s.
- `ITP ERP nightly backup`:
  - daily at the chosen time, as SYSTEM, at most 2 h;
  - runs at the next opportunity if the PC was off;
  - exit code 0 ok, 1 failed, 2 backup ok but copy failed.

**Databases:**

- `erp_local`, owned by `itp_owner` (LOGIN, CREATEDB; no superuser, no CREATEROLE).
- `itp_runtime` (LOGIN, NOINHERIT; rights only from `runtime-grants.sql`).
- The installer creates the logins through `psql` standard input, with error logging and statement logging switched off for that session (the passwords never appear on a command line or in the server log).
- It sets `listen_addresses = 'localhost'`.
- It sets the PostgreSQL service to Automatic, with restart on failure.

**Update** (`update.ps1`):

1. `git bundle verify`.
2. The working tree must be clean, on the installed branch.
3. `fetch` from the bundle; the new commit must descend from the old one (fast-forward only).
4. Backup.
5. Stop and disable.
6. `merge --ff-only`.
7. `npm ci --ignore-scripts --prefer-offline` only where a `package-lock.json` changed; build both.
8. Migrate as the owner, then grants.
9. Start; health `ok` within 120 s.

Rollback (`reset --hard` of this deployment copy to the old commit, rebuild, grants, start) happens only when the `pgmigrations` row count is unchanged. Otherwise the ERP stays stopped and the pre-update backup is named.

**Linux equivalent** (CI and agents):

```text
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres [PGPASSWORD=...] deploy/local-server/test/smoke-local-server.sh [--skip-build] [--keep]
node deploy/local-server/test/check-powershell.mjs
```

The smoke test needs a disposable PostgreSQL server where it may create, and afterwards drop, `itp_smoke_<random>_test` and two `itp_smoke_*` roles. The first Owner is created with `test/smoke-owner.mts`, which uses the same `createOwnerAccount()` as `npm run user:create-owner` (the real command needs an interactive terminal). It refuses any database not ending in `_test`.
