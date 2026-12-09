# Phase 4A / 4C design — kitchen demand, Kitchen login, stock count

Status: **DRAFT design (Architect / Database), for the Master.** Docs only; nothing here is built, migrated or approved beyond what ADR-0019 already records.
Revision 2 (2026-12-09): owner answers OQ-1 … OQ-11 (ADR-0019 update, all as recommended) and the Master's decisions after the security design review are worked in. The main changes:
- excess on receive is controlled (1.4a);
- the blind-count leak audit (5.6), and the finaliser now picks the recount lines;
- a ledger sequence number makes the count cut-off exact (1.5);
- triggers take the document locks themselves (1.6);
- transfers inside one kitchen are internal, and a demand may deliver to a kitchen freezer (1.2);
- Kitchen scoping fails closed (1.3).
Binding source: [ADR-0019](../decisions/ADR-0019-kitchen-demand-and-stock-count.md) D-01 … D-04 (owner decisions 2026-12-09).
Checked against: ADR-0008 (locations, ledger), ADR-0009 (receiving), ADR-0011 (transfers), ADR-0014 / ADR-0015 with [identity-1a-contract.md](identity-1a-contract.md) and [identity-1b-contract.md](identity-1b-contract.md) (roles, permission catalog, `requires`), ADR-0016 (inactive masters, receive form), ADR-0018 (negative stock on transfers; branch `feat/negative-stock`, migration `202612090010_inventory_negative_stock_transfers.sql`, read but not edited), current migrations and `backend/src/inventory` transfer / stock code.

Words used below:
- **demand** = requisition (`stock_requisition`, number `REQ-000001`).
- **approval item** = an item whose new setting "Needs approval before sending to a kitchen" is Yes.
- **kitchen set** of a Kitchen user = the KITCHEN location linked to the user plus the FREEZER locations whose parent is that kitchen.
- **OQ-n** = a business point put to the owner (section 7). OQ-1 … OQ-11 are answered (ADR-0019 update). OQ-12 is new and still open.
- **kitchen of a location**: for a KITCHEN location, itself; for a FREEZER under a KITCHEN, that kitchen; for anything else, none.
- **into a kitchen**: a transfer whose destination has a kitchen, and whose source does not have that same kitchen. Store → kitchen, store → kitchen freezer, Upper Kitchen → Lower Kitchen or its freezers all count as into a kitchen. Kitchen ↔ its own freezer does **not**; that is internal (OQ-1 as refined by the Master).

---

## 1. Data model

### 1.1 Rules that apply to every new table

- **Branch isolation** follows the ADR-0009 / ADR-0011 pattern: no new `branch_id` column on documents. The branch comes from the document's location (`kitchen_location_id` for a demand, `location_id` for a count). Triggers require every item on a line to be in the same branch as that location. Every query filters `stock_location.branch_id = auth.branchId`; a document of another branch answers 404, exactly like transfers today.
- **Quantities** are `numeric(18,6)` in the item's Base UOM and travel as decimal strings (same regex as `stock-transfer.ts`).
- **History is never deleted.** Every new table has `BEFORE DELETE` and `BEFORE TRUNCATE` triggers calling `inventory_reject_history_mutation()`. Lines, decisions, closures and results are insert-only (`BEFORE UPDATE` rejects as well), except `stock_count_line`, which may be updated only while its count is in COUNTING (section 1.5).
- **Audit tables** (one per document, same shape as `stock_transfer_audit`): `id`, document id, `branch_id`, `actor_id`, `actor_role CHECK (actor_role IN ('OWNER','MANAGER','STORE_KEEPER','KITCHEN'))`, `action`, `before_data jsonb`, `after_data jsonb NOT NULL`, `occurred_at`. UPDATE / DELETE / TRUNCATE rejected even for the schema owner. The runtime role gets INSERT only.
- **Numbers** come from a sequence in a BEFORE INSERT trigger, the same way as `TRF-`. The client never sends a number. Gaps after a rolled-back transaction are normal (ADR-0011 A-07).
- **Times** are server time (`clock_timestamp()`). There are no user-supplied dates except the informational `needed_by` (ADR-0011 A-05).

### 1.2 D-01 — item setting "needs approval to send to a kitchen"

| Change | Detail |
|---|---|
| Column | `ALTER TABLE item_master ADD COLUMN needs_kitchen_approval boolean NOT NULL DEFAULT false;` This is a fast metadata-only change. Every existing item becomes No, as D-01 says. |
| Index | None. The flag is always read by item id. |
| Audit | Nothing new. `inventory_audit` already stores the full item before/after snapshot, so the snapshot gets the new field and every change is audited (who, when, old, new). |
| API | `Item` gains `needs_kitchen_approval: boolean`. `POST /api/inventory/items` and `PATCH /api/inventory/items/:id` accept it. Setting it on create or edit needs `item.edit` (D-01: Owner and item edit permission). Someone who has `item.create` but not `item.edit` may only send `false` or leave it out, otherwise 403 `FORBIDDEN`. |
| Grants | Add `needs_kitchen_approval` to the INSERT and UPDATE column grants on `item_master`. |

**Kitchen tests** (OQ-1 answered, refined by the Master). Two SQL functions, used by both the triggers and the service (the service calls them, so there is one rule):
- `inventory_kitchen_of(location_id uuid) RETURNS uuid`. It returns the location itself if it is a KITCHEN, the parent if it is a FREEZER whose parent is a KITCHEN, and NULL otherwise.
- `inventory_is_into_kitchen(from_id uuid, to_id uuid) RETURNS boolean`. It is `inventory_kitchen_of(to_id) IS NOT NULL AND inventory_kitchen_of(from_id) IS DISTINCT FROM inventory_kitchen_of(to_id)`.

| From → To | Into a kitchen? | Approval items |
|---|---|---|
| Store or store freezer → Upper Kitchen | yes | only from an approved demand |
| Store → freezer under Upper Kitchen | yes | only from an approved demand |
| Upper Kitchen → Lower Kitchen or a Lower Kitchen freezer | yes | only from an approved demand |
| Upper Kitchen ↔ freezer under Upper Kitchen | no (internal) | free, like any item |
| Store → store, store → store freezer, kitchen → store | no | free (D-01 DEFAULT) |

### 1.3 D-02 — Kitchen role and kitchen link

Each place where the role value is checked is listed below. All of them get `'KITCHEN'`.

| Place | Change |
|---|---|
| `app_user.role` CHECK | `('OWNER','MANAGER','STORE_KEEPER','KITCHEN')` |
| `identity_audit.actor_role` CHECK | same four values |
| `role_permission.role` CHECK | `('MANAGER','STORE_KEEPER','KITCHEN')`. The OWNER row is still never stored. |
| `<table>_actor_role_check` on the 11 Inventory audit tables listed in migration `202612090003` (`inventory_audit` … `stock_transfer_audit`) | Widened to the four values, using the same `DO $$ … FOREACH … $$` loop as 1B |
| New audit tables (demand, count) | Created with the four values |
| `backend/src/identity/domain/user.ts` `ROLES`, `permissions.ts` `EDITABLE_ROLES`, `permission-service.ts` / `pg-identity-repository.ts` role maps | add `KITCHEN` |
| Frontend `lib/auth-types.ts` (`Role`, `ROLES`, label "Kitchen"), `features/permissions/types.ts`, `RolesPermissionsPage.tsx` (new column "Kitchen") | add `KITCHEN` |

**User ↔ kitchen link** (DEFAULT in D-02: one kitchen per Kitchen user, set by an Owner):

```sql
ALTER TABLE app_user ADD COLUMN kitchen_location_id uuid
  REFERENCES stock_location(id) ON DELETE RESTRICT;
ALTER TABLE app_user ADD CONSTRAINT app_user_kitchen_link_check
  CHECK ((role = 'KITCHEN') = (kitchen_location_id IS NOT NULL));
CREATE INDEX app_user_kitchen_location_idx ON app_user (kitchen_location_id) WHERE kitchen_location_id IS NOT NULL;
```

- A trigger runs on INSERT, and on UPDATE of `role`, `branch_id`, `kitchen_location_id` **or `active`**. It requires the linked location to be `location_type = 'KITCHEN'` in the user's `branch_id`, and active while the user is active. Reactivating a Kitchen user whose kitchen was deactivated is therefore refused (409 `LOCATION_INACTIVE` from the API, and the trigger as backstop). (S1 builds this.)
- **Module note:** this is the first identity → inventory foreign key. The alternative is a separate link table owned by Inventory, but it would add a join to every request for no gain. The Master should accept the column or choose the table. Either way the contract below stays the same.
- `AuthContext` gains `kitchenLocationId: string | null`, read from the database with role and branch on every request (ADR-0014). The JWT does not carry it.
- `CurrentUser` and `UserSummary` gain `kitchen_location: { id, name } | null`.
- Changing the link is recorded in `identity_audit` as `USER_CREATED` / `USER_UPDATED` with the before/after link in `details`. Because the link is read on every request, a change applies to the user's next request.
- **Location deactivation backstop:** a KITCHEN location that an **active** Kitchen user is linked to cannot be deactivated. The API answers 409 `LOCATION_HAS_KITCHEN_USERS`, and a trigger on `stock_location` enforces it too, like ADR-0011 D-07.

**Kitchen scoping** (DEFAULT, D-02). When `role = 'KITCHEN'`, every read and write below is limited to the user's kitchen set: the linked kitchen **and its freezers**. Anything outside it answers **404**, the same "not found" as another branch, so nothing leaks.

| Area | Kitchen user sees / may act on |
|---|---|
| Demands | only demands whose `kitchen_location_id` = own kitchen; create only for own kitchen |
| Transfers | list / open only transfers whose source or destination is in the kitchen set; receive only transfers whose destination is in the set; if ever granted `transfer.send`, send only from the set |
| Counts (only if an Owner grants count codes) | only counts of locations in the set |
| Stock balances / ledger (only if granted `stock.view`), and `GET /api/stock/negative-balances` (only if granted `stock.negative.view`) | only locations in the set |

Other screens (receipts, purchase orders, suppliers) are not location-scoped in this phase. If an Owner grants them to a Kitchen user, that user sees the whole branch. This is shown as a note on the permission screen. The rule is put in one helper, `allowedLocationIds(auth): string[] | null`, which every repository calls. `null` means no limit and is returned **only** for non-Kitchen roles. It **fails closed**: a Kitchen user without a link (which the database check should make impossible) gets an empty list, so every scoped list is empty and every id answers 404. (S1 builds this.)

