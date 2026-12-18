# Mahir parity slice 1.6 — Draft / Hold and the Hold orders list

Status: **Design (Architect), for the owner's look before code** (parity rule: "a design the owner sees before code"). Built to the recommended option 1 of **PKQ-63** (asked now); section 11 says what changes with options 2 and 3. No other new owner question.
Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.6 "Draft / Hold and Draft list"); **PKQ-50** CONFIRMED ("Order hold / park" — "Aadha order rok kar naya shuru; baad mein wapas"); R-139 (a) DEFAULT (pos-kds-purchaser-plan.md: a parked order belongs to its POS counter, is seen by any cashier at that counter, has no number, token or ticket, takes no stock and no money, is discarded with a record at day close; at most 20 per counter); **PKQ-63** asked now (recommendation: each counter its own; Manager sees all counters; they end at day close, with a record); PKQ-44 + slice 1.2 "Dobara order" (`repeat-order.ts`: a cart at today's prices); PKQ-93 + [ADR-0026](../decisions/ADR-0026-branch-on-new-tables.md) (branch on new tables); [ADR-0021](../decisions/ADR-0021-speed-first.md) (live under 1 second); approved Counter design `docs/design/pos-counter-v2-design.dc.html` ("Hold order" in the cart's first button row; "Hold orders (n)" in the header; the "Hold orders" window with "Wapas laayen" / "Hatayen"; resuming with a full cart holds the current cart first); owner "code duplectae na krna".
Module: POS (Counter cart, a new held-order store, live data). Builds on POS-1 counters (`pos_counter`, 202612120010), POS-2 business day and live POS types (`pos_business_day`, `data_change`, 202612130010), POS-5 live type pattern (`KDS_SPARE`, 202612200010), slices 1.2 to 1.5 (cart fields: customer and address, order type and reference, waiter and covers, remarks).
Screen list: [docs/requirements/mahir-parity/1.6-hold-drafts.md](../requirements/mahir-parity/1.6-hold-drafts.md).
Money: **treat as money-related** (section 10): two separate reviewers.

**Build order:** starts from main `e0c11fa` (slices 1.1 to 1.5 merged). Backend and frontend can be built in parallel from sections 4 and 5; the frontend needs no backend code to begin (fake the four routes in its tests).

## 1. Scope (allowed files)

Backend (engineer A):
- `backend/migrations/202612270010_pos_order_drafts.sql` (new; highest on main is 202612260010).
- `backend/scripts/runtime-grants.sql` (a new 1.6 block at the end).
- New: `backend/src/pos/domain/draft-schemas.ts` (zod), `draft-types.ts` (shapes); `backend/src/pos/application/draft-repository.ts` (interface), `draft-service.ts` (permissions, parsing); `backend/src/pos/persistence/pg-pos-draft-repository.ts` (SQL); `backend/src/pos/api/register-pos-drafts.ts` (routes).
- `backend/src/app.ts` (option `posDraftRepository` + one `register…` call, as `posRiderRepository`), `backend/src/server.ts` (one line: `new PgPosDraftRepository(pool)`).
- `backend/src/platform/outbox/data-change-writer.ts` (one new function `appendDraftCountChange`, next to `appendMenuChange`), `backend/src/platform/live/visibility.ts` (`LIVE_TOPICS` + `TOPIC_PERMISSION` `POS_DRAFT`).
- `docs/reference/ERROR-CODES.md` and `docs/reference/DATABASE.md` (regenerated with `npm run db:reference` on the disposable database; not by hand).
- Tests under `backend/tests/unit/` and `backend/tests/integration/` (new `mahir-1.6-hold-drafts-postgres.test.ts`, `mahir-1.6-upgrade-postgres.test.ts`).

Frontend (engineer B):
- `frontend/src/features/pos/types.ts`, `api.ts` (shapes and the four calls of section 5).
- `frontend/src/lib/live.ts` (`LIVE_TOPICS` + `POS_DRAFT`; not in `BASE_LIVE_TOPICS`).
- `frontend/src/features/pos/order/repeat-order.ts` (parameter widened, notice helper; 3, F-3).
- New `frontend/src/features/pos/order/drafts.ts` (pure: cart → hold body, draft → history lines, summary), `use-drafts.ts` (list + live signal), `HoldOrdersDialog.tsx`.
- `frontend/src/features/pos/order/CartPanel.tsx` (Hold order button), `PosPage.tsx` (header button, hold / resume / discard wiring, live topic).
- `frontend/src/features/pos/messages.ts` (Roman Urdu messages of 5.6).
- Tests in `frontend/src/features/pos/__tests__/`.

Excluded: any change to `pos_order`, its lines, guards, readers, the order board, KDS, kitchen slips, receipts, bills, payments, credit, discounts, cancels, refunds, shifts, riders, stock, reports, the day report or the **day close code** (drafts end at day close without a line of day close code, D-4); a draft number or token; a back-office draft history list with filters or export (Phase 2 order lists, README row 3); linking a sent order to the draft it came from; a waiter / phone hold (PKQ-94); permission catalog changes; a new dependency.

