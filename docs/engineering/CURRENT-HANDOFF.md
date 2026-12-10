# Current Handoff — ADR-0022 local server first + Windows local-server package — fast-forwarded to main 6855479, NOT pushed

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

## Previous handoff — live data events slice L2 (counts, minus stock, ledger) — fast-forwarded to main 1b87cef, NOT pushed

Date: 2026-12-10. Branch `feat/live-data-l2` (from main d480c84). Authority: ADR-0021 D-02 (Q-045); design docs/engineering/live-data-events-design.md. Merge under AGENTS.md "Standing merge authority" (no governance file; no new dependency; no migration).

## What

- STOCK_POSITION per changed item + location on every stock-moving route (opening, adjustment, receipt, transfers, demand send, count finalise): final balance after the whole save, version = highest ledger number, only to `stock.view` holders; pair locks through one helper, writer refuses unlocked pairs.
- COUNT changes carry the list row only (no figures); imports send one BULK reset per type.
- Screens: counts list in place, count page re-read or "Changed by someone else"; minus list rows appear / disappear live (single-pair read via `?item_id&location_id`); ledger balances in place; Movements "N new … — Show" bar.
- RolesPermissionsPage test 2.0 s → 0.44 s; an L1 Demands render race fixed.

## Verification

Backend unit 907, integration 389; frontend 863; backup tests 64 / 0; reference docs up to date; a database at main d480c84 works unchanged.

## Independent review

- Security **PASS WITH NOTES** on 1b87cef: blind count holds through events, catch-up, BULK and the single-pair read. Note: each position sums the pair's whole history inside the save (cost grows with history; the B3 balance table in the performance audit would bound it — needs Architecture review and owner approval).
- QA **PASS WITH NOTES** on 1b87cef (counter's stream through a full count incl. send-back: 7 COUNT events, no figures; all 17 write routes within +5 ms p95; stream p95 17 ms). Notes: the Movements bar counts changed pairs, not movements (wording); the history-sum cost above.

## Next recommended action

1. Small follow-up: Movements bar wording ("N changes").
2. P1b (phone push, lock-screen approve, approval-phone session, Owner end session calling `revokeSession`) — real phones need P3 HTTPS.
3. Hosting (P3) decision and the restaurant local server design (P4).
4. Deliver main to the owner's computer when the desktop app is connected again (last delivered: 9648e09).

---

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