### 1.4 D-03 — demand tables

```sql
CREATE SEQUENCE stock_requisition_no_seq AS bigint START WITH 1 NO CYCLE;

CREATE TABLE stock_requisition (
  id uuid PRIMARY KEY,
  requisition_number text NOT NULL UNIQUE,                 -- 'REQ-' || lpad(n, 6, '0'), trigger
  kitchen_location_id uuid NOT NULL REFERENCES stock_location(id) ON DELETE RESTRICT,
  needed_by timestamptz,                                    -- optional, informational only
  note text CHECK (note IS NULL OR (length(btrim(note)) > 0 AND length(note) <= 500)),
  status text NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN','PARTLY_SENT','SENT','CLOSED','CANCELLED')),
  status_reason text CHECK (status_reason IS NULL OR (length(btrim(status_reason)) > 0 AND length(status_reason) <= 500)),
  created_by text NOT NULL CHECK (length(btrim(created_by)) > 0),   -- user id, same convention as audit actor_id
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'CANCELLED') = (status_reason IS NOT NULL))
);
CREATE INDEX stock_requisition_kitchen_idx ON stock_requisition (kitchen_location_id, created_at DESC);
CREATE INDEX stock_requisition_open_idx ON stock_requisition (status) WHERE status IN ('OPEN','PARTLY_SENT');

CREATE TABLE stock_requisition_line (
  id uuid PRIMARY KEY,
  stock_requisition_id uuid NOT NULL REFERENCES stock_requisition(id) ON DELETE RESTRICT,
  line_no integer NOT NULL CHECK (line_no > 0),
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  requested_quantity numeric(18,6) NOT NULL CHECK (requested_quantity > 0),
  needs_approval boolean NOT NULL,                          -- set by trigger from the item at creation
  note text CHECK (note IS NULL OR (length(btrim(note)) > 0 AND length(note) <= 200)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (stock_requisition_id, line_no),
  UNIQUE (stock_requisition_id, item_id)
);
CREATE INDEX stock_requisition_line_item_idx ON stock_requisition_line (item_id);

-- One decision per line, final (OQ-11). Only for lines that need approval.
CREATE TABLE stock_requisition_decision (
  id uuid PRIMARY KEY,
  stock_requisition_line_id uuid NOT NULL UNIQUE REFERENCES stock_requisition_line(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('APPROVE','REJECT')),
  approved_quantity numeric(18,6),
  reason text CHECK (reason IS NULL OR (length(btrim(reason)) > 0 AND length(reason) <= 500)),
  decided_by text NOT NULL CHECK (length(btrim(decided_by)) > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((decision = 'APPROVE' AND approved_quantity > 0)
      OR (decision = 'REJECT' AND approved_quantity IS NULL AND reason IS NOT NULL))
);

-- Closing an open remainder ("the rest is not coming"), with a reason. One per line, final.
CREATE TABLE stock_requisition_line_closure (
  id uuid PRIMARY KEY,
  stock_requisition_line_id uuid NOT NULL UNIQUE REFERENCES stock_requisition_line(id) ON DELETE RESTRICT,
  closed_quantity numeric(18,6) NOT NULL CHECK (closed_quantity > 0),   -- set by trigger = open quantity at that moment
  reason text NOT NULL CHECK (length(btrim(reason)) > 0 AND length(reason) <= 500),
  closed_by text NOT NULL CHECK (length(btrim(closed_by)) > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE stock_requisition_audit ( ...standard audit shape...,
  action text NOT NULL CHECK (action IN ('CREATE','DECIDE','SEND','CLOSE_LINES','CANCEL','TRANSFER_CANCELLED')) );
```

**Link to transfers** (additive nullable columns on the ADR-0011 tables):

```sql
ALTER TABLE stock_transfer ADD COLUMN stock_requisition_id uuid REFERENCES stock_requisition(id) ON DELETE RESTRICT;
ALTER TABLE stock_transfer_line ADD COLUMN stock_requisition_line_id uuid REFERENCES stock_requisition_line(id) ON DELETE RESTRICT;
CREATE INDEX stock_transfer_requisition_idx ON stock_transfer (stock_requisition_id) WHERE stock_requisition_id IS NOT NULL;
CREATE INDEX stock_transfer_line_requisition_line_idx ON stock_transfer_line (stock_requisition_line_id) WHERE stock_requisition_line_id IS NOT NULL;
```

A transfer belongs to at most one demand. A demand transfer carries only lines of that demand. Anything extra goes on a separate direct transfer.

**Line progress view.** Everything below is derived, never stored, so nothing can drift. A transfer cancel automatically gives quantity back (OQ-3).

```sql
CREATE VIEW stock_requisition_line_progress AS
SELECT l.id AS line_id, l.stock_requisition_id, l.item_id, l.requested_quantity,
  (l.needs_approval OR im.needs_kitchen_approval) AS approval_needed,
  CASE WHEN d.decision = 'APPROVE' THEN 'APPROVED' WHEN d.decision = 'REJECT' THEN 'REJECTED'
       WHEN l.needs_approval OR im.needs_kitchen_approval THEN 'WAITING' ELSE 'NOT_NEEDED' END AS approval_state,
  CASE WHEN d.decision = 'APPROVE' THEN d.approved_quantity WHEN d.decision = 'REJECT' THEN 0
       WHEN l.needs_approval OR im.needs_kitchen_approval THEN 0 ELSE l.requested_quantity END AS allowed_quantity,
  COALESCE(s.sent, 0) AS sent_quantity,          -- sent on transfers that are not CANCELLED
  COALESCE(c.closed_quantity, 0) AS closed_quantity,
  -- can_send: what the Store Keeper may still send now
  -- open:     what is still owed (WAITING lines count as owed: requested - sent)
  ...
FROM stock_requisition_line l JOIN item_master im ON im.id = l.item_id
LEFT JOIN stock_requisition_decision d ON d.stock_requisition_line_id = l.id
LEFT JOIN stock_requisition_line_closure c ON c.stock_requisition_line_id = l.id
LEFT JOIN (SELECT tl.stock_requisition_line_id, sum(tl.sent_quantity) AS sent
           FROM stock_transfer_line tl JOIN stock_transfer t ON t.id = tl.stock_transfer_id
           WHERE t.status <> 'CANCELLED' AND tl.stock_requisition_line_id IS NOT NULL
           GROUP BY 1) s ON s.stock_requisition_line_id = l.id;
```

| Field | Rule |
|---|---|
| `approval_needed` | the line's snapshot **or** the item's current setting (OQ-2: switching the setting on applies at once to lines not yet decided; switching it off does not release a line that was created as needing approval) |
| `approval_state` | `NOT_NEEDED`, `WAITING`, `APPROVED`, `REJECTED` |
| `allowed_quantity` | NOT_NEEDED → requested; APPROVED → approved; WAITING / REJECTED → 0 |
| `sent_quantity` | sum of linked transfer lines whose transfer is not CANCELLED. A short receipt does not reduce it (OQ-4). |
| `can_send_quantity` | 0 if closed, WAITING or REJECTED; otherwise `max(allowed − sent, 0)` |
| `open_quantity` | 0 if closed or REJECTED; WAITING → `max(requested − sent, 0)`; otherwise `max(allowed − sent, 0)` |

**Demand status** is derived from its lines. A CANCELLED demand stays CANCELLED.

| Status | When |
|---|---|
| `OPEN` | some line still has `open_quantity > 0`, and nothing is sent (all `sent_quantity = 0`) |
| `PARTLY_SENT` | some line still has `open_quantity > 0`, and something is sent |
| `SENT` | no open quantity left, and every line has `sent_quantity = requested_quantity` |
| `CLOSED` | no open quantity left, and at least one line got less than requested (rejected, approved lower, or remainder closed) |
| `CANCELLED` | cancelled with a reason while `OPEN` (nothing sent yet) |

The header `status` column is stored so lists can filter by it. The service recomputes it in the same transaction after every change. A deferred check (below) refuses a commit in which the stored status differs from the derived one. Only `CANCELLED` is final. A transfer cancelled later can move `SENT` or `CLOSED` back to `PARTLY_SENT` or `OPEN` (OQ-3).

**Database backstops for the demand:**

1. Header insert: system number; `status = 'OPEN'`; `status_reason IS NULL`; the location is `location_type = 'KITCHEN'`.
2. Header update: `id`, number, `kitchen_location_id`, `needed_by`, `note`, `created_by` and `created_at` are fixed. A CANCELLED demand is frozen. A change to `CANCELLED` is allowed only from `OPEN` and needs a reason.
3. Line insert: allowed only in the transaction that created the header (the `xmin = pg_current_xact_id()` check, as for transfer lines). The item must be in the kitchen's branch. The trigger sets `NEW.needs_approval := item.needs_kitchen_approval`, whatever the client sent.
4. Decision insert: locks the header `FOR UPDATE`. The header must be OPEN or PARTLY_SENT, the line must have `approval_needed`, and the line must have no closure. For APPROVE, `sent_quantity ≤ approved_quantity ≤ requested_quantity`.
5. Closure insert: locks the header `FOR UPDATE`. The header must be OPEN or PARTLY_SENT and the line's `open_quantity` must be above 0. The trigger sets `closed_quantity := open_quantity`.
6. Transfer header insert (replaces ADR-0011 `inventory_validate_stock_transfer_insert`, all its old checks kept). When `stock_requisition_id` is set:
   - the demand is locked `FOR UPDATE` and must be OPEN or PARTLY_SENT;
   - the destination must be the demand's kitchen or one of its own freezers (`inventory_kitchen_of(to_location_id) = kitchen_location_id`, Master's OQ-1 refinement);
   - the source must be outside that kitchen set (`inventory_is_into_kitchen(from, to)`), because a kitchen does not supply itself from a demand;
   - all locations must be in the same branch.
7. Transfer header update (replaces ADR-0011 `inventory_guard_stock_transfer_update`):
   - `stock_requisition_id` is added to the fixed fields;
   - when a linked transfer becomes CANCELLED, **the trigger itself locks the demand `FOR UPDATE`**.

   A new BEFORE INSERT trigger on `stock_transfer_settlement`, named `stock_transfer_settlement_a_lock_requisition` so it fires before ADR-0018's `stock_transfer_settlement_validate` (PostgreSQL fires triggers in name order), locks the demand for a `CANCEL` settlement of a linked transfer. That makes the order "demand, then transfer" hold even for a caller that skips the service.

   A **receive** deliberately takes no demand lock. It does not change the demand, and a receive locks the transfer first, so a demand lock there would reverse the order and could deadlock with a cancel.
