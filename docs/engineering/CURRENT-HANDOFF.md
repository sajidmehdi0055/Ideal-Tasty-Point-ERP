# Current Handoff — POS / Kitchen screen / Purchaser plan approved, owner answers recorded, ADR-0023, answers of 2026-12-11 — fast-forwarded to main 1dbea34, NOT pushed

Date: 2026-12-10 / 2026-12-11. Branches `docs/pos-answers-2` (main 9378761) and `docs/pos-answers-3` (main 1dbea34: PKQ-05, 12 to 14, 27 to 31; ADR-0023 update: station screens never log out on their own) (docs only). Authority: owner approval "Paln k mtabiq Kam shoro kr do agr Kuch pochna Howa to poch lena" and his form answers of 2026-12-10 (PKQ-01, 03, 04, 18 to 25, WiFi), quoted exactly in the plan B.10. Merge under AGENTS.md by the Master.

## What

- [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) v0.2 approved: slices POS-1..5, RCP-1 (menu recipes for all items), PRD-0 (Upper Kitchen batch entry), POS-6 (stock from sales on department Ready, per-department stock locations), PUR-1/2 (Purchaser sees stock and prices of his assigned POs).
- [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md): `STATION` role for department screens, all-day session; ADR-0005 / ADR-0014 narrowed for that role only. ADR-0020 D-05 and ADR-0022 updates. MODULE-BOUNDARIES: POS and Purchaser approved, Inventory partly.

## Independent review

- Docs review: PASS WITH NOTES on e635616 → fixed f6a81a8 → FAIL (owner words vs recommendation) → fixed 5aebf0d → PASS WITH NOTES → notes fixed by the Master in 9378761. Answers 2026-12-11: PASS WITH NOTES on 21660a5 → notes fixed in 1dbea34.

## In progress / next

1. POS-1 built on `feat/pos-1`; QA and Security PASS WITH NOTES on 056abb5; review fixes in progress. POS-2 contract on `feat/pos-2` (818c817), revision for owner answers and the Security design review in progress.
2. Open owner questions: PKQ-02 (menu export file), PKQ-06 to PKQ-11 (per slice), PKQ-15, PKQ-16 (PUR-2), PKQ-26 (recipe change approval, before RCP-1). PKQ-05 (Pay & Send, R-43), PKQ-12 to PKQ-14 (Purchaser: WiFi until VPS, shop, bill photo; R-101 to R-103) and PKQ-27 to PKQ-31 (new order after a paid bill, Cashier may close the day, department screens never log out by themselves — ADR-0023 update, ticket header, handover without Ready) answered 2026-12-11 (plan B.10).
3. Owner: acceptance of the plain-HTTP risk before installation (customers get no WiFi, 2026-12-10), and of the station-login risk (PKQ-29; explained 2026-12-10, blocks the POS-2 merge).
4. Deliver main to the owner's computer when the desktop app is connected (last delivered: 2ad6769).

---

## Previous handoff — Phase P1b phone push, lock-screen Approve, approval-phone sessions — fast-forwarded to main c737059, NOT pushed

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

## Older handoffs

All earlier records (2026-09-16 to 2026-12-08) are in [HANDOFF-ARCHIVE.md](HANDOFF-ARCHIVE.md), unchanged. Read them only when a task needs that history.
