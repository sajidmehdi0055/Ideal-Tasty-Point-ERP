# Mahir parity slice 1.5 — Remarks (ready notes; kitchen and bill remarks)

Status: **Design (Architect), for the owner's look before code** (parity rule: "a design the owner sees before code"). No new owner question (section 11); PKQ-58 stays open and the build follows its recommendation.
Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.5 "Remarks (ready Urdu notes; kitchen and bill remarks)"); **PKQ-50** CONFIRMED ("Tayyar notes (quick notes)" — "'Kam mirch', 'No onion' aik tap se; kitchen screen par jaye"); R-12 CONFIRMED (kitchen instructions reach the kitchen); R-139 (b) DEFAULT (the notes are a list kept in setup; a tap adds the note to the line's kitchen instruction); **PKQ-58** open, recommendation applied (quick notes are free instructions only; anything with a price is an add-on); PKQ-51 (Urdu); PKQ-93 + [ADR-0026](../decisions/ADR-0026-branch-on-new-tables.md) (branch on new tables); approved Counter design `docs/design/pos-counter-v2-design.dc.html` ("Remarks" button in the cart's first button row; KDS "Remarks: Kam mirch" under a line); owner "code duplectae na krna"; ADR-0021 (speed).
Module: POS (setup, orders, Counter, KDS display, kitchen slip, receipt). Builds on POS-1 setup masters (generic setup routes, `menu_audit`, 202612120010), POS-2 orders (`pos_order`, `pos_order_line.instruction`, 202612130010), slice 1.3 (`order_reference`, 202612240010) and **slice 1.4** (`pos_waiter`, `WAITER` setup kind, `menu_audit` checks as re-added in 202612250010).
Screen list: [docs/requirements/mahir-parity/1.5-remarks.md](../requirements/mahir-parity/1.5-remarks.md).
Money: **not money-related** (section 10). Reviewer: section 10.

**Build order:** 1.5 code starts after slice 1.4 is merged into main and main is merged into `feat/mahir-1.5-remarks`. Both slices extend the same files (setup kind lists, `menu_audit` checks, order readers, receipt, setup pages); the migration below assumes 1.4's `menu_audit` lists (with `WAITER`). If 1.4 is abandoned, the implementer removes `'WAITER'` from the four lists in 4.3 and 4.5 and says so in the build notes.

## 1. Scope (allowed files)

Backend (engineer A):
- `backend/migrations/202612260010_pos_remarks.sql` (new; 1.4 uses 202612250010).
- `backend/scripts/runtime-grants.sql` (a new 1.5 block at the end).
- `backend/src/pos/domain/schemas.ts` (`SETUP_NAME_MAX` + `READY_NOTE`; `name_ur` for that kind), `types.ts` (`ReadyNoteRow`), `order-schemas.ts` (two create fields), `order-types.ts` (shapes only), `order-live.ts` (KDS row field), `pay-types.ts` (`Receipt` field).
- `backend/src/pos/api/register-pos.ts` (one more `setupRoutes` entry).
- `backend/src/pos/persistence/setup-store.ts` (map entries + the `name_ur` column for `READY_NOTE`), `menu-audit.ts` (`MenuAuditEntity` + `READY_NOTE`), `order-write.ts` (insert, create audit, the answer built from the save), `order-sql.ts` (`ORDER_DETAIL_SELECT`, `readOrder` mapping, `CARD_SELECT`), `pg-pos-order-repository.ts` (start: `ready_notes`), `receipt-sql.ts` (`readOrderPrint`, both receipt builders).
- `backend/src/pos/application/pos-repository.ts` / `setup-service.ts` only if their row union type must name `ReadyNoteRow`.
- `docs/reference/ERROR-CODES.md` and `docs/reference/DATABASE.md` (regenerated with `npm run db:reference` on the disposable database; not by hand).
- Tests under `backend/tests/unit/` and `backend/tests/integration/`.