8. Transfer line insert (replaces ADR-0011 `inventory_validate_stock_transfer_line`, all old checks kept):
   - If the header has a demand, the line must have a `stock_requisition_line_id` of that demand with the same item, and `sent_quantity ≤ can_send_quantity`. The demand header is locked `FOR UPDATE`, which the service already holds.
   - If the header has no demand, the line must have none.
   - **Approval guard (D-01):** when `item.needs_kitchen_approval` and `inventory_is_into_kitchen(from_location_id, to_location_id)` and the line has no demand link, the trigger raises `APPROVAL_REQUIRED`. Kitchen ↔ own freezer is internal and passes.
9. Deferred constraint triggers call `inventory_check_requisition_status(requisition_id)` at commit. They are attached to `stock_requisition` (insert / update), `stock_requisition_decision`, `stock_requisition_line_closure`, `stock_transfer_line` (when linked) and `stock_transfer` (update, when linked). Each checks that the stored status equals the derived one and that a demand has at least one line.
10. Location deactivation: a kitchen with an OPEN or PARTLY_SENT demand cannot be deactivated (409 `LOCATION_HAS_OPEN_REQUISITIONS`, trigger backstop).

**Compatibility with ADR-0018.**
- ADR-0018 replaces `inventory_validate_stock_movement`, `inventory_validate_stock_transfer_settlement` and `inventory_check_transfer_movement_linked`. This design replaces three **other** ADR-0011 functions (header insert, header update, line insert) and only **adds** new triggers next to ADR-0018's. The two changes therefore do not overwrite each other.
- Send from a demand uses the ADR-0018 send path unchanged: `NO_STOCK_RECORD`, `STOCK_WILL_GO_NEGATIVE` and `confirmNegative`, with the confirmation in the transfer audit row.
- Receiving does not touch the demand. Excess on receive is limited as described in 1.4a.

### 1.4a Excess on receive, and the approved-quantity ceiling (Master decision)

**S1 (being built).**
- New permission `transfer.receive_excess` ("Receive more than was sent"). It requires `transfer.receive`. Starting values: Owner, Manager and Store Keeper have it; **Kitchen does not**.
- A receive in which any line has `received_quantity > sent_quantity`, by a caller without this permission, answers **403 `EXCESS_NOT_ALLOWED`**. Nothing is written. The service checks this before the ADR-0018 negative warning.

**S2.** For an **approval item on a transfer into a kitchen** (1.2), excess is refused for everyone, the Owner included: **409 `EXCESS_NOT_ALLOWED_APPROVAL_ITEM`**, with the lines.
- The service checks it right after the permission check.
- A new BEFORE INSERT trigger on `stock_transfer_settlement` is the backstop: `kind = 'RECEIVE' AND excess_quantity IS NOT NULL AND item.needs_kitchen_approval AND inventory_is_into_kitchen(from, to)`. It is a new function, so ADR-0018's validate function is not replaced.
- The item's **current** setting applies, matching OQ-2's "on applies at once".

Taken together, every path that can bring an approval item into a kitchen is capped at the approved quantity:

| Path into a kitchen | Rule |
|---|---|
| Direct transfer | refused, 409 `APPROVAL_REQUIRED` (service + trigger) |
| Transfer from a demand | at most `can_send_quantity` (approved − already sent) per line (service + trigger) |
| Receive more than was sent | refused, 409 `EXCESS_NOT_ALLOWED_APPROVAL_ITEM` (service + trigger) |
| Receive the same or less | allowed; less is a variance (ADR-0011 O-03) |
| Cancel of a transfer | stock goes back to the source only |
| Kitchen ↔ its own freezer | internal; the stock is already in that kitchen |
| Goods receipt straight into a kitchen location | not a transfer, so **OQ-12** (new, open) |
| Opening stock, manual adjustment, count adjustment | corrections of what is physically there, made by holders of `stock.opening` / `stock.adjust` / `count.finalise` and audited; not limited (part of OQ-12) |

### 1.5 D-04 — count tables

The rules behind these columns are in section 5.

**Ledger sequence number (exact cut-off; Master decision 3).** Using the movement time is not enough. `stock_movement.created_at` is a column default, computed **before** the ledger trigger takes the item+location lock. A clock can also repeat or step back. The simplest exact option is a ledger sequence number given out **after** the lock:

```sql
CREATE SEQUENCE stock_movement_ledger_seq AS bigint START WITH 1 NO CYCLE;
ALTER TABLE stock_movement ADD COLUMN ledger_seq bigint UNIQUE;          -- NULL on rows written before S3
CREATE INDEX stock_movement_pair_seq_idx ON stock_movement (item_id, location_id, ledger_seq);
CREATE FUNCTION inventory_stamp_ledger_seq() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Same key as inventory_validate_stock_movement; re-entrant, so harmless if already held.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.item_id::text || ':' || NEW.location_id::text, 0));
  NEW.ledger_seq := nextval('stock_movement_ledger_seq');                -- always overrides any client value
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movement_zz_ledger_seq BEFORE INSERT ON stock_movement
FOR EACH ROW EXECUTE FUNCTION inventory_stamp_ledger_seq();
```

- This is a new trigger next to ADR-0018's `stock_movement_validate`. The ADR-0018 function is not replaced.
- Existing ledger rows are not rewritten: their `ledger_seq` stays NULL, and they all lie before any count.
- The existing no-update trigger protects the column.

**Why it is exact:**
- Writers of one item+location are serialised by the advisory lock, and each holds it until commit.
- A count save takes the same lock, then reads `book_at_count` and `ledger_seq_at_count = COALESCE(max(ledger_seq), 0)` for that pair in one later statement, so it sees everything committed before it.
- Any movement on that pair written afterwards waits for the lock and then draws a larger number.
- Therefore "movements since count" = rows of the pair with `ledger_seq > ledger_seq_at_count`, and their sum is exactly `book now − book_at_count`.

```sql
CREATE SEQUENCE stock_count_no_seq AS bigint START WITH 1 NO CYCLE;

CREATE TABLE stock_count (
  id uuid PRIMARY KEY,
  count_number text NOT NULL UNIQUE,                         -- 'CNT-000001', trigger
  location_id uuid NOT NULL REFERENCES stock_location(id) ON DELETE RESTRICT,
  scope text NOT NULL CHECK (scope IN ('ALL','SELECTED')),   -- OQ-10
  status text NOT NULL DEFAULT 'COUNTING'
    CHECK (status IN ('COUNTING','SUBMITTED','FINALISED','CANCELLED')),
  round integer NOT NULL DEFAULT 1 CHECK (round > 0),        -- +1 on every "send back for recount"
  status_reason text CHECK (status_reason IS NULL OR (length(btrim(status_reason)) > 0 AND length(status_reason) <= 500)),
  note text CHECK (note IS NULL OR (length(btrim(note)) > 0 AND length(note) <= 500)),
  started_by text NOT NULL,
  submitted_by text, submitted_at timestamptz,
  finalised_by text, finalised_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'CANCELLED') = (status_reason IS NOT NULL)),
  CHECK ((status = 'FINALISED') = (finalised_at IS NOT NULL))
);
CREATE UNIQUE INDEX stock_count_one_open_per_location ON stock_count (location_id) WHERE status IN ('COUNTING','SUBMITTED');
CREATE INDEX stock_count_location_idx ON stock_count (location_id, created_at DESC);

CREATE TABLE stock_count_line (
  id uuid PRIMARY KEY,
  stock_count_id uuid NOT NULL REFERENCES stock_count(id) ON DELETE RESTRICT,
  line_no integer NOT NULL CHECK (line_no > 0),
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  counted_quantity numeric(18,6) CHECK (counted_quantity >= 0),
  book_at_count numeric(18,6),           -- set by trigger, never by the client; hidden from counters (OQ-6)
  ledger_seq_at_count bigint,            -- set by trigger: last ledger_seq of the pair included in book_at_count
  counted_at timestamptz,                -- set by trigger (display only; the cut-off uses ledger_seq_at_count)
  counted_by text,
  note text CHECK (note IS NULL OR (length(btrim(note)) > 0 AND length(note) <= 200)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (stock_count_id, line_no),
  UNIQUE (stock_count_id, item_id),
  CHECK ((counted_quantity IS NULL) = (counted_at IS NULL)
     AND (counted_quantity IS NULL) = (book_at_count IS NULL)
     AND (counted_quantity IS NULL) = (ledger_seq_at_count IS NULL)
     AND (counted_quantity IS NULL) = (counted_by IS NULL))
);
CREATE INDEX stock_count_line_item_idx ON stock_count_line (item_id);

-- One result per line, written only by finalise. Insert-only.
CREATE TABLE stock_count_result (
  id uuid PRIMARY KEY,
  stock_count_line_id uuid NOT NULL UNIQUE REFERENCES stock_count_line(id) ON DELETE RESTRICT,
  counted_quantity numeric(18,6) NOT NULL CHECK (counted_quantity >= 0),
  book_at_count numeric(18,6) NOT NULL,
  ledger_seq_at_count bigint NOT NULL,
  book_at_finalise numeric(18,6) NOT NULL,                  -- balance just before the adjustment
  difference_quantity numeric(18,6) NOT NULL,               -- counted - book_at_count
  adjustment_movement_id uuid UNIQUE REFERENCES stock_movement(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((difference_quantity <> 0) = (adjustment_movement_id IS NOT NULL))
);

CREATE TABLE stock_count_audit ( ...standard audit shape...,
  action text NOT NULL CHECK (action IN ('START','ADD_LINES','SAVE','SUBMIT','SEND_BACK','FINALISE','CANCEL')) );
```

**Database backstops for the count:**

1. Header insert: system number; `status = 'COUNTING'`; `round = 1`.
2. Header update:
   - `id`, number, `location_id`, `scope`, `started_by` and `created_at` are fixed. FINALISED and CANCELLED are frozen.
   - Allowed changes: COUNTING → SUBMITTED, only if there is at least one line and every line has a counted quantity; SUBMITTED → COUNTING, only with `round = OLD.round + 1`; SUBMITTED → FINALISED; COUNTING or SUBMITTED → CANCELLED with a reason.