## 2. Decisions applied (source → what is built)

| # | Rule | Status | Source |
|---|---|---|---|
| D-1 | The cashier holds a half-made order, starts a new one and brings the held one back later | CONFIRMED | PKQ-50 |
| D-2 | A held order is **not an order**: no order number, token, kitchen ticket, KDS row, bill, payment, stock, report, day total or board row; nothing but the draft routes reads it | DEFAULT (earlier) | R-139 (a) |
| D-3 | Each counter sees its own held orders (any cashier at that counter); **Owner / Manager see every counter's** (read only for other counters). Resume and "Hatayen" only at the draft's own counter | PKQ-63 option 1 (**asked now**), R-139 (a) | PKQ-63 |
| D-4 | Held orders **end by themselves when the day is closed**, with their record kept; they **never stop or slow the day close**. Built without touching the day close: a draft belongs to the business day it was held in, and a draft still OPEN in a closed day reads as **EXPIRED** (ended at the day's close time, by its closer) | PKQ-63 option 1, R-139 (a); the mechanism DEFAULT (Master), technical | PKQ-63 |
| D-5 | At most **20** open held orders per counter; the 21st is refused with a clear message | DEFAULT (earlier) | R-139 (a) |
| D-6 | Hold needs `pos.order.create`, an open business day, an active counter and at least one line; no open shift needed (as Send without payment). Not offered while adding items to a sent order or while a send is in progress / waiting for retry | DEFAULT (Master) | design ("Hold ke liye cart mein item hon") |
| D-7 | **Copied** on hold and back on resume: order type, customer (saved customer id, or the typed name and phone), saved address id, address text, delivery area, table, waiter, covers, reference, kitchen remark, bill remark, and every line with size, add-ons, quantity and kitchen remark (deal parts included). **Not copied**: a discount given in the cart, a changed delivery charge (both are money decisions of the moment; given again after resume), payment, a Market Delivery credit decision (read again) | DEFAULT (Master) | brief, 1.2–1.5 |
| D-8 | Resume puts the lines into the cart **at today's prices**, through the 1.2 "Dobara order" code: lines whose price changed since the hold are marked, items / sizes / add-ons / deals no longer on sale are left out and named. Held prices are never honoured; every Send check runs again | DEFAULT (Master), reuse | PKQ-44, mahir-1.2 contract section 3 ("Dobara order", `repeat-order.ts`) |
| D-9 | Resuming while the cart has items: the current cart is held first, then the chosen one comes back (design). With 20 already held the current cart cannot be held: resume is refused until one is removed. **As built (DEFAULT (Master), safer than an automatic hold):** with a non-empty cart "Wapas laayen" first asks "Cart mein n lines hain…" with two choices, "Current order hold karke wapas laayen" (the hold above, then resume) or "Cart clear karke wapas laayen" (the cart is dropped, then resume), or Cancel; nothing is held or dropped without that tap | design + D-5 | design |
| D-10 | "Hatayen" (discard): any `pos.order.create` holder at that counter, after a confirmation; no approval (it has no money, number or ticket); the record is kept | DEFAULT (Master) | design, R-139 (a) |
| D-11 | No number: a held order is shown as "customer name or Walk-in · order type · time held" with its items | DEFAULT (earlier) | R-139 (a), design |
| D-12 | Stored on the server (one table), not in the browser: survives reload, power cut and another browser at the same counter; the header count is live under 1 second | DEFAULT (Master), technical | ADR-0021 |
| D-13 | Names and prices inside a held order are **what the Counter showed at hold**, kept only to name left-out items and mark changed prices; they are never used for any amount | DEFAULT (Master), technical | D-8 |
| D-14 | Who sees all counters: the existing **`pos.shift.manage`** ("See every shift with its cash figures, close a shift left open, review closed shifts": the oversight of every counter; Owner and Manager by default, not Cashier). Used only to read; it is not changed. No new permission | DEFAULT (Master) | PKQ-63 option 1 ("Manager sab counters ke … dekh sake") |

## 3. Design choice and reuse

**Separate table, not `pos_order` with a status.** A `pos_order` row draws a number (and a token), is guarded by `pos_guard_order()`, appears on the board as a POS_ORDER live row, blocks the day close until Done, feeds reports, stock-from-sales and the day report, and its lines create KDS tickets. A "draft" status would need a "not draft" filter in every one of those readers, and one missed filter sends a held order to the kitchen or into the money. A separate table cannot leak by construction: only the four draft routes read it. It stores the cart as one **validated JSON snapshot** (the cart is unfinished by nature: half-filled customer, no totals), with lifecycle columns beside it.

**Expiry without touching day close (D-4).** Storing EXPIRED would need an UPDATE step and locks inside `closeDay`, the most guarded money transaction. Instead the draft keeps `business_day_id`; a DB guard refuses resume / discard once that day is not OPEN, and the API reports such a draft as `EXPIRED` with `ended_at` = the day's `closed_at` and `ended_by` = its closer. The record is the row itself plus its day. Day close cannot be blocked or slowed by drafts because it never reads them.

Reuse (owner: no duplicate code):
- **Resume = "Dobara order"**: the snapshot lines have the shape of `HistoryOrderLine` (1.2), so `repeatOrder()` in `repeat-order.ts` rebuilds the cart unchanged; only its parameter widens from `HistoryOrder` to `Pick<HistoryOrder, 'lines'>`, and the notice text of `PosPage.repeat()` moves into one helper used by both (F-3).
- **Cart → body**: the hold body is built from the same cart state `createBody()` reads (customer fields, remarks, reference, covers via `coversValue`), and lines from `describeEntry` / `menuPrices` (names and today's prices); no second price logic.
- **Text and id checks**: server `freeText`, `idSchema`, `ORDER_TYPES` and the money pattern from `order-schemas.ts`; frontend `instructionError` / existing field limits.
- **Retry safety**: `idempotencyKeyOf`, `requestHash`, `assertSameRequest` (platform idempotency), as order create.
- **Errors reused**: `POS_COUNTER_NOT_FOUND`, `COUNTER_INACTIVE`, `NO_OPEN_DAY`, `IDEMPOTENCY_CONFLICT`, `VALIDATION_ERROR`, `FORBIDDEN`.
- **Live**: the `data_change` table, NOTIFY and the stream as every POS type; the Counter adds the topic like `POS_RIDER` (`useExtraLiveTopics`, `useLiveRows`). One small signal row per counter (the MENU-signal pattern), not one row per draft: no customer data travels on the stream.
- **Delete / truncate guard**: `pos_reject_mutation()`.

## 4. Database (`202612270010_pos_order_drafts.sql`)

Additive only. No existing row is rewritten. Down refuses when 1.6 data exists.

### 4.1 `pos_order_draft` (ADR-0026)

```sql
CREATE TABLE pos_order_draft (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  business_day_id uuid NOT NULL,
  pos_counter_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESUMED', 'DISCARDED')),
  snapshot jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  ended_at timestamptz,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT pos_order_draft_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_order_draft_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_draft_counter FOREIGN KEY (pos_counter_id, branch_id) REFERENCES pos_counter (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_draft_request UNIQUE (branch_id, created_by, request_key),
  CONSTRAINT pos_order_draft_ended CHECK ((status = 'OPEN') = (ended_by IS NULL) AND (ended_by IS NULL) = (ended_at IS NULL)),
  -- As built (hardening): COALESCE(..., false) so a missing key (NULL) is refused, not passed; CASE so a scalar
  -- "lines" never reaches jsonb_array_length (which would raise instead of failing the check).
  CONSTRAINT pos_order_draft_snapshot CHECK (COALESCE(jsonb_typeof(snapshot) = 'object' AND jsonb_typeof(snapshot -> 'order_type') = 'string'
    AND CASE WHEN jsonb_typeof(snapshot -> 'lines') = 'array' THEN jsonb_array_length(snapshot -> 'lines') BETWEEN 1 AND 250 ELSE false END
    AND octet_length(snapshot::text) <= 262144, false))
);
CREATE INDEX pos_order_draft_open_idx ON pos_order_draft (branch_id, pos_counter_id, created_at DESC) WHERE status = 'OPEN';
CREATE INDEX pos_order_draft_day_idx ON pos_order_draft (business_day_id);
CREATE TRIGGER pos_order_draft_no_delete BEFORE DELETE ON pos_order_draft FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_draft_no_truncate BEFORE TRUNCATE ON pos_order_draft FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
```
Column comments: `status` — "EXPIRED is not stored: an OPEN draft whose business day is CLOSED reads as EXPIRED (Mahir 1.6 D-4)"; `snapshot` — "The cart as the Counter held it (contract 5.1); names and prices informational only (D-13)".

### 4.2 Guard `pos_guard_order_draft()`

`BEFORE INSERT OR UPDATE ON pos_order_draft FOR EACH ROW` (trigger `pos_order_draft_guard`):
- INSERT: `NEW.status = 'OPEN'`, `ended_by` / `ended_at` NULL, `created_at := clock_timestamp()`; the day (`business_day_id`) must be OPEN (plain read) → else `RAISE 'A draft is held only in the open business day (Mahir 1.6 D-6)'`.
- UPDATE: `OLD.status = 'OPEN'` and `NEW.status IN ('RESUMED', 'DISCARDED')` and `NEW.ended_by IS NOT NULL`; every other column equal to OLD (`id, branch_id, business_day_id, pos_counter_id, snapshot, created_by, created_at, request_key, request_hash`); `NEW.ended_at := clock_timestamp()`; OLD's day must still be OPEN → else `RAISE 'This held order ended with its business day (Mahir 1.6 D-4)'`. Any other change → `RAISE`.

The plain day read is enough: a resume committed in the same instant as a day close only puts a cart back on a screen whose next Send is refused (`NO_OPEN_DAY`); nothing of money or the kitchen can follow.

### 4.3 Live type `POS_DRAFT`

- `data_change_entity_type_check` + `'POS_DRAFT'` with a copy of the `pg_temp.pos5_set_values` helper of 202612200010 (as `pg_temp.mahir16_set_values`; pg_temp functions do not persist between migrations), so the current list is extended exactly, whatever it holds now.
- `ALTER TABLE data_change ADD CONSTRAINT data_change_pos_draft_permission CHECK (entity_type <> 'POS_DRAFT' OR view_permission = 'pos.order.create');`
- `data_change_department_scope` and `data_change_fields_check` (1 KB) need no change: a POS_DRAFT row has no department and ~120 bytes of fields.

### 4.4 Runtime grants (`backend/scripts/runtime-grants.sql`, new block after the 1.5 block)

```
-- Mahir parity slice 1.6 (migration 202612270010_pos_order_drafts,
-- docs/engineering/mahir-1.6-hold-drafts-contract.md 4.4). A held order is
-- inserted once; its only change is OPEN -> RESUMED / DISCARDED (guarded,
-- ended_at stamped by the trigger). Never deleted. data_change is already granted.
GRANT SELECT, INSERT (id, branch_id, business_day_id, pos_counter_id, snapshot, created_by, request_key, request_hash),
  UPDATE (status, ended_by) ON pos_order_draft TO :"runtime_role";
```
No DELETE / TRUNCATE; `branch_id`, `snapshot` never in an UPDATE list. The `pos_counter` row lock (4.5) uses the existing UPDATE grant on `pos_counter`.

### 4.5 Locks (no deadlock with order create or day close)

Every draft write (hold, resume, discard) first takes `SELECT 1 FROM pos_counter WHERE id = $1 AND branch_id = $2 FOR NO KEY UPDATE` (the draft's counter), then writes the draft, then calls `appendDraftCountChange` (last write). This serialises the open count and the limit of 20 per counter. `FOR NO KEY UPDATE` does not conflict with the KEY SHARE that order, shift and draft foreign keys take on `pos_counter`, so order create, shift open and Pay & Send never wait on it. No draft write locks `pos_business_day` (the day is only read; its FK takes KEY SHARE, compatible with the day's `FOR NO KEY UPDATE` in order create and close). Order: counter → draft → `data_change_cursor`, the same direction as every other writer.

### 4.6 Down migration

`LOCK TABLE pos_order_draft, data_change IN SHARE MODE`; refuses (RAISE, nothing changed) when any `pos_order_draft` row exists or any `data_change` row has `entity_type = 'POS_DRAFT'`. Otherwise: drop `data_change_pos_draft_permission`; remove `'POS_DRAFT'` from `data_change_entity_type_check` (same helper); drop the trigger and function; drop the (empty) table. No history row is touched.

## 5. API (branch from `auth.branchId`; another branch's id = 404; error body `{ error: <CODE>, message, ...details }`)

### 5.1 Hold — `POST /api/pos/drafts` (`pos.order.create`; `Idempotency-Key` header required)

Body (strict; `draftHoldSchema`):

| Field | Rule |
|---|---|
| `pos_counter_id` | id, required |
| `order_type` | `ORDER_TYPES`, required |
| `customer_id` | id or null |
| `customer_name` | `freeText(60)` or null |
| `customer_phone` | `freeText(40)` or null (as typed; not the send pattern — the cart may be half typed) |
| `delivery_address_id`, `delivery_area_id`, `pos_table_id`, `waiter_id` | id or null |
| `delivery_address` | `freeText(300)` or null |
| `covers` | whole number 1 … 99 or null |
| `order_reference` | `freeText(30)` or null |
| `kitchen_remark`, `bill_remark` | `freeText(140)` or null |
| `lines` | 1 … 250 `DraftLine`; at most 50 `ITEM` / `DEAL` lines and 200 lines in all (`MAX_PRODUCED_LINES`); the first line is not a `DEAL_PART`; a `DEAL_PART` follows a `DEAL` or another `DEAL_PART` |

`DraftLine` (strict; the `HistoryOrderLine` shape without `line_id` / `parent_line_id`): `line_kind` `ITEM | DEAL | DEAL_PART`; `menu_item_id` id; `menu_item_size_id` id (null only on `DEAL`); `deal_part_id` id on `DEAL_PART`, else null; `item_name` 1 … 120; `size_name` ≤ 40 or null; `quantity` whole 1 … 99 (`DEAL_PART` 1 … 999); `unit_price` money `"0"` … `"99999999999.99"` (normalised to two decimals); `addons` ≤ 10 of `{ addon_id, name (1 … 80), unit_price }`; `instruction` `freeText(140)` or null. Plain-text rules of `freeText` everywhere (no control or hidden characters). Blank text → null.

Before the transaction (as built, review fix): the snapshot's size as PostgreSQL writes it (`snapshotTextBytes`, equal to the CHECK's `octet_length(snapshot::text)`) over 262 144 bytes → 400 `DRAFT_TOO_LARGE` `{ bytes, limit }` (a body inside every field limit can still pass 256 KB, e.g. 200 lines with 10 long add-ons each; without this it reached the CHECK as a 500).

Server steps (one transaction): counter of the branch (404 `POS_COUNTER_NOT_FOUND`) and active (409 `COUNTER_INACTIVE`); lock the counter (4.5); retry check `(branch, created_by, request_key)` → same hash: **201 with the stored draft and header `idempotent-replay: true`**, other hash: 409 `IDEMPOTENCY_CONFLICT`; the open day (409 `NO_OPEN_DAY`); open drafts of the counter in the open day < 20 (409 `DRAFT_LIMIT_REACHED`, `{ limit: 20 }`); insert (snapshot = the parsed body without `pos_counter_id`, plus `"v": 1`); `appendDraftCountChange`. The ids inside the snapshot are **not** checked against menus, customers, tables or areas: they are hints read back only by the Counter, which rebuilds the cart from today's menu, and every Send check runs again (D-8, D-13).

Answer 201 `PosDraft`.

### 5.2 List — `GET /api/pos/drafts?pos_counter_id=<id>` or `?all=true`

- `pos_counter_id`: `pos.order.create`; that counter's **open** drafts (status OPEN and day OPEN), newest first.
- `all=true`: `pos.shift.manage` (else 403 `FORBIDDEN`); every counter's open drafts, counter order then newest first.
- Neither or both → 400 `VALIDATION_ERROR`. Answer `{ items: PosDraft[] }` (bounded: ≤ 20 per counter, no paging).

### 5.3 Resume — `POST /api/pos/drafts/:id/resume` and discard — `POST /api/pos/drafts/:id/discard`

Body (strict) `{ pos_counter_id }`; `pos.order.create`. Steps: draft of the branch (404 `POS_DRAFT_NOT_FOUND`); `draft.pos_counter_id ≠ pos_counter_id` → 409 `DRAFT_OTHER_COUNTER` `{ counter_name }`; lock the counter (4.5); `UPDATE … SET status = 'RESUMED' | 'DISCARDED', ended_by = caller WHERE id = $1 AND status = 'OPEN'` (the guard refuses a closed day); then `appendDraftCountChange`.
- Already in the asked end state **by the same caller** → 200 with the draft, no write (a retried request gets its answer back; no key needed).
- Otherwise not OPEN (resumed / discarded by someone else, or EXPIRED) → 409 `DRAFT_NOT_OPEN` `{ status }`.
Answer 200 `PosDraft` (resume: the snapshot is what the Counter rebuilds the cart from).

### 5.4 Shape `PosDraft`

`{ id, pos_counter_id, counter_name, status: 'OPEN' | 'RESUMED' | 'DISCARDED' | 'EXPIRED', created_by_name, created_at, ended_by_name, ended_at, snapshot }` — `status` EXPIRED, `ended_at` / `ended_by_name` from the day when the stored status is OPEN and the day is CLOSED (one SQL `CASE` in the store's select). `snapshot` = 5.1 body fields (without `pos_counter_id`) + `v`.

### 5.5 Live (`POS_DRAFT`, ADR-0021)

`appendDraftCountChange(client, branchId, counterId)` — ONE named statement (`live-data-pos-draft-writer-v1`), the `appendMenuChange` pattern: counts the counter's open drafts in the open day, draws one seq from `data_change_cursor`, upserts `data_change` (`entity_type 'POS_DRAFT'`, `entity_key` and `entity_id` = counter id, no location, no department, `view_permission 'pos.order.create'`, `live_version = nextval('outbox_entity_seq')`, `op 'UPSERT'`, fields `{ pos_counter_id, open_count, live_version }`), `pg_notify('data_change', branch)`. Visibility: `LIVE_TOPICS` + `POS_DRAFT`, `TOPIC_PERMISSION.POS_DRAFT = 'pos.order.create'` (a STATION never gets it: not in `STATION_TOPICS`). No customer data on the stream.

### 5.6 Errors (new codes; ERROR-CODES.md regenerated)

| Code | Status | When | Message on screen (Roman Urdu) |
|---|---|---|---|
| `DRAFT_LIMIT_REACHED` | 409 | 20 open at this counter (`limit`) | "Is counter par 20 orders pehle se hold par hain; pehle koi wapas laayen ya hatayen." |
| `POS_DRAFT_NOT_FOUND` | 404 | unknown / other branch's draft | "Hold order nahi mila; list dobara kholein." |
| `DRAFT_OTHER_COUNTER` | 409 | draft of another counter (`counter_name`) | "Yeh hold order {counter_name} ka hai; wahin se wapas laayen." |
| `DRAFT_NOT_OPEN` | 409 | resumed / removed by someone else, or ended with the day (`status`) | "Yeh order ab hold par nahi (wapas liya ja chuka, hataya gaya ya din band ho gaya)." |
| `DRAFT_TOO_LARGE` | 400 | snapshot over 256 KB (`bytes`, `limit`); added by the review fix | "Yeh order hold ke liye bohat bara hai; isay bhej dein ya kuch lines kam karein." |
| reused `NO_OPEN_DAY` | 409 | hold without an open day | existing text |

## 6. Places touched

| # | Where | 1.6 |
|---|---|---|
| B-1 | `domain/draft-schemas.ts` (new) | `draftHoldSchema`, `draftLineSchema`, `draftEndSchema`, `draftListQuerySchema` (5.1–5.3); imports `freeText`, `idSchema`, `ORDER_TYPES`, `MAX_PRODUCED_LINES`, `shownMoney` (as built: `shownMoney` in `domain/order-schemas.ts` changed from a module constant to an export, no other change, so draft money reuses the order money rule) |
| B-2 | `domain/draft-types.ts` (new) | `PosDraft`, `DraftSnapshot`, `DraftLine`; `MAX_DRAFT_SNAPSHOT_BYTES`, `snapshotTextBytes`, `draftTooLarge` (review fix, 5.1) |
| B-3 | `application/draft-service.ts`, `draft-repository.ts` (new) | permissions (`pos.order.create`; `all` → `pos.shift.manage`), parse, `requestHash('DRAFT_HOLD', body)` |
| B-4 | `persistence/pg-pos-draft-repository.ts` (new) | 5.1–5.4 SQL in `withRetriedTransaction` / `readerFor`, as the other POS repositories |
| B-5 | `api/register-pos-drafts.ts` (new), `app.ts`, `server.ts` | four routes; wiring as `posRiderRepository` |
| B-6 | `platform/outbox/data-change-writer.ts` | + `appendDraftCountChange` (5.5) |
| B-7 | `platform/live/visibility.ts` | + `POS_DRAFT` topic and permission |
| F-1 | `types.ts`, `api.ts` | `PosDraft`, `DraftSnapshot`, `DraftLine`, `HoldDraftBody`; `holdDraft(body, key)`, `listDrafts({ counterId } \| { all: true })`, `resumeDraft(id, counterId)`, `discardDraft(id, counterId)` |
| F-2 | `lib/live.ts` | + `'POS_DRAFT'` in `LIVE_TOPICS` |
| F-3 | `order/repeat-order.ts` | `repeatOrder(order: Pick<HistoryOrder, 'lines'>, index)`; + `repeatNotice(result, since: 'order' \| 'hold')` (the text now built in `PosPage.repeat()`: "pichle order se" / "hold ke waqt se") |
| F-4 | `order/drafts.ts` (new, pure) | `toHoldBody(state, entries, index)` (fields of D-7 from the same state `createBody()` reads; lines with names and today's prices from `describeEntry` / `menuPrices`; deal parts right after their deal); `draftLines(draft)` → `HistoryOrderLine[]` (`parent_line_id: null`, `line_id` absent, DEAL size `''`); `draftTitle`, `draftItems` (summary text) |
| F-5 | `order/use-drafts.ts` (new) | the counter's open drafts: `listDrafts` at Counter open, on counter change, on start reload / `hello.fresh`, and on a `POS_DRAFT` row of this counter with a newer `live_version` (`useLiveRows`); `count` = list length; Manager list (`all`) read when the window is switched to "Sab counters" |
| F-6 | `order/HoldOrdersDialog.tsx` (new) | the design window (7.3) |
| F-7 | `order/CartPanel.tsx` (first button row: Remarks, Discount, Clear) | + "Hold order" (design colours); disabled with "Hold ke liye cart mein item hon" when empty; hidden in Add-items mode |
| F-8 | `order/PosPage.tsx` | `useExtraLiveTopics(canSell ? ['POS_DRAFT'] : [])`; "Hold orders (n)" button in `counterTabs` (when `canSell`); `hold()`, `resume(draft)`, `discard(draft)` (7.1–7.4); restore of cart state; error messages |
| F-9 | `messages.ts` | 5.6 texts and the toasts of 7 |

The implementer greps again (`repeatOrder`, `createBody`, `resetCart`, `useExtraLiveTopics`) on the branch head and lists any later find in the build notes; QA checks the list.

## 7. Frontend behaviour

1. **Hold order** (cart): builds the body (F-4) and posts it with a fresh `Idempotency-Key` (kept until the answer, so a double tap or retry gives one draft). On success: `resetCart()`, toast "Order hold par chala gaya · naya order shuru karein". On error: the cart stays as it was, message of 5.6.
2. **Hold orders (n)** (header, next to the view tabs): n = this counter's open drafts, live (F-5); warning colours when n > 0 (design).
3. **Hold orders window**: newest first; each row "customer name or Walk-in · order type · hh:mm", items ("Zinger Burger ×2, Pepsi (Regular)"), total at today's prices (`repeatOrder` + `cartTotal`, labelled "aaj ki qeemat"), held by. Buttons "Wapas laayen" and "Hatayen". Empty: "Koi order hold par nahi." A holder of `pos.shift.manage` gets a "Sab counters" switch: rows of other counters show the counter name and no buttons ("{counter} se wapas laayen").
4. **Wapas laayen**: in Add-items mode refused ("Pehle yeh order bhejein ya Clear karein"). If the cart has items, step 1 runs first (D-9); if that fails, nothing else happens. Then `resumeDraft`; on success the cart becomes: `repeatOrder(draftLines(draft))` entries; order type (Car Service only while switched on, else Takeaway, as `repeat()`); customer fields, remarks, reference, table / waiter / covers, address and area; a saved customer is read again with the existing Counter customer read (gone or off → the typed name and phone stay, the id is dropped, a notice says so); discount and charge change empty (D-7). The notice of `repeatNotice(result, 'hold')`; toast "Hold order wapas aa gaya" or, after a swap, "Order wapas aa gaya · current order hold par chala gaya". On `DRAFT_NOT_OPEN` / `POS_DRAFT_NOT_FOUND` the list is read again.
5. **Hatayen**: confirmation "Yeh hold order hata dein? Wapas nahi aayega." → `discardDraft`; the row leaves the list.
6. Owner sees the cart with "Hold order", the header with a count, the window (own counter and Manager "Sab counters") and a resumed cart with a price-changed line and a left-out item (screenshots 1366×768, light and dark) before the frontend merge.

## 8. Must / Must not / Done when

Must: everything in sections 4–7; resume only through `repeatOrder`; one table; one live signal row per counter.

Must not: touch `pos_order`, KDS, bills, payments, credit, discounts, cancels, refunds, shifts, riders, stock, reports, day report or **day close** code; give a draft a number or token; send customer data on the live stream; honour held prices; copy a discount or a charge change; hard delete; a new permission; a new dependency.

Done when:
- Migration proven on a disposable PostgreSQL database (never `erp_local`): fresh run; re-run is a no-op; upgrade from 202612260010 with existing orders, days (open and closed) and live rows — all still work (send, pay, bump, day close); grants apply with `runtime-grants.sql`; down works without 1.6 data and refuses with a draft row and with a POS_DRAFT live row.
- Backend typecheck, lint and **all** tests pass; frontend typecheck, lint, all unit tests and build pass on Node 24.
- New tests (section 9) pass; existing tests changed only where needed (each listed in the build notes).
- Screenshots of 7.6 (Master checks).
- Two independent reviewers PASS on the exact commit (section 10).

## 9. Test list

DB / migration: insert with status other than OPEN refused; insert into a closed day refused; `ended_*` on insert refused; update of `snapshot`, `branch_id`, `pos_counter_id`, `business_day_id`, `created_*` refused (also by the owner role); OPEN → RESUMED and OPEN → DISCARDED accepted with `ended_at` stamped; RESUMED → anything refused; OPEN → RESUMED after the day closed refused; delete / truncate refused; snapshot not an object / no lines / 251 lines / over 256 KB refused; other branch's counter or day refused (composite FKs); duplicate `(branch, user, request_key)` refused; data_change POS_DRAFT row with another view permission refused; runtime role cannot delete, cannot update `snapshot`; down refuses with a draft, with a POS_DRAFT live row.
API: hold by Cashier (201, snapshot normalised, live row with `open_count` 1); retry with the same key → same draft, replay header, no second row, one live bump; same key other body → 409 `IDEMPOTENCY_CONFLICT`; hold without lines / 51 top lines / DEAL_PART first / bad characters → 400; a valid body whose snapshot passes 256 KB → 400 `DRAFT_TOO_LARGE`, no row, and the counted size equals `octet_length(snapshot::text)` (review fix); switched-off counter → 409; no open day → 409 `NO_OPEN_DAY`; 21st at a counter → 409 `DRAFT_LIMIT_REACHED` (and 20 concurrent holds plus one more at the same counter leave exactly 20); list own counter (only OPEN in the open day, newest first); `all=true` by Manager lists every counter, by Cashier 403; neither / both params 400; resume → RESUMED, `open_count` drops, list no longer shows it; resume again by the same user → 200 no write; by another user → 409 `DRAFT_NOT_OPEN`; resume at another counter → 409 `DRAFT_OTHER_COUNTER`; resume / discard of another branch's id → 404; after day close: list empty, the draft reads EXPIRED with the day's `closed_at` and closer, resume → 409 `DRAFT_NOT_OPEN` `{ status: 'EXPIRED' }`; day close with open drafts succeeds unchanged (no blocker, no new step); no `pos_order`, ticket, board row, KDS row, bill, stock row or report figure appears for any draft; live stream: a STATION and a user without `pos.order.create` never get POS_DRAFT; hold → the Counter's stream gets the row in under 1 second (existing live timing test pattern).
Frontend: `toHoldBody` carries every D-7 field and no discount / charge change; deal parts follow their deal; `draftLines` → `repeatOrder` round trip rebuilds the same cart at unchanged prices; a changed price is marked; an item off the menu is left out and named; Hold button disabled when empty, hidden in Add-items mode; hold empties the cart; header count follows a POS_DRAFT row; resume with a full cart holds it first; failed first hold stops the resume; `DRAFT_NOT_OPEN` re-reads the list; discard asks first; Manager "Sab counters" shows other counters without buttons; Cashier has no switch; Car Service draft resumes as Takeaway when Car Service is off; repeat order (1.2) still works and its notice text is unchanged.

## 10. Money and review gate

The code touches no amount, payment, bill, credit, discount, cancel, refund, shift, rider money, report, day report or day close code, and no permission that controls them (D-4 keeps day close untouched by design). It is nonetheless **treated as money-related** under "if in doubt": it decides what happens to carts at day close (a listed money area), it deliberately drops a cart's discount and charge change (D-7), it stores the prices the Counter showed (D-13), and it edits `PosPage.tsx` / `CartPanel.tsx`, which host Pay & Send and the discount flow. Review: **two separate reviewers** (one QA, one Security / Review). The Security reviewer checks in particular: branch isolation of all four routes, the `all=true` permission, the idempotency path, that the snapshot ids are never resolved server-side, that nothing outside the draft routes reads `pos_order_draft`, and the POS_DRAFT live visibility.

## 11. Open questions (for the Master → owner)

**PKQ-63** — **CONFIRMED 2026-12-18: option 1** "Har counter ke apne, din band par khatam" (picked on the card). Built to option 1, "Har counter ke apne, din band par khatam". What changes with the other answers:
- **Option 2, "Sab counters par sab ke"**: no database change. API: the list drops `pos_counter_id` (every `pos.order.create` holder sees the branch's open drafts; `all=true` and its `pos.shift.manage` check go); resume / discard drop the `DRAFT_OTHER_COUNTER` check (the order is then sent from the resuming counter); the limit of 20 becomes per branch or stays per counter (Master asks with the change); the live signal becomes one branch row (`entity_key 'BRANCH'`) or the Counter sums the counter rows; the header count = the branch total; the window shows the counter name on every row. About half a day.
- **Option 3, "Har counter ke apne, agle din tak rahen"**: the guard (4.2) and the EXPIRED rule change from "its day is CLOSED" to "its day **and the next business day** are closed" (a draft held today can be resumed tomorrow and ends at tomorrow's close); hold still needs an open day; the list and count read "OPEN and not yet expired by that rule"; the limit counts drafts of both days. One migration function and one SQL condition change; no table change; day close still untouched. About half a day.
If PKQ-63 is answered before code starts, the engineer builds that answer directly.

No new PKQ is needed (1.6 takes no PKQ number; PKQ-107 and PKQ-108 went to slice 2.1): the limit of 20, "no number" and "ended at day close with a record" are earlier R-139 (a) defaults; discard without approval (D-10), what is copied (D-7), Manager seeing all through `pos.shift.manage` (D-14) are DEFAULT (Master) recorded here.

## 12. Risks

- **Per-counter view is an organising rule, not a security boundary**: the counter is the one the device sends (as for orders today, O-15); a cashier could ask the list of another counter's id. Every cashier already sees every order on the board, so no secret is exposed; stated so the reviewers do not treat it as a defect. **Accepted risk (security review finding 2):** "own counter" for list, resume and discard relies on the `pos_counter_id` the device sends; the server checks only that the counter is of the branch (and, on resume / discard, that it is the draft's counter). Hardening, tying the counter to the caller's open shift counter, is left for later (with the shift / counter work), not built in 1.6.
- **Stale count after another device closes the day**: the Counter learns of the close as today (start reload, reconnect, or the next refused send) and then reads the list again; until then the count may show drafts that answer `DRAFT_NOT_OPEN` (the list is then re-read). No wrong order can result.
- The snapshot keeps the customer's name and phone as typed, never deleted (as orders keep them); a back-office view of past drafts comes only with Phase 2.
- `PosPage.tsx` is large and shared by every Counter slice; one engineer edits it at a time.
- The `data_change` check is dropped and re-added (short lock on the live table; service stopped, LOCAL-SERVER.md).
