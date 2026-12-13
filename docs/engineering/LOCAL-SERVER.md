# The ERP on the restaurant's own server PC

Decision: [ADR-0022](../decisions/ADR-0022-local-server-first.md) (owner, 2026-12-10). One restaurant PC, on the UPS, is the **ERP server**. The other PCs, and phones and tablets on the restaurant WiFi, open the ERP in a web browser. Nothing is installed on them. Later the ERP moves to an online server (VPS).

Scripts: `deploy/local-server/`. Backups: [BACKUP-RESTORE.md](BACKUP-RESTORE.md) explains backups in general; this page shows how they run on the server PC.

> **Status:** the package is written and tested on Linux (see [section 13](#13-what-was-tested-and-what-was-not)). **Nothing has been installed on any restaurant PC yet.** Before anything is installed, the owner approves the software in [section 2](#2-what-the-owner-approves-before-installation) (ADR-0022 D-03) and decides on the plain-HTTP risk in [section 4](#4-network-who-can-reach-the-erp-fixed-address-bookmarks) (**owner acceptance pending**). The Windows scripts have **not been run on Windows yet**: the first installation is the first real test. The Master should be with you (on a call) for it.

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

## 4. Network: who can reach the ERP, fixed address, bookmarks

### Read this first: the restaurant network must be trusted

On the restaurant network the ERP uses plain `http://`, not `https://`. **Nothing is encrypted on the way between a staff device and the server PC.** That means:

- Every password typed at sign-in, every session token and every page travels unencrypted.
- **Anyone who is on the same network** (cable or WiFi) and knows how can capture an Owner's login and use it, read what staff see, or change pages on their way to a staff device.
- The ERP cannot prevent this by itself. Only the network can, until HTTPS is in place.

This risk is the owner's to accept. It is **not accepted yet**: the Master asks the owner (see the note in ADR-0022). Until HTTPS, these are **requirements**, not suggestions:

1. **Guests and customers are never on the ERP network.** Customer WiFi is a separate "guest network" in the router (with "client isolation" / "AP isolation" on), or a separate router. A device on the guest WiFi must not be able to open the ERP address. Test it once with a phone.
2. **Staff WiFi uses WPA2 or WPA3 with a strong password that only staff know.** Never an open network, never WEP. Change the password when a staff member who knew it leaves.
3. **The router's own admin password is changed** from the factory one, and remote administration from the internet is off.
4. **No port forwarding** to the server PC, and no remote-access tools opening it to the internet (ADR-0022 D-01).
5. Owners sign in only from devices they trust, on the staff network.

**HTTPS comes later**, in one of two ways: with the move to the VPS (section 12), or earlier on the LAN with the restaurant's own certificate authority (a certificate installed on every staff device). The second is a separate task for the Master and needs the owner's approval. When HTTPS is on, `AUTH_COOKIE_SECURE` becomes `true`.

### Fixed address and bookmarks

1. **Fixed address.** In the router's settings (usually `192.168.1.1` or `192.168.0.1` in a browser), find "DHCP reservation" (or "Address reservation" / "Static lease"). Reserve one address for the server PC, for example `192.168.1.10`. The router screen shows the server PC by its name. Restart the server PC once. Now its address never changes. (Setting a fixed IP inside Windows also works, but the router reservation is safer: there is no clash with another device.)
2. **Network type "Private".** On the server PC: Settings, Network & Internet, the network you use, Properties, **Private**. The ERP's firewall rule opens port 8080 only on Private networks and only for devices on the restaurant network. On a "Public" (or company "Domain") network the rule does not apply and nobody can connect; the installer and `status.ps1` say so clearly.
3. **Staff PCs:** open Chrome or Edge and go to `http://192.168.1.10:8080`. Press **Ctrl+D** to bookmark it. In Chrome you can also add a desktop icon: menu, "Cast, save and share", "Create shortcut", tick "Open as window".
4. **Phones and tablets** on the staff WiFi: open `http://192.168.1.10:8080` in Chrome, then menu, **Add to Home screen**.
5. Windows PCs can often also use the PC's name (for example `http://ITP-SERVER:8080`). Phones usually cannot. Use the address in bookmarks.

The browser shows "Not secure" next to the address. That is the plain-HTTP situation described above, not a fault.

## 5. Installation (the Master guides you, step by step)

You need:

- the three programs from section 2;
- a USB drive from the Master with the file `itp-erp-<date>.bundle` (the ERP program; it contains no passwords);
- the **commit id** of that version: 40 letters and digits, which the Master sends you **separately** (in the chat, not on the USB drive). The installer refuses a bundle that does not carry exactly this version, so a changed or wrong file cannot be installed.

`C:\ITP-ERP` must **not exist** before the installation: the installer creates it itself, owned by Administrators and locked down. It refuses a folder that someone else prepared.

1. Install **PostgreSQL 17**: next, next. When it asks for a **password for the "postgres" account**, choose a strong one and **write it on paper**; keep the paper locked away. Keep the port `5432`. You do not need "Stack Builder" at the end.
2. Install **Node.js 24 LTS** (all defaults) and **Git for Windows** (all defaults).
3. Open the Start menu, type **PowerShell**, right-click **Windows PowerShell**, **Run as administrator**.
4. Unpack the installer scripts into a temporary folder. In this example the USB drive is `E:`:

   ```powershell
   git clone --branch main E:\itp-erp-20261215.bundle C:\ITP-ERP-setup
   ```

5. Run the installer from there. Use your own backup folders and the commit id from the Master. `D:\ITP-ERP-Backups` is on the second disk. `-CopyFolder` is the USB drive for the extra copy; leave it out if you have none.

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP-setup\deploy\local-server\install.ps1 -Bundle E:\itp-erp-20261215.bundle -ExpectedCommit 0123456789abcdef0123456789abcdef01234567 -BackupFolder D:\ITP-ERP-Backups -CopyFolder E:\ITP-ERP-Backups
   ```

6. The installer goes through 11 steps. It asks you twice:
   - the **PostgreSQL "postgres" password** from step 1. It is used once and not stored. Typing it shows nothing on screen.
   - the **first Owner** of the ERP: username, display name, branch (press Enter for `branch-main`), password twice. Typing the password shows nothing on screen.
7. At the end it shows **INSTALL OK** and the staff address, for example `http://192.168.1.10:8080/`. It also makes the first backup. If it shows a line starting with **IMPORTANT**, the network is not "Private" yet (section 4).
8. On another PC, open that address and sign in as the Owner. Create the staff users in the ERP (Users screen).
9. The temporary folder `C:\ITP-ERP-setup` is no longer needed; you may delete it. From now on the scripts are in `C:\ITP-ERP\app\deploy\local-server`.

If it shows **INSTALL FAILED**, read the line after it. Nothing has been deleted. Fix the cause (or tell the Master) and run the same command again. It continues where it can and keeps the passwords it already made.

**Running the installer again later** (for example to repair the firewall rule or the tasks) keeps the port, the backup folders and the backup time of the installation. A setting changes only when you give its parameter, for example `-Port 9090`.

What the installer does, in order:

1. checks the PC;
2. creates `C:\ITP-ERP` with the folders `config`, `logs`, `run` and `control`, owned by Administrators, with locked-down permissions;
3. checks the bundle against the commit id and gets the program;
4. makes settings and **secrets** (generated, never shown);
5. sets up the database logins and the database, and makes PostgreSQL accept connections only from this PC;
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
| Is everything OK? | `status.ps1` | every morning, or when something seems wrong. Each line says OK, WARN or FAIL: database, ERP program, notification worker, free disk space, age of the last backup, USB copy, the nightly bill photo copy and any junction or symbolic link inside the photo folder (**Photos**), firewall. The last line is **STATUS OK** when everything is fine. |
| Stop the ERP | `stop.ps1` | rarely. It **stays stopped**, also after a Windows restart, until `start.ps1`. |
| Start the ERP | `start.ps1` | after a stop. It waits until the ERP is healthy. It refuses while an update is unfinished (section 7). |
| Backup now | `backup-nightly.ps1` | before anything unusual. It runs by itself every night at 23:30. |
| Check a backup | `restore-test.ps1` | **once a week**, before opening. It checks the newest backup in a separate test database and shows **RESTORE TEST PASS**. The real data is only read. Since PUR-1 it also checks every bill photo of the backup (size and SHA-256) and prints `Photos: n present, m missing, k changed`; a missing or changed photo fails the test. |
| Update the ERP | `update.ps1 -Bundle E:\itp-erp-<date>.bundle -ExpectedCommit <id>` | when the Master sends an update (section 7) |

**Backups:**

- Every night at 23:30 the ERP makes a backup into the backup folder (kept 14 days). If `-CopyFolder` was given, it also makes a checked copy there; leave that USB drive connected.
- **Once a week, take a copy home.** This could be the USB drive itself, or the newest `.dump` and `.sha256` files copied to a second USB drive, as in [BACKUP-RESTORE.md section 5](BACKUP-RESTORE.md#5-weekly-off-site-copy). A fire or theft destroys the PC and the disks in it.
- Backups contain all business data and the password hashes. Never send them by WhatsApp or email.
- **The backup files are not encrypted.** Whoever holds the USB drive can read everything in them. Protect every backup USB drive with **BitLocker To Go** (right-click the drive, "Turn on BitLocker"; needs Windows Pro) and keep the recovery key on paper, locked away. Without Windows Pro, keep the drive locked away and tell the Master: an encrypted archive is the alternative.
- On an NTFS drive the copy folder is made for SYSTEM and Administrators only. A USB drive formatted FAT or exFAT has no such protection at all.
- The times (23:30, 14 days, weekly off-site copy) are the defaults of open question Q-022. They change only when the owner decides.

**Logs**, for the Master, are in `C:\ITP-ERP\logs` (administrators only):

- `install-…`, `update-…` and `backup-<month>.log`;
- `last-backup.json`;
- `api\supervisor.log`: starts and stops;
- `api\api-<date>.log` and `.err.log`: the ERP program. A new file every day and after every 50 MB; kept 30 days.

They contain no passwords.

## 7. Updating the ERP

The Master gives you a new `.bundle` file and, **separately**, the commit id of the new version. Open PowerShell as administrator and stay in `C:\` (do not `cd` into `C:\ITP-ERP`):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\update.ps1 -Bundle E:\itp-erp-20261220.bundle -ExpectedCommit 0123456789abcdef0123456789abcdef01234567
```

What it does:

1. **While the ERP keeps running** (several minutes):
   - checks that the file carries exactly the named version, and that it is newer than the installed one;
   - prepares the new version in a separate folder (`C:\ITP-ERP\staging`): downloads packages and builds;
   - checks the data the new version needs (read only). If something must be fixed first, for example two names in POS setup that look the same, it lists them and stops with **UPDATE NOT DONE**: open POS setup, rename one of them, then run the update again;
   - makes a backup (**no backup, no update**).
2. **Then the ERP is off for a short time** (usually under a minute):
   - stops the ERP;
   - swaps the folders: the running program becomes `app.previous`, the new one becomes `app`;
   - updates the database (migrations and grants);
   - starts the ERP and checks its health.

Do it when few people are working; anything being typed and not saved at the moment of the stop is lost.

What you see at the end:

- **UPDATE OK**: done. The previous program stays in `app.previous` until the next update.
- **UPDATE NOT DONE**: nothing was changed. The line also says whether the ERP is healthy.
- **UPDATE FAILED - OLD VERSION RUNNING**: the new version did not work. The database was not changed yet, so the previous program was swapped back and started (no download, no rebuild). Tell the Master.
- **UPDATE FAILED - ERP STOPPED**: the new version had already changed the database. The old version is not started on a changed database. The screen shows the name of the backup made just before the update. **Call the Master.** Either the cause is fixed and the update is finished with `-Resume`, or that backup is restored (section 10), which needs your approval.

**Power cut or closed window in the middle of an update:** the ERP does not start by itself afterwards, and `start.ps1` refuses with "An update did not finish". This is on purpose: new program code must not run on a database that was not updated yet. Then:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ITP-ERP\app\deploy\local-server\update.ps1 -Resume
```

finishes the update. `update.ps1 -Rollback` instead goes back to the previous program; it works only while the database was not changed. If unsure, call the Master before either.

**If the update stops because of look-alike names** (POS-3 update and later; pos-3-contract.md 15, item 6 C-e). The update checks POS setup names before it stops the ERP (step "Checking the data for the new version"): two names that differ only in capital letters, spaces (a double space, a no-break space, the Braille blank) or hidden characters are listed (hidden characters shown as `<U+....>`) and the update stops with **UPDATE NOT DONE**; nothing was changed. Open POS setup, rename one of the two, then run the same update again. The same check also stops the POS-3 and POS-4 updates while a **business day is open** ("A business day is open: close it in POS (Business days) before this update"): it is shown under its own heading "A business day is still open in POS"; close the day first, then run the same update again.

Rarely, someone saves a look-alike name in POS setup in the few minutes **between that check and the stop** (while the backup is made). Then the name-key migration (`202612140005_pos_name_key_spaces`) refuses and lists the names. Because it is the **first** new migration of this update, no migration has been applied when it refuses, so `update.ps1` swaps the old program back and starts it: **UPDATE FAILED - OLD VERSION RUNNING**, nothing changed in the database. Rename one of the two names in POS setup and run the same update again. (Had another new migration run before it, the ERP would stay stopped, **UPDATE FAILED - ERP STOPPED**; the Master would fix the name and run `update.ps1 -Resume`. Every update that changes the name key keeps that migration first.)

## 8. Power cut and PC problems

| What happens | What it means | What to do |
|---|---|---|
| Power cut, UPS running | Server, router and WiFi keep running (if they are on the UPS). Staff PCs without a UPS go off. | Nothing. When the power is back, staff open the bookmark again. Everything that was **saved** is safe. Only a form being typed and not yet saved is lost. |
| Long power cut, UPS empty | With the UPS USB cable, Windows shuts down cleanly. Without it, the PC just goes off. PostgreSQL repairs itself at the next start in both cases. | When the power is back, the PC starts by itself (BIOS setting). After 1–3 minutes the database and the ERP run again, without anyone signing in. Open the bookmark, or run `status.ps1`. |
| ERP page does not open | | On the server: run `status.ps1`. It says which part is wrong. Then `start.ps1`. If that does not help, restart the server PC. Then call the Master with the `status.ps1` output. |
| `start.ps1` says "An update did not finish" | A power cut or an error interrupted `update.ps1`. | `update.ps1 -Resume` (finish) or `update.ps1 -Rollback` (go back); see section 7. If unsure, call the Master first. |
| "Live alerts paused", or the bell does not update | The notification worker or the live connection is down. `status.ps1` shows **Worker FAIL**. | `stop.ps1`, then `start.ps1`. |
| Disk almost full | `status.ps1` shows **Disk WARN** | Free space (not in `C:\ITP-ERP` or the backup folder), or tell the Master. |
| No backup last night | `status.ps1` shows **Backup WARN** or **FAIL** | Run `backup-nightly.ps1` and read the message. Is the backup disk there? |
| Bill photos not copied | `status.ps1` shows **Photos WARN** (the database backup itself was written) | Run `backup-nightly.ps1` and read the `PHOTO COPY` line; is the backup disk full? Tell the Master. |
| A link in the photo folder | `status.ps1` shows **Photos WARN** "link(s) inside the photo folder" (or the installer prints the same as WARN) | Nothing in `data\purchaser-photos` should be a junction or symbolic link; the copies skip it (`robocopy /XJ`). Do not delete anything; tell the Master with the path shown. |
| **Server PC broken** (disk dead, PC stolen) | The data is in the backups (second disk, USB copy, the copy at home). Everything entered after the last backup is lost (at most about one day). | Take another PC (one of the other 9 can do it for a while). Install as in section 5 with the same bundle. Restore the newest backup (section 10). In the router, move the address reservation to the new PC, so every bookmark works again. Call the Master. |

## 9. What works on the restaurant network now, and what waits for HTTPS hosting

| Works now, on the LAN (plain `http://`) | Waits until the ERP is online with HTTPS (VPS, ADR-0022 D-02) |
|---|---|
| Everything built so far: store, stock, purchasing, transfers, kitchen demands, counts, users, import | Phone **push notifications when the app is closed** and **Approve from the lock screen**. Browsers allow push only over HTTPS. P1b is built and tested with stubs; real phones need HTTPS. Until then the push keys in `erp.env` stay empty and the Phone notifications screen says so. |
| **Live screens**: lists update by themselves | Installing the ERP as a real phone app (PWA) |
| **In-app notifications**: the bell, and approve inside the app (phone or PC), while the ERP page is open | Using the ERP from outside the restaurant |
| Sign-in, sessions, permissions (plain HTTP on the LAN: the login cookie works without the "Secure" flag; ADR-0014, `AUTH_COOKIE_SECURE=false`) | Customer website and customer app |

On a phone, live alerts arrive while the ERP page is open. When the phone locks or the browser is in the background, they pause. When the page is opened again, everything missed is shown at once.

## 10. Full restore over the real database (needs the owner's approval every time)

> **STOP.** This replaces all data in the ERP with the data in the backup. Everything entered after that backup is lost. Only with the owner's approval for this one time, with the exact backup file named. Best with the Master on a call.

The backup is restored into a **new, separate database** first. The real database is not touched until the restored one has been checked. Then the two are swapped by renaming, and the old one is **kept** under another name.

Use these steps only for a backup made by this installation, or by a later VPS set up the same way: the same database logins `itp_owner` and `itp_runtime`. A backup from the older Docker development setup uses other logins; the Master handles that case.

1. Check the file. Compare `Get-FileHash <file>` with the `.sha256` file next to it (as in [BACKUP-RESTORE.md section 5](BACKUP-RESTORE.md#5-weekly-off-site-copy)). Use only backups from your own folders or your own USB drive.
2. Stop the ERP: `stop.ps1`. It stays stopped until `start.ps1`.
3. Make a backup of the current state anyway: `backup-nightly.ps1`.
4. In PowerShell as administrator, restore into the new database `erp_local_restored`. Use your real file name. No password is asked; the owner login comes from `pgpass.conf`:

   ```powershell
   $pg = 'C:\Program Files\PostgreSQL\17\bin'
   $env:PGPASSFILE = 'C:\ITP-ERP\config\pgpass.conf'
   & "$pg\psql.exe" -h localhost -U itp_owner -d postgres -c "CREATE DATABASE erp_local_restored OWNER itp_owner ENCODING 'UTF8' TEMPLATE template0"
   & "$pg\pg_restore.exe" -h localhost -U itp_owner -d erp_local_restored --no-owner --single-transaction --exit-on-error "D:\ITP-ERP-Backups\itp-erp-erp_local-20261215-233000.dump"
   & "$pg\psql.exe" -h localhost -U itp_owner -d erp_local_restored -v ON_ERROR_STOP=1 -v runtime_role=itp_runtime -v schema_name=public -f C:\ITP-ERP\app\backend\scripts\runtime-grants.sql
   ```

   `pg_restore` must finish without any `error` line. **If it shows an error, stop here.** The real database `erp_local` has not been touched: run `start.ps1` and the ERP works as before. The unfinished `erp_local_restored` stays; tell the Master, who removes it.
5. Check the restored database before using it. The numbers must look like the backup date (not zero):

   ```powershell
   & "$pg\psql.exe" -h localhost -U itp_owner -d erp_local_restored -c "SELECT (SELECT count(*) FROM item_master) AS items, (SELECT count(*) FROM stock_movement) AS movements, (SELECT count(*) FROM app_user) AS users, (SELECT max(name) FROM pgmigrations) AS last_migration"
   ```

6. Swap the databases by renaming. Use today's date in the name of the old one:

   ```powershell
   & "$pg\psql.exe" -h localhost -U itp_owner -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE erp_local RENAME TO erp_local_before_restore_20261216"
   & "$pg\psql.exe" -h localhost -U itp_owner -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE erp_local_restored RENAME TO erp_local"
   & "$pg\psql.exe" -h localhost -U itp_owner -d erp_local -c "GRANT CONNECT ON DATABASE erp_local TO itp_runtime"
   Remove-Item Env:PGPASSFILE
   ```

   If the second command fails, rename the first one back (`ALTER DATABASE erp_local_before_restore_20261216 RENAME TO erp_local`) and call the Master.
7. **Bill photos** (PUR-1, [pur-1-contract.md](pur-1-contract.md) 7.7 point 4), before the ERP starts on the restored database: in PowerShell as administrator run `C:\ITP-ERP\app\deploy\local-server\restore-photos.ps1`. It copies photos that are missing in `C:\ITP-ERP\data\purchaser-photos` back from `<backup folder>\purchaser-photos` (`robocopy /E /XJ /XC /XN /XO /XD _probe`: junctions and symbolic links are never followed or copied), then checks **every** photo row of the restored database: a live file whose SHA-256 differs from its row is moved to `C:\ITP-ERP\data\purchaser-photos-replaced\<date>\` and replaced by the backup copy whose SHA-256 matches. It lists every photo without a matching copy (bring that one from an older USB copy and tell the Master), and applies the photo folder rights again. It ends with **PHOTO RESTORE OK** when every photo matches.
8. `start.ps1`, sign in, and check the item list and the stock screens.
9. **The old database stays** as `erp_local_before_restore_<date>`. Nobody can sign in to it, and it is the way back if the restore turns out to be wrong. Removing it later is a deletion of data: only with the owner's approval, done by the Master.
10. Tell the Master the date, the file and the reason, so that it is recorded.

On a **new PC** (the old one is broken), install as in section 5 first. That creates an empty `erp_local`; then follow the same steps.

## 11. Security in short

- **Plain HTTP on the restaurant network: no encryption.** Passwords, session tokens and pages can be captured or changed by anyone on the same network. The protection until HTTPS is the network itself: the requirements in [section 4](#4-network-who-can-reach-the-erp-fixed-address-bookmarks). Owner acceptance of this risk is pending.
- **Secrets** are generated by the installer and never shown or printed:
  - the login signing key `AUTH_JWT_SECRET` and the two database passwords;
  - they are stored in `C:\ITP-ERP\config\erp.env` and `pgpass.conf`;
  - only SYSTEM and Administrators can open these files, plus LOCAL SERVICE (which runs the ERP) for `erp.env`.
  - Never copy or send these files.
- **The program version is checked.** Installer and update refuse a bundle that does not carry exactly the commit id the Master sent separately.
- **The ERP folder** is created by the installer, owned by Administrators. The account that runs the ERP can read the program and write only its own log folder and its process-id file. It cannot change the program, the settings, the stop file or the install, update and backup records.
- **The database** accepts connections only from the server PC itself (`listen_addresses = 'localhost'`). The ERP uses a login with limited rights (`itp_runtime`, the project's runtime grants). Migrations and backups use the owner login (`itp_owner`, which can create databases, for the restore test). The `postgres` superuser password stays on paper.
- **The ERP program** runs as the built-in low-rights account **LOCAL SERVICE**, not as an administrator.
- **The firewall** opens port 8080 for the Private network profile and the local subnet only.
- **The web page** is sent with a Content-Security-Policy: scripts, styles and connections only from the ERP server itself, and the page cannot be shown inside another site.
- **The health check** `/api/health` needs no login and says only `ok` / `degraded` / `down`. The details (database, worker, notification backlog) are shown only to an Owner, at `/api/health/details`.
- **Backups are not encrypted** (section 6): BitLocker To Go on every backup USB drive.

## 12. Moving to a VPS later

When the owner decides to go online (ADR-0022 D-02; P3 hosting, then P4 sync):

1. On the VPS (Linux), install the same PostgreSQL 17 and Node.js 24, with the same logins `itp_owner` and `itp_runtime`. Add HTTPS (this ends the plain-HTTP risk of section 4) in front of the ERP (a web server or proxy, P3; that is a new component for the owner to approve). Set `AUTH_COOKIE_SECURE=true`. Configure the proxy as `backend/README.md` describes for streams.
2. Stop the local ERP (`stop.ps1`) and make a final backup (`backup-nightly.ps1`).
3. Copy that `.dump` and `.sha256` to the VPS and check the SHA-256.
4. Restore it as in section 10 (same commands on Linux), apply the runtime grants, and start.
5. Staff change their bookmark to the new `https://` address.

It is the same program, database and backup format, so the move is copy + restore, not a rewrite. Phone push and lock-screen approve start working once HTTPS is there.

## 13. What was tested and what was not

**Tested here (Linux, PostgreSQL 16.15, Node.js 24):**

- **Backend:** `npm run typecheck`, `npm run lint`, all unit tests (918) and all integration tests (389). The new unit tests in `backend/tests/unit/local-server.test.ts` cover:
  - web pages, deep links, cache headers, compression and the Content-Security-Policy;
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
  - the page's Content-Security-Policy, and (optional hook, `test/browser-csp-check.py`, Python Playwright) a real browser: sign-in, 15 screens, reload, no policy violation and no page error;
  - the bundle check behind `-ExpectedCommit` (`git bundle list-heads`), and the update flow in Git: staging copy fast-forwarded from the bundle, installed copy untouched, swap by rename;
  - graceful stop by the stop file (exit 0), and a start refused while the stop file exists;
  - backup and restore test with the owner login only;
  - the full-restore procedure of section 10 with the owner login only: restore into a new database, check, swap by renaming, old database kept;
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
- the update's folder swap, the update marker with `-Resume` / `-Rollback`, and the API log rotation;
- owner and permission changes with `icacls`;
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
| (root) | created by `install.ps1` (marker `itp-erp-install.marker`); an existing folder is accepted only with the marker, a trusted owner and no links | owner Administrators, set recursively; SYSTEM and Administrators full; LOCAL SERVICE read |
| `app\` | Git copy of the repository with its builds; explicit permissions inside are reset on every install run | inherited from the root |
| `app.previous\`, `staging\`, `app.failed\` | previous program (rollback), the next version being prepared, a failed new version kept for diagnosis | inherited from the root |
| `config\` | `settings.json` (no secrets), `erp.env`, `pgpass.conf` | LOCAL SERVICE read; `pgpass.conf`: SYSTEM and Administrators only |
| `logs\` | install, update and backup transcripts, `last-backup.json` | SYSTEM and Administrators only |
| `logs\api\` | `supervisor.log`, `api-<date>[-n].log`, `.err.log` | LOCAL SERVICE may write |
| `run\` | `api.pid` (only ever used to find a `node` process) | LOCAL SERVICE may write |
| `control\` | `stop.flag` (`STOP_FILE`), `update-in-progress.json` | LOCAL SERVICE read only |
| backup folder | dumps (`backup.ps1` makes each file readable by its writer; the nightly wrapper adds read for Administrators) | created SYSTEM and Administrators only |
| `data\` | the bill photo folder below (PUR-1) | SYSTEM and Administrators full; LOCAL SERVICE read |
| `data\purchaser-photos\` | bill photos `<YYYY>\<MM>\<photo id>.<jpg/png/webp>` (PUR-1, [pur-1-contract.md](pur-1-contract.md) 7.4, 7.7); about **10 GB a year** at the expected volume, so watch the disk line of `status.ps1` | protected (nothing inherited): SYSTEM and Administrators full; LOCAL SERVICE and the inherited OWNER RIGHTS entry only ReadAndExecute, CreateFiles, CreateDirectories, WriteData, AppendData, WriteAttributes (`Set-ItpPhotoFolderAcl`): the API account **cannot delete, rename away or re-permission** a photo. It could overwrite a file's bytes, but the SHA-256 checked on every serve and in every restore test catches that, and the backup mirror is never overwritten. Re-running the installer keeps the folder and its files and applies the rights again; its owner reset makes Administrators the owner of the photos, which is harmless |
| `data\purchaser-photos\_probe\` | the health check's probe file only (created, fsynced and removed at start and for `/api/health/details`); never a photo, never served, excluded from every photo copy | its own protected rights (nothing inherited): SYSTEM and Administrators full; LOCAL SERVICE on the folder itself only ReadAndExecute and CreateFiles (no Delete: it can neither remove nor rename `_probe`, nor create a subfolder), and Modify only through an inherit-only `(OI)(IO)` entry, i.e. on the files created inside (it writes and removes its probe file) |
| `<backup folder>\purchaser-photos\` | the photo mirror of the nightly backup (and `<copy folder>\purchaser-photos\` on the USB drive): only new files are copied, an existing file is **never overwritten** (`robocopy /E /XJ /XC /XN /XO /XD _probe`; junctions and symbolic links are never followed or copied, and the installer and `status.ps1` report any link inside the photo folder), nothing is deleted, never pruned by retention (dumps of the last 14 days reference photos of any age) | like the backup folder |

**The Master verifies the photo folder rights on the server PC before the trial** (not testable without Windows): `icacls C:\ITP-ERP\data\purchaser-photos` and `icacls` of a photo the API wrote, then, as LOCAL SERVICE (e.g. `psexec -u "NT AUTHORITY\LocalService"`), a delete, a rename and an `icacls /grant` on that photo, which must all fail; and `icacls C:\ITP-ERP\data\purchaser-photos\_probe` shows LOCAL SERVICE `(RX,WD)` on the folder and `(OI)(IO)(M)` for its files, and a delete or rename of `_probe` itself as LOCAL SERVICE fails.

**API settings** (`erp.env`, read with `node --env-file`):

- `DATABASE_URL`: the runtime login.
- `AUTH_JWT_SECRET`: generated, 96 hex characters.
- `AUTH_COOKIE_SECURE=false`: plain HTTP on the LAN (ADR-0014). It becomes `true` with HTTPS.
- `HOST=0.0.0.0`: new; the default stays `127.0.0.1`.
- `PORT`.
- `FRONTEND_DIST`: new. An absolute path; the API then serves the built web app.
- `STOP_FILE`: new. An absolute path; the API shuts down in order when the file appears, because Windows gives a background process no SIGTERM.
- `PURCHASER_PHOTO_DIR=C:\ITP-ERP\data\purchaser-photos` (PUR-1): the bill photo folder, written by the installer. When it is missing or unsafe the API still starts, only the photo routes answer 503, and `GET /api/health/details` shows `photo_storage: "missing" | "not_writable" | "unsafe"` and `photo_integrity` (photos whose file no longer matches its SHA-256). The `PURCHASER_PHOTO_*` limits keep their defaults ([pur-1-contract.md](pur-1-contract.md) 7.6); a value above the database ceiling stops the start with a clear message.
- `NODE_ID=main`, `NOTIFICATION_WORKER=on`.
- The other `AUTH_*` and `LIVE_*` settings keep their defaults (owner rules, ADR-0014).
- Phone push (P1b): `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` are written **empty** by the installer, so push is off (the API starts normally and the Phone notifications screen says "Not set up on the server yet"). Leave them empty on the plain-HTTP LAN: browsers allow push only over HTTPS. When HTTPS is on, the Master runs `npm run push:keys` once in the backend folder, puts the three values into `erp.env`, and restarts the ERP; the private key is a secret like the others in that file and is backed up with them. The other `PUSH_*` and `AUTH_APPROVAL_PHONE_*` settings keep their defaults ([notifications-p1b-contract.md](notifications-p1b-contract.md)). An installation made before P1b has no such lines; that is the same as empty.
- The web app also brings a service worker (`/sw.js`) and a web app manifest (P1b). The API serves them as ordinary root files (`no-cache`, scope `/`); the page's policy names them (`worker-src 'self'`, `manifest-src 'self'`). On plain HTTP the browser does not register the worker (it needs HTTPS or localhost) and the app works exactly as before.

**Serving** (`backend/src/http/static-frontend.ts`, no new dependency):

- GET and HEAD outside `/api`.
- Files inside `FRONTEND_DIST` only: `..`, encoded slashes, NUL, dot-files and links leading outside are refused.
- Paths without an extension get `index.html` (the app's router); a missing file with an extension is a 404.
- `/assets/*`: `public, max-age=31536000, immutable`; everything else: `no-cache`.
- `nosniff`; `X-Frame-Options: DENY` and `Referrer-Policy: same-origin` on the page.
- `Content-Security-Policy` on the page: `default-src 'self'`; `script-src 'self'` plus the SHA-256 of each inline script in the built `index.html` (the theme script), computed at start; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data: blob:`; `font-src 'self' data:`; `connect-src 'self'`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `frame-ancestors 'none'`. Checked in a real browser (sign-in, 15 screens, reload) with no violation.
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
  - runs `run-api.ps1`, which restarts `node` after 5 s, backing off up to 60 s;
  - does not start while `control\stop.flag` or `control\update-in-progress.json` exists (only an administrator's `start.ps1` / `update.ps1` clears them); `stop.ps1` also disables the task.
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

**Update** (`update.ps1 -Bundle <file> -ExpectedCommit <40 hex>`):

1. `git bundle list-heads`: the branch head must equal `-ExpectedCommit`; `git bundle verify`.
2. The working tree must be clean, on the installed branch.
3. `git clone --no-hardlinks` of `app` into `staging`; `fetch` from the bundle; the new commit must equal `-ExpectedCommit` and descend from the old one; `merge --ff-only`.
4. `npm ci --ignore-scripts --prefer-offline` and both builds in `staging`. The ERP is still running.
4a. `staging\backend\scripts\pre-update-check.sql` through `psql` as the owner (read only; skipped when the file is missing); any output line stops the update before anything is changed (pos-2-contract.md 20).
5. Backup; `pgmigrations` row count noted.
6. `control\update-in-progress.json` (old and new commit, backup file, migration count); stop and disable.
7. Rename `app` to `app.previous` and `staging` to `app`.
8. Migrate as the owner, then grants.
9. Start; health `ok` within 120 s; marker removed.

Rollback: only while the `pgmigrations` row count is unchanged. `app` becomes `app.failed`, `app.previous` becomes `app`, grants, start, health; no `npm ci`, no build. Otherwise the ERP stays stopped, the marker stays and the pre-update backup is named. `-Resume` finishes from the marker (swap if still needed, migrate, grants, start); `-Rollback` runs the rollback by hand. `install.ps1` and `start.ps1` refuse while the marker exists.

**Installer re-run:** values in `settings.json` are kept unless their parameter is passed (`$PSBoundParameters`); the database name can never change.

**Linux equivalent** (CI and agents):

```text
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres [PGPASSWORD=...] deploy/local-server/test/smoke-local-server.sh [--skip-build] [--keep]
node deploy/local-server/test/check-powershell.mjs
```

The smoke test needs a disposable PostgreSQL server where it may create, and afterwards drop, `itp_smoke_<random>_test` and two `itp_smoke_*` roles. The first Owner is created with `test/smoke-owner.mts`, which uses the same `createOwnerAccount()` as `npm run user:create-owner` (the real command needs an interactive terminal). It refuses any database not ending in `_test`.
