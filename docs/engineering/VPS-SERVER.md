# The ERP on a VPS

Decision: [ADR-0028](../decisions/ADR-0028-two-servers-one-writer.md). Sync stage 1 of the Project doc `claude/TWO-SERVER-SYNC-PLAN.md`. Scripts: `deploy/vps/`.

**What this stage is:** the whole ERP on one VPS, open from anywhere over HTTPS, with **dummy data only** (owner, 2026-12-26). It is not connected to a restaurant server yet; the live copy is stage 3. Real data waits for the owner's own VPS.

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
2. builds it while the ERP keeps running, as a user that can read no password;
3. when the version changes the database: makes a backup, restores it into a separate database and tries the changes there first;
4. stops the ERP, makes another backup, changes the database, starts the new version, checks its health;
5. when anything fails after the stop, puts the previous version **and its data** back by itself.

| Situation | What to do |
|---|---|
| The new version works but nobody likes it, no database change in it | `itp-erp rollback` |
| The same, with a database change in it | `itp-erp rollback --restore-data`: the data goes back to the moment of the deploy; later entries are kept in a separate database `..._kept_...`. Owner's yes first |
| Power cut during a deploy | The ERP waits instead of starting with a half-changed database. `itp-erp recover` |

`itp-erp auto on` installs a new `release-YYYYMMDD-n` tag from main by itself, looking every 5 minutes. **It is off**: AGENTS.md asks for the owner's yes for every deployment until he decides otherwise. A release that failed once is not tried again.

Database `..._kept_...` and the dumps in `/var/backups/itp-erp/deploy` hold old data. Removing a kept database is a deletion: owner's approval.

## 5. Not here yet

- Encrypted backups and a copy outside the VPS (stage 5). With dummy data nothing is lost by waiting.
- The lock after 5 wrong passwords is per user name. On the internet anyone who knows a user name can keep it locked (open decision B5). Decide it before real data.
- Phone push: put the output of `npm run push:keys` into `/etc/itp-erp/erp.env` and restart (`systemctl restart itp-erp`).
- Alerts when the VPS itself is down (stage 3).

## 6. Test

`deploy/vps/test/fake-vps.sh` builds a throw-away "VPS" in Docker, installs with the real script and checks the installation, sign-in, backup, a good version, a version that does not build, one whose database change fails, one that changes the database and then does not start, an interrupted deploy (staged: the marker of an unfinished deploy, a damaged database, then a restart), a new release by itself, and going back.

What it cannot show: a public certificate, the provider's network and firewall, and real load.

## 7. Where things are

| Path | Holds |
|---|---|
| `/opt/itp-erp/releases/<commit>`, `current` | the last programs; the one in use |
| `/etc/itp-erp` | settings and secrets, root only. Never copy, send or commit |
| `/var/lib/itp-erp/bill-files` | bill files |
| `/var/backups/itp-erp` | nightly backups; `deploy/` the ones before each deploy (30 days) |
