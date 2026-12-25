# Mahir slice 4.6 — Stock adjustment (reasons, document, write for approval, lists): contract

Status: CONTRACT for the build. Date 2026-12-24. Branch `feat/mahir-4.6-adjustment` (from main `2535c3dd`). Authority: [4.6-adjustment.md](../requirements/mahir-parity/4.6-adjustment.md) (owner OK 2026-12-24), PKQ-190 … 193, design `docs/design/mahir-4.6/*.dc.html`. Patterns reused, not restated: wastage [5.5](mahir-5.5-wastage-contract.md) (write → Owner / Manager decides, Kitchen scope, notification), supplier payments [4.4](mahir-4.4-supplier-ledger-contract.md) (insert-only document + insert-only decision, counter per branch, idempotency), [4.1](mahir-4.1-prices-levels-contract.md) D-2 / D-13 (cost), ADR-0018 D-01, [7.1](mahir-7.1-custom-roles-contract.md) section 6. **Changes stock quantity and value: two reviewers** (QA, Security / Review).

## 1. What is built

1. **Reasons** per branch: the 13 of PKQ-190 seeded (direction `DOWN` / `UP` / `BOTH`; "Doosri wajah" = seed `OTHER`, both directions, note required). Settings page "Adjustment ki wajahein" (Owner only): add; rename / change direction / note rule **only before the first line uses it**; close / open; "Kitni dafa" = number of lines. A closed reason is not offered for new lines and stays on old ones. Never deleted.
2. **Document `ADJ-000001`** (per branch, no gaps): one location, 1 … 100 lines (item, optional pack, `DOWN` / `UP`, quantity, reason, note ≤ 500). Insert-only; never edited, reversed or deleted. State is derived: no decision = `PENDING`, decision `APPROVED` = `POSTED`, `REJECTED`.
3. **Counts at once**: the writer holds `stock.adjust` and is an Owner or Manager login → document, one ledger `ADJUSTMENT` row per line and the decision in one transaction. **Otherwise** (holds `stock.adjust.request`) the document waits; stock does not change until an Owner / Manager holding `stock.adjust` approves; reject needs a reason (3 … 200). Decided once.
4. **Lists** (page "Stock Adjustments"): per document, per item, summary per reason; filters state, location, reason, item, dates; cards (waiting for OK, this month down / up); CSV; print = browser print of the list.
5. **Ledger dialog** (single item): reason picker + note; calls the new create with one line.
6. **Notification** `stock.adjustment_approval_needed` to Owner / Manager logins holding `stock.adjust` (Open only), resolved on decision by `stock.adjustment_approval_resolved` (5.5 pattern; entity type `STOCK_ADJUSTMENT`).

## 2. Not touched

`stock_movement`, its CHECKs and `inventory_validate_stock_movement`; movement type list (no new type); the stock count and its reserved reason "Stock count CNT-…" (still refused here, 400 `RESERVED_REASON`); wastage; average cost; stock report and 4.5's "Durusti" mapping (they read `movement_type = 'ADJUSTMENT'`, which every posted line still is). No import (PKQ-201). No approval limit by amount. No live entity type (lists refresh on `STOCK_POSITION` and the notification).

## 3. Decisions (CONFIRMED = owner; DEFAULT = Architect, the owner may change)