Frontend (engineer B; starts from the API shapes in section 5, needs no backend code to begin):
- `frontend/src/features/pos/types.ts`, `api.ts` (`PlaceKind` + `'ready-notes'`, shapes, create body).
- `frontend/src/features/pos/setup/PlacesPages.tsx` (a `ready-notes` config with the Urdu field), `setup/shared.tsx` (nav link), `frontend/src/App.tsx` + `frontend/src/app/routes.ts` (route `/pos-setup/ready-notes`), `frontend/src/app/shell/breadcrumbs.ts`.
- `frontend/src/features/pos/order/cart.ts` (`toggleReadyNote`, remark checks), `ItemSheet.tsx` (`InstructionField` gains the note buttons), `DealSheet.tsx` (passes the notes), `CartPanel.tsx` (Remarks button and summary), new `order/RemarksDialog.tsx`, `PosPage.tsx` (cart state and create body), `OrderDetail.tsx`, `KitchenSlip.tsx`.
- `frontend/src/features/pos/pay/receipt/Receipts.tsx` (bill remark line).
- `frontend/src/features/kitchen-screen/types.ts`, `TicketCard.tsx`.
- `frontend/src/features/pos/messages.ts` (Roman Urdu messages of 5.5).
- Tests in `frontend/src/features/pos/__tests__/` and `frontend/src/features/kitchen-screen/__tests__/`.

