# Current Handoff — Phase P1b phone push, lock-screen Approve, approval-phone sessions — fast-forwarded to main c737059, NOT pushed

Date: 2026-12-10. Branch `feat/notifications-p1b` (from main 1a575a0, merged with main 23b02d1). Authority: owner decisions Q-044 (notifications design §15 / §15.1, ADR-0014 approval-phone update). Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; additive migrations `202612110020` approval-phone session and `202612110030` push, not run on any real database).

## What

- Web Push with VAPID using node:crypto only; endpoint allow-list; short lock-screen text; delivery loop; lock-screen Approve by single-use 15-minute token (hash stored, bound to user + session + device + decision; wrong-device attempts audited and not consuming); Reject and iPhone open the app.
- Approval-phone session class (Owner / Manager + subscription with screen-lock tick; 12 h idle, 7 days; fallback); Users → Devices with End session (also expired logins that still receive alerts); demand lines show "from phone notification" (device name only for `users.manage`).
- Service worker and manifest served by the API (CSP `worker-src` / `manifest-src`); push off unless VAPID keys are set (`npm run push:keys`; never commit keys). **Push stays off on the LAN; real phones need HTTPS (P3)** — checklist in docs/engineering/notifications-p1b-contract.md ("BLOCKED until P3").
- Ledger bar wording "N new changes". **Upgrade:** re-run `runtime-grants.sql`.

## Verification

Backend 57 files / 1355 tests; frontend 879; Linux smoke test 22 checks; Chromium e2e 18 / 18 with a push-service stub; reference docs up to date; upgrade from main 23b02d1 with demo data, Down / Up verified.

## Independent review

- Security PASS WITH NOTES on 6c0ffe2 → fixed, **PASS** on c737059 (two frontend items taken from the summary, verified live by QA where noted below).
- QA PASS WITH NOTES on 6c0ffe2 → fixed, **PASS** on c737059. Covered only by the builder's integration tests, not reproduced live: Kitchen scope at send time, limiter eviction, notifications closed on logout.

## In progress / next

1. POS + Kitchen screen + Purchaser plan approved 2026-12-10 (plan v0.2, ADR-0023); POS-1 being built. Open: PKQ-02, PKQ-05 to PKQ-16, PKQ-26.
2. Owner: acceptance of the plain-HTTP risk before installation (customers get no WiFi, 2026-12-10).
3. Deliver main to the owner's computer when the desktop app is connected (last delivered: 9648e09).

---

## Previous handoff — ADR-0022 local server first + Windows local-server package — fast-forwarded to main 6855479, NOT pushed

Date: 2026-12-10. Branch `feat/local-server-install` (from main 1a575a0). Authority: owner decision Q-048 ([ADR-0022](../decisions/ADR-0022-local-server-first.md)): the ERP runs on one restaurant PC as server, VPS later; installation only after POS, Kitchen screen and Purchaser app are built (owner, 2026-12-10) and only with owner approval. Merge under AGENTS.md "Standing merge authority" (no governance file; no new npm dependency; no migration). **Nothing is installed anywhere by this merge.**

## What

- API serves the built frontend on one port (static serving, CSP, cache rules), `/api/health` (status only) and `/api/health/details` (Owner), settings HOST / FRONTEND_DIST / STOP_FILE.
- `deploy/local-server/`: install, start, stop, status, update (build in staging, swap, `app.previous` rollback, update marker, mandatory `-ExpectedCommit`), nightly backup, restore-test; guide docs/engineering/LOCAL-SERVER.md (plain-HTTP risk and network requirements stated).
- Software the server PC will need (owner approval at install time): PostgreSQL 17, Node.js 24 LTS, Git for Windows.

## Verification

Backend unit 918, integration 389; frontend 863; Linux smoke test 21 checks (incl. restore and CSP in a real browser); PowerShell static check. **No PowerShell script has run on Windows.**

## Independent review

- Security FAIL on ad3844a (MAJOR: guide silent on plain-HTTP risk; 4 MINOR) → fixed, **PASS WITH NOTES** on 6855479: owner acceptance of the plain-HTTP risk is pending and must be recorded before any installation.
- QA PASS WITH NOTES on ad3844a → fixed, **PASS** on 6855479. Open notes: smoke test fails on a detached HEAD; a power cut between the two folder renames in update.ps1 needs a manual rename.

## In progress / next

1. P1b phone push (`feat/notifications-p1b`): QA and Security PASS WITH NOTES on 6c0ffe2, fixes in progress; real phones need HTTPS.
2. POS + Kitchen screen + Purchaser plan (`docs/pos-answers-2`, docs/engineering/pos-kds-purchaser-plan.md): waiting for the owner's approval and PKQ-01..04; **no POS code before that** (owner: plan first).
3. Owner: is guest WiFi separate from staff WiFi; acceptance of the plain-HTTP risk before installation.
4. Deliver main to the owner's computer when the desktop app is connected (last delivered: 9648e09).

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
