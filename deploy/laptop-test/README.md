# Test copy of the ERP on your own laptop

This runs a **separate test copy** of the ERP on your Windows laptop, at
**http://127.0.0.1:3100**. It is not the restaurant server install (that is
`deploy/local-server`, see `docs/engineering/LOCAL-SERVER.md`).

- It uses its own database **`itp_test`** inside the same Docker PostgreSQL you already have.
  Your real database **`erp_local` is never touched**: the script refuses any other database name.
- It does not read `backend/.env`. Its own settings, passwords and secrets are made on the first
  run and kept in `deploy/laptop-test/.local/` (ignored by Git, readable only by your Windows user).
  Nothing secret is shown on screen.
- It installs nothing on Windows. If Node.js 24, Git or Docker is missing, it tells you what to install and stops.
- Untracked files (your notes, `Claude outputs/`, `backend/tmp/`) are left alone, and Git never resets anything.
  But some folders are **shared with your development setup** and are replaced: `npm ci` deletes and
  reinstalls `backend\node_modules` and `frontend\node_modules`, and the builds overwrite `backend\dist`
  and `frontend\dist`. (The only file the script itself deletes is `.local\setup-done.stamp`, with `-Reset`.)
  *Roman Urdu: `npm ci` backend aur frontend ke `node_modules` folder mita kar dobara install karta hai, aur build `dist` folders ko badal deti hai; yeh folders aap ke development setup ke saath shared hain.*
- Use **http://127.0.0.1:3100**, not `http://localhost:3100`. The browser keeps the sign-in cookie per
  host name, not per port, so a test copy on `localhost:3100` and your development copy on `localhost`
  would sign each other out. With `127.0.0.1` the test sign-in stays separate.
  *Roman Urdu: localhost ki jagah 127.0.0.1 istemal karein, taake test ka sign-in development copy se alag rahe.*
- The Purchaser module was removed (owner decision 2026-12-15): the script no longer creates a bill photo folder.
  An old `%LOCALAPPDATA%\ITP-ERP-Test\photos` folder from an earlier run is not touched; delete it yourself if you want.
  *Roman Urdu: Purchaser module hata diya gaya hai; purana `%LOCALAPPDATA%\ITP-ERP-Test\photos` folder aap khud mita sakte hain.*
- If your `Documents` folder is synced to **OneDrive**, the folder `deploy/laptop-test/.local/`
  (test-only passwords and secrets) is synced to OneDrive too. They are test-only, never your real ones.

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
git switch main
git pull --ff-only origin main
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\laptop-test\test-laptop.ps1
```

`git switch main` makes sure you are on the main branch. The `git pull` is needed only this first time, to get the script itself. After that the script updates the code by itself.

What happens, step by step:

1. Checks Git, Node.js 24, Docker and the PostgreSQL container (starts it if it is stopped; your data stays as it is), and that port 3100 is free.
   If there is no PostgreSQL container at all, it stops: start it the way you normally do (`cd backend; docker compose up -d`), then run again.
   *Roman Urdu: Pehle script check karti hai ke Git, Node 24 aur Docker theek hain. Kuch missing ho to batati hai aur ruk jati hai.*
2. Updates the code from GitHub (`git fetch` + fast-forward only). If you changed any ERP file yourself, it stops and does not update.
   *Roman Urdu: GitHub se naya code leti hai. Agar aap ne code ki koi file badli hai to update nahi karti, sirf batati hai.*
3. Makes the test settings and random passwords (first run only; later runs reuse them).
   *Roman Urdu: Test ke liye alag password aur settings banti hain, screen par kabhi nazar nahi aate.*
4. Makes the test database `itp_test` and its two logins in Docker PostgreSQL.
   *Roman Urdu: Alag test database `itp_test` banta hai. Asli `erp_local` ko haath bhi nahi lagta.*
5. Installs the packages (`npm ci`), only when they changed. This replaces `backend\node_modules` and `frontend\node_modules`.
   *Roman Urdu: Zaroori packages install hote hain (pehli dafa kuch minute lagte hain).*
6. Brings the test database up to date (migrations and permissions).
   *Roman Urdu: Test database ko naye version ke mutabiq update kiya jata hai.*
7. Whenever the test database has no Owner: asks **"Create the Owner login?"** - type `y`, then choose a username and a **test password** (typed hidden; not your real password).
   Then, on a new test database or until this step has once finished, asks **"Load the demo data?"** - type `y` to get sample items, suppliers and locations.
   *Roman Urdu: Pehli dafa Owner ka username aur test password khud type karein (password nazar nahi aata). Phir demo data ke liye `y` dabayein.*
8. Builds the app (overwrites `backend\dist` and `frontend\dist`).
   *Roman Urdu: App tayyar (build) hoti hai.*
9. Starts it. When you see **"Open http://127.0.0.1:3100 - press Ctrl+C to stop"**, open that address in Chrome or Edge and sign in with the Owner login.
   *Roman Urdu: Browser mein http://127.0.0.1:3100 kholein aur Owner login se sign in karein. Band karne ke liye PowerShell mein Ctrl+C dabayein.*
   **Quick login (test copy only):** the login page shows a red "TEST COPY - quick login" box with one button per active user (grouped by role); click a name to sign in as that user without a password, and the first-password-change screen is skipped for these quick sign-ins. The restaurant server never has this: the API refuses `TEST_QUICK_LOGIN` unless it runs on 127.0.0.1 with `NODE_ID=laptop-test` and a `_test`/`_demo` database.
   *Roman Urdu: Test copy mein login page par har user ka button hota hai; naam par click karein aur bina password ke usi user se login ho jayega. Yeh sirf test copy mein hai, asli restaurant server par yeh kabhi nahi chalta.*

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
| `-Reset` | Delete the **test** database `itp_test` (and `.local\setup-done.stamp`) and start fresh (you must type `DELETE TEST`). Never touches `erp_local`. |
| `-LoadDemo` | Load the demo data later. |
| `-LoadDemoStaff` | Add 27 dummy staff logins and dummy POS data (see below). |
| `-SkipUpdate` | Do not fetch new code (e.g. no internet). |
| `-CleanInstall` | Reinstall the packages even if nothing changed. |

Example: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\laptop-test\test-laptop.ps1 -Reset`

