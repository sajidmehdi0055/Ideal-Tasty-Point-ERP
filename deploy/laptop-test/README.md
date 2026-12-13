# Test copy of the ERP on your own laptop

This runs a **separate test copy** of the ERP on your Windows laptop, at
**http://localhost:3100**. It is not the restaurant server install (that is
`deploy/local-server`, see `docs/engineering/LOCAL-SERVER.md`).

- It uses its own database **`itp_test`** inside the same Docker PostgreSQL you already have.
  Your real database **`erp_local` is never touched**: the script refuses any other database name.
- It does not read `backend/.env`. Its own settings, passwords and secrets are made on the first
  run and kept in `deploy/laptop-test/.local/` (ignored by Git, readable only by your Windows user).
  Nothing secret is shown on screen.
- It installs nothing on Windows. If Node.js 24, Git or Docker is missing, it tells you what to install and stops.
- Untracked files (your notes, `Claude outputs/`, `backend/tmp/`) are left alone. It never resets or deletes files.

## What you need

- **Git for Windows**.
- **Node.js 24 LTS** (Windows Installer .msi, 64-bit, from https://nodejs.org/en/download).
  The script checks the version and stops if it is not 24.
- **Docker Desktop** running, with the PostgreSQL from `backend/compose.yaml` (the one you already use).
- Internet for the first run (code update and packages).

## First time

Open **PowerShell** (normal window, not "Run as administrator", not PowerShell ISE) and run:

```powershell
cd "C:\Users\sajid mehdi\Documents\Ideal-Tasty-Point-ERP"
git pull --ff-only origin main
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\laptop-test\test-laptop.ps1
```

The `git pull` is needed only this first time, to get the script itself. After that the script updates the code by itself.

What happens, step by step:

1. Checks Git, Node.js 24, Docker and the PostgreSQL container (starts it if it is stopped; your data stays as it is), and that port 3100 is free.
   *Roman Urdu: Pehle script check karti hai ke Git, Node 24 aur Docker theek hain. Kuch missing ho to batati hai aur ruk jati hai.*
2. Updates the code from GitHub (`git fetch` + fast-forward only). If you changed any ERP file yourself, it stops and does not update.
   *Roman Urdu: GitHub se naya code leti hai. Agar aap ne code ki koi file badli hai to update nahi karti, sirf batati hai.*
3. Makes the test settings and random passwords (first run only; later runs reuse them).
   *Roman Urdu: Test ke liye alag password aur settings banti hain, screen par kabhi nazar nahi aate.*
4. Makes the test database `itp_test` and its two logins in Docker PostgreSQL.
   *Roman Urdu: Alag test database `itp_test` banta hai. Asli `erp_local` ko haath bhi nahi lagta.*
5. Installs the packages (`npm ci`), only when they changed.
   *Roman Urdu: Zaroori packages install hote hain (pehli dafa kuch minute lagte hain).*
6. Brings the test database up to date (migrations and permissions).
   *Roman Urdu: Test database ko naye version ke mutabiq update kiya jata hai.*
7. First run only: asks **"Create the Owner login?"** - type `y`, then choose a username and a **test password** (typed hidden; not your real password).
   Then asks **"Load the demo data?"** - type `y` to get sample items, suppliers and locations.
   *Roman Urdu: Pehli dafa Owner ka username aur test password khud type karein (password nazar nahi aata). Phir demo data ke liye `y` dabayein.*
8. Builds the app.
   *Roman Urdu: App tayyar (build) hoti hai.*
9. Starts it. When you see **"Open http://localhost:3100 - press Ctrl+C to stop"**, open that address in Chrome or Edge and sign in with the Owner login.
   *Roman Urdu: Browser mein http://localhost:3100 kholein aur Owner login se sign in karein. Band karne ke liye PowerShell mein Ctrl+C dabayein.*

## Next times

Same command again. It updates the code, updates the test database, builds and starts. Your test data stays.

```powershell
cd "C:\Users\sajid mehdi\Documents\Ideal-Tasty-Point-ERP"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\laptop-test\test-laptop.ps1
```

*Roman Urdu: Har dafa yehi command chalayein. Test data mehfooz rehta hai.*

If it says "This test script itself was updated", just run the same command once more.

## Options

| Option | What it does |
|---|---|
| `-Port 3200` | Use another port (default 3100; 3000 stays free for development). |
| `-NoStart` | Do everything but do not start the ERP. |
| `-Reset` | Delete the **test** database `itp_test` and start fresh (you must type `DELETE TEST`). Never touches `erp_local`. |
| `-LoadDemo` | Load the demo data (or create the Owner login) later. |
| `-SkipUpdate` | Do not fetch new code (e.g. no internet). |
| `-CleanInstall` | Reinstall the packages even if nothing changed. |

Example: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\laptop-test\test-laptop.ps1 -Reset`

## If something stops

The script prints **STOPPED:** and the reason in red, and what to do. Common ones:

- *Node.js vXX is installed, but the ERP needs Node.js 24* - install Node.js 24 LTS, open a new PowerShell window, run again.
- *Docker Desktop is not running* - start Docker Desktop, wait for "Engine running", run again.
- *Some files that belong to the ERP code were changed* - your own edits block the update; ask the Master, or use `-SkipUpdate`.
- *Port 3100 is already in use* - the test copy is probably open in another window; close it or use `-Port 3200`.
- *npm ci ... EPERM* - close other windows that run the ERP (`npm run dev`), then run again.

*Roman Urdu: Agar laal rang mein "STOPPED" aaye to neeche likhi hidayat parhein, ya Master ko screenshot bhej dein.*