3. Line insert: **the trigger locks the count header `FOR UPDATE` itself**. The header must be COUNTING. The item must be in the location's branch and must already have a ledger entry at that location (otherwise `NO_STOCK_RECORD`, see below).
4. Line update: **the trigger locks the count header `FOR UPDATE` itself**, and the header must be COUNTING. `id`, count, line number and item are fixed. When `counted_quantity` changes, the trigger:
   - takes the item+location advisory lock;
   - then, in a later statement (the function is VOLATILE, so that statement sees everything committed while it waited), sets `NEW.book_at_count := SUM(quantity_delta)` and `NEW.ledger_seq_at_count := COALESCE(max(ledger_seq), 0)` for that pair, and `NEW.counted_at := clock_timestamp()`.

   Setting `counted_quantity` back to NULL clears all five count fields. The client can never supply them.

   The service saves entries **one UPDATE per line, in item-id order**. A single multi-row UPDATE has no guaranteed order. Because every line of a count has the same location, item order is the same global order `lockPairs` uses, so a count save cannot deadlock with a transfer or a finalise.
5. Result insert:
   - The header must be SUBMITTED and locked by this transaction. The values must match the line.
   - `difference_quantity = counted_quantity − book_at_count`.
   - When the difference is not 0, the movement must be an `ADJUSTMENT` for the same item and location, with `quantity_delta = difference_quantity` and `reason = 'Stock count ' || count_number`.
   - `ledger_seq_at_count` equals the line's.
   - `book_at_finalise` must equal the balance without that adjustment, and must equal `book_at_count +` the sum of the pair's movements with `ledger_seq > ledger_seq_at_count`, the adjustment itself excluded.
6. Deferred checks:
   - every line of a FINALISED count has a result, and a result exists only on a FINALISED count;
   - every `ADJUSTMENT` whose reason starts with `Stock count CNT-` is linked to a result, so no one can fake a count reason. The manual adjustment API also refuses such a reason (400 `RESERVED_REASON`).
7. Location deactivation: a location with an open count (COUNTING or SUBMITTED) cannot be deactivated (409 `LOCATION_HAS_OPEN_COUNT`, trigger backstop).

**Fit with the ADR-0018 ledger trigger:**
- A count adjustment is a normal `ADJUSTMENT`, so ADR-0018's rule applies unchanged: an outgoing adjustment may not end below zero, nor lower an already negative balance. Section 5.5 explains when that can happen (OQ-9).
- An adjustment needs an earlier entry for the item at the location. That is why a line requires one.
- A negative book balance is corrected like any other difference (D-04). Counted ≥ 0 against a negative book gives a positive adjustment, which is always allowed.

### 1.6 Locks and concurrency

Every writer takes its locks in this order. Never take them in reverse.

1. Demand header `FOR UPDATE` (if a demand is involved).
2. Existing transfer header `FOR UPDATE` (receive / cancel).
3. Count header `FOR UPDATE` (if a count is involved).
4. Locations `FOR SHARE`, sorted by id.
5. Items `FOR SHARE`, sorted by id. This is the existing "lock items FOR SHARE in new records" rule. It also makes a send wait for a concurrent change of the approval setting.
6. Item+location advisory locks, sorted by item then location (`lockPairs`, as in ADR-0018).

| Race | Outcome |
|---|---|
| Approve vs send from the same demand | Both lock the demand first; they run one after the other. The send re-reads `can_send_quantity` after getting the lock, so it sees the decision or refuses with 409 `APPROVAL_REQUIRED` / `QUANTITY_EXCEEDS_OPEN`. |
| Two Store Keepers sending from the same demand | Same: the second send sees the first one's `sent_quantity`, and the line trigger re-checks it. |
| Cancel demand vs send | Same lock. Cancel needs status OPEN, so whichever runs second gets 409 `REQUISITION_STATUS_CONFLICT`. |
| Close remainder vs send | Same lock. The second one sees the new open quantity. |
| Cancel of a demand-linked transfer | The service first reads the transfer's `stock_requisition_id` (it never changes), **locks the demand, then the transfer**, then writes the returns and recomputes the demand status (audit `TRANSFER_CANCELLED`). The triggers enforce the same order themselves (1.4 items 6–7), so it holds even without the service. It cannot deadlock with a send. |
| Receive of a demand-linked transfer | Does not touch the demand and takes no demand lock. It cannot deadlock with a cancel: a receive locks only the transfer, while a cancel locks demand → transfer. |
| Approval setting changed during a send | The item `FOR SHARE` lock serialises the two; the line trigger re-reads the setting. |
| Count entry save vs stock movements | The line trigger takes the count header lock, then the same advisory lock as every ledger insert. Lines are saved in item-id order. `book_at_count` covers exactly the movements with `ledger_seq ≤ ledger_seq_at_count`, and every later movement on that pair gets a larger `ledger_seq`. |
| Count finalise vs movements | Finalise locks the count, then the location `FOR SHARE`, then the items, then the advisory locks in sorted order. It reads `book_at_finalise` and inserts the adjustment under the lock. A movement arriving at the same moment waits or goes first; either way the difference stays `counted − book_at_count` (it does not depend on later movements). |
| Finalise vs send back vs cancel vs entry save | All lock the count header `FOR UPDATE`. The second one sees the new status and gets 409 `COUNT_STATUS_CONFLICT`. Finalise also carries the `round` it reviewed, and gets 409 `COUNT_CHANGED` if that round is no longer current. |
| Location deactivation vs any of the above | Writers hold the location `FOR SHARE`; deactivation takes `FOR UPDATE`, and its triggers see the open demand, open count or linked user. |

### 1.7 Migration plan

There are three migrations, one per slice (section 6), timestamped after `202612090010` (ADR-0018). Each is additive:
- new tables, columns, views and sequences;
- CHECK constraints dropped and re-added only to **allow more values**;
- functions replaced with `CREATE OR REPLACE` keeping every old check.

No existing row changes, except the new `needs_kitchen_approval` column, which gets `false`.

| Migration | Up | Down |
|---|---|---|
| `…_identity_kitchen_role.sql` (S1) | `KITCHEN` added to the checks on `app_user.role`, `identity_audit.actor_role`, `role_permission.role` and the 11 audit tables; `app_user.kitchen_location_id` with its check, index and trigger (also on `active`); `transfer.receive_excess` seeded for Manager and Store Keeper (1.4a); the location-deactivation trigger for linked users; KITCHEN seeded with the codes that exist by then (`item.view`, `location.view`, `transfer.view`, `transfer.receive`); S2 / S3 seed their own new codes (section 2, OQ-5) | **Refuses** while any KITCHEN user exists, any audit row has `actor_role = 'KITCHEN'`, or any override has been set for a Kitchen user. Otherwise it deletes the seeded KITCHEN `role_permission` rows, drops the column and trigger, and restores the old checks. |
| `…_inventory_kitchen_demand.sql` (S2) | `item_master.needs_kitchen_approval`; `inventory_kitchen_of` / `inventory_is_into_kitchen`; the demand tables, sequence, view, audit and triggers; the transfer link columns; the replaced ADR-0011 functions; the new settlement triggers (demand lock, approval-item excess); the deferred checks; the new permission codes seeded | **Refuses** while any demand exists, any item has the setting on, or any override of a new code exists. Otherwise it drops the S2 objects, restores the three ADR-0011 functions exactly, and removes the seeded codes. |
| `…_inventory_stock_count.sql` (S3) | `stock_movement.ledger_seq` with its sequence, index and stamp trigger; the count tables, sequence, audit and triggers; the deferred reason-link check; the location-deactivation trigger; the count codes seeded | **Refuses** while any count exists or any override of a count code exists. Otherwise it drops the S3 objects and removes the seeded codes. It also drops the stamp trigger and `ledger_seq`: a technical ordering number, not business history, and only counts read it. |

This follows the ADR-0018 down-migration pattern: a down migration never deletes history. Each migration is proved on a disposable PostgreSQL database: a fresh run, a re-run that changes nothing, an upgrade from the previous head (with ADR-0018 applied), a down migration refused when data exists, and a clean down when the database is empty. It is **never** run on `erp_local` without owner approval.

### 1.8 Runtime grants (`backend/scripts/runtime-grants.sql` additions)

```sql
-- S1
GRANT INSERT (kitchen_location_id) ON app_user TO :"runtime_role";            -- added to the existing column lists
GRANT UPDATE (kitchen_location_id) ON app_user TO :"runtime_role";
-- S2
GRANT INSERT (needs_kitchen_approval) ON item_master TO :"runtime_role";
GRANT UPDATE (needs_kitchen_approval) ON item_master TO :"runtime_role";
GRANT SELECT ON stock_requisition, stock_requisition_line, stock_requisition_decision,
  stock_requisition_line_closure, stock_requisition_line_progress TO :"runtime_role";
GRANT INSERT (id, kitchen_location_id, needed_by, note, created_by) ON stock_requisition TO :"runtime_role";
GRANT UPDATE (status, status_reason, updated_at) ON stock_requisition TO :"runtime_role";
GRANT USAGE ON SEQUENCE stock_requisition_no_seq TO :"runtime_role";
GRANT INSERT (id, stock_requisition_id, line_no, item_id, requested_quantity, note) ON stock_requisition_line TO :"runtime_role";
GRANT INSERT (id, stock_requisition_line_id, decision, approved_quantity, reason, decided_by) ON stock_requisition_decision TO :"runtime_role";
GRANT INSERT (id, stock_requisition_line_id, reason, closed_by) ON stock_requisition_line_closure TO :"runtime_role";
GRANT INSERT ON stock_requisition_audit TO :"runtime_role";
GRANT INSERT (stock_requisition_id) ON stock_transfer TO :"runtime_role";           -- added to the existing list
GRANT INSERT (stock_requisition_line_id) ON stock_transfer_line TO :"runtime_role"; -- added to the existing list
-- S3
GRANT USAGE ON SEQUENCE stock_movement_ledger_seq TO :"runtime_role";             -- nextval in the stamp trigger runs as the caller; no column grant on ledger_seq
GRANT SELECT ON stock_count, stock_count_line, stock_count_result TO :"runtime_role";
GRANT INSERT (id, location_id, scope, note, started_by) ON stock_count TO :"runtime_role";
GRANT UPDATE (status, status_reason, round, submitted_by, submitted_at, finalised_by, finalised_at, updated_at) ON stock_count TO :"runtime_role";
GRANT USAGE ON SEQUENCE stock_count_no_seq TO :"runtime_role";
GRANT INSERT (id, stock_count_id, line_no, item_id) ON stock_count_line TO :"runtime_role";
GRANT UPDATE (counted_quantity, counted_by, note, updated_at) ON stock_count_line TO :"runtime_role";   -- book_at_count / ledger_seq_at_count / counted_at only via trigger
GRANT INSERT (id, stock_count_line_id, counted_quantity, book_at_count, ledger_seq_at_count, book_at_finalise, difference_quantity, adjustment_movement_id) ON stock_count_result TO :"runtime_role";
GRANT INSERT ON stock_count_audit TO :"runtime_role";
```

