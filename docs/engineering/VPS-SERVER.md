# The ERP on a VPS

Decision: [ADR-0028](../decisions/ADR-0028-two-servers-one-writer.md). Sync stage 1 of the Project doc `claude/TWO-SERVER-SYNC-PLAN.md`. Scripts: `deploy/vps/`.

**What this stage is:** the whole ERP on one VPS, open from anywhere over HTTPS, with **dummy data only** (owner, 2026-12-26). It works alone. Section 5a turns it into the live copy of a restaurant server (stage 3); the safe way between the two servers (stage 2) is not built yet. Real data waits for the owner's own VPS.

> Tested on a throw-away Ubuntu 24.04 machine in Docker (section 6). **It has not run on a real VPS yet.**

## 1. What runs on the VPS

| Part | Job |
|---|---|
| Caddy | The only program open to the internet (ports 80 and 443). Gets and renews the HTTPS certificate by itself |
| ERP (Node.js 24) | API, notification worker and web pages on 127.0.0.1:8080, as the low-rights user `itp`; starts at boot, starts again after a crash |
| PostgreSQL 17 | Database `erp_demo`, reachable from this server only |
| Backup | Every night at 03:00 into `/var/backups/itp-erp`, kept 7 days, on the VPS itself |
| Security updates | Ubuntu, PostgreSQL's and Caddy's own repositories follow `apt upgrade`; Ubuntu's security updates install by themselves |

New software for the owner's approval: Caddy (web server with automatic HTTPS, free, open source). No new npm package.

## 2. Before the installation

1. The VPS is **empty**: Ubuntu 24.04 (22.04 also works), 64-bit, at least 2 GB memory (4 GB is better) and 20 GB disk. The installer refuses a server where something already answers on port 80, 443 or 5432.
2. The name `erp.idealtastypoint.com` points to it: a DNS **A record** with the VPS's IP address. Without it there is no certificate. The website and the HRMS are not touched.
3. The Master can sign in to the VPS as root. Best with a key; a password never goes into a chat.
4. If the VPS had another user before: reinstall Ubuntu in the provider's panel first, so that no old account or program stays.

## 3. Installation

```
git clone https://github.com/sajidmehdi0055/Ideal-Tasty-Point-ERP.git /root/itp-src
cd /root/itp-src && git checkout <commit id>
bash deploy/vps/install.sh --domain erp.idealtastypoint.com --commit <commit id> [--unmerged]
itp-erp create-owner
itp-erp demo <owner username>
itp-erp secure-ssh on
itp-erp status
```

- `--unmerged` is needed while the version is not on main yet. It works only with a database named `..._demo` or `..._test`.
- If it stops, it says why. Fix that and run the same command again; it keeps the database, the passwords and the settings.
- `secure-ssh on` refuses without a key, and asks for a successful sign-in with the key in a second window first.

## 4. New versions and going back

`itp-erp deploy <commit>` or `itp-erp deploy release-20261226-1`:

1. takes the version from GitHub; only a commit on main (see `--unmerged`);
2. builds it while the ERP keeps running, as a user (`itp-build`) that gets no password. Only the packages and the built program are taken from there; everything else of a version comes from Git again, unpacked by root. The database is changed as another user (`itp-db`). So a bad package cannot become root; it could still reach the database, because the ERP and its migrations run with it;
3. when the version changes the database: makes a backup, restores it into a separate database and tries the changes there first;
4. stops the ERP, makes another backup, changes the database, starts the new version, checks its health;
5. when anything fails after the stop, puts the previous version **and its data** back by itself.

| Situation | What to do |
|---|---|
| The new version works but nobody likes it, no database change in it | `itp-erp rollback` |
| The same, with a database change in it | `itp-erp rollback --restore-data`: the data goes back to the moment of the deploy; later entries are kept in a separate database `..._kept_...`. Owner's yes first |
| Power cut during a deploy | The ERP waits instead of starting with a half-changed database. `itp-erp recover` |

`itp-erp auto on` installs a new `release-YYYYMMDD-n` tag from main by itself, looking every 5 minutes. **It is off**: AGENTS.md asks for the owner's yes for every deployment until he decides otherwise. A release that failed once is not tried again.

**Test servers and migration numbers.** A test server also runs versions that are not merged, so it can have run a change under a number that is different on main. `RENUMBERED` in `itp-erp` lists such changes; a deploy renames them in the database's own list, so they do not run twice (PKQ-327). On a `_demo` / `_test` database a lower number may arrive after a higher one; everywhere else that stops the update. A renumbered version must be deployed with its own `itp-erp`, because the installed one does not know the new name: `cd /root/itp-src && git checkout <commit> && bash deploy/vps/itp-erp deploy <commit> --unmerged`.

Database `..._kept_...` and the dumps in `/var/backups/itp-erp/deploy` hold old data. Removing a kept database is a deletion: owner's approval.

**Once, on a server that already has a discount and is older than migration 202612310755:** `itp-erp deploy` stops at "the database changes failed on the copy", nothing is changed. The old function `pos_discount_amount` cannot be restored from a backup. Correct it first, then deploy again (`DB` is the database of the server, for the test server `erp_demo`):

```
sudo -u postgres psql -d DB -c "ALTER FUNCTION public.pos_discount_amount(numeric, text, numeric) SET search_path = public, pg_temp"
```