| # | Decision | Status |
|---|---|---|
| D-1 | **Below zero and first stock: exactly today's adjustment rule** (ADR-0018 D-01, ledger trigger unchanged): a `DOWN` line may not end below zero (409 `NEGATIVE_BALANCE`); `UP` always allowed; the item needs earlier stock history at the location (409 `OPENING_REQUIRED`). One failing line refuses the whole document / approval | as today |
| D-2 | **Value: exactly today's.** An adjustment does not change the average cost (4.1 D-2: only a receipt does), so stock value moves by quantity × current unit cost. Rs shown = `quantity_base × unit cost at posting` (average, else default price; 4.1 D-13), stored on the posting by the database; no cost → "—". Waiting / rejected lines show today's cost marked "≈", not stored. Rs only with `item.cost.view` | as today |
| D-3 | Pending documents are checked for stock rules **only at approval** (stock moves meanwhile). At approval the database re-checks: location active, every item active, D-1, document not decided. A reason closed after writing does not stop approval. A failed approval leaves it `PENDING` (approver rejects, or fixes and retries) | DEFAULT |
| D-4 | A login that is not Owner / Manager but was given `stock.adjust` by hand writes a waiting document (and gets 403 on the old endpoint); the database refuses any decider whose role is not `OWNER` / `MANAGER` (5.5 rule; a custom role keeps its base role) | DEFAULT → OPEN-1 |
| D-5 | Where: Kitchen login = its kitchen and that kitchen's freezers (`allowedLocationIds`), also for reading; Store Keeper = a location that is not a kitchen or a kitchen freezer; others = any active location of the branch. Outside → 404 `LOCATION_NOT_FOUND` | PKQ-200 + DEFAULT |
| D-6 | The same item may be on several lines (two reasons). Date = today (Asia/Karachi), stamped; no back-dating | DEFAULT |
| D-7 | A Kitchen login may write an `UP` line for an item that needs kitchen approval; it counts only by the Owner / Manager approval (Q-046 backstop judges the decider: the movement's audit actor is the decider) | DEFAULT |
| D-8 | Ledger text of a posted line = `<reason name>` or `<reason name>: <note>`; old free-text rows are shown with their text as the reason ("Purani entry") in the ledger, the per-item view and one summary row; they are not documents | DEFAULT |
| D-9 | No count interplay (today's adjustment has none): a waiting "Ginti mein kam nikla" approved after a finalised count is the approver's judgement; the approve dialog shows stock now → after | DEFAULT → OPEN-2 |
| D-10 | "Ab hai / Baad mein" on the form only for holders of `stock.view` (existing `GET /stock`); a Store Keeper / Kitchen login without it writes blind | DEFAULT → OPEN-3 |

## 4. Data — migration `202612310450_inventory_stock_adjustment.sql` (written and proven; section 9)

Tables: `stock_adjustment_reason` (+ `_audit`, written by the database), `stock_adjustment` (header), `stock_adjustment_line`, `stock_adjustment_decision` (one per document), `stock_adjustment_posting` (one per line of an approved document: `stock_movement_id`, `unit_cost`, `cost_source`, `value`, `balance_after`). All but the reason list are insert-only. The database stamps numbers, roles, times, base quantities and costs, and repeats every rule of sections 1 and 3. **New deferred trigger on `stock_movement`: every new `ADJUSTMENT` row that is not a stock count's must be the posting of an approved line, with its audit row by the decider** (old rows untouched). Counter kind and three notification entity lists widened relative (0420 / 0430 may run before or after). Seeds: reasons for every branch that has users, and `inventory_seed_adjustment_reasons(branch)` for the service to call before a branch's first read (idempotent). Down refuses once any history exists. Grants: the 4.6 block of `runtime-grants.sql`.

**Write order (one transaction; the API takes each lock first, the triggers repeat it).** Create: idempotency advisory (as wastage) → caller `FOR SHARE` → location `FOR SHARE` → header (`line_count` = number of lines) → lines in `line_no` order → at once: continue as Approve. Approve: `pg_advisory_xact_lock(hashtextextended('stock-adjustment:' || id, 0))` → decision exists? (replay or 409) → caller, location, items `FOR SHARE` in item-id order → pair locks in item-id order (`markPairLocked`) → per line in `line_no` order: `ADJUSTMENT` movement + `stock_movement_audit` (**actor = decider**) + posting `(line_id, stock_movement_id)` → decision row → outbox → `markPairMoved`. Reject: lock → decision row → outbox.

## 5. API (all under `/api/inventory/stock-adjustments`; errors as `AppError`; numbers as strings; `ADJ-` + 6 digits formatted by the API)

| Call | Who | Body / query → answer |
|---|---|---|
| `GET /reasons?include_closed=` | adjust or request | `[{ id, name, direction, note_required, active, sort_order, seeded, used_count }]` (seeds the branch first) |
| `POST /reasons`, `PATCH /reasons/:id` | `stock.adjust.reason.manage` | `{ name, direction, note_required? }` / any of `{ name, direction, note_required, active, sort_order }` → row. 409 `ADJUSTMENT_REASON_NAME_TAKEN`, `ADJUSTMENT_REASON_IN_USE`, `ADJUSTMENT_REASON_OTHER_FIXED`; 400 reserved name |
| `POST /` + `Idempotency-Key` | adjust or request | `{ location_id, lines: [{ item_id, pack_variant_id?, direction, quantity, reason_id, note? }] }` → 201 `Document` (`POSTED` or `PENDING`); replay 200. 409 `ITEM_INACTIVE`, `LOCATION_INACTIVE`, `ADJUSTMENT_REASON_CLOSED`, `ADJUSTMENT_REASON_DIRECTION`, `ADJUSTMENT_NOTE_REQUIRED`, `ADJUSTMENT_PACK_INVALID`; at once also `NEGATIVE_BALANCE`, `OPENING_REQUIRED` (`details.line_nos`) |
| `POST /:id/approve`, `POST /:id/reject` + key | `stock.adjust` + Owner / Manager | `{}` / `{ reason }` → `Document`. 403 `ADJUSTMENT_DECIDER_NOT_MANAGER`; 409 `ADJUSTMENT_ALREADY_DECIDED` (same key and body = replay 200), D-3 codes |
| `GET /`, `GET /:id` | adjust or request | filters `status, location_id, reason_id, item_id, date_from, date_to, cursor, limit` → page of `Document`; detail adds stock now for `stock.view` holders |
| `GET /lines` | same | same filters → page of lines incl. old free-text rows (`document: null, reason_text`) |
| `GET /summary` | same | `{ pending_count, month: { down: { lines, value? }, up: {…} }, by_reason: [{ reason_id \| null, name, direction, lines, quantity_by_unit, value?, previous_month_value? }] }` |
| `GET /export.csv?view=documents\|lines\|reasons` | same | CSV helper, same filters |

`Document { id, number, status, location: { id, name }, created_at, business_date, created_by: { id, name, role }, decision: { decided_by, decided_at, reason } | null, lines: [{ line_no, item: { id, code, name }, unit, direction, quantity, quantity_base, reason: { id, name }, note, value?, value_estimated?, balance_after? }], total_down?, total_up? }` — `value*`, `total_*` only with `item.cost.view`; `balance_after` only with `stock.view`.

**Old `POST /api/inventory/stock/adjustments` stays** (14 test files use it as a fixture): same body and answer, plus `adjustment_id`, `adjustment_number`. It writes a one-line document at once with reason `OTHER` and note = the free text; the ledger text stays the free text exactly. Needs `stock.adjust` and an Owner / Manager login (D-4). `GET /stock/movements` rows gain `adjustment: { id, number, reason_name, note } | null`.

## 6. Permissions

| Code | Meaning | Owner | Manager | Store Keeper | Kitchen | others |
|---|---|---|---|---|---|---|
| `stock.adjust` (unchanged) | adjust at once; approve / reject | yes | yes (as today) | – | – | – |
| `stock.adjust.request` (new, requires `item.view`, `location.view`) | write for approval; see the adjustment lists (Kitchen: own kitchen) | yes | seeded | seeded | seeded | – |
| `stock.adjust.reason.manage` (new, owner-only, requires `stock.view`) | reasons setup | yes | never | never | never | never |

A new code is needed: Store Keeper and Kitchen hold neither `stock.adjust` nor `stock.view`. Seeding: the migration inserts three `role_permission` rows; the builder adds both codes to `PERMISSION_CATALOG` (group "Stock"), `REQUIRES`, `KITCHEN_STARTING_CODES` and a new `STORE_KEEPER_ADJUSTMENT_CODES`. **Phase 7 needs nothing else:** 7.1 section 6 already says a custom role gets a new code only when an Owner ticks it; the 7.2 screen reads the catalog.

## 7. Acceptance

1. Fresh and upgraded database: 13 reasons per branch; old `ADJUSTMENT` rows unchanged and listed with their text.
2. Owner / Manager document with n lines → n ledger rows, balances and `STOCK_POSITION` live; Rs = quantity × unit cost at posting, hidden without `item.cost.view`; average cost unchanged.
3. Store Keeper at a store and Kitchen at its kitchen write → no stock change, notification; approve → stock changes once; reject needs a reason; two parallel decisions → exactly one wins, the other 409, stock moved at most once.
4. Wrong place (Kitchen elsewhere, Store Keeper at a kitchen), other branch's item / location / reason / document → refused (404 / 409), by API and database.
5. D-1 and D-3 at approval; nothing is half-posted.
6. Reasons: only the Owner; rename only before first use; closed reason not offered, old lines keep it; `OTHER` needs a note.
7. Same `Idempotency-Key` → same document, no second number; no number gap.
8. No UPDATE / DELETE path on documents, lines, decisions, postings (API, runtime role, owner role).
9. Old endpoint and the count's reserved reason behave as before; 4.5's "Durusti" and the stock report totals are unchanged by the same movements.
10. Screens match `docs/design/mahir-4.6/` (QA screenshot); Roman Urdu labels as designed.

## 8. Old tests that legitimately change (everything else must pass untouched)

- Raw SQL inserts of a free `ADJUSTMENT` movement now fail at commit (`ADJUSTMENT_NOT_LINKED`): `stock-postgres.test.ts` (284 – 293), `mahir-4.1-db-postgres.test.ts` (110), `perf-batch1-postgres.test.ts` (190), `stock-count-postgres.test.ts` (305); check the same in `kitchen-s2`, `pos6-db`, `pos6-speed`, `negative-stock`, `stock-transfer`, `mahir-6.4` fixtures. Fix = go through the document (or the old endpoint), never weaken the trigger.
- `permissions.test.ts` (grantable count 93 → 94, starting codes), `tests/helpers/role-defaults.ts`, reference docs (`npm run db:reference`, permissions and error-code references), any "latest migration" / grants assertion.
- `stock-api.test.ts`: answer gains two fields; a non-Owner / Manager holder of `stock.adjust` now gets 403 (D-4).
- Frontend: `AdjustStockDialog` tests and `stock/__tests__/helpers.test.ts` (reason picker instead of free text).

## 9. Migration evidence (PG 16, `itp_arch_test` only, runtime role `itp_arch_rt` via `SET ROLE`)

Upgrade from main with stock, an old free-text `ADJUSTMENT` row and users of two branches: Up OK, re-run "No migrations to run!", 13 + 13 reasons, old row intact. Up → Down: `pg_dump -s` identical to main; Up again OK. Fresh database from zero: 71 migrations OK, re-run no-op, Down / Up OK. Grants file applies; runtime holds only SELECT / INSERT (+ UPDATE on reasons). Probes: at-once document (2 lines, value 600.00 from default price, no cost → NULL, `balance_after`); pending moves nothing; 26 guard refusals (place, role, branch, free movement, posting without approval, approval without postings, wrong quantity, reason direction / note / closed / in use, late line, line count, supplied number, UPDATE / DELETE by runtime and owner role); below zero and no history refused by the unchanged ledger trigger; item switched off before approval refused; audit actor ≠ decider refused. Races: reject against approve (second waited 2 s, then `ADJUSTMENT_ALREADY_DECIDED`, stock unchanged); two approvals without the API lock (one decision, one posting, +1 once); two parallel documents (numbers 4, 5); branch B2 starts at 1. Down with history: refused, nothing changed. Not probed: Q-046 item at a kitchen (D-7), order against 0420 / 0430 (their files are not on this branch).

## 10. OPEN (safe default built in)

- OPEN-1 (D-4): may a login that is not Owner / Manager ever adjust at once if the Owner gives it `stock.adjust`? Default: no, it waits for approval.
- OPEN-2 (D-9): should approval be blocked while a stock count is open at the location, as wastage is? Default: no (today's adjustment has no such rule).
- OPEN-3 (D-10): should Store Keeper / Kitchen see "stock now" on the form? Default: only with `stock.view`.
- OPEN-4 (value, reported not changed): an `UP` adjustment enters stock at the current average (or with no cost at all), and negative stock has no agreed valuation (ADR-0025); 4.6 keeps this.

## 11. File ownership

- **Architect (done):** this contract, the migration, the 4.6 grants block.
- **Backend:** `backend/src/inventory/{api,application,domain,persistence}/stock-adjustment*`, the old route's mapping in `stock-service.ts` / `pg-stock-repository.ts`, `movements` read, `identity/domain/permissions.ts`, notification template + lock-screen text, reference docs, backend tests.
- **Frontend:** `frontend/src/features/stock/adjustments/**` (list, new, detail / approve, reasons settings), `stock/ledger/AdjustStockDialog.tsx`, navigation, permission labels, tests. Not the backend.
- Nobody edits `CURRENT-HANDOFF.md` on this branch. A migration change after this commit goes back to the Architect.

## 12. Review fixes

Changes made after the reviews; where a line above says otherwise, this section holds.

- **Posting:** a posting accepts only a ledger movement written in its own transaction. An older movement is refused (`ADJUSTMENT_POSTING_OLD_MOVEMENT`), and so is a stock count's movement (`ADJUSTMENT_POSTING_COUNT_MOVEMENT`).
- **Down migration:** it also refuses when a role holds one of the new permission codes beyond the three seeded ticks (`stock.adjust.request` for Manager, Store Keeper and Kitchen).
- **Approval notification:** it goes only to logins whose base role is Owner or Manager (and that hold `stock.adjust`). A login of another base role that was given `stock.adjust` by hand does not get it.
- **Reason "Doosri wajah" (seed `OTHER`):** it cannot be closed. The API answers 409 `ADJUSTMENT_REASON_OTHER_FIXED`; its row carries `can_close: false`.
- **Summary:** the three cards and the rows per reason follow the page's filters (`status`, `location_id`, `reason_id`, `item_id`, `date_from`, `date_to`). Without dates it is the current month; the answer says which dates were used in the field `period`.
- **Documents CSV** (`export.csv?view=documents`): the column `value_estimated` says whether the Rs figure is an estimate (a waiting or rejected document, today's cost) or the stored figure of a posted one.