There is still no DELETE or TRUNCATE on any of these tables, and no UPDATE on lines, decisions, closures or results. Column grants are checked against the statement's SET list, so the trigger-set columns (`needs_approval`, `closed_quantity`, `book_at_count`, `ledger_seq_at_count`, `counted_at`, `stock_movement.ledger_seq`) need no grant and cannot be written by the API.

---

## 2. Permission codes

These are added to `PERMISSION_CATALOG` (`permissions.ts`) and ADR-0015 in the same change. None of them is Owner-only. The owner decided who does what (Kitchen creates, Manager / Owner approve and finalise), and ADR-0015 / D-02 let Owners change it on the matrix. The approval-item rule itself (D-01) is not a permission: no one, the Owner included, can send an approval item directly to a kitchen.

| Group | Code | Allows | Requires |
|---|---|---|---|
| Kitchen demands | `requisition.view` | List and open demands (a Kitchen user: own kitchen only) | `location.view`, `item.view` |
| | `requisition.create` | Create a demand; cancel **own** demand while nothing is sent | `requisition.view` |
| | `requisition.approve` | Approve (full or lower) or reject lines that need approval | `requisition.view` |
| | `requisition.fulfil` | Send a transfer from a demand; close an open remainder with a reason | `requisition.view`, `transfer.send` |
| | `requisition.cancel` | Cancel any demand while nothing is sent | `requisition.view` |
| Transfers (S1, Master decision) | `transfer.receive_excess` | Receive more than was sent (1.4a) | `transfer.receive` |
| Stock count | `count.view` | List and open counts, **without** book quantities | `location.view`, `item.view` |
| | `count.enter` | Start a count, add items, enter quantities, submit | `count.view` |
| | `count.finalise` | See book quantities, differences and movements during the count; finalise; send back for recount; cancel | `count.view`, `stock.view` |

Existing codes used unchanged: `item.edit` (approval setting), `transfer.view`, `transfer.receive`, `transfer.send`, `users.manage` (Kitchen link, Owner-only).

**Starting values** (seeded by the migration; Owners can change all except the Owner column):

| Code | Owner | Manager | Store Keeper | Kitchen |
|---|---|---|---|---|
| `requisition.view` | ✓ | ✓ | ✓ | ✓ |
| `requisition.create` | ✓ | ✓ | – | ✓ |
| `requisition.approve` | ✓ | ✓ | – | – |
| `requisition.fulfil` | ✓ | ✓ | ✓ | – |
| `requisition.cancel` | ✓ | ✓ | – | – |
| `count.view` | ✓ | ✓ | ✓ | – |
| `count.enter` | ✓ | ✓ | ✓ | – |
| `count.finalise` | ✓ | ✓ | – | – |
| `item.view`, `location.view` | ✓ | ✓ | ✓ | ✓ (needed by the codes above) |
| `transfer.view`, `transfer.receive` | ✓ | ✓ | as today | ✓ (D-02) |
| `transfer.send` | ✓ | ✓ | ✓ (OQ-5) | – |
| `transfer.receive_excess` (S1) | ✓ | ✓ | ✓ | – |

- The Manager getting every new code keeps the ADR-0015 rule "Manager has every grantable code".
- Kitchen's starting set is exactly D-02, plus what those codes require.
- **Store Keeper (OQ-5, answered as recommended):** ADR-0015 starts the Store Keeper with nothing, but ADR-0019 says the Store Keeper sends from demands and counts. Each migration seeds the closed set it introduces `requisition.view`, `requisition.fulfil`, `count.view`, `count.enter` with what they require (`item.view`, `location.view`, `transfer.view`, `transfer.send`), using `ON CONFLICT DO NOTHING`. A role row is never seeded with a code whose requirements are missing, because the next matrix save would then fail with `PERMISSION_REQUIRES`.
- `count.finalise` requires `stock.view` because the finaliser sees book balances. The blind count (OQ-6) only stays blind if the counter does not also hold `stock.view`. The matrix screen says so in its note, and 5.6 lists every other place a book quantity could leak.

---

## 3. API contract

All bodies are JSON. The error shape is unchanged: `{ "error": CODE, "message": "…", …details }`. 400 `VALIDATION_ERROR` keeps `issues`. Max 100 lines per request, each item or line once. Every route checks its permission first (403 `FORBIDDEN`), then branch and kitchen scope (404).

### 3.1 Identity changes (S1)

| Endpoint | Change |
|---|---|
| `GET /api/auth/me`, login, refresh, change-password | `CurrentUser.kitchen_location: { id, name } \| null` |
| `POST /api/users` | body gains `kitchen_location_id` (required when `role = 'KITCHEN'`, refused otherwise) |
| `PATCH /api/users/:id` | may send `kitchen_location_id`. Changing the role to KITCHEN needs it. Changing the role away from KITCHEN clears it automatically. |
| `GET /api/permissions`, `PUT /api/permissions/roles/KITCHEN` | `roles.KITCHEN` added. `KITCHEN` is an editable role. |