Excluded: a price, add-on link or stock effect on any remark (PKQ-58); notes per item or per department; editing remarks after send (Phase 2.4 "Edit"); remarks in order lists, filters, search or exports (Phase 2); customer preference / allergy notes (PKQ-47, later); remarks on the token slip; a language setting for prints (Phase 11); Draft / Hold (1.6; it must carry the cart's remarks when built); any change to bill math, payments, credit, discounts, cancellations, refunds, shifts, riders, day report or day close; replacing `pos_guard_order()` or `pos_guard_order_line()`; permission catalog changes; a new dependency.

## 2. Decisions applied (source → what is built)

| # | Rule | Status | Source |
|---|---|---|---|
| D-1 | A list of ready notes kept in setup; one tap at the Counter adds a note, and it reaches the kitchen screen | CONFIRMED | PKQ-50, R-12 |
| D-2 | The list is kept by Owner / Manager with **`pos.setup`** in POS setup ("Ready notes"), next to tables and waiters. R-139 (b) said `menu.manage` holders: by default the same two roles; the list is not part of the selling menu (no menu version), so it sits with the setup lists | DEFAULT (Master) | R-139 (b), brief |
| D-3 | A note has: **note text** (required, 1–40; exactly what the kitchen reads — written as the restaurant writes kitchen notes, e.g. "Kam mirch", "No onion", or in Urdu letters), **Urdu text** (optional, ≤ 40, shown on the button under the note text, as Urdu names of items in 1.1), order, on / off. Switched off, never deleted; note text unique per branch (look-alike texts clash, `pos_name_key`); the list starts empty (nothing is seeded) | DEFAULT (Master) | PKQ-51, R-139 (b), brief |
| D-4 | A tap copies the note text into the remark (no link to the list), so changing or switching off a note never changes an order already sent | DEFAULT (Master), technical | R-139 (b) |
| D-5 | **Line kitchen remark** = the existing line `instruction` (POS-2, ≤ 140, plain text, one per ITEM line and per deal part). Ready-note buttons add / remove the note text; free text can be typed too. Fixed once the line is sent (existing database rule). Items added later carry their own remarks | Existing rule + DEFAULT (Master) (buttons) | R-12, PKQ-50, POS-2 O-24 (changed: preset buttons now exist) |
| D-6 | **Order kitchen remark**: one per order, ≤ 140, ready-note buttons + free text; on every kitchen ticket of the order (all batches), the printed kitchen slip and the order detail | DEFAULT (Master) | README row 1 ("kitchen and bill separate") |
| D-7 | **Bill remark**: one per order, ≤ 140, free text only (ready notes are kitchen instructions); on the bill / receipt (paid and unpaid bill) and the order detail; **never** on a kitchen screen, kitchen slip, KDS live row or token slip | DEFAULT (Master) | README row 1 |
| D-8 | Both order remarks are written when the order is sent (Send, Pay & Send, any order type) and **never change** afterwards; "Add items" does not take them. Reasons: the kitchen already has the tickets; the receipt of a paid bill must reprint the same; same rule as the reference (1.3 D-9). Editing a placed order comes with Phase 2.4 ("Edit") | DEFAULT (Master) | Brief, 1.3 D-9, ERP-ROADMAP 4a Phase 2 |
| D-9 | **No price** on any remark: a remark is a free instruction; anything that costs money is an add-on | PKQ-58 recommendation (**open**), applied | PKQ-58 |
| D-10 | Repeat order (1.2) copies the line remarks as today; it does **not** copy the order kitchen or bill remark (they belong to that day's order; the old order's history does not carry them) | DEFAULT (Master) | 1.2 `repeat-order.ts` |
| D-11 | Remark text: trimmed, one line, the plain-text rules of names (no control or hidden format characters), at most 140 characters | DEFAULT (Master), technical (same as the line instruction) | POS-2 O-24 |

## 3. Reuse (owner: no duplicate code)

- **Ready-note list = the generic POS setup master** (departments / counters / tables / waiters): one more kind `READY_NOTE` / `'ready-notes'` in `SetupStore`, `SetupService`, the `setupRoutes` loop and `PlacesPages.tsx`. The only addition to the generic code is the optional `name_ur` column for this kind (`NameFormDialog` already has `withUrdu`, used by categories and add-ons; `PlacesPages.tsx:396` passes `false` today and takes it from the config).
- **Audit**: `menu_audit` with entity type `READY_NOTE`, `menu_version` NULL (as counters, tables, waiters).
- **Line remark**: the existing `pos_order_line.instruction`, its schema (`optionalText(140)`), `InstructionField`, `instructionError`, KDS card, kitchen slip and order detail display. No new line column.
- **Order remarks**: two `pos_order` columns written by the existing order insert (`order-write.ts`), read by the existing readers (`ORDER_DETAIL_SELECT`, `CARD_SELECT`, `readOrderPrint`). No new endpoint, no new live event.
- **Note buttons**: one frontend component (the note buttons inside `InstructionField`) and one pure helper `toggleReadyNote` in `cart.ts`, used by the item window, the deal window and the Remarks window.
- **Text checks**: server `freeText(140, …)` (as the instruction); frontend `instructionError` (as the instruction).

## 4. Migration outline (`202612260010_pos_remarks.sql`)

Additive or widening only. No existing row is rewritten. Down refuses when 1.5 data exists.

### 4.1 `pos_ready_note` (ADR-0026)

```sql
CREATE TABLE pos_ready_note (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 40 AND name_ur = btrim(name_ur))),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_ready_note_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_ready_note_branch_name_key_unique ON pos_ready_note (branch_id, pos_name_key(name));
CREATE INDEX pos_ready_note_list_idx ON pos_ready_note (branch_id, sort_order, lower(name), id);
CREATE TRIGGER pos_ready_note_guard_update BEFORE UPDATE ON pos_ready_note FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER pos_ready_note_no_delete BEFORE DELETE ON pos_ready_note FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_ready_note_no_truncate BEFORE TRUNCATE ON pos_ready_note FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
```
Same shape as `pos_waiter` (1.4) plus `name_ur` (as `menu_category`). Nothing points to it (D-4), so no foreign key from orders.

### 4.2 `pos_order` columns

| Change | Definition |
|---|---|
| + `kitchen_remark text` | `CONSTRAINT pos_order_kitchen_remark_text CHECK (kitchen_remark IS NULL OR (char_length(kitchen_remark) BETWEEN 1 AND 140 AND kitchen_remark = btrim(kitchen_remark) AND kitchen_remark !~ '[[:cntrl:]]'))` |
| + `bill_remark text` | `CONSTRAINT pos_order_bill_remark_text CHECK (bill_remark IS NULL OR (char_length(bill_remark) BETWEEN 1 AND 140 AND bill_remark = btrim(bill_remark) AND bill_remark !~ '[[:cntrl:]]'))` |

New columns are NULL for every existing row (no rewrite, no table re-validation beyond the new checks on NULLs). `pos_order_line` is not changed.

### 4.3 Guard `pos_guard_order_remarks()`

`BEFORE UPDATE OF kitchen_remark, bill_remark ON pos_order FOR EACH ROW` (trigger `pos_order_remarks_guard`): when either value differs from OLD → `RAISE 'Order remarks are written when the order is sent and never change (Mahir 1.5 D-8)'`. The runtime role has no UPDATE grant on them either; the trigger guards owner-role writes. `pos_guard_order()` is not replaced (its live-version bump rule already compares the whole row).

### 4.4 Runtime grants (`backend/scripts/runtime-grants.sql`, new block after the 1.4 block)

```
-- Mahir parity slice 1.5 (migration 202612260010_pos_remarks,
-- docs/engineering/mahir-1.5-remarks-contract.md 4.4). Ready notes are a POS
-- setup list like tables and waiters (pos.setup); switched off, never deleted.
-- An order's kitchen and bill remarks are set once, at insert.
GRANT SELECT ON pos_ready_note TO :"runtime_role";
GRANT INSERT (id, branch_id, name, name_ur, sort_order), UPDATE (name, name_ur, sort_order, active) ON pos_ready_note TO :"runtime_role";
GRANT INSERT (kitchen_remark, bill_remark) ON pos_order TO :"runtime_role";
```
`branch_id` never in an UPDATE list; no UPDATE on the order remarks; no DELETE / TRUNCATE. `menu_audit` INSERT is already granted.

### 4.5 `menu_audit` widened (the 1.4 lists + `READY_NOTE`)

- `menu_audit_entity_type_check` (drop, re-add): `entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'READY_NOTE', 'CATEGORY', 'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT')`.
- `menu_audit_version` (drop, re-add): `CHECK ((entity_type IN ('COUNTER', 'TABLE', 'WAITER', 'READY_NOTE')) = (menu_version IS NULL))`.
Both are supersets: every existing row passes. `pos_day_stock_links` reads only DEPARTMENT / ITEM rows: unaffected.

### 4.6 Down migration

`LOCK TABLE pos_order, pos_ready_note, menu_audit IN SHARE MODE`; refuses (RAISE, nothing changed) when any `pos_ready_note` row exists, any `pos_order` has `kitchen_remark` or `bill_remark` set, or any `menu_audit` row has `entity_type = 'READY_NOTE'` (audit is never deleted, so the narrower check could not come back). Otherwise: restore the two `menu_audit` checks exactly as in 202612250010 Up; drop `pos_order_remarks_guard` and its function; drop the two constraints and columns; drop the (empty) `pos_ready_note` table. No history row is touched.

## 5. API (branch from `auth.branchId`; another branch's id = 404; error body `{ error: <CODE>, message, ...details }`)

### 5.1 Ready notes (generic setup routes, `setupRoutes` + `['ready-notes', 'READY_NOTE']`)

- `GET /api/pos/ready-notes?active=&search=&limit=&cursor=` → page of `ReadyNoteRow` `{ id, name, name_ur, sort_order, active, created_at, updated_at }` (`pos.setup`); search on `name` and `name_ur`.
- `POST /api/pos/ready-notes` `{ name (1–40), name_ur? (≤ 40; empty → null), sort_order? }` strict → 201 `ReadyNoteRow` (`pos.setup`); audit `menu_audit` READY_NOTE / CREATE.
- `PATCH /api/pos/ready-notes/:id` `{ name?, name_ur?, sort_order?, active? }` strict, at least one → `ReadyNoteRow`; same values → no write, no audit; audit READY_NOTE / UPDATE.
- No DELETE route. Errors: 400 `VALIDATION_ERROR`; 403 `FORBIDDEN`; 404 `POS_READY_NOTE_NOT_FOUND`; 409 `DUPLICATE_READY_NOTE_NAME` (`existing_id`), including a lost race on the unique index (the generic `setupWrite` mapping).
- `GET /api/pos/start` (`pos.order.view`) + `ready_notes: { id, name, name_ur }[]` — active notes of the branch, order `sort_order, lower(name), id`, in the existing `pos3-start-lists` statement (as `tables` and `waiters`). A note added while a Counter is open appears when the Counter reads start again (page open, day start / close, or any existing start reload).

### 5.2 Order create (`POST /api/pos/orders`, `POST /api/pos/orders/pay-and-send`; `createOrderSchema`)

- + `kitchen_remark?: string | null`, `bill_remark?: string | null` — `freeText(140, 'Kitchen remarks')` / `freeText(140, 'Bill remarks')`: trimmed, blank → null, at most 140 characters, refused characters → 400 `VALIDATION_ERROR` (path `kitchen_remark` / `bill_remark`). Any order type.
- Written in the existing order insert; the `ORDER` / `CREATE` audit `after_data` carries each one when set.
- Add items (`POST /api/pos/orders/:id/lines`): unchanged; the strict schema refuses the two keys (400). Line `instruction` on new lines as today.

### 5.3 Read shapes gaining fields

- `PosOrder` (detail and every create / add / pay answer): + `kitchen_remark: string | null`, `bill_remark: string | null` (in `ORDER_DETAIL_SELECT` and the answer `order-write.ts` builds from the save, so both equal the read API). **Not** on `PosOrderRow` (board, lists, POS_ORDER live row unchanged).
- `KdsTicket` (board, ticket, KDS_TICKET live row): + `kitchen_remark: string | null` (`CARD_SELECT`; `order-live.ts` `kdsTicketLiveFields` + `kitchen_remark: z.string().max(140).nullable()`). No `bill_remark`, no money, no customer field: the KDS rule stays.
- `Receipt` (RECEIPT and UNPAID_BILL): + `bill_remark: string | null` (`readOrderPrint`). No `kitchen_remark`; receipt lines still carry no instruction.
- `PosStart` + `ready_notes`.
- Unchanged: `PosOrderRow`, `HistoryOrder` (D-10), POS-5 approval order JSON, credit request, notification payloads, day report.

### 5.4 Live size

The KDS card grows by at most 140 characters per ticket (well inside `KDS_TICKET_MAX_FIELD_BYTES`); no change to `lines_omitted`. The pos5 live-size unit test gains a ticket with a 140-character kitchen remark.

### 5.5 Errors (new codes; ERROR-CODES.md regenerated)

| Code | Status | When | Message on screen (Roman Urdu) |
|---|---|---|---|
| `POS_READY_NOTE_NOT_FOUND` | 404 | unknown / other branch's note (setup) | "Note nahi mila; list dobara kholein." |
| `DUPLICATE_READY_NOTE_NAME` | 409 | same note text in setup (`existing_id`) | "Yeh note pehle se list mein hai." |
| `VALIDATION_ERROR` (path `kitchen_remark` / `bill_remark`) | 400 | longer than 140 or refused characters | "Remarks 140 huroof tak, aik line mein." |

## 6. Places touched (and what they become)

| # | Where | Today | 1.5 |
|---|---|---|---|
| B-1 | `schemas.ts` `SETUP_NAME_MAX`, `setupCreateSchema`, `setupPatchFields` | DEPARTMENT … WAITER, name only | + `READY_NOTE: 40`; `name_ur: urduText(40).optional()` only for `READY_NOTE` |
| B-2 | `setup-store.ts` `TABLE`, `notFound`, `duplicate`, `setupColumns`, `toSetupRow`, `create`, `update`, `list` | name, sort, active | + `READY_NOTE` entries; for that kind the column list, insert, compare and update include `name_ur`, and `listOrdered(..., searchUrdu = true)` |
| B-3 | `menu-audit.ts` `MenuAuditEntity` | … `WAITER` … | + `READY_NOTE` |
| B-4 | `register-pos.ts` `setupRoutes` | 4 entries | + `['ready-notes', 'READY_NOTE']` |
| B-5 | `order-schemas.ts` `createOrderSchema` | no remarks | + `kitchen_remark`, `bill_remark` (5.2) |
| B-6 | `order-write.ts` order insert (`INSERT INTO pos_order … order_reference …`), create audit, built `PosOrder` | no remarks | + the two columns / keys |
| B-7 | `order-sql.ts` `ORDER_DETAIL_SELECT`, `readOrder` mapping, `CARD_SELECT` | — | + `o.kitchen_remark, o.bill_remark` (detail); + `o.kitchen_remark` (card) |
| B-8 | `receipt-sql.ts` `readOrderPrint`, `billReceipt`, `unpaidReceipt` | — | + `o.bill_remark` → `Receipt.bill_remark` |
| B-9 | `pg-pos-order-repository.ts` `start` (`pos3-start-lists`) | counters, tables (+ waiters) | + `ready_notes` |
| B-10 | `order-types.ts`, `pay-types.ts`, `types.ts`, `order-live.ts` | — | shapes of 5.3 |
| F-1 | `setup/PlacesPages.tsx` `CONFIG` | 4 kinds, no Urdu | + `ready-notes` (title "Ready notes", one "note", description "Short kitchen notes offered as buttons at the Counter (Kam mirch, No onion …). Free: anything with a price is an add-on.", empty "No ready notes yet — add Kam mirch, No onion …", maxName 40, `withUrdu: true`, `pos.setup`); list shows the Urdu text; create / edit send `name_ur` |
| F-2 | `setup/shared.tsx` `POS_TABS`, `App.tsx`, `app/routes.ts`, `shell/breadcrumbs.ts` | … Waiters | + "Ready notes" `/pos-setup/ready-notes` (`pos.setup`), after Waiters |
| F-3 | `order/ItemSheet.tsx` `InstructionField` (used by `ItemSheet.tsx:120`, `DealSheet.tsx:226`) | free text only | + optional `notes: ReadyNote[]`: a row of note buttons above the box (note text, Urdu text under it with `Urdu`); a button is "on" when its text is in the remark; tap → `toggleReadyNote` |
| F-4 | `order/cart.ts` | `instructionError` | + `toggleReadyNote(text, noteText)` → `{ text }` or `{ error: 'Remarks 140 huroof tak.' }`: the remark is split on ", "; a part equal to the note (trimmed, case-insensitive) is removed, otherwise the note is appended (", " between parts); never longer than 140 |
| F-5 | `order/CartPanel.tsx` first button row (Discount, Clear) | — | + "Remarks" first (as the design); a small dot when an order remark is set; under the totals, the set remarks in one muted line each ("Kitchen: …", "Bill: …") |
| F-6 | new `order/RemarksDialog.tsx` | — | "Kitchen remarks (poore order ke liye)" (`InstructionField` with the notes) and "Bill remarks (sirf bill par)" (plain field, 140); Save / Cancel; checks with `instructionError` |
| F-7 | `order/PosPage.tsx` cart state, `createBody`, clear / after send | — | cart holds `kitchenRemark`, `billRemark`; body sends each only when non-empty; Clear and a successful send empty them; changing order type keeps them; in Add-items mode the Remarks button shows the order's remarks read-only ("Bhejne ke baad remarks nahi badalte") |
| F-8 | `order/OrderDetail.tsx` (near the reference, `:203`) | reference | + "Kitchen remarks: …" and "Bill remarks: …" when set |
| F-9 | `order/KitchenSlip.tsx` (after the reference, `:43`) | line instructions | + the order's kitchen remark under the header ("Remarks: …"); never the bill remark |
| F-10 | `kitchen-screen/TicketCard.tsx` (`:86` line box) | instruction in a yellow box | line box text "Remarks: …" (design); + the order's kitchen remark in the same yellow style at the top of the card |
| F-11 | `pay/receipt/Receipts.tsx` (after `ReferenceLine`, `:129`) | — | + "Remarks: …" line on RECEIPT and UNPAID_BILL when `bill_remark`; token slip unchanged |
| F-12 | `order/repeat-order.ts` | copies line instructions | unchanged (D-10) |
| F-13 | `types.ts`, `api.ts`, `kitchen-screen/types.ts` | — | `ReadyNote`, `ReadyNoteRow`, `PosStart.ready_notes`, `CreateOrderBody.kitchen_remark? / bill_remark?`, `PosOrder` + 2, `KdsTicket` + `kitchen_remark`, `Receipt` + `bill_remark`, `PlaceKind` + `'ready-notes'` |

The implementer greps again (`instruction`, `order_reference`, `InstructionField`) on the branch head and lists any later find in the build notes; QA checks the list.

## 7. Frontend behaviour

1. **Setup → Ready notes** (`/pos-setup/ready-notes`, `pos.setup`): the existing places list (text, Urdu text, order, on / off, search, add, edit, switch off).
2. **Item / deal window**: the active notes appear as buttons above "Instruction for the kitchen"; tap adds, tap again removes; typing still works; the counter shows "n / 140". No notes set up → the window looks as today.
3. **Remarks button** (cart): opens the Remarks window (F-6). Kitchen remarks reach every kitchen ticket of the order; bill remarks print only on the bill.
4. **Shown**: line remark under its line on the KDS card ("Remarks: Kam mirch"), kitchen slip, cart and order detail (as today); order kitchen remark on the KDS card top, kitchen slip and order detail; bill remark on the bill / receipt and order detail.
5. Owner sees the setup page, the item window with note buttons, the Remarks window, a KDS card and a receipt (screenshots) before the frontend merge.

## 8. Must / Must not / Done when

Must: everything in sections 4–7; reuse the generic setup master, `menu_audit`, the line instruction, the order insert and the existing readers (section 3); one note-button component and one `toggleReadyNote` helper.

Must not: a price, add-on or stock link on a remark; a new line column; a new endpoint other than the generic setup routes; a new live event; changing remarks after send; the bill remark on any kitchen output or KDS live row; a copy of the setup code for notes; replacing `pos_guard_order()` / `pos_guard_order_line()`; any change to bill math, payment, credit, discount, cancel, refund, shift, rider, day report or day close code; backfilling old orders; hard delete; a new dependency.

Done when:
- Migration proven on a disposable PostgreSQL database (never `erp_local`): fresh run; re-run is a no-op; upgrade from 202612250010 with existing orders of every type (paid, unpaid, Done, with a waiter) and existing setup audit rows — they stay valid and can still get items, be paid, bumped and day-closed; grants apply with `runtime-grants.sql`; down works without 1.5 data and refuses with each kind of it.
- Backend typecheck, lint and **all** tests pass; frontend typecheck, lint, all unit tests and build pass on Node 24.
- New tests (section 9) pass; existing tests changed only where a fixture must carry the new fields (each listed in the build notes).
- Screenshots 1366×768 light and dark of the items in 7.5 (Master checks).
- Independent review PASS on the exact commit (section 10).

## 9. Test list

DB / migration: note text 41 characters / leading space refused; Urdu text 41 refused; look-alike note text in the same branch refused, in another branch accepted; delete / truncate of a note refused; `id` / `branch_id` change refused; `kitchen_remark` / `bill_remark` of 141 characters, leading space, newline refused; 140 accepted; update of either remark refused (also by the owner role), insert with them accepted; a live-version bump and a payment of an order with remarks still work; `menu_audit` READY_NOTE row with a menu version refused, without accepted; runtime role cannot update the remarks, cannot update `pos_ready_note.branch_id`, cannot delete a note; down refuses with a note, with an order remark, with a READY_NOTE audit row.
API: ready-note CRUD by Manager (201, audit), by Cashier (403), duplicate (409 `existing_id`), same values (no audit), switch off, Urdu text set / cleared, search by Urdu text; start lists active notes only, in order; create (Send and Pay & Send) with both remarks → order detail, create answer, KDS card and KDS live row carry `kitchen_remark`; receipt and unpaid bill carry `bill_remark`; KDS card / live row has no `bill_remark`; blank remark → null; 141 characters → 400; add items with a remark key → 400; add items keeps the order remarks and the new batch's tickets show the kitchen remark; line instruction with a ready-note text reaches the KDS card as before; board row unchanged; pos5 live-size test with a 140-character kitchen remark.
Frontend: setup page list / add with Urdu / edit / switch off; note buttons in the item and deal windows add and remove text; `toggleReadyNote` unit tests (add to empty, add after text, remove middle part, case-insensitive match, refuse over 140); Remarks window saves both, refuses 141; body carries the remarks only when set; Clear and send empty them; Add-items mode shows them read-only; KDS card shows "Remarks: …" for a line and the order remark at the top; kitchen slip shows the kitchen remark, not the bill remark; receipt shows the bill remark, not the kitchen remark; repeat order does not fill the order remarks.

## 10. Money and review gate

Not money-related: no amount, bill math, payment, credit, discount, cancel, refund, shift, rider money, day report or day close rule or code changes, and no permission controlling them; a remark has no price (D-9). Money-area files are touched for display only: `receipt-sql.ts` (one more column read), `Receipts.tsx` (one printed line), and the order insert in `order-write.ts` (two more text columns; totals untouched).

Review gate (Master decides): by the 1.4 precedent (Master decision 2026-12-17: display-only edits of receipt files counted as "if in doubt"), the Architect recommends **two separate reviewers** (QA + Security / Review). If the Master uses one combined reviewer instead, that reviewer must confirm from the diff that `receipt-sql.ts`, `Receipts.tsx` and `order-write.ts` change nothing but the remark fields.

## 11. Open questions (for the Master → owner)

None new. **PKQ-58** (open since 2026-12-13) is built to its recommendation: no price on any remark; a paid extra is an add-on. If the owner answers otherwise, the change is outside this slice (a priced note would be an add-on with a price, POS-1 add-ons).

Defaults recorded here, not questions: `pos.setup` keeps the list (D-2); note text + optional Urdu text, the kitchen gets the note text (D-3); copy, not link (D-4); order remarks fixed at send (D-8); repeat order does not copy order remarks (D-10); 140 characters (D-11); the list starts empty.

## 12. Risks

- Slice 1.4 and 1.5 touch the same files; building 1.5 before 1.4 lands would conflict (see "Build order").
- A remark is free text: a cashier could type a customer's name or phone into the kitchen remark, which then shows on department screens. The field hint says "Sirf khane ki hidayat; customer ka naam / phone na likhein"; it cannot be enforced (same as the existing line instruction).
- Order remarks cannot be corrected after send until Phase 2.4 ("Edit"); the cashier checks them in the Remarks window before Send. A later kitchen instruction can still go on the remark of newly added items.
- A note switched off while a Counter is open stays offered there until its next start read; harmless (D-4: the text is copied, nothing links to the note).
- The `menu_audit` checks are dropped and re-added (short lock on the audit table; service stopped, LOCAL-SERVER.md).