## 5. Not here yet

- Encrypted backups and a copy outside the VPS (stage 5). With dummy data nothing is lost by waiting.
- **Before real data:** the connection between the two servers must be encrypted (tunnel of stage 2, or `sslmode=require`); a copy of a real restaurant database is not a test server any more, so `--unmerged` is refused there.
- The lock after 5 wrong passwords is per user name. On the internet anyone who knows a user name can keep it locked (open decision B5). Decide it before real data.
- Phone push: put the output of `npm run push:keys` into `/etc/itp-erp/erp.env` and restart (`systemctl restart itp-erp`).
- An alarm when the VPS itself is down.

## 5a. The live copy (stage 3)

On the restaurant server, once (PostgreSQL superuser; `wal_level = logical` needs a restart of the database service):

```
psql -d erp_local -v publication=itp_copy -v schema_name=public -f backend/scripts/sync/source.sql
CREATE ROLE itp_sync LOGIN REPLICATION PASSWORD '...';  GRANT pg_read_all_data TO itp_sync;
ALTER SYSTEM SET max_slot_wal_keep_size = '20GB';
```

and `SYNC_ROLE=source` in its `erp.env` (it then writes the heartbeat). On the VPS: `itp-erp copy start`.

| Command | Does |
|---|---|
| `itp-erp copy start` | Takes everything into a new database, compares every table, then switches. The VPS's own (dummy) database stays, unused |
| `itp-erp copy rebuild` | The same again. The old copy answers until the new one is right |
| `itp-erp copy check` | Row counts of every table at both ends. Runs every night after the backup; `status` shows a difference |
| `itp-erp deploy ...` | On a copy: program and copy change together. The restaurant must have the version first |

- What the owner sees: a bar on every screen, "Live · Aakhri update: abhi" or "Dukaan ka server abhi juda nahi. Aakhri update: 12 minute pehle". The restaurant's own screens never show it.
- Buttons that save are still visible on the copy; pressing one answers that this copy only shows. Stage 4 sends such changes to the restaurant.
- "Devices and logins" on the copy lists the logins of the VPS, not the restaurant's. Bill files are not copied yet (stage 5): their rows are there, the pictures are not.
- After `max_slot_wal_keep_size` of changes without a connection the restaurant stops keeping them, to protect its disk; then `copy rebuild` is needed.
- The nightly check compares numbers of rows, not their content.

Tests: `backend/tests/integration/sync-3-live-copy-postgres.test.ts` (two PostgreSQL servers; every list and report compared between restaurant and copy) and section 6.

## 6. Test

`deploy/vps/test/fake-vps.sh` builds a throw-away "VPS" in Docker, installs with the real script and checks the installation, sign-in, backup, a good version, a version that does not build, one whose database change fails, one that changes the database and then does not start, an interrupted deploy (staged: the marker of an unfinished deploy, a damaged database, then a restart), a new release by itself, and going back; then the live copy against a second database server: a wrong password, a change arriving, the restaurant going away and coming back, a damaged copy found and repaired, and a release that changes the database.

What it cannot show: a public certificate, the provider's network and firewall, and real load.

## 7. Where things are

| Path | Holds |
|---|---|
| `/opt/itp-erp/releases/<commit>`, `current` | the last programs; the one in use |
| `/etc/itp-erp` | settings and secrets, root only. Never copy, send or commit |
| `/var/lib/itp-erp/bill-files` | bill files |
| `/var/backups/itp-erp` | nightly backups; `deploy/` the ones before each deploy (30 days) |

## Guessed prices (test server only)

`itp-erp demo-prices <owner username>` (PKQ-326) makes a backup and then sets the prices of `backend/demo-data/prices.csv` as "default price" on the dummy stock items that have none. `itp-erp demo` includes it. The change goes through the item service as that Owner, so it is checked and audited; a price that is already there stays, and after a receipt the average cost is used instead (the guess stays in that average for the stock that was already there). It refuses a database not named `..._demo` / `..._test`, and a live copy.

## Test login buttons (test server only)

Owner request 2026-12-28: test every role without typing passwords. `itp-erp test-login on` sets `TEST_OWNER_LOGIN=on` and restarts the ERP; `itp-erp test-login off` ends it. `itp-erp status` warns while it is on.

- In a browser where an Owner signs in with his password, a list of all active users appears; a click opens that user without a password and without the forced first password change. "Login badlein" at the right edge of every screen brings the list back. "Log out" closes it in that browser.
- The browser keeps a signed cookie for 30 days (`identity/test-unlock.ts`). It ends when that Owner's password changes, when he is switched off or no longer an Owner, or with `test-login off`. To everybody else the routes answer 404.
- **Lost device or shared browser: change that Owner's password.** "Sign out everywhere" ends logins, not the cookie, and `test-login off` followed by `on` lets old cookies work again.
- One browser profile holds one login: a second tab is the same user, and an old tab whose user was changed elsewhere goes to the sign-in page. For several users at once: one profile (or private window) each. `test-login off` does not end logins that are already open.
- Whoever has an Owner's password can open every user. Each such login is in the log (`quick_test_login`, `unlocked_by`).
- The ERP does not start with it on a database not named `..._demo` / `..._test`, nor on a live copy; becoming a copy removes the setting. The older `TEST_QUICK_LOGIN` (laptop, no password at all) stays loopback only.
