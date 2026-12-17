# Current Handoff — Mahir slice 1.3 order types and reference — fast-forwarded to main d4c020a

## Project status at a glance (read this first — no need to read old chats)

_Updated by the Master after every merge. Last update: 2026-12-18 (Mahir slice 1.3 order types and reference, d4c020a)._

**On main (done, pushed to GitHub):**
- Platform: users, login, roles, per-user permissions; notifications (in-app + phone push); data import; demo data; local-server install scripts; nightly backup + restore test; laptop test copy (`deploy/laptop-test`, `Run-Laptop-Test.cmd` on the owner's laptop).
- Inventory: items, units, brands/packs, suppliers, locations, POs, goods receiving, transfers, stock ledger, minus-stock list, kitchen demands, daily counts.
- POS-1 orders · POS-2 department kitchen screens + STATION login · POS-3 bill, payments, Pay & Send, shifts, customer credit · POS-4 delivery areas, riders, hand-over, receipt at any POS, rider-late alert, day close with riders out.
- RCP-1 + PRD-0: recipes per size/add-on with versions and Owner approval (PKQ-26), department → kitchen stock location, Upper Kitchen WIP batch entry and reversal (migration 202612160030).
- **Purchaser module removed** (92e136f, 2026-12-15, owner PKQ-86 "Sab kuch, tables bhi delete"): PUR-1 and PUR-2 code, screens, permissions, live types, notifications and bill-photo folders are gone; migration 202612220010_remove_purchaser drops every purchaser_* table and the PO assignment columns. Kept: item Urdu name, PURCHASER as a retired role (signs in, no screens, cannot be given), POS cash history. Cashier gives purchaser cash with normal Cash out; Store Keeper receives as before PUR-1. Old photo folders on a PC (data\purchaser-photos) can be deleted by hand. Decision: docs/decisions/2026-12-15-remove-purchaser-module.md.
- TEST COPY quick login (fe6f0a7, 2026-12-16, owner request "sab k buttons ... password khatam kr do, yeh sirf test copy ma"): login page shows one button per active user; on only with TEST_QUICK_LOGIN=on + HOST loopback + NODE_ID=laptop-test + database *_test/*_demo, otherwise the server refuses to start; routes exist only then and answer only to a loopback Host header (DNS rebinding); quick sessions skip must_change_password (in memory only). Real install: install.ps1 SAFETY STOP and run-api.ps1 refuse if erp.env carries the flag. Review: combined QA + Security PASS WITH NOTES (31787ae) → fixes → re-check PASS WITH NOTES (fe6f0a7; notes: route-level 403 tested only via the helper; PowerShell guards checked statically only). Pre-existing integration failures on main (kitchen-s2, permissions, pos-name-key; 5 tests) seen in the cloud container, not caused by this change — to be looked at.
- Demo staff + POS seed for the laptop test copy (cb7da64, 2026-12-15, owner request): `npm run demo:staff -- --owner <u>` / `test-laptop.ps1 -LoadDemoStaff` (_test/_demo databases only): 30 dummy staff, now 27 after the purchaser removal (3 Manager, 8 Cashier, 4 Store Keeper, 6 Kitchen, 6 Station), one hidden test password typed by the owner, must change at first sign-in; 6 departments, 3 counters, 10 tables, 30 menu items, add-ons, 5 delivery areas, 6 riders, 5 credit customers, payment methods, and 200 customers with dummy Karachi addresses in the note (no address field until POS-7). All through module services; no migration. Combined QA + Security PASS WITH NOTES (df98093, help-text MINOR fixed) and re-check PASS on cb7da64 after POS-5 was merged in. Windows run not yet seen.
- Laptop test copy fix (745eb0d, 2026-12-15): ACL set with SetAccessControl (owner's normal PowerShell stopped at step 3 with SeSecurityPrivilege; not reproduced later), and bill photos in `%LOCALAPPDATA%\ITP-ERP-Test\photos` (was photoStorage 'missing'). The owner's test copy runs at http://127.0.0.1:3100. Combined QA + Security PASS (f5cad0a) and PASS WITH NOTES (745eb0d; 8.3 short-name path would log 'unsafe').
- POS-5: discounts (before tax), cancellations with spares (no cancellation is wastage; spares used or wasted), refunds per payment part incl. card/JazzCash paid out in cash with approval, 7-day limit, approvals with STALE / Mark stale, unpaid-bill print gates, rider write-off + debt, day-close report (as-at, CSV) (migration 202612200010). Platform fix: concurrent dine-in Send/Done deadlock fixed + POS transactions retried on deadlock.
- POS-6: stock from sales by recipe (cfdae0e, 2026-12-15): Ready (department screen, Done / hand-over before Ready, rider hand-over) deducts the recipe in force at the department's stock location inside the same transaction; take-back reverses from the stored movements; cancel never reverses (spare); Ready from a spare deducts nothing; deals only through parts; below zero allowed (ADR-0025, Proposed → accepted by the Master at this merge; the file's status line is updated by the next slice); size without recipe or unlinked department sells and is listed (Recipes → "Sold without recipe"); a missing add-on recipe does not stop the size's deduction (P6-13). New: Stock → "Sales usage" report, day-close reminder of department locations not counted today (never blocks), day report department links and item moves. Migration 202612210010 (refuses while a business day or spare is open). Ready of 10 lines p95 ~111 ms.
- Code cleanup (9f398bc, 2026-12-15, owner request "dobara code ko dekho debug kro aor duplecate code ko theike kro"): shared helpers moved to backend platform/ (db/pg-transaction, idempotency, text/plain-text, validation/schemas, pg-errors) and frontend lib/ (dates, plural, safe-storage, changed-elsewhere bar, master-data API owners); dead exports removed; Inventory no longer imports POS internals. Bug fixed: a connection whose ROLLBACK failed was returned to the pool (now destroyed). No API, DB or screen change.
- **POS Counter v2 Part 1** (cd3bae7, 2026-12-17, owner PKQ-87 "Abhi, hisson mein": the Counter screen design he approved, docs/design/pos-counter-v2-design.dc.html, is built now, before the trial, in parts): Counter tabs in the header (New order · Orders · Order history · Riders), bottom status bar (day, shift, Close day, Business days), 4-column menu, one-row cart lines, table / area dropdowns, small action buttons in one row, Orders board as a table with pill filters and resizable columns, new Order history (All / Delivery / Takeaway; View, Bill print, Kitchen slip, Receive bill, "Rider chunein" → existing hand-over), Riders as cards. Frontend only; no API, DB, permission or money-rule change. Brief: docs/engineering/pos-counter-v2-part1-contract.md.
- Owner dashboard research (docs/research/owner-dashboard-research-2026-12-14.md), PKQ-81/82.
- **Mahir A-to-Z parity decided** (a5310ae, 2026-12-17, docs only): every Mahir RMS feature is built; differing features change to Mahir style except where kept (recipe approval, refund rules, stock on Ready). Record docs/decisions/2026-12-17-mahir-a-to-z-parity.md; answers PKQ-88..101; phases 0–12 and slice lists in ERP-ROADMAP section 4a; screen inventory docs/requirements/mahir-parity/README.md; plan Claude Doc https://claude.ai/artifact/AHB38JXBbtA28H62rpcVDX. Part C order of pos-kds-purchaser-plan and PKQ-57 superseded. Owner: no duplicate code; no coding until told; one chat at a time, max 2.
- **Mahir slice 1.1 Counter layout** (1e68048, 2026-12-17, frontend only): design light palette inside `.pos-counter`, Categories on/off switch (localStorage `pos.show_categories`), larger item cards with Urdu name when `name_ur` exists, order type as a coloured select, discount row + GRAND TOTAL, buttons Discount · Clear / Send · Pay & Send (R-43 kept). Remarks, Hold, Pay in Bank, waiter, reference, customer stats hidden until their slices. Contract docs/engineering/mahir-1.1-counter-layout-contract.md; screen list docs/requirements/mahir-parity/1.1-counter-layout.md.
- **Mahir slice 1.2 customer record and address book** (4f5e409, 2026-12-18): pos_customer extended (type, alt phone, landline, email, DOB, city, NTN, blacklisted); new pos_customer_address (several per customer, label, landmark, area; no delete, active flag; first table under ADR-0026 branch rule); pos_order.customer_id (required on new DELIVERY orders by an insert trigger; old orders not backfilled, PKQ-44 default / Q-2); Counter: customer search by name/phone, quick-add form, address select + add, blacklist/note badge, stats, history popup with last 3 orders and "Dobara order" at today's prices. Cashier may add customers/addresses (PKQ-102, constant COUNTER_CUSTOMER_ADD); credit only via customer.credit.manage. Migration 202612230010. Contract docs/engineering/mahir-1.2-customer-address-contract.md. ADR-0026 accepted with this merge.
- **Mahir slice 1.3 order types and reference** (d4c020a, 2026-12-18): order types MARKET_DELIVERY (PKQ-98/104: like Delivery, credit-allowed customer, bill only as one CREDIT part via the existing Pay & Send / pay-later credit code and approvals; no send without payment; rider takes it only once on credit; rejected over-limit approval does not allow cash) and CAR_SERVICE (PKQ-99: pos_setting.car_service_enabled, default OFF, pos.setup, audited; car no. required); order_reference (≤30, immutable) on KDS ticket, bill and lists. One delivery-like helper per side (SQL pos_order_delivery_like, backend isDeliveryLike, frontend features/pos/order-types.ts). Migration 202612240010. Contract docs/engineering/mahir-1.3-order-types-contract.md.
- Working rule PKQ-103 (AGENTS.md): while an owner answer is pending, start the next unblocked work.
- Governance: combined QA + Security review gate except money changes (AGENTS.md gate 4, decision 2026-12-14).

**Built, in final review / waiting to merge:** nothing.

**Next (one chat at a time, max 2; order = ERP-ROADMAP section 4a):**
0. Phase 0 done: AGENTS.md parity bullet merged (2eb03fe, owner approved 2026-12-17 "Haan, dono daal do"; reviewer PASS); owner pastes the new project-instructions text himself (given in thread "Redesign cashier POS screen"); project instructions updated; owner said "kam shoror kro" (coding started). Baseline on b0098f2: backend 1854/1855 (flaky: pos-approvals-postgres.test.ts:173 regex /1200|price/ matches a random UUID; fix with word boundaries), frontend 1403.
1. Phase 1 POS and Counter: 1.1–1.3 done; next 1.4 waiter and covers (dine-in), then 1.5–1.11 ( continues PKQ-87 Parts 2–4: Hold → 1.6, Pay in Bank → 1.9, discount → 1.8). Each slice: Mahir screen list → design artifact → owner OK → contract → build.
2. Phase 2 order lists and KDS → Phase 4 stock/purchase → Phase 5 recipe/production/wastage → installation and store trial (PKQ-88) → Phases 3, 6–12.
3. Carried over, to be placed in the phases: DASH-1 (→ Phase 12 / earlier if owner asks), PERF-3 stock snapshot (before one month of live use).

**Installation (2026-12-15, thread "Prepare server PC installation"):** owner asked to install on "isi pc" (his laptop DESKTOP-3868K1E: battery, WiFi Public, Docker PostgreSQL on 5432) → Master recommended the laptop test copy, owner picked "Test copy chalao"; the real server install stays for the restaurant PC. Asked in that thread, to be recorded in OWNER-QUESTIONS.md by the next slice branch: PKQ-84 (install PostgreSQL 17 / Node 24 / Git) — owner's words "ok ab isi pc pr install kro" (for that PC); PKQ-85 (plain HTTP on LAN, options "Haan, shartein ke saath" (Recommended) / "Nahi, pehle HTTPS") — **not answered yet**. Owner also asked to open the test copy on his phone over WiFi (decision card open). 2026-12-16: owner picked "Isi laptop par" for the real install (steps given: PostgreSQL 17.12 on port 5433, install.ps1 -PgPort 5433), then paused it ("trial par hi test kr letay hain"); real install waits until the trial. Owner picked "Test copy poori saaf karo" (-Reset) but then asked for quick login instead; reset not run yet.

**Owner items still open:** run `Run-Laptop-Test.cmd`; revoke the old OpenAI key in backend/.env; turn on auto-renew for idealtastypoint.com (expires 2027-02-23); plain-HTTP acceptance before installation; PKQ-02, PKQ-71, PKQ-80 (defaults in force); PKQ-53..56, 58..65 (after trial); O-24 customer data retention. Running migration 202612220010 (purchaser tables drop) on erp_local or any real-data database needs the owner's separate approval and a backup first.

**How a new chat starts:** read AGENTS.md, this section, OWNER-QUESTIONS.md and the slice's plan/contract; work on its own branch; reply to the owner in Roman Urdu; keep agents and test runs to the minimum (token discipline). Tests need Node 24 (`/opt/node24/bin` in the cloud container); under Node 22 some photo tests fail spuriously.




---

Date: 2026-12-17. Branch `feat/pos-counter-v2-part1` (docs e6167d4 → build 93af22e → review fix bb90a8d → screenshot fixes cd3bae7). Authority: owner PKQ-87 "Abhi, hisson mein" (thread "Redesign cashier POS screen"). Merge under AGENTS.md by the Master.


## What

- Backend: migration 202612240010_pos_order_types_reference.sql (+Down; widens order_type; 4 trigger bodies replaced, Down restores them), runtime-grants.sql, pos/domain order-types.ts (new) + schemas/live/report types, application (credit-view strips CREDIT_NOT_ALLOWED customer row without customer.view), persistence (order-write, pay-and-send, bill-write, receipt-sql, settings, start); DATABASE.md / ERROR-CODES.md regenerated; 3 new test files.
- Frontend: features/pos/order-types.ts (new: one list, labels, colours, isDeliveryLike), CartPanel, PosPage, cart, PayDialog (credit-only mode), OrderBoard / OrderDetail / OrderHistory, KitchenSlip, Receipts, HandoverDialog, PlacesPages (Car Service switch), kitchen TicketCard, messages; tests PosOrderTypes (26), kds-order-types (2).
- Docs: contract, Mahir screen list 1.3, PKQ-104 (CONFIRMED), design copy.

## Verification

Node 24, disposable PostgreSQL 16: QA full runs on 8fe68fa — backend 106 files / 1909, frontend 128 / 1457 (one flaky run in RolesPermissionsPage.test.tsx:204, untouched file); typecheck, lint, build both sides; migration fresh / re-run / Down. Probes: 6 concurrent Market Delivery Pay & Sends vs limit (2×201, 4×409, 0 deadlocks); Pay & Send vs refund-to-credit 12/12, 0 deadlocks. Fix commits re-checked: backend unit 1143, integration mahir-1.3/pos-payments/pos-approvals 78/78, frontend pos 432, full frontend 1457 (Master), build.

## Independent review

Money, two reviewers on 8fe68fa: QA PASS WITH NOTES (7 mutation checks), Security PASS WITH NOTES. MINORs fixed in 1cc304d / d4c020a (credit row stripped from CREDIT_NOT_ALLOWED; two-CREDIT-parts test; Market Delivery messages); combined re-check PASS (4 mutation checks). Reviewers are Claude agents like the implementers.

## Notes / later

- Open question (default built): after a rejected over-limit approval a Market Delivery bill cannot be paid in cash/card (ask again or cancel). Owner may change later ("bad ma tabdeel kr len gay").
- No screenshots of 1.3 in the running app; owner to check on the test copy. Car Service switch sits on the POS counters page (no settings GET).
- Flaky frontend test RolesPermissionsPage.test.tsx:204 (indeterminate checkbox) seen once under load; backend flaky pos-approvals-postgres.test.ts:173 still open.

## Previous handoff — Mahir slice 1.2 customer record and address book — fast-forwarded to main 4f5e409
## What

- Backend: migration 202612230010_pos_customer_address_book.sql (+Down), runtime-grants.sql, customer-address-store.ts (new), customer-service/store, order-write (customer_id; customer locked FOR UPDATE after the day row), pay-schemas/types, order-schemas, register-pos-payments, repositories, money-audit; DATABASE.md / ERROR-CODES.md regenerated.
- Frontend: CustomerQuickAdd, AddressPopup, CustomerHistory, repeat-order.ts (new); CartPanel, PosPage, cart.ts, api.ts, types.ts, CustomersPage, messages.ts; tests PosCustomerBook (new) and updated POS tests (delivery needs a customer).
- Docs: contract, ADR-0026 + index, Mahir screen list 1.2, PKQ-102 / PKQ-103, AGENTS.md working rule (owner instruction), design copy.

## Verification

Node 24, disposable PostgreSQL 16 (erp_test): backend 103 files / 1876 tests, typecheck, lint, build; frontend 126 files / 1429 tests, typecheck, lint, build; migration up / re-run / down-refuses-with-data / up again. Concurrency probes (credit pay-and-send x6; refund-to-credit vs new orders): 0 deadlocks after the lock-order fix. Master's screenshots of the running app (cashier, 1440x900): forms, badge, history fine; cart overflow and cut name found and fixed (4f5e409, render check 1366 and 1440).

## Independent review

Money-adjacent (customer credit), two reviewers on 23447e5: QA PASS WITH NOTES (7 mutation checks), Security PASS WITH NOTES. MINOR (unlocked customer read) → FOR SHARE (b744abe) → re-check FAIL (deadlock with settle) → FOR UPDATE (f81005e) → re-check FAIL (deadlock with refund to credit) → lock after the day row (5c280bc) → re-check PASS incl. full suite and probes. Layout fix 4f5e409 re-check PASS. Reviewers are Claude agents like the implementers.

## Notes / later

- MINOR open: no regression test for the deadlock (probe at /tmp/qa12r-probe.test.ts.txt was not committed); at 1366x768 with badge + address the customer section scrolls inside the cart and cuts a field; stats row can sit on the scroll edge at 1440.
- Takeaway walk-in now uses one "naam ya phone" box; the add popup opens by itself only on Delivery.
- Email / DOB / NTN visible to every role with customer.view (contract allows; owner may want to narrow later).