New errors: 400 `KITCHEN_LOCATION_REQUIRED`, 400 `KITCHEN_LOCATION_NOT_ALLOWED` (a link sent for a non-Kitchen role), 409 `KITCHEN_LOCATION_INVALID` (not a KITCHEN location of the user's branch), 409 `LOCATION_INACTIVE`. On location deactivation: 409 `LOCATION_HAS_KITCHEN_USERS`.

### 3.2 Items (S2)

`needs_kitchen_approval` is on every item response, and is accepted on create and PATCH (see 1.2).

### 3.3 Demands (S2)

| Method and path | Permission | Body | Success |
|---|---|---|---|
| `POST /api/inventory/requisitions` | `requisition.create` | `{ kitchen_location_id?, needed_by?, note?, lines: [{ item_id, quantity, note? }] }` | 201 `Requisition` |
| `GET /api/inventory/requisitions` | `requisition.view` | query `status?`, `kitchen_location_id?`, `waiting_approval?=true`, `can_send?=true` | 200 `RequisitionSummary[]` (newest first) |
| `GET /api/inventory/requisitions/:id` | `requisition.view` | — | 200 `Requisition` (with linked transfers) |
| `POST /api/inventory/requisitions/:id/decisions` | `requisition.approve` | `{ lines: [{ line_id, decision: 'APPROVE' \| 'REJECT', approved_quantity?, reason? }] }` | 200 `Requisition` |
| `POST /api/inventory/requisitions/:id/send` | `requisition.fulfil` | `{ from_location_id, to_location_id?, confirmNegative?, lines: [{ line_id, quantity }] }` | 201 `{ requisition, transfer }` |
| `POST /api/inventory/requisitions/:id/close-lines` | `requisition.fulfil` | `{ lines: [{ line_id, reason }] }` | 200 `Requisition` |
| `POST /api/inventory/requisitions/:id/cancel` | creator with `requisition.create`, or `requisition.cancel` | `{ reason }` | 200 `Requisition` |

Rules:
- `kitchen_location_id`: a Kitchen user leaves it out (own kitchen is used). Sending another kitchen gives 403 `NOT_YOUR_KITCHEN`. Others must send it, and it must be an active KITCHEN location.
- `needed_by` is an ISO time, informational only, and no rule is attached.
- Inactive items or locations: 409 `ITEM_INACTIVE` / `LOCATION_INACTIVE` (ADR-0016 D-02).
- A demand cannot be edited after saving. It is cancelled and made again.
- `approved_quantity` defaults to the requested quantity. A lower approval may carry a `reason`; a rejection must.
- The send uses the ADR-0011 / ADR-0018 send path.
  - `from_location_id` is any active location of the branch **outside** the demand's kitchen set (ADR-0011 A-01).
  - `to_location_id` defaults to the demand's kitchen. It may also be one of that kitchen's own freezers (Master's OQ-1 refinement); any other location gives 409 `DESTINATION_NOT_IN_KITCHEN`.
  - Lines are **at most** `can_send_quantity`. A line can be sent with a lower quantity or left out.

Response example (`GET /api/inventory/requisitions/:id`):

```json
{
  "id": "6f1c…", "requisition_number": "REQ-000042", "branch_id": "main",
  "kitchen_location_id": "a1…", "kitchen_location_name": "Upper Kitchen",
  "needed_by": "2026-12-10T06:00:00.000Z", "note": "Dinner rush",
  "status": "PARTLY_SENT", "status_reason": null,
  "created_by": "u-17", "created_by_name": "Upper Kitchen Login",
  "created_at": "2026-12-10T03:10:00.000Z", "updated_at": "2026-12-10T04:02:11.000Z",
  "lines": [
    { "id": "l1", "line_no": 1, "item_id": "i-onion", "item_code": "ITM-000003", "item_name": "Onion", "base_uom": "kg",
      "requested_quantity": "20", "note": null,
      "approval_state": "NOT_NEEDED", "approved_quantity": null, "decision_reason": null,
      "allowed_quantity": "20", "sent_quantity": "15", "closed_quantity": "0", "close_reason": null,
      "can_send_quantity": "5", "open_quantity": "5" },
    { "id": "l2", "line_no": 2, "item_id": "i-chicken", "item_code": "ITM-000014", "item_name": "Chicken", "base_uom": "kg",
      "requested_quantity": "12", "note": "boneless",
      "approval_state": "WAITING", "approved_quantity": null, "decision_reason": null,
      "allowed_quantity": "0", "sent_quantity": "0", "closed_quantity": "0", "close_reason": null,
      "can_send_quantity": "0", "open_quantity": "12" }
  ],
  "transfers": [ { "id": "t9", "transfer_number": "TRF-000311", "status": "SENT", "created_at": "2026-12-10T04:02:11.000Z" } ]
}
```

Send example:

```json
POST /api/inventory/requisitions/6f1c…/send
{ "from_location_id": "s-main", "lines": [ { "line_id": "l1", "quantity": "5" } ] }
→ 201 { "requisition": { …status "PARTLY_SENT"… }, "transfer": { "transfer_number": "TRF-000312", "stock_requisition_id": "6f1c…", … } }
```

Errors for the demand endpoints:

| Code | When |
|---|---|
| 404 `REQUISITION_NOT_FOUND` | unknown id, another branch, or another kitchen for a Kitchen user |
| 403 `NOT_YOUR_KITCHEN` | Kitchen user names another kitchen on create |
| 403 `FORBIDDEN` | missing permission; cancel by someone who is neither the creator nor holds `requisition.cancel` |
| 409 `REQUISITION_STATUS_CONFLICT` | action not allowed in the current status (e.g. cancel after something was sent, anything on CANCELLED / SENT / CLOSED) |
| 409 `APPROVAL_NOT_NEEDED` | decision on a line that does not need approval |
| 409 `ALREADY_DECIDED` | the line already has a decision (OQ-11) |
| 400 `APPROVED_QUANTITY_INVALID` | approved > requested, approved < already sent, or ≤ 0 |
| 400 `REJECT_REASON_REQUIRED` | reject without a reason |
| 409 `APPROVAL_REQUIRED` | send of a line whose `approval_state` is WAITING or REJECTED; body `{ lines: [{ line_id, item_code, item_name, approval_state }] }` |
| 409 `QUANTITY_EXCEEDS_OPEN` | send quantity > `can_send_quantity`; body `{ lines: [{ line_id, can_send_quantity }] }` |
| 409 `LINE_ALREADY_CLOSED` / 409 `NOTHING_OPEN` | close of a closed or already finished line |
| 409 `DESTINATION_NOT_IN_KITCHEN` | send `to_location_id` is not the demand's kitchen or one of its freezers |
| 409 `SOURCE_IN_SAME_KITCHEN` | send `from_location_id` is inside the demand's kitchen set |
| 409 `NO_STOCK_RECORD`, 409 `STOCK_WILL_GO_NEGATIVE` | ADR-0018. From S1, `current_balance` / `balance_after` are left out for callers without `stock.view` (the lines still name item and location). |
| 409 `ITEM_INACTIVE`, 409 `LOCATION_INACTIVE` | ADR-0016 D-02 |

### 3.4 Transfers (changes)

- `POST /api/inventory/transfers` (direct transfer) has one new error. When a line's item needs approval and the transfer goes **into a kitchen** (1.2: not kitchen ↔ its own freezer), the answer is:

  ```json
  409 { "error": "APPROVAL_REQUIRED",
        "message": "Chicken needs approval before it can be sent to a kitchen. Send it from an approved demand.",
        "lines": [ { "line_no": 2, "item_id": "i-chicken", "item_code": "ITM-000014", "item_name": "Chicken" } ] }
  ```

  The check runs after branch/404 and inactive checks and **before** `NO_STOCK_RECORD` / `STOCK_WILL_GO_NEGATIVE`, so the user is never asked to confirm a negative balance for a transfer that would be refused anyway. Store-to-store transfers, transfers to a store freezer, and kitchen ↔ own freezer transfers are unaffected (D-01 DEFAULT, OQ-1 refinement).
- `StockTransfer` gains `stock_requisition_id`, `requisition_number` (or null). Each line gains `stock_requisition_line_id`. `StockTransferSummary` gains `requisition_number`.
- `GET /api/inventory/transfers` accepts `?requisition_id=`.
- Kitchen scoping (1.3) applies to list, get, receive, cancel and send. Out of scope answers 404 `TRANSFER_NOT_FOUND`.
- Cancelling a demand-linked transfer also recomputes the demand. The response is unchanged.
- `POST /api/inventory/transfers/:id/receive` gains two errors (1.4a):
  - **403 `EXCESS_NOT_ALLOWED`** (S1): a line received above the sent quantity by a caller without `transfer.receive_excess`. The body names the lines.
  - **409 `EXCESS_NOT_ALLOWED_APPROVAL_ITEM`** (S2): excess on an approval item going into a kitchen, for everyone. The body is `{ lines: [{ line_id, item_code, item_name, sent_quantity }] }`.
- `409 STOCK_WILL_GO_NEGATIVE` on send and receive leaves out `current_balance` / `balance_after` for callers without `stock.view` (S1, blind-count protection).

### 3.5 Counts (S3)

| Method and path | Permission | Body | Success |
|---|---|---|---|
| `POST /api/inventory/counts` | `count.enter` | `{ location_id, item_ids?: uuid[], note? }`: without `item_ids` = scope ALL, with = SELECTED (OQ-10) | 201 `StockCount` |
| `GET /api/inventory/counts` | `count.view` | query `status?`, `location_id?` | 200 `StockCountSummary[]` |
| `GET /api/inventory/counts/:id` | `count.view` | — | 200 `StockCount`. Book fields only for `count.finalise`. |
| `POST /api/inventory/counts/:id/lines` | `count.enter` | `{ item_ids }` | 200 `StockCount` (COUNTING only) |
| `PUT /api/inventory/counts/:id/entries` | `count.enter` | `{ entries: [{ line_id, counted_quantity: "12.5" \| null, note? }] }` (partial save allowed) | 200 `StockCount` |
| `POST /api/inventory/counts/:id/submit` | `count.enter` | `{}` | 200 `StockCount` (SUBMITTED) |
| `GET /api/inventory/counts/:id/lines/:lineId/movements` | `count.finalise` | — | 200 the movements on that item+location with `ledger_seq > ledger_seq_at_count` (type, quantity, time, document number) |
| `POST /api/inventory/counts/:id/send-back` | `count.finalise` | `{ reason, line_ids }`: **required, at least one**. The finaliser chooses the lines; there is no default set (Master decision 2). | 200 `StockCount` (COUNTING, round + 1) |
| `POST /api/inventory/counts/:id/finalise` | `count.finalise` | `{ round, note? }` | 200 `StockCount` (FINALISED, with results and adjustment movement ids) |
| `POST /api/inventory/counts/:id/cancel` | `count.finalise` | `{ reason }` | 200 `StockCount` |

Finaliser view of a line:

```json
{ "id": "cl-7", "line_no": 7, "item_id": "i-rice", "item_code": "ITM-000021", "item_name": "Rice Sella", "base_uom": "kg",
  "counted_quantity": "48", "counted_at": "2026-12-10T05:12:40.000Z", "counted_by_name": "Asad Ali", "note": null,
  "book_at_count": "50", "book_now": "40", "moved_since_count": "-10", "movements_since_count": 1,
  "difference_quantity": "-2", "balance_after_finalise": "38",
  "incoming_transfers_pending": 0, "result": null }
```

A user with only `count.view` / `count.enter` gets the same line without `book_at_count`, `book_now`, `moved_since_count`, `movements_since_count`, `difference_quantity`, `balance_after_finalise`, `incoming_transfers_pending` and `result`, in every state, FINALISED included. The full list of leak points is in 5.6.

Errors for the count endpoints:

| Code | When |
|---|---|
| 404 `COUNT_NOT_FOUND` | unknown id, another branch, or outside a Kitchen user's set |
| 409 `COUNT_ALREADY_OPEN` | the location already has a COUNTING / SUBMITTED count; body `{ count_id, count_number }` |
| 400 `NO_ITEMS_TO_COUNT` | scope ALL and the location has no active item with a stock record |
| 409 `NO_STOCK_RECORD` | a selected or added item has no ledger entry at the location ("enter opening stock first") |
| 409 `ITEM_INACTIVE`, `LOCATION_INACTIVE` | ADR-0016 D-02 (on start, add, finalise) |
| 409 `COUNT_STATUS_CONFLICT` | action not allowed in the current status |
| 400 `COUNT_INCOMPLETE` | submit with lines that have no quantity; body `{ line_ids }` |
| 409 `COUNT_CHANGED` | finalise with a `round` that is no longer current |
| 409 `COUNT_ADJUSTMENT_NEGATIVE` | finalise would write an adjustment the ADR-0018 rule refuses (5.5, OQ-9); body `{ lines: [{ line_id, item_name, book_now, difference_quantity }] }` |
| 409 `PENDING_TRANSFERS_TO_LOCATION` | finalise while an item on the count has a SENT transfer to this location not yet received (OQ-8: block). Body `{ lines: [{ line_id, transfer_numbers }] }`; only a finaliser receives it. |
| 400 `RECOUNT_LINES_REQUIRED` | send-back without `line_ids` |
| 400 `RESERVED_REASON` | manual `POST /stock/adjustments` with a reason starting "Stock count CNT-" |

---

## 4. Screens

All screens use the existing design system. Each is shown only to users holding its view permission (identity-1b rule). Labels are English on screen; the Urdu label from D-01 goes in the help text.

| Screen | Path | What it does |
|---|---|---|
| Item form (changed) | `/items` dialog | New checkbox "Needs approval before sending to a kitchen" with help text "Kitchen ko bhejne ke liye manzoori chahiye". Disabled without `item.edit`. Item list gets an optional "Approval" tag column. |
| Users (changed) | `/admin/users` | Role "Kitchen" in the role picker. When chosen, a required "Kitchen" picker of active KITCHEN locations appears. The list shows the kitchen next to the role. |
| Roles & permissions (changed) | `/admin/permissions` | New "Kitchen" column; new groups "Kitchen demands" and "Stock count"; note that Kitchen users only ever see their own kitchen, and that a counter with `stock.view` can see book balances. |
| Demands list (new) | `/stock/demands` | Tabs: **Waiting approval** (badge count), **Ready to send**, **Open**, **All**. Columns: number, kitchen, needed by, status, lines waiting / ready, created by, time. A Kitchen user sees only their kitchen, and no kitchen column. |
| New demand (new) | dialog | Kitchen (fixed for a Kitchen user, picker for others), needed by (optional), note, line grid (item search with active items, quantity in base unit, note). Approval items show a small "Needs approval" tag so the kitchen knows they will wait. |
| Demand detail (new) | `/stock/demands/:id` | Header with status. Lines table: requested, approval state (Not needed / Waiting / Approved x / Rejected, with reason), sent, closed (with reason), still open. Linked transfers with their status. Actions shown by permission: Approve / Reject, Send from demand, Close remainder, Cancel. |
| Approve lines (new) | dialog from detail | One row per waiting line: "Approve all", or approve a lower quantity, or reject with a required reason. One Save. |
| Send from demand (new) | dialog from detail | "From" location picker (outside the kitchen); "To" = the kitchen, or one of its freezers; lines pre-filled with the can-send quantity (editable down to 0, never above); waiting / rejected lines shown read-only. On save, the ADR-0018 minus-stock warning dialog (existing `NegativeStockDialog`) appears when needed. |
| Close remainder (new) | dialog from detail | Pick lines with an open quantity, reason required. |
| Transfers (changed) | `/stock/transfers` | "Demand" column and filter. A direct send of an approval item to a kitchen shows the `APPROVAL_REQUIRED` message with a link "Create a demand". A Kitchen user sees only transfers in and out of their kitchen and its freezers. In the receive dialog (ADR-0016 D-03 / ADR-0018), a received quantity above the sent one is refused inline when the user lacks `transfer.receive_excess` ("Only the Store Keeper or Manager can record more than was sent"), and for approval items into a kitchen for everyone. The minus-stock warning shows no balances to users without `stock.view`. |
| Stock counts list (new) | `/stock/counts` | Columns: number, location, status, round, lines counted / total, started by, time. "Start count" button. |
| Start count (new) | dialog | Location, "All items with stock here" or "Choose items", note. A warning if the location has transfers waiting to be received ("receive them first; finalising is blocked for those items", OQ-8). |
| Count sheet (new) | `/stock/counts/:id` (counter view) | Item, unit, counted quantity input, note; filter "not counted yet"; saves as you go; "Submit for review". **No book quantity shown** (OQ-6). A banner when sent back for recount, with the reason; lines to recount are highlighted and empty. |
| Count review (new) | same path, finaliser view | Per line: counted, book at count time, moved since count (click to see the movements), book now, difference (red for less, green for more), balance after finalising. Totals: lines with difference, lines blocked (pending transfer, minus). Actions: **Finalise**, **Send back for recount** (the finaliser ticks the lines; **none are pre-selected**; reason required), **Cancel count**. Screenshots go to the owner before the slice merges (ADR-0019 D-04). |
| Stock ledger (changed) | existing | An adjustment from a count shows "Stock count CNT-000123" as a link to the count. |

What each role sees with the starting permissions:

| Role | Sidebar and actions |
|---|---|
| **Kitchen** | Demands (own kitchen: create, view, cancel own while nothing is sent), Transfers (own kitchen: view, receive). Item lookup only inside the demand form. Nothing else. |
| **Store Keeper** (OQ-5) | Demands ("Ready to send" tab first: send from demand, close remainder; no approve, no cancel), Transfers (as granted today plus send), Stock counts (start, count sheet, submit; no book quantities, no finalise). |
| **Manager** | Everything above plus approve / reject, create on behalf of a kitchen, cancel demands, count review and finalise, send back, cancel counts. |
| **Owner** | Everything, plus the approval setting on items (also any `item.edit` holder), Kitchen users and their kitchen link, the permission matrix. |

---

## 5. Stock count (D-04 DEFAULT): how it works

The aim: the counter counts what is physically there; the finaliser compares it with what the books said **at the moment that item was counted**; the stock moves only on finalise.

### 5.1 Start
1. A user with `count.enter` picks a location and either "All" or "Choose items".
   - **All:** every active item that has a ledger entry at this location, including items with a zero or negative balance.
   - **Choose items:** only the chosen items (OQ-10).
2. Only one open count per location at a time.
3. Nothing in stock changes. Sending, receiving and adjusting stay allowed during the count; there is no freeze.

### 5.2 Counting
1. The counter enters a quantity per line. It may be saved many times and may be 0.
2. Each time a quantity is saved, the **database** records for that line:
   - `counted_at` (now, for display);
   - `book_at_count`, the book balance at that same moment;
   - `ledger_seq_at_count`, the last ledger number it includes.

   Both are taken under the item+location lock, so they match exactly the movements already entered (1.5).
3. The counter does not see the book quantity (OQ-6).
4. Submit needs every line counted. The count then waits for a Manager or Owner.

### 5.3 Review: what the finaliser sees and why it is fair
For each line, the finaliser sees:
- **Counted** (by whom and when);
- **Book at count time** (`book_at_count`);
- **Moved since count**: the movements on that item+location with a ledger number above `ledger_seq_at_count` (type, quantity, time, transfer / receipt number) and their sum, which is exactly book now − book at count time;
- **Book now**, the balance at the moment of finalising, as D-04 asks;
- **Difference = Counted − Book at count time.**
- **Balance after finalising = Book now + Difference.** Put another way, this is what was counted plus everything entered after the count.

Example: the counter counts 48 kg rice at 10:00 when the book says 50. At 11:00, 10 kg are sent to the kitchen. At 12:00 the Manager finalises.
- Difference = 48 − 50 = **−2** (2 kg really missing).
- Balance after = 40 − 2 = **38**, which is the 48 counted minus the 10 sent.
- Using "book now" (40) as the comparison would wrongly show +8.

The owner accepted the rule behind this (**OQ-7**): *anything entered in the system after an item was counted is treated as having happened after the count*. "After" means a higher ledger number, not a clock time, so a movement and a count saved in the same second are still ordered correctly. Staff enter pending receipts and transfers **before** counting. The start dialog warns about transfers still waiting to be received at this location, and finalising is **blocked** for those items until they are received (**OQ-8**).

Because `book_at_count` is fixed when the item is counted, the difference the finaliser reviews **does not change** if more movements arrive while the review screen is open. What is reviewed is exactly what is written.

### 5.4 Recount
1. The finaliser sends the count back with a reason and **ticks the lines** to recount. None are pre-selected (Master decision 2). Pre-selecting "every line with a difference" would tell the counter which lines were off.
2. The chosen lines are emptied, and `round` goes up by one.
3. The counter counts those lines again, which gives a new `counted_at`, `book_at_count` and `ledger_seq_at_count`, and submits again.
4. Other lines keep their quantities. Every earlier entry stays in `stock_count_audit` (SAVE / SEND_BACK rows with before and after values), so the original evidence is never lost (PC-03 / PC-05).

### 5.5 Finalise
1. This is one transaction, in the lock order of 1.6. The request carries the `round` that was reviewed.
2. For each line, the service computes the difference.
   - When it is not 0, the service writes one `ADJUSTMENT` with `quantity_delta = difference` and reason **"Stock count CNT-000123"**, with the normal movement audit (actor = finaliser).
   - Every line, including lines with no difference, gets a `stock_count_result` row: counted, book at count, book at finalise, difference, link to the adjustment.
3. The count becomes FINALISED. It is then frozen; a later mistake is corrected with a new count or a reasoned manual adjustment (ADR-0008 O-03).
4. **Negative results:**
   - When counted ≥ 0 and nothing moved after the count, the balance after is the counted quantity (≥ 0), so the ADR-0018 rule never blocks it. This includes correcting a negative balance (D-04).
   - The only blocked case is a **negative** difference when the balance after would be below zero. That can only happen if more was sent after the count than was counted. ADR-0018 keeps such adjustments refused. Finalise answers 409 `COUNT_ADJUSTMENT_NEGATIVE` for those lines, and the finaliser sends them back for recount; the new count is after the sends, so it settles it (OQ-9 answered: recount, ADR-0018 unchanged).
5. **Pending incoming transfers (OQ-8):** finalise answers 409 `PENDING_TRANSFERS_TO_LOCATION` while an item on the count has a SENT transfer to this location. The transfer is received first; then the item can be sent back for recount if needed.
6. Inactive item or location: 409 per ADR-0016 D-02. The Owner reactivates or cancels the count.
7. **Same person:** the same Manager or Owner may count and finalise, following the ADR-0011 A-06 precedent. Both names are in the audit.

### 5.6 Blind count: where a book quantity could leak, and the rule for each (Master decision 2)

A **counter** below means a user with `count.view` / `count.enter` but without `count.finalise` and without `stock.view`.

| Place a counter can reach | Rule |
|---|---|
| `GET /counts`, `GET /counts/:id`, the responses of start / add lines / save / submit / send-back | Never contain `book_at_count`, `ledger_seq_at_count`, `book_now`, moved-since figures, `difference_quantity`, `balance_after_finalise`, `incoming_transfers_pending` or `result`, in any status, FINALISED included. A single serializer function picks the fields by permission, with a unit test that lists the allowed keys. |
| Count list summary | Shows lines counted / total only. No "lines with difference" figure. |
| `GET /counts/:id/lines/:lineId/movements` | `count.finalise` only (403 otherwise). |
| Count errors | `COUNT_ADJUSTMENT_NEGATIVE` and `PENDING_TRANSFERS_TO_LOCATION` come only from finalise, which counters cannot call. `COUNT_INCOMPLETE`, `NO_STOCK_RECORD` and `NO_ITEMS_TO_COUNT` reveal only whether a stock record exists, never a quantity. |
| Send-back | The finaliser picks lines by hand (no automatic "lines with a difference"). The reason is free text; the screen hint says "do not write quantities here". |
| `409 STOCK_WILL_GO_NEGATIVE` (transfer send, send from demand, receive with excess) | Without `stock.view`, `current_balance` / `balance_after` are left out (S1). |
| `/api/inventory/stock/balances`, `/stock/movements`, `/api/stock/negative-balances`, opening stock and adjustments | Need `stock.view` (opening / adjust / negative view require it). |
| Transfer, demand and receipt responses | Contain sent / received / requested quantities only, never balances (checked in the code on `feat/negative-stock`). |
| Database trigger messages | Contain no quantities ("Stock balance cannot go below zero"). |
| Audit rows | Hold book values, but no API reads audit tables. |
| Per-user override | An Owner can still GRANT `stock.view` to a counter. That is a visible choice on the matrix, with the note from section 2. |

S3 acceptance includes a test that calls every count endpoint as a counter and fails if any of the hidden keys appears.

---

## 6. Slice plan

**Prerequisite for all slices: ADR-0018 (`feat/negative-stock`) is merged to main first.**
- S2 changes the transfer send path and three transfer triggers.
- S3 relies on the ADR-0018 ledger trigger rules.

Every slice branches from main after that merge, and its migration timestamp sorts after `202612090010`. S2 and S3 may be built in parallel after S1, but they merge one at a time; the second one rebases onto main and re-proves its migration on top of the first.

### S1 — Kitchen login (D-02)
Scope: migration `…_identity_kitchen_role`; identity role, link and `AuthContext`; Users and Roles & permissions screens; Kitchen scoping of transfers (list, get, receive, send, cancel).

Acceptance:
1. An Owner creates a Kitchen user only with an active KITCHEN location of the same branch. Without one the answer is 400 `KITCHEN_LOCATION_REQUIRED`; with a store or freezer it is 409 `KITCHEN_LOCATION_INVALID`.
2. The Kitchen user logs in, has exactly the seeded Kitchen permissions, sees only Transfers in the sidebar (Demands comes in S2), and sees and receives only transfers to their kitchen set. Any other transfer id answers 404.
3. The matrix shows a Kitchen column. Owners can tick or untick it, and `requires` works as in 1B.
4. An audit row written by a Kitchen user is accepted in all 11 audit tables and in `identity_audit`.
5. A KITCHEN location with an active linked user cannot be deactivated (API 409 and trigger). Reactivating a Kitchen user whose kitchen is inactive is refused (the link trigger also fires on `active`).
6. Scoping fails closed: a Kitchen context without a link sees empty lists and 404s. `/api/stock/negative-balances` and the stock views are kitchen-scoped.
7. `transfer.receive_excess` exists (Owner, Manager, Store Keeper; not Kitchen). Receiving above the sent quantity without it answers 403 `EXCESS_NOT_ALLOWED` and writes nothing.
8. `409 STOCK_WILL_GO_NEGATIVE` has no balances for a caller without `stock.view`.
9. Migration: fresh, re-run, upgrade from ADR-0018 head, down refused with a Kitchen user present, clean down on an empty database. All existing tests stay green.

### S2 — Approval setting + kitchen demand (D-01, D-03)
Needs: S1 (OQ-1 … OQ-5 and OQ-11 are answered). OQ-12 must be answered before merge, or the goods-receipt part is left out and recorded as open.
Scope: migration `…_inventory_kitchen_demand`; item setting; demand APIs; transfer link and approval guard; all demand screens. The setting and the guard ship **together with** demands, so an approval item is never left with no legal way to reach a kitchen.

Acceptance:
1. The setting defaults to No for every existing item. Changing it needs `item.edit` and writes an `inventory_audit` row with old and new values.
2. A direct transfer of an approval item into a kitchen answers 409 `APPROVAL_REQUIRED` (API and database trigger), also for an Owner. This includes store → kitchen freezer and Upper → Lower Kitchen. The same item to a store or a store freezer, or between a kitchen and its own freezer, is accepted.
3. A Kitchen user creates `REQ-000001` for their own kitchen only. Lines of normal items are Ready at once; lines of approval items are Waiting.
4. A Manager approves the full quantity, approves a lower one, or rejects with a reason. A second decision on the same line is refused.
5. A Store Keeper sends from the demand:
   - quantities are pre-filled and can only be lowered;
   - Waiting or Rejected lines are refused;
   - the ADR-0018 negative warning and confirmation work unchanged;
   - the transfer and the demand line are linked;
   - the destination may be the kitchen or one of its own freezers, and nothing else;
   - the status moves OPEN → PARTLY_SENT → SENT / CLOSED as defined.
6. The remainder stays open; closing it needs a reason. Cancelling the linked transfer gives the quantity back (per OQ-3).
7. Cancel is allowed only while nothing is sent: by the creator, or with `requisition.cancel`.
8. Two concurrent sends, or a send racing an approve or a cancel, never send more than allowed (integration tests with two connections).
9. Kitchen users never see another kitchen's demand (404).
10. Receiving more than was sent of an approval item into a kitchen answers 409 `EXCESS_NOT_ALLOWED_APPROVAL_ITEM` for every role (API and trigger). For a normal item the S1 permission rule applies.
11. Cancelling a linked transfer with the service bypassed (direct SQL as the schema owner in a test) still locks the demand before the transfer, and the demand status is correct at commit.
12. The migration proof is the same as in S1.

### S3 — Stock count (D-04)
Needs: ADR-0018 merged; S1 for the Kitchen value in the audit check and the balance-free negative warning (OQ-6 … OQ-10 are answered).
Scope: migration `…_inventory_stock_count`; count APIs; counts list, count sheet and review screens; ledger link; the reserved-reason check on manual adjustments.

Acceptance:
1. Start ALL and SELECTED; one open count per location; items without a stock record are refused.
2. The counter never receives book quantities in any API response; a test calls every count endpoint as a counter and checks the hidden keys (5.6). The finaliser does receive them.
3. `book_at_count`, `ledger_seq_at_count`, `counted_at` and `stock_movement.ledger_seq` are written by the database only. A client attempt to set them is refused by the column grants or overridden by the trigger.
4. The worked example in 5.3 (count 48, book 50, send 10 later) gives difference −2, an ADJUSTMENT of −2 with reason "Stock count CNT-…", and a balance after of 38.
5. A recount needs at least one chosen line (none pre-selected), empties only those lines, increases the round, and keeps the earlier values in the audit.
6. Finalise:
   - writes exactly one result per line and one adjustment per non-zero difference;
   - is refused with a stale `round` (`COUNT_CHANGED`);
   - gives `COUNT_ADJUSTMENT_NEGATIVE` instead of a database error in the 5.5 case;
   - corrects a negative balance to the counted quantity;
   - is refused with `PENDING_TRANSFERS_TO_LOCATION` while an incoming transfer of a counted item is not received.
7. Finalise racing a transfer send on the same item and location gives the same difference and a consistent ledger. A movement written in the same instant as a count save is on the correct side of the cut-off: its `ledger_seq` order decides, and "moved since count" sums exactly to book now − book at count (integration tests with two connections).
8. Count entry saves running in parallel with transfers of several items do not deadlock (entries are saved in item-id order).
9. A manual adjustment with a reason starting "Stock count CNT-" is refused.
10. A location with an open count cannot be deactivated.
11. Screenshots of the count sheet and review screens go to the owner (via the Master) before merge, as ADR-0019 D-04 requires.
12. The migration proof is the same as in S1.

---

## 7. Owner questions

**OQ-1 … OQ-11 are answered** (ADR-0019 update, 2026-12-09): every answer is the recommendation given in revision 1. The Master refined OQ-1: a transfer between a kitchen and its own freezer is internal and needs no approval; a demand may deliver to the kitchen or one of its own freezers; store → kitchen freezer and kitchen → another kitchen (or its freezers) still need approval. All of this is worked into the sections above.

| # | Answer, in short | Where in this design |
|---|---|---|
| OQ-1 | kitchen freezers count as the kitchen; kitchen → other kitchen needs approval; kitchen ↔ own freezer is internal | 1.2 `inventory_is_into_kitchen` |
| OQ-2 | setting on → applies at once; off → waiting lines still wait | 1.4 `approval_needed` |
| OQ-3 | a cancelled demand transfer reopens the quantity | 1.4 `sent_quantity` filter |
| OQ-4 | a short receipt does not reopen the demand | 1.4 `sent_quantity` |
| OQ-5 | Store Keeper starting permissions as proposed | 2 |
| OQ-6 | blind count | 3.5, 5.6 |
| OQ-7 | cut-off by order of entry | 1.5 ledger sequence, 5.3 |
| OQ-8 | finalise blocked for items with transfers waiting to be received | 3.5, 5.5 |
| OQ-9 | recount instead of a deeper minus | 5.5 |
| OQ-10 | whole location or chosen items | 5.1 |
| OQ-11 | decisions are final | 1.4 decision table |

**New, still open:**

| # | Question | Recommendation | Affects |
|---|---|---|---|
| OQ-12 | The Master's rule is that nothing may bring an approval item into a kitchen beyond the approved quantity. Transfers are fully covered (1.4a), but a **supplier delivery** (goods receipt) can today be received straight at any location, a kitchen included (ADR-0009 A-03). May an approval item (meat, chicken, desi ghee) be received directly at a kitchen or a kitchen freezer? | **No.** Receive it at a store and send it to the kitchen from an approved demand. A receipt of an approval item at a kitchen location would answer 409 `APPROVAL_REQUIRED`. Opening stock, adjustments and counts stay allowed: they correct what is already there, need Manager-level permissions, and are audited. | S2 (small: one check in the receipt service plus a trigger on `goods_receipt_line`) |

## 8. Risks and notes for the Master

- **ADR-0018 must be merged first.** This design replaces three ADR-0011 transfer functions that ADR-0018 does not touch. It relies on ADR-0018's `inventory_validate_stock_movement`, `lockPairs` order, `confirmNegative` flow and `NO_STOCK_RECORD`. If ADR-0018 changes before it merges, the S2 migration must be rebased and re-proved.
- **Identity → inventory foreign key** (`app_user.kitchen_location_id`) is the first cross-module reference. Module boundaries are still a DRAFT. The Master should accept it or choose a link table (1.3).
- **Blind count:** every API leak point is closed in 5.6. The one remaining way is an Owner choosing to give a counter `stock.view` (role or override). The matrix note warns about this; it is not enforced.
- **Kitchen scoping covers demands, transfers, counts and stock views only.** If an Owner grants other screens to a Kitchen user, that user sees the whole branch.
- **Cut-off (OQ-7)** is now exact on the system side (ledger sequence number). It still depends on staff entering movements before counting. A receipt entered late, after the item was counted, shows as a gain in the count, and the review screen's "moved since count" list is the finaliser's tool to spot it.
- **S3 adds a column and a trigger to `stock_movement`** (`ledger_seq`), the busiest table. The trigger only draws a number under a lock the ledger trigger already holds, so the cost is one sequence call per movement.
- **Trigger order by name:** the demand-lock trigger on `stock_transfer_settlement` must sort before ADR-0018's `stock_transfer_settlement_validate`. A later rename of either trigger would break the lock order, so a test should pin it.
- **The derived demand status** relies on deferred checks across five tables. Integration tests must cover transfer cancel after SENT and CLOSED (status moving back), as well as the race cases.
- **Permission catalog growth:** the new codes must be added to `PERMISSION_CATALOG`, the migration seed and the frontend permission test fixtures in the same change. The existing unit test that compares the seed list with `GRANTABLE_CODES` covers Manager. Add the same test for Kitchen and Store Keeper.