## Demo staff and POS data (`-LoadDemoStaff`)

To try every screen (cashier, kitchen, department screens, store, delivery), run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\laptop-test\test-laptop.ps1 -LoadDemoStaff
```

- It needs an Owner and the demo data (add `-LoadDemo` if the demo data was never loaded).
- It asks twice, hidden, for **one test password for all 27 demo staff** (not a real password).
  The password is used only for that one command; it is never stored or shown.
- It adds 27 dummy staff: 3 Manager, 8 Cashier, 4 Store Keeper, 6 Kitchen (Upper / Lower Kitchen)
  and 6 department screens (BBQ, Karahi & Handi, Fast Food, Chinese, Drinks, Desserts).
  The list of usernames is printed at the end. Each staff login must choose a new password at the first sign-in.
- It also adds dummy POS data: the 6 departments, 7 menu categories, 30 menu items with sizes and prices,
  2 add-on groups, 3 POS counters, 10 tables, 5 delivery areas, 6 riders, 5 credit (udhaar) customers, 200 ordinary customers with dummy Karachi addresses (in the customer note),
  and the payment methods Card, JazzCash and Easypaisa (Cash and Credit are added by themselves).
- Running it again adds nothing new. Recipes are not added (they need Owner approval in the app).

*Roman Urdu: `-LoadDemoStaff` se 27 dummy staff (har role ke saath) aur POS ka dummy data (menu, tables, riders, customers) ban jata hai. Sab staff ke liye ek hi test password do dafa type karein (asli password nahi); pehli dafa sign in par har staff naya password chunega.*

## If something stops

The script prints **STOPPED:** and the reason in red, and what to do. Common ones:

- *Node.js vXX is installed, but the ERP needs Node.js 24* - install Node.js 24 LTS, open a new PowerShell window, run again.
- *Docker Desktop is not running* - start Docker Desktop, wait for "Engine running", run again.
- *Some files that belong to the ERP code were changed* - your own edits block the update; ask the Master, or use `-SkipUpdate`.
- *Port 3100 is already in use* - the test copy is probably open in another window; close it or use `-Port 3200`.
- *npm ci ... EPERM* - close other windows that run the ERP (`npm run dev`), then run again.

*Roman Urdu: Agar laal rang mein "STOPPED" aaye to neeche likhi hidayat parhein, ya Master ko screenshot bhej dein.*
