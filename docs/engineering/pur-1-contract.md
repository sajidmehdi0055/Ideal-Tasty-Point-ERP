# PUR-1 contract: Purchaser role, assigned purchase orders, record a purchase with the bill photo

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend). Nothing here is built yet.
Date: 2026-12-13. Author: Architect / DB agent for the Master. Branch `feat/pur-1` (from main ab573cf: Inventory modules, notifications, live data, POS-1 … POS-3).
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (A.8, B.8 R-82, **B.9 R-90 … R-106**, B.10 PKQ-12 … PKQ-16, C.0, the PUR-1 and PUR-2 sections, D.2, D.4, D.5; names and columns may change, rules may not); [ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md) D-05 and its **update 2026-12-10** (the purchaser sees stock and prices; the purchase is complete at the store receipt); [MODULE-BOUNDARIES.md](../architecture/MODULE-BOUNDARIES.md) (Purchaser module and the Inventory partial record, read contracts 1 … 4); ADR-0009 / ADR-0010 (goods receiving, purchase orders) and the code in `backend/src/inventory` (`pg-purchase-order-repository.ts`, `pg-goods-receipt-repository.ts`); ADR-0014 / ADR-0015 (sessions, permission matrix); ADR-0021 (speed); ADR-0022 (local server, plain HTTP on the LAN); [live-data-events-contract.md](live-data-events-contract.md); [notifications-p1a-contract.md](notifications-p1a-contract.md); [BACKUP-RESTORE.md](BACKUP-RESTORE.md) and [LOCAL-SERVER.md](LOCAL-SERVER.md); the structure and rigor of [pos-3-contract.md](pos-3-contract.md).

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 16. **[BOUNDARY]** = needs the Master's record in MODULE-BOUNDARIES.md before merge (section 5.4). Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 0 Owner answers · 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Role and permissions · 5 Module contracts · 6 Purchase lifecycle and matching · 7 Bill photos · 8 API · 9 Inventory changes · 10 Live data · 11 Notifications · 12 Audit · 13 Frontend · 14 Acceptance tests and speed · 15 Parallel build split · 16 Open points · 17 What was verified here and what was not.

---

## 0. Owner answers this contract is built on

| Point | Owner's answer | Effect here |
|---|---|---|
| ADR-0020 D-05 (2026-12-09) | New role Purchaser; sees only the POs sent to him; records actual rate, quantity, shop / supplier and a bill photo; the Store Keeper receives as today and differences are visible; advance cash account | Role `PURCHASER` (4.1); PO assignment (9.1); purchases (6); matching per PO line (6.6). The cash account is PUR-2 (1.2) |
| PKQ-01 (2026-12-10) | "… pucher app ma purchaser stock dekh saky aor price dekh saky ga aor ao Jo Jo purchers khreday gay woh app ma add kr day ga phir bad ma jab store keeper goods receive kray ga to purchase complete ho ga" | He **sees stock** and **sees prices** of the items on his assigned POs, each behind a permission an Owner can block per person (`purchaser.stock.view`, `purchaser.price.view`, R-91, R-92). He **adds what he buys** in the app. The purchase is **complete only at the Store Keeper's receipt**: a purchase becomes RECEIVED only when a goods receipt links it; his entry never writes stock or a purchase record (R-82, R-94; 6.4) |
| PKQ-12 (2026-12-11) | "Haan, filhal yehi (Recommended)" — "VPS aane par wahi app bazaar se live chalegi." | The app works on the restaurant WiFi only until the VPS. He looks at his list before he leaves, photographs the bill in the bazaar with the phone camera, and enters the purchase on the WiFi when he is back. So the form takes photos **from the gallery** as well as from the camera (13.4), the order page keeps the last loaded list on screen when the server cannot be reached (13.3), and nothing needs a rebuild for the VPS (R-101) |
| PKQ-13 (2026-12-11) | "List se chune ya naam likhe (Recommended)" — "List mein na ho to naam likhe; Manager baad mein list mein daal de. Store ki receiving PO ke supplier par hi rahe." | Shop = an active supplier from the list **or** a typed name kept as typed (`shop_name`); no supplier is created from the phone; the Manager adds it with the existing supplier screen; a "Typed shop" filter helps him (13.6). The store's goods receipt stays under the PO's supplier (ADR-0010 A-04 unchanged; no Inventory rule changes) (R-102) |
| PKQ-14 (2026-12-11) | "Lazmi; na ho to wajah (Recommended)" — "'Bill nahi mila' tick aur wajah; aisi entry Manager ko alag nazar aaye." | Submit is refused without a photo unless "Bill nahi mila" is ticked **with** a reason (API `409 PHOTO_REQUIRED` / `400 NO_BILL_REASON_REQUIRED`, database backstop). Such purchases carry a "No bill" mark, a filter and a count on the Manager's list (R-103, 13.6) |
| ADR-0020 update (2026-12-10), Master's reading (DEFAULT) | Which stock: each STORE location's balance (freezers under a store included) and the total, base unit, at the moment he reads; no kitchen / department balance, movements or values. Which prices: the last two receipt rates of the item + pack with dates, and the PO's estimated rate. Both are permissions in his starting set | Exactly so (5.1 contracts 2 and 4, 8.4). Notifications and live events carry **no stock figure and no price** |

PKQ-15 (advance) and PKQ-16 (what a difference does) are **not** needed for PUR-1; they block PUR-2 only.

---

## 1. Scope

### 1.1 In scope

1. Role `PURCHASER` (own login, ADR-0014 standard session rules, phone-first screens) and seven permission codes (4.2).
2. Assigning a PO to one purchaser (Owner / Manager, `po.assign`), from the PO page and on the PO create form; changing or removing it while the PO is open; PO list column and filter (9).
3. Phone screens: **My orders**, the **order** (lines, ordered / bought / received / still to buy, current store stock and the last two prices, each by permission), **Record purchase** (shop, date, bill number, cash / credit, quantity and rate per PO line, up to 4 bill photos from camera or gallery, "Bill nahi mila" with reason, note), drafts, **My purchases**, cancel own purchase before it is received (13.2 … 13.5).
4. Bill photos stored on the server disk under a configured folder, checked, metadata stripped, served only to authorised users, backed up with the nightly backup (7).
5. Store receiving: the receive-goods dialog against a PO shows the purchaser's submitted entries and links the ticked ones to the receipt in the same transaction; those purchases become RECEIVED (6.4, 9.3).
6. Manager screens: **Purchaser purchases** list with "No bill" and "Typed shop" filters, the purchase detail with photos, link to a receipt, cancel; the PO page **Purchases** tab with the per-line matching (13.6, 13.7).
7. Live updates (`PURCHASER_PO`, `PURCHASER_PURCHASE`), notifications (`po.assigned`, `purchaser.purchase_submitted`), audit, retry safety.

### 1.2 Out of scope (and the hook left for each)

| Out | Slice | Hook left here |
|---|---|---|
| Advance, cash account, expenses, settlement (R-95, PKQ-15) | PUR-2 | `purchaser_purchase.payment` CASH / CREDIT (R-100) and `total` on every submitted purchase; PUR-2's migration adds the PURCHASE cash entries for submitted cash purchases from these rows |
| Matching review, adjustments, difference notification (R-105, PKQ-16) | PUR-2 | Matching is derived per PO line (6.6) and shown read-only; `purchaser_purchase.received_goods_receipt_id` names the receipt; PUR-2 adds `purchaser_match_review` keyed by PO line |
| Receipt form **starting filled** with the purchaser's quantities and rates (R-106) | PUR-2 | The receive dialog already loads the purchaser's entries (8.13) and shows them beside each line; PUR-2 only copies them into the inputs |
| Items that are not on the PO ("extra items") | — | **DEFAULT: not allowed** (R-98: only PO lines). A different brand or pack goes in the note; the store receives it by a direct receipt; a Manager links the purchase to that receipt (6.5, R-99) |
| Use in the market without the restaurant WiFi; offline entry; installable app | Hosting (VPS, HTTPS) | Same app, same API; nothing to rebuild (R-101) |
| Creating a supplier from the phone | — | Typed shop name kept; the Manager uses the supplier screen (R-102) |
| Reading the bill automatically, price alerts, approval above a price | Later | — |
| Server-side re-encoding or resizing of photos | Needs an image library (owner approval for a dependency, D.2) | The browser re-encodes; the server strips metadata only (7.3) |

### 1.3 Where this contract differs from the plan's PUR-1 outline (names may change, rules do not)

| Plan outline | Here | Why |
|---|---|---|
| `status` RECORDED / CANCELLED | DRAFT / SUBMITTED / RECEIVED / CANCELLED | A draft survives the 30-minute idle logout and lets him enter a long bill in two sittings; RECEIVED makes "complete only at the receipt" visible (PKQ-01) |
| Photos up to 2 MB, count open | Up to **5 MiB each, at most 4 per purchase** | The browser normally sends about 0.3 – 0.9 MB; 5 MiB lets an old phone that cannot shrink the picture still send the camera file (7.2) |
| `purchaser.po_assigned` ACTION; `purchaser.purchase_recorded` ACTION to `receipt.create` | `po.assigned` **INFO** to the named purchaser (an Inventory event: assignment is an Inventory action); `purchaser.purchase_submitted` **INFO** to `receipt.create` holders | The list itself is the to-do; INFO needs no resolve events. DEFAULT, 16 M-3 |
| `GET /api/purchaser/users` | `GET /api/purchaser/purchasers` | Same thing; a clearer name |
| — | New code `purchaser.purchase.manage` (Owner, Manager): link a purchase to a receipt, cancel any submitted purchase | Otherwise a purchase whose receipt was not ticked, or whose goods came by a direct receipt, could never become complete |
| Store receipt "links the purchaser entry" (shape open) | The receipt request carries `purchaser_purchase_ids`; Inventory calls a Purchaser-implemented port in its transaction | Atomic: the receipt and the RECEIVED status commit together. **[BOUNDARY]** 5.2 |

---

## 2. Database

### 2.1 Tables (summary)

| Table | Owner | Kind | Purpose |
|---|---|---|---|
| `purchase_order` (+ `assigned_purchaser_id`, `assigned_at`, `assigned_by`, `live_version`) | Inventory | guarded (existing guard re-created with a bump-only first block) | One purchaser per PO; changeable only while open; `assigned_at` stamped by trigger |
| `purchaser_purchase` | Purchaser | guarded header | One shop bill. DRAFT → SUBMITTED → RECEIVED, or → CANCELLED. Number `PUR-000001` from a sequence (gaps possible: a refused insert uses a number) |
| `purchaser_purchase_line` | Purchaser | insert-only, by revision | Quantity (PO line's pack), rate (rupees per pack), amount = round(qty × rate, 2). Only lines of the purchase's PO |
| `purchaser_photo` | Purchaser | immutable record (`purchase_id` set once) | The record of one stored file: uploader, type, size before / after stripping, pixels, SHA-256 of the stored bytes, relative path |
| `purchaser_purchase_photo` | Purchaser | insert-only, by revision | Which photos (positions 1 … 4) belong to each revision |
| `purchaser_purchase_request` | Purchaser | insert-only | `Idempotency-Key` of "record a purchase" |
| `purchaser_purchase_audit` | Purchaser | append-only | CREATE, SAVE, SUBMIT, RECEIVE, LINK, CANCEL with before / after |
| `data_change` (+ `user_id`) | Platform | existing | User-scoped live rows `PURCHASER_PO`, `PURCHASER_PURCHASE` |
| outbox / notification / action entity types | Platform | existing | `PURCHASE_ORDER`, `PURCHASER_PURCHASE` |

### 2.2 Migration `backend/migrations/202612160020_purchaser_pur1.sql` (copy exactly)

The number follows POS-5's `202612160010` (another agent). **Merge order matters**: node-pg-migrate refuses an older, not-yet-run migration once a newer one ran ("Not run migration … is preceding already run migration", checked here, 2.6). So on any persistent database POS-5 must be applied before PUR-1; if PUR-1 is merged first, POS-5 renumbers after `202612160020` (16 M-7). Section 1 of this migration widens value lists **relative to their current definition** (it reads each list and appends), so it keeps whatever POS-5 added to the same lists, and its Down removes only its own values (tested with a stand-in POS-5 migration, 2.6).

```sql
-- Up Migration
-- PUR-1 (docs/engineering/pur-1-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- B.9 R-90 ... R-106, C.0, PUR-1, approved by the owner 2026-12-10; PKQ-12 ... PKQ-14
-- answered 2026-12-11; ADR-0020 D-05 and its update 2026-12-10): role PURCHASER,
-- the purchase order assignment (Inventory, additive), purchaser purchases with
-- revisioned lines and bill photos, retry identities, audit, the live types
-- PURCHASER_PO and PURCHASER_PURCHASE (user scope; fail closed), the outbox /
-- notification entity types PURCHASE_ORDER and PURCHASER_PURCHASE, and the
-- starting permissions. No stock effect and no purchase record (R-82): only the
-- Store Keeper's goods receipt writes either; a purchase is RECEIVED only when a
-- goods receipt links it.
-- Additive: new tables, columns, functions and triggers; existing CHECKs are
-- widened (role and actor_role lists, PO audit actions, data_change and outbox
-- entity types); inventory_guard_purchase_order_update is re-created with every
-- existing rule unchanged after a new "live_version bump only" first block. No
-- existing row changes (new columns have constant defaults or are NULL).

-- 1. Value lists widened in place (role PURCHASER; PO audit actions ASSIGN /
-- UNASSIGN; the new live, outbox and notification entity types). Each list is
-- read from the constraint as it is now and the new values are appended, so a
-- migration that ran before this one and widened the same list (for example
-- POS-5) keeps its values. Only this schema (current_schema()) is touched.
-- A Purchaser may act wherever an Owner grants him a permission (ADR-0015), so
-- every audit that a Cashier may write accepts him too (the *_actor_role_check
-- lists that contain CASHIER, whichever migration created them).
DO $$
DECLARE
  c record;
  vals text[];
  v text;
  named integer := 0;
  audits integer := 0;
BEGIN
  FOR c IN
    SELECT con.oid, con.conrelid::regclass AS tbl, con.conname, x.col, x.add_values, true AS is_named
    FROM pg_constraint con
    JOIN (VALUES
      ('app_user_role_check', 'role', ARRAY['PURCHASER']),
      ('role_permission_role_check', 'role', ARRAY['PURCHASER']),
      ('purchase_order_audit_action_check', 'action', ARRAY['ASSIGN', 'UNASSIGN']),
      ('data_change_entity_type_check', 'entity_type', ARRAY['PURCHASER_PO', 'PURCHASER_PURCHASE']),
      ('outbox_event_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE']),
      ('notification_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE']),
      ('notification_action_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE'])
    ) AS x(conname, col, add_values) ON x.conname = con.conname
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
    UNION ALL
    SELECT con.oid, con.conrelid::regclass, con.conname, 'actor_role', ARRAY['PURCHASER'], false
    FROM pg_constraint con
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
      AND con.conname LIKE '%\_actor\_role\_check' AND pg_get_constraintdef(con.oid) LIKE '%''CASHIER''%'
    ORDER BY 3
  LOOP
    IF pg_get_constraintdef(c.oid) !~ ('^CHECK \(\(' || c.col || ' = ANY \(ARRAY\[[^]]*\]\)\)\)$') THEN
      RAISE EXCEPTION 'Constraint % is not a plain value list: %', c.conname, pg_get_constraintdef(c.oid);
    END IF;
    SELECT array_agg(m.v[1] ORDER BY m.n) INTO vals
      FROM regexp_matches(pg_get_constraintdef(c.oid), '''([^'']+)''::text', 'g') WITH ORDINALITY AS m(v, n);
    FOREACH v IN ARRAY c.add_values LOOP
      IF v = ANY (vals) THEN
        RAISE EXCEPTION 'Constraint % already allows %', c.conname, v;
      END IF;
      vals := vals || v;
    END LOOP;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', c.tbl, c.conname, c.conname, c.col,
      (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
    IF c.is_named THEN named := named + 1; ELSE audits := audits + 1; END IF;
  END LOOP;
  IF named <> 7 THEN
    RAISE EXCEPTION 'Expected 7 value-list constraints to widen, found %', named;
  END IF;
  IF audits < 20 THEN
    RAISE EXCEPTION 'Expected at least 20 actor_role lists with CASHIER, found %', audits;
  END IF;
END $$;

-- 2. Purchase order assignment (Inventory owns it; plan C.0.1, R-97). One
-- purchaser per PO; set, changed or removed only while the PO is open (the
-- existing guard refuses any change of a final PO). Audited as ASSIGN /
-- UNASSIGN. live_version: the PURCHASER_PO live row (section 6).
ALTER TABLE purchase_order ADD COLUMN assigned_purchaser_id uuid REFERENCES app_user (id) ON DELETE RESTRICT;
ALTER TABLE purchase_order ADD COLUMN assigned_at timestamptz;
ALTER TABLE purchase_order ADD COLUMN assigned_by uuid REFERENCES app_user (id) ON DELETE RESTRICT;
ALTER TABLE purchase_order ADD COLUMN live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0);
ALTER TABLE purchase_order ADD CONSTRAINT purchase_order_assignment_complete
  CHECK (num_nonnulls(assigned_purchaser_id, assigned_at, assigned_by) IN (0, 3));
CREATE INDEX purchase_order_assigned_idx ON purchase_order (assigned_purchaser_id, status) WHERE assigned_purchaser_id IS NOT NULL;


-- The assignee is an active PURCHASER of the PO's branch (API: 409
-- PURCHASER_NOT_ASSIGNABLE first; this is the backstop). assigned_at is
-- stamped here. Checked on insert and whenever the assignee changes.
CREATE FUNCTION inventory_validate_po_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.assigned_purchaser_id IS NOT DISTINCT FROM OLD.assigned_purchaser_id
     AND NEW.assigned_by IS NOT DISTINCT FROM OLD.assigned_by THEN
    NEW.assigned_at := OLD.assigned_at;
    RETURN NEW;
  END IF;
  IF NEW.assigned_purchaser_id IS NULL THEN
    NEW.assigned_at := NULL;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.assigned_purchaser_id AND u.active
                 AND u.role = 'PURCHASER' AND u.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'A purchase order can only be assigned to an active Purchaser of its branch';
  END IF;
  IF NEW.assigned_by IS NULL THEN
    RAISE EXCEPTION 'An assignment records who made it';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.assigned_by AND u.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'The user who assigns a purchase order must belong to its branch';
  END IF;
  NEW.assigned_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_order_validate_assignment BEFORE INSERT OR UPDATE OF assigned_purchaser_id, assigned_by, assigned_at
ON purchase_order FOR EACH ROW EXECUTE FUNCTION inventory_validate_po_assignment();

-- Re-created: a new first block (a live_version bump changes nothing else and
-- is allowed on a final PO too, like the L1 guards); every other rule exactly
-- as in 202609270002_inventory_s06_purchase_order.
CREATE OR REPLACE FUNCTION inventory_guard_purchase_order_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE has_receipts boolean; all_received boolean;
BEGIN
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.po_number IS DISTINCT FROM OLD.po_number
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Purchase order identity, branch and creation time are immutable';
  END IF;
  IF OLD.status IN ('RECEIVED', 'CLOSED', 'CANCELLED') THEN
    RAISE EXCEPTION 'A % purchase order is final and cannot be changed', OLD.status;
  END IF;
  IF OLD.status <> 'ISSUED' AND (NEW.supplier_id IS DISTINCT FROM OLD.supplier_id
       OR NEW.order_date IS DISTINCT FROM OLD.order_date OR NEW.revision IS DISTINCT FROM OLD.revision) THEN
    RAISE EXCEPTION 'A purchase order with receipts cannot be edited';
  END IF;
  IF NEW.revision IS DISTINCT FROM OLD.revision AND NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'Purchase order revision can only advance by one';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'ISSUED' AND NEW.status IN ('PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'))
    OR (OLD.status = 'PARTIALLY_RECEIVED' AND NEW.status IN ('RECEIVED', 'CLOSED'))) THEN
    RAISE EXCEPTION 'Invalid purchase order status change from % to %', OLD.status, NEW.status;
  END IF;
  SELECT EXISTS (SELECT 1 FROM goods_receipt WHERE purchase_order_id = NEW.id) INTO has_receipts;
  IF (NEW.status IN ('ISSUED', 'CANCELLED')) = has_receipts THEN
    RAISE EXCEPTION 'Purchase order status % does not match its receipts', NEW.status;
  END IF;
  IF NEW.status IN ('PARTIALLY_RECEIVED', 'RECEIVED') THEN
    SELECT bool_and(COALESCE(r.received, 0) >= l.ordered_quantity) INTO all_received
      FROM purchase_order_line l
      LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received FROM goods_receipt_line grl
                         WHERE grl.purchase_order_line_id = l.id) r ON true
     WHERE l.purchase_order_id = NEW.id AND l.revision = NEW.revision;
    IF (NEW.status = 'RECEIVED') IS DISTINCT FROM COALESCE(all_received, false) THEN
      RAISE EXCEPTION 'Purchase order status % does not match its received quantities', NEW.status;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- 3. Purchaser purchases (Purchaser module, backend/src/purchaser). One row
-- per shop bill. Status DRAFT -> SUBMITTED -> RECEIVED, or -> CANCELLED from
-- DRAFT or SUBMITTED. A draft save inserts a complete new line and photo set
-- with the next revision (lines and photo links are insert-only); the current
-- set is the header's revision. Never deleted.
CREATE FUNCTION purchaser_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Purchaser records are never deleted and their history is never changed (% on %)', TG_OP, TG_TABLE_NAME;
END $$;

CREATE SEQUENCE purchaser_purchase_no_seq AS bigint START WITH 1 NO CYCLE;

CREATE TABLE purchaser_purchase (
  id uuid PRIMARY KEY,
  purchase_number text NOT NULL UNIQUE,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchase_order_id uuid NOT NULL REFERENCES purchase_order (id) ON DELETE RESTRICT,
  purchaser_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'RECEIVED', 'CANCELLED')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  -- PKQ-13: a shop from the supplier list, or a typed name (kept as typed; no supplier is created).
  supplier_id uuid REFERENCES supplier_master (id) ON DELETE RESTRICT,
  shop_name text CHECK (shop_name IS NULL OR (shop_name = btrim(shop_name) AND char_length(shop_name) BETWEEN 2 AND 100)),
  bill_no text CHECK (bill_no IS NULL OR (bill_no = btrim(bill_no) AND char_length(bill_no) BETWEEN 1 AND 60)),
  purchased_on date NOT NULL,
  -- R-100 (PUR-2 hook): a purchase on credit at the shop does not reduce the advance.
  payment text NOT NULL DEFAULT 'CASH' CHECK (payment IN ('CASH', 'CREDIT')),
  -- PKQ-14: "Bill nahi mila" with a reason instead of a bill photo.
  no_bill boolean NOT NULL DEFAULT false,
  no_bill_reason text CHECK (no_bill_reason IS NULL OR (no_bill_reason = btrim(no_bill_reason) AND char_length(no_bill_reason) BETWEEN 3 AND 300)),
  -- R-99: another brand or pack than the PO line, or anything the store should know.
  note text CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 500)),
  total numeric(14,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  submitted_at timestamptz,
  received_goods_receipt_id uuid REFERENCES goods_receipt (id) ON DELETE RESTRICT,
  received_at timestamptz,
  received_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  receive_source text CHECK (receive_source IN ('RECEIPT', 'MANAGER_LINK')),
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  cancel_reason text CHECK (cancel_reason IS NULL OR (cancel_reason = btrim(cancel_reason) AND char_length(cancel_reason) BETWEEN 3 AND 300)),
  live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_purchase_one_shop CHECK (num_nonnulls(supplier_id, shop_name) <= 1),
  CONSTRAINT purchaser_purchase_submitted_shop CHECK (submitted_at IS NULL OR num_nonnulls(supplier_id, shop_name) = 1),
  CONSTRAINT purchaser_purchase_no_bill_reason CHECK (no_bill OR no_bill_reason IS NULL),
  CONSTRAINT purchaser_purchase_submitted_no_bill CHECK (submitted_at IS NULL OR NOT no_bill OR no_bill_reason IS NOT NULL),
  CONSTRAINT purchaser_purchase_state CHECK (CASE status
    WHEN 'DRAFT' THEN submitted_at IS NULL
      AND num_nonnulls(received_goods_receipt_id, received_at, received_by, receive_source, cancelled_at, cancelled_by, cancel_reason) = 0
    WHEN 'SUBMITTED' THEN submitted_at IS NOT NULL
      AND num_nonnulls(received_goods_receipt_id, received_at, received_by, receive_source, cancelled_at, cancelled_by, cancel_reason) = 0
    WHEN 'RECEIVED' THEN submitted_at IS NOT NULL
      AND num_nonnulls(received_goods_receipt_id, received_at, received_by, receive_source) = 4
      AND num_nonnulls(cancelled_at, cancelled_by, cancel_reason) = 0
    WHEN 'CANCELLED' THEN cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL
      AND num_nonnulls(received_goods_receipt_id, received_at, received_by, receive_source) = 0
      AND (submitted_at IS NULL OR cancel_reason IS NOT NULL)
  END)
);
CREATE INDEX purchaser_purchase_mine_idx ON purchaser_purchase (purchaser_id, created_at DESC, id DESC);
CREATE INDEX purchaser_purchase_po_idx ON purchaser_purchase (purchase_order_id) WHERE status IN ('SUBMITTED', 'RECEIVED');
CREATE INDEX purchaser_purchase_list_idx ON purchaser_purchase (branch_id, submitted_at DESC, id DESC) WHERE submitted_at IS NOT NULL;
CREATE INDEX purchaser_purchase_no_bill_idx ON purchaser_purchase (branch_id, submitted_at DESC, id DESC) WHERE no_bill AND submitted_at IS NOT NULL;
CREATE INDEX purchaser_purchase_receipt_idx ON purchaser_purchase (received_goods_receipt_id) WHERE received_goods_receipt_id IS NOT NULL;

-- Insert: always a DRAFT, revision 1, number from the sequence, on an open PO
-- of the same branch assigned to this purchaser.
CREATE FUNCTION purchaser_check_purchase_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE po record; sequence_value text;
BEGIN
  IF NEW.purchase_number IS NOT NULL THEN
    RAISE EXCEPTION 'Purchase number must be system generated';
  END IF;
  IF NEW.status <> 'DRAFT' OR NEW.revision <> 1 OR NEW.live_version <> 0 OR NEW.submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'A new purchaser purchase starts as DRAFT, revision 1';
  END IF;
  SELECT branch_id, status, assigned_purchaser_id INTO po FROM purchase_order WHERE id = NEW.purchase_order_id;
  IF po.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A purchaser purchase belongs to the branch of its purchase order';
  END IF;
  IF po.status NOT IN ('ISSUED', 'PARTIALLY_RECEIVED') THEN
    RAISE EXCEPTION 'Purchases are recorded only against an open purchase order';
  END IF;
  IF po.assigned_purchaser_id IS DISTINCT FROM NEW.purchaser_id THEN
    RAISE EXCEPTION 'Purchases are recorded only against a purchase order assigned to the purchaser';
  END IF;
  sequence_value := nextval('purchaser_purchase_no_seq')::text;
  NEW.purchase_number := 'PUR-' || lpad(sequence_value, greatest(6, length(sequence_value)), '0');
  NEW.created_at := clock_timestamp();
  NEW.updated_at := NEW.created_at;
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_purchase_check_insert BEFORE INSERT ON purchaser_purchase
FOR EACH ROW EXECUTE FUNCTION purchaser_check_purchase_insert();

-- Update: a bump of live_version alone; a draft save (revision + 1); submit;
-- receive (link to a goods receipt); cancel. The times are stamped here (no
-- column grant). Submit checks the whole purchase (R-103, R-98).
CREATE FUNCTION purchaser_guard_purchase_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  po record; receipt record; line_count integer; line_total numeric; stale_lines integer; photo_count integer;
  fixed_on_status text[] := ARRAY['status', 'updated_at', 'submitted_at', 'received_goods_receipt_id', 'received_at', 'received_by',
                                  'receive_source', 'cancelled_at', 'cancelled_by', 'cancel_reason'];
BEGIN
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.purchase_number IS DISTINCT FROM OLD.purchase_number
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.purchase_order_id IS DISTINCT FROM OLD.purchase_order_id
     OR NEW.purchaser_id IS DISTINCT FROM OLD.purchaser_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Purchase identity, branch, purchase order, purchaser and creation time are immutable';
  END IF;
  IF OLD.status IN ('RECEIVED', 'CANCELLED') THEN
    RAISE EXCEPTION 'A % purchaser purchase is final and cannot be changed', OLD.status;
  END IF;
  NEW.updated_at := clock_timestamp();

  IF OLD.status = 'DRAFT' AND NEW.status = 'DRAFT' THEN
    IF NEW.revision <> OLD.revision + 1 THEN
      RAISE EXCEPTION 'A draft save advances the revision by one';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION 'A submitted purchase changes only by being received or cancelled';
  END IF;
  -- Every status change keeps the content and the revision.
  IF (to_jsonb(NEW) - fixed_on_status) IS DISTINCT FROM (to_jsonb(OLD) - fixed_on_status) THEN
    RAISE EXCEPTION 'A status change of a purchaser purchase changes nothing else';
  END IF;

  IF OLD.status = 'DRAFT' AND NEW.status = 'SUBMITTED' THEN
    NEW.submitted_at := clock_timestamp();
    SELECT status, assigned_purchaser_id, revision, order_date INTO po FROM purchase_order WHERE id = NEW.purchase_order_id;
    IF po.status NOT IN ('ISSUED', 'PARTIALLY_RECEIVED') THEN
      RAISE EXCEPTION 'A purchase is submitted only against an open purchase order';
    END IF;
    IF po.assigned_purchaser_id IS DISTINCT FROM NEW.purchaser_id THEN
      RAISE EXCEPTION 'A purchase is submitted only against a purchase order assigned to the purchaser';
    END IF;
    IF NEW.purchased_on < po.order_date OR NEW.purchased_on > (now() AT TIME ZONE 'Asia/Karachi')::date THEN
      RAISE EXCEPTION 'The purchase date must be between the purchase order date and today';
    END IF;
    SELECT count(*), COALESCE(sum(l.amount), 0), count(*) FILTER (WHERE pol.revision <> po.revision)
      INTO line_count, line_total, stale_lines
      FROM purchaser_purchase_line l JOIN purchase_order_line pol ON pol.id = l.purchase_order_line_id
     WHERE l.purchase_id = NEW.id AND l.revision = NEW.revision;
    IF line_count = 0 THEN
      RAISE EXCEPTION 'A purchase needs at least one line';
    END IF;
    IF stale_lines > 0 THEN
      RAISE EXCEPTION 'The purchase order was changed: every line must be a current line of the purchase order';
    END IF;
    IF line_total <> NEW.total THEN
      RAISE EXCEPTION 'The purchase total must be the sum of its line amounts';
    END IF;
    SELECT count(*) INTO photo_count FROM purchaser_purchase_photo WHERE purchase_id = NEW.id AND revision = NEW.revision;
    IF NOT NEW.no_bill AND photo_count = 0 THEN
      RAISE EXCEPTION 'A purchase needs a bill photo, or "Bill nahi mila" with a reason';
    END IF;
  ELSIF OLD.status = 'SUBMITTED' AND NEW.status = 'RECEIVED' THEN
    NEW.received_at := clock_timestamp();
    SELECT gr.purchase_order_id, sl.branch_id INTO receipt
      FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id WHERE gr.id = NEW.received_goods_receipt_id;
    IF receipt.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'A purchase is received by a goods receipt of its own branch';
    END IF;
    IF NEW.receive_source = 'RECEIPT' AND receipt.purchase_order_id IS DISTINCT FROM NEW.purchase_order_id THEN
      RAISE EXCEPTION 'A goods receipt receives only purchases of its own purchase order';
    END IF;
    IF NEW.receive_source = 'MANAGER_LINK' AND receipt.purchase_order_id IS NOT NULL
       AND receipt.purchase_order_id IS DISTINCT FROM NEW.purchase_order_id THEN
      RAISE EXCEPTION 'A purchase is linked to a receipt of its own purchase order or to a direct receipt';
    END IF;
  ELSIF NEW.status = 'CANCELLED' THEN
    NEW.cancelled_at := clock_timestamp();
  ELSE
    RAISE EXCEPTION 'A % purchaser purchase cannot become %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_purchase_guard_update BEFORE UPDATE ON purchaser_purchase
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_purchase_update();
CREATE TRIGGER purchaser_purchase_no_delete BEFORE DELETE ON purchaser_purchase
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_purchase_no_truncate BEFORE TRUNCATE ON purchaser_purchase
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- Lines: quantity in the PO line's pack (R-98), rate per pack in rupees,
-- amount = round(quantity x rate, 2). Only PO lines (no extra items).
CREATE TABLE purchaser_purchase_line (
  id uuid PRIMARY KEY,
  purchase_id uuid NOT NULL REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 100),
  purchase_order_line_id uuid NOT NULL REFERENCES purchase_order_line (id) ON DELETE RESTRICT,
  pack_variant_id uuid NOT NULL REFERENCES pack_variant (id) ON DELETE RESTRICT,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  rate numeric(14,2) NOT NULL CHECK (rate > 0 AND rate <= 100000000),
  amount numeric(14,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_purchase_line_amount CHECK (amount = round(quantity * rate, 2)),
  UNIQUE (purchase_id, revision, line_no),
  UNIQUE (purchase_id, revision, pack_variant_id)
);
CREATE INDEX purchaser_purchase_line_po_line_idx ON purchaser_purchase_line (purchase_order_line_id);

CREATE FUNCTION purchaser_check_purchase_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header record; po_line record;
BEGIN
  SELECT status, revision, purchase_order_id INTO header FROM purchaser_purchase WHERE id = NEW.purchase_id;
  IF header.status IS DISTINCT FROM 'DRAFT' OR NEW.revision IS DISTINCT FROM header.revision THEN
    RAISE EXCEPTION 'Purchase lines are added only to the current revision of a draft';
  END IF;
  SELECT purchase_order_id, pack_variant_id INTO po_line FROM purchase_order_line WHERE id = NEW.purchase_order_line_id;
  IF po_line.purchase_order_id IS DISTINCT FROM header.purchase_order_id THEN
    RAISE EXCEPTION 'A purchase line must be a line of the purchase''s purchase order';
  END IF;
  IF po_line.pack_variant_id IS DISTINCT FROM NEW.pack_variant_id THEN
    RAISE EXCEPTION 'A purchase line keeps the pack variant of its purchase order line';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_purchase_line_check BEFORE INSERT ON purchaser_purchase_line
FOR EACH ROW EXECUTE FUNCTION purchaser_check_purchase_line();
CREATE TRIGGER purchaser_purchase_line_immutable BEFORE UPDATE OR DELETE ON purchaser_purchase_line
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_purchase_line_no_truncate BEFORE TRUNCATE ON purchaser_purchase_line
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- Bill photos: the file is on the server disk under PURCHASER_PHOTO_DIR at
-- storage_path; this row is its record (who, when, type, size, checksum of the
-- stored bytes). purchase_id is set once, by the uploader, to his own draft;
-- a photo never moves to another purchase. Never deleted.
CREATE TABLE purchaser_photo (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  uploaded_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  original_size_bytes integer NOT NULL CHECK (original_size_bytes BETWEEN 1 AND 5242880),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 12000),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 12000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text NOT NULL UNIQUE CHECK (storage_path ~ '^[0-9]{4}/[0-9]{2}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'),
  purchase_id uuid REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_photo_stripped_not_larger CHECK (size_bytes <= original_size_bytes),
  CONSTRAINT purchaser_photo_pixels CHECK (width::bigint * height::bigint <= 40000000),
  CONSTRAINT purchaser_photo_path_is_id CHECK (storage_path LIKE '%/' || id::text || '.%'),
  UNIQUE (branch_id, uploaded_by, request_key)
);
CREATE INDEX purchaser_photo_purchase_idx ON purchaser_photo (purchase_id) WHERE purchase_id IS NOT NULL;
CREATE INDEX purchaser_photo_unused_idx ON purchaser_photo (uploaded_by, created_at) WHERE purchase_id IS NULL;

CREATE FUNCTION purchaser_guard_photo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.purchase_id IS NOT NULL THEN
      RAISE EXCEPTION 'A photo is uploaded first and attached to a purchase afterwards';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.uploaded_by AND u.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A photo belongs to the branch of its uploader';
    END IF;
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'purchase_id') IS DISTINCT FROM (to_jsonb(OLD) - 'purchase_id') THEN
    RAISE EXCEPTION 'A photo record is immutable';
  END IF;
  IF OLD.purchase_id IS NOT NULL OR NEW.purchase_id IS NULL THEN
    RAISE EXCEPTION 'A photo is attached once and never moves to another purchase';
  END IF;
  SELECT status, purchaser_id, branch_id INTO header FROM purchaser_purchase WHERE id = NEW.purchase_id;
  IF header.status IS DISTINCT FROM 'DRAFT' OR header.purchaser_id IS DISTINCT FROM NEW.uploaded_by
     OR header.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A photo is attached only by its uploader to his own draft purchase';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_photo_guard BEFORE INSERT OR UPDATE ON purchaser_photo
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_photo();
CREATE TRIGGER purchaser_photo_no_delete BEFORE DELETE ON purchaser_photo
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_photo_no_truncate BEFORE TRUNCATE ON purchaser_photo
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- The photos of each revision (at most 4: position 1..4), insert-only.
CREATE TABLE purchaser_purchase_photo (
  purchase_id uuid NOT NULL REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 4),
  photo_id uuid NOT NULL REFERENCES purchaser_photo (id) ON DELETE RESTRICT,
  PRIMARY KEY (purchase_id, revision, position),
  UNIQUE (purchase_id, revision, photo_id)
);
CREATE INDEX purchaser_purchase_photo_photo_idx ON purchaser_purchase_photo (photo_id);

CREATE FUNCTION purchaser_check_purchase_photo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header record;
BEGIN
  SELECT status, revision INTO header FROM purchaser_purchase WHERE id = NEW.purchase_id;
  IF header.status IS DISTINCT FROM 'DRAFT' OR NEW.revision IS DISTINCT FROM header.revision THEN
    RAISE EXCEPTION 'Photos are added only to the current revision of a draft';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM purchaser_photo p WHERE p.id = NEW.photo_id AND p.purchase_id = NEW.purchase_id) THEN
    RAISE EXCEPTION 'A photo must be attached to the purchase before it is listed on it';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_purchase_photo_check BEFORE INSERT ON purchaser_purchase_photo
FOR EACH ROW EXECUTE FUNCTION purchaser_check_purchase_photo();
CREATE TRIGGER purchaser_purchase_photo_immutable BEFORE UPDATE OR DELETE ON purchaser_purchase_photo
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_purchase_photo_no_truncate BEFORE TRUNCATE ON purchaser_purchase_photo
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 4. Retry identity of "record a purchase" (C.0.5), the goods_receipt_request pattern.
CREATE TABLE purchaser_purchase_request (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  purchase_id uuid NOT NULL UNIQUE REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, actor_id, request_key)
);
CREATE TRIGGER purchaser_purchase_request_immutable BEFORE UPDATE OR DELETE ON purchaser_purchase_request
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_purchase_request_no_truncate BEFORE TRUNCATE ON purchaser_purchase_request
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 5. Audit, in the same transaction as each change (before / after snapshots).
CREATE TABLE purchaser_purchase_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchase_id uuid NOT NULL REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('CREATE', 'SAVE', 'SUBMIT', 'RECEIVE', 'LINK', 'CANCEL')),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'PURCHASER')),
  session_id text CHECK (session_id IS NULL OR length(session_id) BETWEEN 1 AND 100),
  goods_receipt_id uuid REFERENCES goods_receipt (id) ON DELETE RESTRICT,
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action = 'CREATE') = (before_data IS NULL)),
  CHECK ((action IN ('RECEIVE', 'LINK')) = (goods_receipt_id IS NOT NULL))
);
CREATE INDEX purchaser_purchase_audit_purchase_idx ON purchaser_purchase_audit (purchase_id, occurred_at);
CREATE TRIGGER purchaser_purchase_audit_immutable BEFORE UPDATE OR DELETE ON purchaser_purchase_audit
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_purchase_audit_no_truncate BEFORE TRUNCATE ON purchaser_purchase_audit
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 6. Live data: PURCHASER_PO (one row per PO and purchaser: the assigned PO
-- row, no prices, no stock; "assigned": false tells a purchaser the PO left
-- his list) and PURCHASER_PURCHASE (the purchase row without amounts, seen by
-- its purchaser and by purchaser.purchase.view_all holders). Both carry the
-- user they are scoped to; fail closed: the stream shows a user-scoped row
-- only as the contract (11) says.
ALTER TABLE data_change ADD COLUMN user_id uuid REFERENCES app_user (id) ON DELETE RESTRICT;
ALTER TABLE data_change ADD CONSTRAINT data_change_user_scope
  CHECK ((entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE')) = (user_id IS NOT NULL));
ALTER TABLE data_change ADD CONSTRAINT data_change_purchaser_po_permission
  CHECK (entity_type <> 'PURCHASER_PO' OR view_permission = 'purchaser.po.view');
ALTER TABLE data_change ADD CONSTRAINT data_change_purchaser_purchase_permission
  CHECK (entity_type <> 'PURCHASER_PURCHASE' OR view_permission = 'purchaser.purchase.view_all');
-- The user of a key never changes; a PURCHASER_PO row is the PO of its key
-- and says "assigned" exactly when that user is the PO's assignee now (a row
-- for a former assignee carries nothing but the PO id: nothing else leaks to
-- him); a PURCHASER_PURCHASE row is a submitted purchase of that user.
CREATE FUNCTION platform_guard_data_change_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'A data change keeps its user';
  END IF;
  IF NEW.entity_type = 'PURCHASER_PO' THEN
    IF NEW.entity_id IS NULL OR NEW.entity_key IS DISTINCT FROM (NEW.entity_id::text || ':' || NEW.user_id::text)
       OR jsonb_typeof(NEW.fields -> 'assigned') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'A PURCHASER_PO data change is keyed by purchase order and user and says whether it is assigned';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM purchase_order po WHERE po.id = NEW.entity_id AND po.branch_id = NEW.branch_id
                   AND (NEW.fields ->> 'assigned')::boolean = (po.assigned_purchaser_id IS NOT DISTINCT FROM NEW.user_id)) THEN
      RAISE EXCEPTION 'A PURCHASER_PO data change says "assigned" exactly when its user is the assignee';
    END IF;
    IF NOT (NEW.fields ->> 'assigned')::boolean
       AND (NEW.fields - ARRAY['purchase_order_id', 'assigned', 'live_version']) <> '{}'::jsonb THEN
      RAISE EXCEPTION 'A PURCHASER_PO data change for a user who is not the assignee carries only the purchase order id';
    END IF;
  ELSIF NEW.entity_type = 'PURCHASER_PURCHASE' THEN
    IF NOT EXISTS (SELECT 1 FROM purchaser_purchase p WHERE p.id = NEW.entity_id AND p.id::text = NEW.entity_key
                   AND p.branch_id = NEW.branch_id AND p.purchaser_id = NEW.user_id AND p.submitted_at IS NOT NULL) THEN
      RAISE EXCEPTION 'A PURCHASER_PURCHASE data change is a submitted purchase of its user';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER data_change_user_fixed BEFORE INSERT OR UPDATE ON data_change
FOR EACH ROW EXECUTE FUNCTION platform_guard_data_change_user();

-- 7. Outbox and notifications: po.assigned (entity PURCHASE_ORDER, to the
-- named assignee) and purchaser.purchase_submitted (entity PURCHASER_PURCHASE).
-- Both entity types were added to the outbox, notification and action lists in
-- section 1; ASSIGN / UNASSIGN to the PO audit actions and the two live types
-- to data_change there too.

-- 8. Permissions (contract section 4). Manager starts with every new code
-- (ADR-0015); Purchaser with the four codes the owner's answer gives him
-- (2026-12-10: sees his POs, records purchases, sees stock and prices);
-- Store Keeper, Kitchen, Cashier and Station with none. ON CONFLICT: an
-- Owner's earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'po.assign'), ('MANAGER', 'purchaser.po.view'), ('MANAGER', 'purchaser.purchase.record'),
  ('MANAGER', 'purchaser.price.view'), ('MANAGER', 'purchaser.stock.view'), ('MANAGER', 'purchaser.purchase.view_all'),
  ('MANAGER', 'purchaser.purchase.manage'),
  ('PURCHASER', 'purchaser.po.view'), ('PURCHASER', 'purchaser.purchase.record'),
  ('PURCHASER', 'purchaser.price.view'), ('PURCHASER', 'purchaser.stock.view')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any PUR-1 record exists: a purchaser
-- purchase, photo, retry identity or audit row; a PO assignment, an ASSIGN /
-- UNASSIGN audit row or a PO live version; a PURCHASER user or a row written by
-- one; a PURCHASER_PO / PURCHASER_PURCHASE data change; an outbox, notification
-- or action row of the new entity types; a per-user override of a PUR-1 code.
-- Otherwise it removes the PUR-1 objects and seeds and restores every previous
-- check and the previous purchase order guard exactly.
LOCK TABLE app_user, identity_audit, role_permission, user_permission_override, data_change, purchase_order, purchase_order_audit,
  outbox_event, notification, notification_action, purchaser_purchase, purchaser_photo IN SHARE MODE;
DO $$
DECLARE
  audit_table text;
  found boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM purchaser_purchase) OR EXISTS (SELECT 1 FROM purchaser_photo) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: purchaser purchases or bill photos exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM purchase_order WHERE assigned_purchaser_id IS NOT NULL OR live_version > 0)
     OR EXISTS (SELECT 1 FROM purchase_order_audit WHERE action IN ('ASSIGN', 'UNASSIGN')) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: purchase orders have been assigned to purchasers';
  END IF;
  IF EXISTS (SELECT 1 FROM app_user WHERE role = 'PURCHASER') THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: Purchaser users exist; users are never deleted (ADR-0014)';
  END IF;
  FOREACH audit_table IN ARRAY ARRAY[
    'identity_audit', 'kds_ticket_audit',
    'inventory_audit', 'uom_audit', 'brand_audit', 'pack_variant_audit', 'supplier_audit', 'purchase_record_audit',
    'stock_location_audit', 'stock_movement_audit', 'goods_receipt_audit', 'purchase_order_audit', 'stock_transfer_audit',
    'stock_count_audit', 'stock_requisition_audit', 'notification_action', 'import_batch', 'menu_price_history', 'menu_audit',
    'pos_order_audit', 'pos_money_audit'
  ] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE actor_role = ''PURCHASER'')', audit_table) INTO found;
    IF found THEN
      RAISE EXCEPTION 'Rollback of PUR-1 refused: % has rows written by a Purchaser', audit_table;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM data_change WHERE entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE') OR user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: purchaser data changes exist';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type IN ('PURCHASE_ORDER', 'PURCHASER_PURCHASE'))
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type IN ('PURCHASE_ORDER', 'PURCHASER_PURCHASE'))
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type IN ('PURCHASE_ORDER', 'PURCHASER_PURCHASE')) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: purchaser events or notifications exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN
       ('po.assign', 'purchaser.po.view', 'purchaser.purchase.record', 'purchaser.price.view', 'purchaser.stock.view',
        'purchaser.purchase.view_all', 'purchaser.purchase.manage')) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: per-user overrides of PUR-1 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE role = 'PURCHASER' OR permission_code IN
  ('po.assign', 'purchaser.po.view', 'purchaser.purchase.record', 'purchaser.price.view', 'purchaser.stock.view',
   'purchaser.purchase.view_all', 'purchaser.purchase.manage');

DROP TRIGGER data_change_user_fixed ON data_change;
DROP FUNCTION platform_guard_data_change_user();
ALTER TABLE data_change DROP CONSTRAINT data_change_purchaser_purchase_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_purchaser_po_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_user_scope;
ALTER TABLE data_change DROP COLUMN user_id;

DROP TABLE purchaser_purchase_audit;
DROP TABLE purchaser_purchase_request;
DROP TABLE purchaser_purchase_photo;
DROP TABLE purchaser_photo;
DROP TABLE purchaser_purchase_line;
DROP TABLE purchaser_purchase;
DROP SEQUENCE purchaser_purchase_no_seq;
DROP FUNCTION purchaser_check_purchase_photo();
DROP FUNCTION purchaser_guard_photo();
DROP FUNCTION purchaser_check_purchase_line();
DROP FUNCTION purchaser_guard_purchase_update();
DROP FUNCTION purchaser_check_purchase_insert();
DROP FUNCTION purchaser_reject_mutation();

CREATE OR REPLACE FUNCTION inventory_guard_purchase_order_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE has_receipts boolean; all_received boolean;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.po_number IS DISTINCT FROM OLD.po_number
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Purchase order identity, branch and creation time are immutable';
  END IF;
  IF OLD.status IN ('RECEIVED', 'CLOSED', 'CANCELLED') THEN
    RAISE EXCEPTION 'A % purchase order is final and cannot be changed', OLD.status;
  END IF;
  IF OLD.status <> 'ISSUED' AND (NEW.supplier_id IS DISTINCT FROM OLD.supplier_id
       OR NEW.order_date IS DISTINCT FROM OLD.order_date OR NEW.revision IS DISTINCT FROM OLD.revision) THEN
    RAISE EXCEPTION 'A purchase order with receipts cannot be edited';
  END IF;
  IF NEW.revision IS DISTINCT FROM OLD.revision AND NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'Purchase order revision can only advance by one';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'ISSUED' AND NEW.status IN ('PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'))
    OR (OLD.status = 'PARTIALLY_RECEIVED' AND NEW.status IN ('RECEIVED', 'CLOSED'))) THEN
    RAISE EXCEPTION 'Invalid purchase order status change from % to %', OLD.status, NEW.status;
  END IF;
  SELECT EXISTS (SELECT 1 FROM goods_receipt WHERE purchase_order_id = NEW.id) INTO has_receipts;
  IF (NEW.status IN ('ISSUED', 'CANCELLED')) = has_receipts THEN
    RAISE EXCEPTION 'Purchase order status % does not match its receipts', NEW.status;
  END IF;
  IF NEW.status IN ('PARTIALLY_RECEIVED', 'RECEIVED') THEN
    SELECT bool_and(COALESCE(r.received, 0) >= l.ordered_quantity) INTO all_received
      FROM purchase_order_line l
      LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received FROM goods_receipt_line grl
                         WHERE grl.purchase_order_line_id = l.id) r ON true
     WHERE l.purchase_order_id = NEW.id AND l.revision = NEW.revision;
    IF (NEW.status = 'RECEIVED') IS DISTINCT FROM COALESCE(all_received, false) THEN
      RAISE EXCEPTION 'Purchase order status % does not match its received quantities', NEW.status;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER purchase_order_validate_assignment ON purchase_order;
DROP FUNCTION inventory_validate_po_assignment();
DROP INDEX purchase_order_assigned_idx;
ALTER TABLE purchase_order DROP CONSTRAINT purchase_order_assignment_complete;
ALTER TABLE purchase_order DROP COLUMN live_version;
ALTER TABLE purchase_order DROP COLUMN assigned_by;
ALTER TABLE purchase_order DROP COLUMN assigned_at;
ALTER TABLE purchase_order DROP COLUMN assigned_purchaser_id;

-- The value lists lose exactly the values section 1 added (every other value,
-- also those of other migrations, stays in its order).
DO $$
DECLARE
  c record;
  vals text[];
  named integer := 0;
BEGIN
  FOR c IN
    SELECT con.oid, con.conrelid::regclass AS tbl, con.conname, x.col, x.remove_values, true AS is_named
    FROM pg_constraint con
    JOIN (VALUES
      ('app_user_role_check', 'role', ARRAY['PURCHASER']),
      ('role_permission_role_check', 'role', ARRAY['PURCHASER']),
      ('purchase_order_audit_action_check', 'action', ARRAY['ASSIGN', 'UNASSIGN']),
      ('data_change_entity_type_check', 'entity_type', ARRAY['PURCHASER_PO', 'PURCHASER_PURCHASE']),
      ('outbox_event_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE']),
      ('notification_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE']),
      ('notification_action_entity_type_check', 'entity_type', ARRAY['PURCHASE_ORDER', 'PURCHASER_PURCHASE'])
    ) AS x(conname, col, remove_values) ON x.conname = con.conname
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
    UNION ALL
    SELECT con.oid, con.conrelid::regclass, con.conname, 'actor_role', ARRAY['PURCHASER'], false
    FROM pg_constraint con
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
      AND con.conname LIKE '%\_actor\_role\_check' AND pg_get_constraintdef(con.oid) LIKE '%''PURCHASER''%'
    ORDER BY 3
  LOOP
    SELECT array_agg(m.v[1] ORDER BY m.n) INTO vals
      FROM regexp_matches(pg_get_constraintdef(c.oid), '''([^'']+)''::text', 'g') WITH ORDINALITY AS m(v, n)
     WHERE NOT (m.v[1] = ANY (c.remove_values));
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', c.tbl, c.conname, c.conname, c.col,
      (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
    IF c.is_named THEN named := named + 1; END IF;
  END LOOP;
  IF named <> 7 THEN
    RAISE EXCEPTION 'Expected 7 value-list constraints to narrow, found %', named;
  END IF;
END $$;
```

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- PUR-1 (migration 202612160020_purchaser_pur1, docs/engineering/pur-1-contract.md 2.3).
-- Purchase order assignment: the assignee and who assigned it (assigned_at is
-- stamped by the trigger, no grant); live_version may only be bumped alone
-- (guard first block). Purchaser records: insert the columns the service sets;
-- update only what the guards allow to change. Stamped by triggers (no grant):
-- purchase_number, created_at, updated_at, submitted_at, received_at,
-- cancelled_at, photo created_at. Lines, photo links, retry identities and the
-- audit are insert-only; photos only get their purchase_id once. No DELETE or
-- TRUNCATE anywhere (also refused by triggers). data_change.user_id is covered
-- by the existing table-level INSERT and is never updated (no UPDATE grant).
GRANT INSERT (assigned_purchaser_id, assigned_by), UPDATE (assigned_purchaser_id, assigned_by, live_version)
  ON purchase_order TO :"runtime_role";
GRANT SELECT ON purchaser_purchase, purchaser_purchase_line, purchaser_photo, purchaser_purchase_photo, purchaser_purchase_request,
  purchaser_purchase_audit TO :"runtime_role";
GRANT USAGE ON SEQUENCE purchaser_purchase_no_seq TO :"runtime_role";
GRANT INSERT (id, branch_id, purchase_order_id, purchaser_id, supplier_id, shop_name, bill_no, purchased_on, payment, no_bill,
  no_bill_reason, note, total),
  UPDATE (status, revision, supplier_id, shop_name, bill_no, purchased_on, payment, no_bill, no_bill_reason, note, total,
  received_goods_receipt_id, received_by, receive_source, cancelled_by, cancel_reason, live_version) ON purchaser_purchase TO :"runtime_role";
GRANT INSERT (id, purchase_id, revision, line_no, purchase_order_line_id, pack_variant_id, quantity, rate, amount)
  ON purchaser_purchase_line TO :"runtime_role";
GRANT INSERT (id, branch_id, uploaded_by, request_key, media_type, size_bytes, original_size_bytes, width, height, sha256, storage_path),
  UPDATE (purchase_id) ON purchaser_photo TO :"runtime_role";
GRANT INSERT (purchase_id, revision, position, photo_id) ON purchaser_purchase_photo TO :"runtime_role";
GRANT INSERT (branch_id, actor_id, request_key, request_hash, purchase_id) ON purchaser_purchase_request TO :"runtime_role";
GRANT INSERT (id, branch_id, purchase_id, action, actor_id, actor_role, session_id, goods_receipt_id, before_data, after_data)
  ON purchaser_purchase_audit TO :"runtime_role";
```

### 2.4 Lock order and write order (one order everywhere; no deadlock between actions)

1. `purchase_order` row: **FOR UPDATE** in every Inventory write that changes the PO (edit, assign, cancel, close, receipt — existing `selectPurchaseOrderHeader(…, true)`); **FOR SHARE** in every Purchaser write that depends on the PO's state (create, save, submit, cancel, manager link).
2. Stock pairs (receipt only; existing advisory locks).
3. `purchaser_purchase` rows, `FOR UPDATE`, in id order (the receipt hook locks all of its purchases in one `SELECT … ORDER BY id FOR UPDATE`).
4. `purchaser_photo` rows being attached, `FOR UPDATE`, in id order.
5. Inserts of lines, photo links, request identity, audit.
6. Outbox (`appendOutboxEvent`) — any time after the record's own lock.
7. Live data writer (`appendPurchaserChanges`, 10.3) **last**: it draws the branch data seq, held to COMMIT.

Every Purchaser repository marks what it locked or inserted with `markRecordLocked(client, 'PURCHASER_PURCHASE', id)`; Inventory marks `'PURCHASE_ORDER'` (two new `LockedRecordType` values).

### 2.5 Indexes and expected sizes

Expected at the restaurant (DEFAULT, for QA's data volume): 1 – 3 purchasers; 5 – 30 POs a day; about 10 000 purchases and 20 000 photos a year (≈ 10 GB of photos a year at 0.5 MB each). The partial indexes in the migration cover: my purchases (`purchaser_id, created_at`), purchases of a PO that count (`purchase_order_id` where SUBMITTED / RECEIVED), the Manager's list and its "No bill" filter (`branch_id, submitted_at` partial), the receipt link, unused photos per uploader, the assigned open POs (`assigned_purchaser_id, status`). Last two rates use the existing `purchase_record_rate_lookup_idx`; store stock uses the existing movement indexes.

### 2.6 What was run on PostgreSQL (2026-12-13, PostgreSQL 16.15, throwaway databases `pur1arch_*`, all dropped afterwards)

1. All 30 repository migrations + this one applied with the real CLI (`node-pg-migrate up -m … --no-single-transaction`): OK.
2. Down on the empty database, then `pg_dump --schema-only` compared with a database built from the 30 migrations only: **identical** (only the random `\restrict` tokens differ); role-permission seeds identical. Up again: OK.
3. Functional script (55 refusals checked by message, plus positive paths): assignment rules (non-Purchaser, other branch, missing `assigned_by`, final PO, forged `assigned_at` ignored); live bump alone allowed on a final PO and refused with any other change; purchase insert rules (not assigned, not DRAFT, wrong branch, two shops); line rules (amount, pack, revision, immutable); submit refusals (no lines, no photo without "Bill nahi mila", reason missing, wrong total, content changed with the status, future date, PO edited after the draft, PO unassigned); photo rules (type, size, path, path ≠ id, pixels, branch, duplicate retry key, attach by another user, attach twice, detach, change); status machine (no edit after submit, no way back to DRAFT, cancel needs a reason after submit, draft discard without reason, final states); receipt link (wrong PO refused for source RECEIPT, direct receipt allowed for MANAGER_LINK); `data_change` user scope (key, "assigned" truth, a former assignee's row carries only the PO id, user fixed, permission per type, no user on other types, purchase row only for a submitted purchase of that user); outbox entity types; audit checks; actor role PURCHASER accepted by the widened audits. The goods receipt fixture wrote exactly one stock movement and one purchase record; the purchaser rows wrote none.
4. Down refused with data ("purchaser purchases or bill photos exist"; on another copy with only a Purchaser user: "Purchaser users exist").
5. Runtime grants: `runtime-grants.sql` + 2.3 applied to a NOLOGIN role; the whole flow run under `SET ROLE` (assign, create with assignment, upload record, create, line, attach, link, submit, live bump, request identity, audit, data change upsert, outbox, cancel, draft save, receipt link to RECEIVED); refused for that role: forging `submitted_at`, `assigned_at`, `data_change.user_id`, photo `sha256`, and DELETE.
6. Schema isolation (the integration tests' per-run schemas): migrated up and down inside schema `s_iso` of a database whose `public` already had PUR-1; `public` untouched.
7. Coexistence with POS-5: a stand-in `202612160010` migration that adds an outbox entity type and a new audit table with a CASHIER actor list; PUR-1 kept the added type, widened the new audit, and its Down restored that schema exactly. Applying a `…0010` migration after `…0020` ran: refused by node-pg-migrate (merge order, above).
8. The reference reads of 5.1 (contracts 1, 2, 4 and "bought so far") run on the fixtures with the expected results. **Not** measured with volume (17).

---

## 3. Rules and where each is enforced

| Rule | Source | API (first, clear code) | Database (backstop) |
|---|---|---|---|
| A PO is assigned only to an active PURCHASER of its branch, by someone of the branch, only while open | R-97 | `409 PURCHASER_NOT_ASSIGNABLE`, `409 PO_NOT_OPEN` | `inventory_validate_po_assignment`, existing final-status guard |
| He sees only POs assigned to him; any other PO answers 404 | R-90 | `404 PURCHASE_ORDER_NOT_FOUND` | — (read filter) |
| Stock only with `purchaser.stock.view`, only items of his open assigned POs, only store balances and total | R-91 | Contract 4 derives the item set itself (5.1); `stock` key absent without the code | — |
| Prices only with `purchaser.price.view`: last two receipt rates + PO rate | R-92, R-96 | `prices` key absent without the code | — |
| Only PO lines; one line per PO line per purchase; quantity in the PO line's pack | R-98 | `400 PO_LINE_NOT_ON_PO`, `400 DUPLICATE_PO_LINE` | line trigger; `UNIQUE (purchase_id, revision, pack_variant_id)` |
| Several purchases per PO line; more than ordered allowed and marked | R-98 | `over_bought` flag, client confirm | — |
| Shop from list or typed, exactly one at submit | R-102 | `400 SHOP_REQUIRED`, `400 INVALID_SHOP` (supplier missing / inactive) | `purchaser_purchase_one_shop`, `…_submitted_shop` |
| Bill photo, or "Bill nahi mila" with reason | R-103 | `409 PHOTO_REQUIRED`, `400 NO_BILL_REASON_REQUIRED` | submit trigger; `…_submitted_no_bill` |
| Purchase date between the PO date and today (Asia/Karachi) | DEFAULT | `400 PURCHASE_DATE_INVALID` | submit trigger |
| Submitted only on an open PO still assigned to him, with current PO lines | R-90 | `409 PO_NOT_OPEN`, `404 PURCHASE_ORDER_NOT_FOUND`, `409 PO_CHANGED` | submit trigger |
| Total = sum of line amounts; amounts in PostgreSQL numeric | technical | computed by the server; `400 AMOUNT_TOO_LARGE` | `…_line_amount`, submit trigger |
| A submitted purchase never changes; correction = cancel and record again | C.0.2 | `409 PURCHASE_NOT_DRAFT` | guard |
| Cancel own purchase while SUBMITTED, with a reason; never after RECEIVED | plan acc. 6 | `400 CANCEL_REASON_REQUIRED`, `409 PURCHASE_ALREADY_RECEIVED` | state CHECK, guard |
| RECEIVED only through a goods receipt of the same PO (store), or a receipt of the same PO / a direct receipt (Manager link) | PKQ-01, R-99 | `409 PURCHASE_NOT_RECEIVABLE`, `409 RECEIPT_NOT_LINKABLE` | guard |
| His entry never writes stock or a purchase record | R-82 | Purchaser code calls no Inventory write (only the read contracts of 5.1) | no purchaser trigger writes an Inventory table |
| Photos: JPEG / PNG / WebP by content, ≤ 5 MiB, ≤ 4 per purchase, ≤ 12 000 px a side, ≤ 40 MP; attached once to the uploader's own draft; never deleted | 7 | `415`, `413`, `400 TOO_MANY_PHOTOS`, `409 PHOTO_NOT_USABLE` | photo CHECKs and guard; no DELETE grant; the API account has no delete right on the photo folder (7.7) |
| Live and notification payloads carry no stock, price, amount or typed reason | C.0.4, P1a 2.3 | strict schemas | `data_change` guard (former assignee: PO id only) |

---

## 4. Role and permissions

### 4.1 Role `PURCHASER`

- Own login per person (ADR-0005); **standard session** (ADR-0014: 30 minutes idle, 12 hours at most; not an approval phone, not a station). He logs in at the restaurant, leaves, and logs in again when back on the WiFi; his half-entered form survives (13.4).
- `app_user.role = 'PURCHASER'`; no location or department link. Users screen offers the role ("Purchaser"); Roles & permissions shows a PURCHASER column (the Owner edits it like the other roles).
- **Starting permissions** (seeded, ON CONFLICT keeps an Owner's choice): `purchaser.po.view`, `purchaser.purchase.record`, `purchaser.price.view`, `purchaser.stock.view` (owner 2026-12-10). No Inventory code. An Owner can **block** `purchaser.price.view` or `purchaser.stock.view` for one purchaser with the existing per-user DENY override (ADR-0015); it takes effect on his next request (permissions are read with the session on every request).
- Manager starts with every new code (ADR-0015). Owner has all. Store Keeper, Kitchen, Cashier, Station: none.
- The frontend gives a PURCHASER the phone shell (13.1) whatever extra codes an Owner grants him.

### 4.2 Codes (new; `backend/src/identity/domain/permissions.ts`, group in brackets)

| Code | Label | Requires | Starting roles |
|---|---|---|---|
| `po.assign` (Purchase orders) | Assign a purchase order to a purchaser, change or remove the assignment | `po.view` | Owner, Manager |
| `purchaser.po.view` (Purchaser) | See purchase orders assigned to me, their lines and my purchases on them | — | Owner, Manager, Purchaser |
| `purchaser.purchase.record` (Purchaser) | Record my purchases (drafts, submit, cancel before receipt) and upload bill photos | `purchaser.po.view` | Owner, Manager, Purchaser |
| `purchaser.price.view` (Purchaser) | See the last two purchase prices and the PO rate of the items on my orders | `purchaser.po.view` | Owner, Manager, Purchaser |
| `purchaser.stock.view` (Purchaser) | See the current store stock of the items on my orders | `purchaser.po.view` | Owner, Manager, Purchaser |
| `purchaser.purchase.view_all` (Purchaser purchases) | See every purchaser's purchases with bill photos, the "No bill" list and the purchases on a PO | `po.view` | Owner, Manager |
| `purchaser.purchase.manage` (Purchaser purchases) | Link a purchaser's purchase to a goods receipt; cancel a submitted purchase with a reason | `purchaser.purchase.view_all`, `receipt.view` | Owner, Manager |

Also: `EDITABLE_ROLES` and `ROLES` gain `PURCHASER`; `PURCHASER_STARTING_CODES`; `defaultRolePermissions('PURCHASER')`; the permission service's role map; `docs/reference/PERMISSIONS.md` regenerated. Seeing purchaser entries **at receipt** (8.13) needs `receipt.create` (no new code: whoever may receive may see what he is receiving).

### 4.3 Who may do what (one table for QA)

| Action | Purchaser (own) | Store Keeper with `receipt.create` | Manager | Owner |
|---|---|---|---|---|
| See my assigned POs, lines, bought / received | yes | — | only POs assigned to him (none: only Purchasers can be assigned) | same as Manager |
| Stock / last prices on my order | yes (blockable per person) | — | — | — |
| Record, save draft, submit, cancel own (before receipt) | yes | — | — | — |
| Upload a photo; open own photos | yes | — | — | — |
| Assign / change / remove purchaser on a PO | — | — | yes | yes |
| See submitted entries of a PO in the receive dialog and link them | — | yes | yes | yes |
| Purchaser purchases list, detail, photos, "No bill" filter, PO Purchases tab | — | — | yes | yes |
| Link a purchase to a receipt; cancel anyone's submitted purchase | — | — | yes | yes |

---

## 5. Module contracts

The Purchaser module (`backend/src/purchaser/`, frontend `src/features/purchaser/`) never writes an Inventory table and reads Inventory only through functions exported by **`backend/src/inventory/contracts/purchaser-reads.ts`** (Inventory-owned SQL; Purchaser code imports nothing else from `inventory/`). Every function takes the caller's `client` (so it runs in the caller's transaction or snapshot), the branch, and returns plain rows with display names.

### 5.1 Read contracts offered by Inventory

| # | Function | Returns | Used by |
|---|---|---|---|
| 1 | `assignedOpenOrders(client, branchId, userId)` | Open POs (`ISSUED`, `PARTIALLY_RECEIVED`) whose `assigned_purchaser_id = userId`: id, number, supplier name, order date, status, assigned at, live_version, line count, open line count (ordered > received). ≤ 100, oldest order date first | 8.3 |
| 1b | `assignedOrderDetail(client, branchId, userId, poId)` | The same PO (null when not assigned to him or not open → 404) with current-revision lines: line id, line no, item id / code / name, base unit, brand, pack variant id, pack unit name, conversion factor, ordered, received (sum of receipt lines, packs), PO rate | 8.4 |
| 1c | `orderLinesForReview(client, branchId, poId)` | Any PO of the branch (no assignee filter) with header (number, status, supplier, assignee name) and current lines as in 1b; for `view_all` and `receipt.create` holders only (the Purchaser service checks the code first) | 8.12, 8.13 |
| 2 | `lastReceiptRates(client, packVariantIds)` | Per pack variant, the last two `purchase_record` rows (rate, date, supplier name), newest first (index `purchase_record_rate_lookup_idx`). Called only when the caller holds `purchaser.price.view` | 8.4 |
| 3 | `activeSupplierNames(client, search, limit)` | Active suppliers: id, name; case-insensitive substring; name order; ≤ 50 | 8.5; shop check at save |
| 4 | `storeStockOfAssignedItems(client, branchId, userId, poId)` | Per item of **that PO's current lines**, only when the PO is open and assigned to `userId` (the item set is derived inside the SQL; the caller cannot pass items): per active STORE location (its own balance plus the balances of FREEZERs under it) `{store_id, store_name, quantity}` and the total, base unit. No kitchen, department or freezer-of-kitchen balance; no movements; no values. Called only when the caller holds `purchaser.stock.view` | 8.4 |
| 5 **[BOUNDARY]** | `receiptForLink(client, branchId, receiptId)` | A goods receipt of the branch: id, PO id or null, receipt date, supplier, location, lines (pack variant, PO line id, pack quantity, rate) | 8.11; matching 6.6 |

Reference SQL (run on the fixtures, 2.6; the build may reshape it but not widen what it returns):

```sql
-- 1: my open assigned POs
SELECT po.id AS purchase_order_id, po.po_number, sm.name AS supplier_name, to_char(po.order_date, 'YYYY-MM-DD') AS order_date,
       po.status, po.assigned_at, po.live_version::text AS live_version, c.line_count, c.open_line_count
FROM purchase_order po
JOIN supplier_master sm ON sm.id = po.supplier_id
CROSS JOIN LATERAL (
  SELECT count(*)::int AS line_count,
         count(*) FILTER (WHERE l.ordered_quantity > COALESCE(r.received, 0))::int AS open_line_count
  FROM purchase_order_line l
  LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received FROM goods_receipt_line grl WHERE grl.purchase_order_line_id = l.id) r ON true
  WHERE l.purchase_order_id = po.id AND l.revision = po.revision) c
WHERE po.branch_id = $1 AND po.assigned_purchaser_id = $2 AND po.status IN ('ISSUED', 'PARTIALLY_RECEIVED')
ORDER BY po.order_date, po.created_at, po.id
LIMIT 100;

-- 2: last two receipt rates per pack
SELECT pv.id AS pack_variant_id, x.rate::text, to_char(x.purchase_date, 'YYYY-MM-DD') AS purchase_date, sm.name AS supplier_name
FROM pack_variant pv
CROSS JOIN LATERAL (SELECT pr.rate, pr.purchase_date, pr.supplier_id FROM purchase_record pr
                    WHERE pr.item_id = pv.item_id AND pr.brand_id = pv.brand_id AND pr.pack_variant_id = pv.id
                    ORDER BY pr.purchase_date DESC, pr.created_at DESC LIMIT 2) x
JOIN supplier_master sm ON sm.id = x.supplier_id
WHERE pv.id = ANY($1::uuid[])
ORDER BY pv.id, x.purchase_date DESC;

-- 4: store stock of the items on one of my open assigned POs (item set derived here, never from the caller)
WITH my_items AS (
  SELECT DISTINCT l.item_id FROM purchase_order po
  JOIN purchase_order_line l ON l.purchase_order_id = po.id AND l.revision = po.revision
  WHERE po.id = $3 AND po.branch_id = $1 AND po.assigned_purchaser_id = $2 AND po.status IN ('ISSUED', 'PARTIALLY_RECEIVED')
)
SELECT m.item_id, st.id AS store_id, st.name AS store_name, sum(m.quantity_delta)::text AS quantity
FROM my_items i
JOIN stock_movement m ON m.item_id = i.item_id
JOIN stock_location l ON l.id = m.location_id AND l.branch_id = $1
LEFT JOIN stock_location p ON p.id = l.parent_id
JOIN stock_location st ON st.id = CASE WHEN l.location_type = 'STORE' THEN l.id
                                       WHEN l.location_type = 'FREEZER' AND p.location_type = 'STORE' THEN p.id END
WHERE st.active
GROUP BY m.item_id, st.id, st.name
ORDER BY m.item_id, st.name;
```

Purchaser-owned "bought so far" (drafts and cancelled purchases never count):

```sql
SELECT l.pack_variant_id, sum(l.quantity)::text AS bought,
       COALESCE(sum(l.quantity) FILTER (WHERE p.status = 'RECEIVED'), 0)::text AS bought_received
FROM purchaser_purchase p
JOIN purchaser_purchase_line l ON l.purchase_id = p.id AND l.revision = p.revision
WHERE p.purchase_order_id = $1 AND p.status IN ('SUBMITTED', 'RECEIVED')
GROUP BY l.pack_variant_id;
```

### 5.2 The receipt link port **[BOUNDARY]** (Inventory defines, Purchaser implements)

```ts
// backend/src/inventory/application/po-receipt-link-port.ts (Inventory-owned interface; no Purchaser import)
export interface PoReceiptLinkPort {
  /**
   * Called inside the goods receipt transaction, after the receipt lines and
   * refreshPurchaseOrderAfterReceipt, before the receipt audit and the retry
   * mapping; the PO row is locked FOR UPDATE. Throws AppError to refuse: the
   * whole receipt rolls back.
   */
  linkPurchases(client: PoolClient, auth: AuthContext, input: {
    goodsReceiptId: string; purchaseOrderId: string; purchaseIds: readonly string[];
  }): Promise<void>;
}
```

- `PgGoodsReceiptRepository` gets the port as an optional constructor argument; `server.ts` (and the integration harness) passes the Purchaser implementation (`backend/src/purchaser/persistence/receipt-link.ts`). Inventory never imports Purchaser code.
- The receipt body's `purchaser_purchase_ids` (9.3) is passed through untouched. Non-empty with no port wired → `409 PURCHASER_LINK_UNAVAILABLE` (never in the real server).
- The implementation: `SELECT … FROM purchaser_purchase WHERE id = ANY($ids) ORDER BY id FOR UPDATE`; every id must exist in the branch, belong to this PO and be SUBMITTED, else `409 PURCHASE_NOT_RECEIVABLE` with `purchases: [{ id, purchase_number|null, status|null }]`; then `UPDATE … SET status='RECEIVED', received_goods_receipt_id, received_by = auth.userId, receive_source = 'RECEIPT'`; audit RECEIVE per purchase (with `goods_receipt_id`); live `PURCHASER_PURCHASE` rows (10). No notification (PUR-2 adds the difference notification).

### 5.3 Purchaser data used by Inventory **screens**

The Inventory **frontend** composes Purchaser API answers (receive dialog 8.13, PO Purchases tab 8.12, assign picker 8.14). No Inventory backend code reads `purchaser_*` tables.

### 5.4 Boundary changes for the Master to record in MODULE-BOUNDARIES.md (before merge)

1. Inventory read contract **5** (receipt for linking and matching) and contract **1c** (PO lines for review, no assignee filter, for `view_all` / `receipt.create` holders) — additions to the approved contracts 1 … 4.
2. The **receipt link port** (5.2): Inventory calls a Purchaser-implemented callback inside its receipt transaction. The direction is new (Inventory → Purchaser). It writes only Purchaser tables.
3. The `PURCHASER_PO` live row (a projection of PO data, no Purchaser data) is written by **Inventory's** PO transactions through a Platform writer; it is the live type the Purchaser screens consume.
4. Event `po.assigned` is an Inventory event (the plan named it `purchaser.po_assigned`).

If the Master does not accept 2: fallback — the receive dialog first saves the receipt, then calls `POST /api/purchaser/purchases/:id/link-receipt` for each ticked purchase with a new `receipt.create`-based rule; not atomic (a closed browser leaves the purchase SUBMITTED until a Manager links it, 6.5). The rest of the contract is unchanged.

---

## 6. Purchase lifecycle and matching

### 6.1 States

```
            save draft (revision+1)
              ┌──────┐
              ▼      │
 create ──► DRAFT ───┘──── submit ───► SUBMITTED ──── receipt links it (store) ───► RECEIVED
              │                           │       └── Manager links a receipt ───► RECEIVED
              │ discard (no reason)       │ cancel (reason; own, or Manager)
              ▼                           ▼
          CANCELLED                    CANCELLED
```

- **DRAFT**: visible only to him (and in his "My purchases" with a Draft chip); not counted in "bought"; never on live rows, never notified, not on the Manager's list. Shop, lines and photos may be incomplete. Every save inserts a complete new line and photo set with `revision + 1` and checks `revision` from the client (`409 PURCHASE_STALE` when another device saved first).
- **SUBMITTED**: counted in "bought"; shown to receivers and Managers; never edited. A mistake is corrected by cancel + record again.
- **RECEIVED**: complete (PKQ-01). Final.
- **CANCELLED**: final; kept for history. A submitted purchase needs a reason; a draft discard does not.
- "Record purchase" = `POST /purchases` with `submit: true`: one request, one transaction creates it as DRAFT, writes lines and photos, then submits (two audit rows CREATE, SUBMIT). "Save draft" = `submit: false`, later `PUT` and `POST …/submit`.

### 6.2 Submit (API checks in this order; the database repeats the essentials)

1. PO in the branch, assigned to the caller (else 404), open (else `409 PO_NOT_OPEN`); FOR SHARE.
2. Lines: 1 … 100, each `purchase_order_line_id` a **current** line of the PO (else, when it is a line of an older revision, `409 PO_CHANGED` with the current lines so the client re-maps by pack; otherwise `400 PO_LINE_NOT_ON_PO`), no PO line twice (`400 DUPLICATE_PO_LINE`), quantity > 0 (≤ 1 000 000, ≤ 6 decimals), rate > 0 (≤ 100 000 000, ≤ 2 decimals).
3. Amounts and total computed in PostgreSQL (`round(q::numeric * r::numeric, 2)`), each and the total < 1 000 000 000 000 (`400 AMOUNT_TOO_LARGE`).
4. Shop: exactly one of `{ supplier_id }` (an active supplier, contract 3; else `400 INVALID_SHOP`) or `{ name }` (2 … 100 characters, trimmed, no control characters); missing → `400 SHOP_REQUIRED`.
5. Date: `purchased_on` between the PO's order date and today in Asia/Karachi (`400 PURCHASE_DATE_INVALID`). The client defaults it to today.
6. Photos: 0 … 4 ids, each uploaded by the caller and not used by another purchase (`409 PHOTO_NOT_USABLE`), more than 4 → `400 TOO_MANY_PHOTOS`. No photo and `no_bill = false` → `409 PHOTO_REQUIRED`. `no_bill = true` needs `no_bill_reason` 3 … 300 characters (`400 NO_BILL_REASON_REQUIRED`); photos are still allowed with it (a photo of the goods or of a hand-written slip). **[DEFAULT]**
7. Over-buying is never refused: the answer marks `over_bought` per line (bought incl. this purchase > ordered). The client asks for a confirmation first (13.4).

### 6.3 Cancel

- His own purchase: DRAFT (no reason) or SUBMITTED (reason 3 … 300). RECEIVED → `409 PURCHASE_ALREADY_RECEIVED`; already cancelled → `409 PURCHASE_ALREADY_CANCELLED`.
- `purchaser.purchase.manage`: any SUBMITTED purchase of the branch, reason required. A Manager never discards someone's draft (404).
- A purchase can be cancelled even when its PO was later unassigned, closed or cancelled.

### 6.4 Store receipt (the purchase becomes complete)

1. The Store Keeper (or a Manager) opens Receive goods and picks the PO (existing dialog).
2. The dialog loads `GET /api/purchaser/purchase-orders/:poId/receivable` (8.13): the PO's SUBMITTED purchases with their lines. It shows a panel "Purchaser entries" with one row per purchase (number, purchaser, shop, date, "No bill" mark, photo count), **all ticked by default**, and beside each receipt line "Purchaser: 10 @ 450" (sum over the ticked purchases for that pack) and, as he types, the difference "−1".
3. He unticks a purchase whose goods have not arrived. Saving sends `purchaser_purchase_ids` = the ticked ids. The receipt, its stock movements and purchase records (unchanged S-05 / S-06 behaviour) and the RECEIVED status commit together (5.2).
4. The receipt quantities and rates are what he counted and typed; the purchaser's figures never write stock or rates (R-82). PUR-2 pre-fills them (R-106).

### 6.5 Manager link (when the store did not tick it, or the goods came another way)

`POST /api/purchaser/purchases/:id/link-receipt { goods_receipt_id }` (`purchaser.purchase.manage`): the purchase must be SUBMITTED; the receipt (contract 5) of the branch and either of the same PO or a **direct** receipt (no PO) — the R-99 case (another brand / pack received directly) and the cancelled-PO case. `receive_source = 'MANAGER_LINK'`, audit LINK. The Manager picks the receipt from the existing receipts list (`GET /api/inventory/receipts?purchase_order_id=…` or `origin=direct&date_from=…`; he holds `receipt.view`).

### 6.6 Matching shown (derived, never stored; PUR-2 builds the review on it)

Per current PO line (pack variant):

| Figure | Meaning |
|---|---|
| `ordered_quantity` | PO line, packs |
| `bought_quantity` | Sum of SUBMITTED + RECEIVED purchase lines on this PO for this pack |
| `received_quantity` | Sum of goods receipt lines on this PO line (store) |
| `to_buy_quantity` | `max(ordered − max(bought, received), 0)` — goods the store received without a purchaser entry also count as bought |
| `difference_quantity` (Manager view) | `received − bought_received`: what the store counted minus what the purchaser wrote **for the purchases already received**; ≠ 0 is shown in amber with both figures |
| `over_bought` | `bought > ordered` |

For a RECEIVED purchase the Manager detail shows its lines next to the linked receipt's lines of the same packs (quantity and rate, both sides). Purchase lines whose pack is no longer on the PO (the PO was edited after the purchase) are listed as "Not on the PO any more".

### 6.7 What PO changes do to purchases

| PO change | Effect |
|---|---|
| Edit (only while ISSUED, no receipt) | Drafts with old-revision lines get `409 PO_CHANGED` at save / submit (the client re-maps by pack). Submitted purchases keep their lines; matching goes by pack (6.6). The PO page warns "n purchaser entries exist" before an edit (frontend). |
| Unassign / reassign | The old purchaser's open list loses it at once (live). His SUBMITTED purchases stay valid and visible to him; his drafts can only be discarded. |
| Receipt | `received_quantity` and `to_buy_quantity` change; live row updated. |
| Cancel / close | Removed from his open list. SUBMITTED purchases stay SUBMITTED until a Manager links or cancels them (the Manager list's "To receive" count shows them). |

---

## 7. Bill photos

### 7.1 Transport: raw image body (no new dependency) [technical]

`backend/package.json` has only `fastify`, `pg`, `zod`, `dotenv` — no multipart plugin, and none may be added without the owner (D.2). Choice: **the image is the request body** (`Content-Type: image/jpeg | image/png | image/webp`), parsed as a Buffer by a content-type parser registered **only inside the photo route's plugin** (`parseAs: 'buffer'`, `bodyLimit` 5 MiB). Checked here with Fastify 5.12.5 (2.6 probe): a 5 MiB + 1 body → `FST_ERR_CTP_BODY_TOO_LARGE` (413); `image/gif` → `FST_ERR_CTP_INVALID_MEDIA_TYPE` (415); the permission check in `onRequest` answers 403 **before** the body is read; the parser does not exist outside the plugin. The plugin maps those two Fastify codes to `413 PHOTO_TOO_LARGE` and `415 PHOTO_TYPE_NOT_ALLOWED`.

Not chosen: base64 inside JSON (33 % larger, the whole string in memory twice, no gain); a multipart plugin (new dependency).

### 7.2 In the browser (before upload)

1. Two buttons: **Camera** (`<input type="file" accept="image/*" capture="environment">`) and **Gallery** (`accept="image/jpeg,image/png,image/webp,image/heic,image/heif"`, no `capture`) — he takes the photo in the bazaar with the phone camera and picks it on return (PKQ-12).
2. Decode with `createImageBitmap(file, { imageOrientation: 'from-image' })` (fallback: an `<img>` element), scale so the long side is ≤ 1 600 px, draw on a canvas, `toBlob('image/jpeg', 0.82)`; if the result is over 900 KB, again at 0.7. The canvas output is upright and has **no EXIF** (no GPS of the bazaar). iOS Safari decodes HEIC, so an iPhone photo becomes JPEG here.
3. If decoding fails: when the file itself is JPEG / PNG / WebP and ≤ 5 MiB it is uploaded as it is (old phones); otherwise the message "Ye photo nahi khul saki. Camera se dobara photo lein." (HEIC on Android Chrome).
4. Upload starts as soon as the photo is chosen (at most 2 at a time), each with its own `Idempotency-Key` kept with the photo slot, so Save itself is fast (ADR-0021: under 300 ms). A spinner per photo; a failed upload shows Retry; Submit waits until every chosen photo is uploaded.

### 7.3 On the server (order of checks)

1. `onRequest` (before the body is read): authenticated, `purchaser.purchase.record` (403); `Idempotency-Key` present and valid (`400 IDEMPOTENCY_KEY_REQUIRED` / `400 INVALID_IDEMPOTENCY_KEY`); rate limit 60 uploads per user per hour (in memory, like `session-rate-limit.ts`; `429 PHOTO_RATE_LIMITED`); storage configured (`503 PHOTO_STORAGE_UNAVAILABLE`).
2. Type **from the bytes**: JPEG `FF D8 FF`; PNG `89 50 4E 47 0D 0A 1A 0A`; WebP `RIFF····WEBP`. It must equal the `Content-Type` (else `415 PHOTO_TYPE_NOT_ALLOWED`).
3. **Parse and strip metadata** (pure TypeScript, `backend/src/purchaser/domain/image-meta.ts`, unit-tested with byte fixtures built in the tests; no decoder, no dependency):
   - JPEG: walk the segments from SOI; keep APP0 (JFIF), APP14 (Adobe), DQT, DHT, DRI, SOF0 … SOF15 (not C4 / C8 / CC), SOS and the entropy-coded data to EOI; **drop APP1 … APP13, APP15 and COM** (EXIF, GPS, XMP, IPTC, comments). Read the EXIF Orientation (tag 0x0112) before dropping; when it is 2 … 8, insert a minimal APP1 EXIF holding only that tag after APP0 (so a camera file uploaded unchanged still shows upright). Width / height from SOFn. Refused (`400 PHOTO_INVALID`): no SOF, no SOS, a segment running past the end, no EOI.
   - PNG: signature, then chunks with CRC checked (`zlib.crc32`); keep IHDR, PLTE, IDAT, IEND, tRNS, gAMA, cHRM, sRGB, iCCP, sBIT, pHYs; **drop tEXt, zTXt, iTXt, eXIf, tIME** and every other ancillary chunk; an unknown critical chunk or a bad CRC → `400 PHOTO_INVALID`. Size from IHDR.
   - WebP: RIFF size checked; chunks VP8, VP8L, VP8X, ALPH, ICCP kept; **EXIF and XMP dropped**, their VP8X flag bits cleared, RIFF size rewritten; animated (ANIM / ANMF) refused. Size from VP8X, VP8 or VP8L.
   - Width and height 1 … 12 000 each and ≤ 40 000 000 pixels (`400 PHOTO_INVALID`): the Manager's browser must be able to open it.
4. One transaction with `pg_advisory_xact_lock` on `['photo', branch, user, key]` (the receipt pattern): a photo row with the same (branch, uploader, key) → its `sha256` equals the SHA-256 of the stripped bytes → `200` with that photo, nothing written; different → `409 IDEMPOTENCY_CONFLICT`.
5. Caps (a replay never reaches them): more than 12 photos of this user uploaded in the last 24 hours and attached to no purchase → `409 TOO_MANY_UNUSED_PHOTOS` (stops a stolen login from filling the disk); free disk space below 1 GiB (`fs.statfs`) → `507 PHOTO_STORAGE_FULL`.
6. Write the file (7.4), then insert the `purchaser_photo` row (sizes before and after stripping, pixels, SHA-256 of the stored bytes, relative path), commit. Answer `201 { photo }`.

### 7.4 Storage

- Folder from **`PURCHASER_PHOTO_DIR`** (absolute path; `AppOptions.purchaser.photoDir`). At start the server checks: absolute, an existing directory, writable (`fs.access W_OK`), not a symbolic link, and **not inside** `FRONTEND_DIST` nor inside the project folder. If any check fails the API still starts (POS must not stop because of photos), the photo routes answer `503 PHOTO_STORAGE_UNAVAILABLE`, and `GET /api/health/details` (Owner) shows `photo_storage: "missing" | "not_writable" | "unsafe"` [DEFAULT].
- File path: `<dir>/<YYYY>/<MM>/<photo-uuid>.<jpg|png|webp>` (month of upload, Asia/Karachi); the database stores the relative part (CHECK: the file name is the row's id). Subfolders are created with `mkdir -p`.
- Written once: `open(path, 'wx', 0o640)` (exclusive create; the id is new, so it never exists), write, `fsync`, close; then the row is inserted. **No rename and no delete are needed**: a crash before the insert leaves an unreferenced file (logged, harmless). A failed insert tries `unlink` and logs if the account may not delete (7.7).
- Files are never changed or deleted by the application; rows are never deleted (triggers).

### 7.5 Serving `GET /api/purchaser/photos/:id`

- Allowed: the **uploader** (any state of his photo), or a holder of `purchaser.purchase.view_all` when the photo is attached to a **submitted** (submitted_at set) purchase of the branch. Everyone else: `404 PHOTO_NOT_FOUND` (no hint that it exists). [DEFAULT; the Store Keeper does not see photos: 16 O-1]
- Headers: `Content-Type` = the stored type; `Content-Length`; `X-Content-Type-Options: nosniff`; `Content-Disposition: inline; filename="<purchase_number or photo>-<position>.<ext>"`; `Cache-Control: private, max-age=86400, immutable`; `ETag: "<sha256>"` (304 on `If-None-Match`); `Content-Security-Policy: default-src 'none'; sandbox`; `Cross-Origin-Resource-Policy: same-origin`. Streamed from disk; never compressed by the gzip hook (images are excluded by type).
- A missing file on disk (restore without photos) → `410 PHOTO_FILE_MISSING` and a warning log with the id; the screens show "Photo missing on the server".
- The page shows a photo by fetching it with the session's bearer token and `URL.createObjectURL` (CSP already allows `img-src blob:`); an `<img src="/api/…">` cannot send the token.

### 7.6 Limits (all configurable by environment, defaults here) [technical]

`PURCHASER_PHOTO_MAX_BYTES` 5 242 880 (the database CHECK is the ceiling) · 4 per purchase (CHECK) · `PURCHASER_PHOTO_RATE_PER_HOUR` 60 · `PURCHASER_PHOTO_MAX_UNUSED` 12 per 24 h · `PURCHASER_PHOTO_MIN_FREE_BYTES` 1 073 741 824.

### 7.7 Local server, backup and restore (changes owned by the Backend agent in this slice)

1. `deploy/local-server/install.ps1`: creates `C:\ITP-ERP\data\purchaser-photos` (inside the locked-down install root; owner Administrators; SYSTEM and Administrators full; **LOCAL SERVICE `(OI)(CI)(R,W)`** — read and create / write, **no delete**: even a compromised API cannot remove bill photos); writes `PURCHASER_PHOTO_DIR=C:\ITP-ERP\data\purchaser-photos` into `erp.env` with `Set-EnvLine`. Re-running the installer keeps the folder and its files.
2. `deploy/local-server/backup-nightly.ps1`: after the database dump succeeded, copies new photos with `robocopy "<photo dir>" "<BackupFolder>\purchaser-photos" /E /XO /R:1 /W:1 /NP /NFL /NDL` (never `/MIR`, never deletes in the target), and the same into `<CopyFolder>\purchaser-photos` when a copy folder is set. Order matters: **dump first, then photos** — every photo a dump references was on disk before its row committed and photos are never deleted, so it is in the copy. `last-backup.json` gains `photos_ok`, `photos_copied`, `photos_message`; a photo copy failure gives exit code 2 (backup written, copy failed) and `status.ps1` shows **Photos WARN**. The photo mirror is never pruned by retention (dumps of the last 14 days reference photos of any age).
3. `deploy/local-server/restore-test.ps1`: after restoring the dump into the test database, reads `storage_path, size_bytes, sha256` of every `purchaser_photo` row from it and checks each file exists in `<BackupFolder>\purchaser-photos` with that size, and the SHA-256 of the photos of the last 7 days; prints `Photos: n checked, m missing` and fails the test when `m > 0`.
4. Full restore (LOCAL-SERVER.md section 10): before starting the ERP on the restored database, `robocopy "<BackupFolder>\purchaser-photos" "C:\ITP-ERP\data\purchaser-photos" /E /XO`.
5. Development (Docker) scripts `backend/scripts/backup/backup.ps1` / `backup.sh`: optional `-PhotoFolder` / `--photo-folder` mirrors photos next to the dumps the same way.
6. Docs: **BACKUP-RESTORE.md** (new section "Bill photos": where they are, that they are private like the dumps, the mirror, the weekly USB copy includes the `purchaser-photos` folder, restore copies it back) and **LOCAL-SERVER.md** (folder table row, `PURCHASER_PHOTO_DIR` in API settings, status line, restore step, disk space: about 10 GB a year).

---

## 8. API

### 8.1 Common rules

- JSON, decimal strings for quantities and money (never JSON numbers), ISO times, `YYYY-MM-DD` dates. Errors `{ error, message, …details }` (existing handler). Zod schemas strict (unknown keys → `400 VALIDATION_ERROR`).
- Every route resolves the caller (401 otherwise) and checks its permission (403 `FORBIDDEN`). A PO or purchase the caller may not see answers **404**.
- `Idempotency-Key` (1 … 128 of `[A-Za-z0-9_-]`) is **required** on `POST /api/purchaser/purchases` and `POST /api/purchaser/photos` (`400 IDEMPOTENCY_KEY_REQUIRED`); same key + same body → the first answer (`200` on replay); same key + different body → `409 IDEMPOTENCY_CONFLICT`. Save, submit, cancel and link are naturally idempotent through `revision` and status: submit of an already SUBMITTED purchase at the same revision answers `200` with it; link of a purchase already RECEIVED by the same receipt answers `200`.
- No polling: lists update through live data (10).
- Purchaser routes are on the normal JSON body limit; only the photo upload has 5 MiB.

### 8.2 Shapes (TypeScript = the contract; the frontend copies them into `src/features/purchaser/types.ts`)

```ts
type Uuid = string;
type Qty = string;     // "10" | "2.5" (≤ 6 decimals), packs unless named otherwise
type Money = string;   // "4600.00"
type IsoDate = string; // "2026-12-13"
type IsoTime = string;
type PurchaseStatus = 'DRAFT' | 'SUBMITTED' | 'RECEIVED' | 'CANCELLED';

export interface AssignedOrderRow {
  purchase_order_id: Uuid; po_number: string; supplier_name: string; order_date: IsoDate;
  status: 'ISSUED' | 'PARTIALLY_RECEIVED'; assigned_at: IsoTime;
  line_count: number; open_line_count: number; my_draft_count: number;
  live_version: string;
}

export interface LinePrices {            // only with purchaser.price.view
  po_rate: Money | null;
  last: { rate: Money; date: IsoDate; supplier_name: string }[]; // 0 … 2, newest first
}
export interface LineStock {             // only with purchaser.stock.view; base unit
  base_uom: string; total: Qty;
  stores: { location_id: Uuid; name: string; quantity: Qty }[];
}
export interface AssignedOrderLine {
  purchase_order_line_id: Uuid; line_no: number;
  item_id: Uuid; item_code: string; item_name: string; base_uom: string;
  brand_name: string; pack_variant_id: Uuid; pack_uom_name: string; conversion_factor: string;
  ordered_quantity: Qty; received_quantity: Qty; bought_quantity: Qty; to_buy_quantity: Qty; over_bought: boolean;
  prices?: LinePrices;                   // key ABSENT without the permission
  stock?: LineStock;                     // key ABSENT without the permission
}
export interface AssignedOrder {
  purchase_order_id: Uuid; po_number: string; supplier_id: Uuid; supplier_name: string;
  order_date: IsoDate; status: 'ISSUED' | 'PARTIALLY_RECEIVED'; assigned_at: IsoTime;
  revision: number; live_version: string; read_at: IsoTime;   // server time of this answer (stock "as of")
  lines: AssignedOrderLine[];
  my_purchases: PurchaseRow[];           // mine on this PO, newest first, drafts included, cancelled excluded
}

export interface PhotoRef { id: Uuid; media_type: 'image/jpeg' | 'image/png' | 'image/webp'; size_bytes: number; width: number; height: number; created_at: IsoTime }

export type ShopInput = { supplier_id: Uuid } | { name: string };
export interface PurchaseLineInput { purchase_order_line_id: Uuid; quantity: Qty; rate: Money }
export interface PurchaseCreateInput {
  purchase_order_id: Uuid;
  submit: boolean;
  shop: ShopInput | null;                // required when submit
  bill_no: string | null;                // 1 … 60
  purchased_on: IsoDate;
  payment: 'CASH' | 'CREDIT';
  no_bill: boolean;
  no_bill_reason: string | null;         // 3 … 300; only with no_bill
  note: string | null;                   // 1 … 500
  lines: PurchaseLineInput[];            // 0 … 100 (≥ 1 when submit)
  photo_ids: Uuid[];                     // 0 … 4, order = position
}
export type PurchaseSaveInput = Omit<PurchaseCreateInput, 'purchase_order_id' | 'submit'> & { revision: number };

export interface PurchaseRow {
  id: Uuid; purchase_number: string; purchase_order_id: Uuid; po_number: string;
  purchaser_id: Uuid; purchaser_name: string;
  shop_name: string | null; shop_typed: boolean;   // supplier name, or the typed name (shop_typed = true)
  purchased_on: IsoDate; status: PurchaseStatus; payment: 'CASH' | 'CREDIT'; no_bill: boolean;
  total: Money; line_count: number; photo_count: number;
  submitted_at: IsoTime | null; received_at: IsoTime | null; updated_at: IsoTime; live_version: string;
}
export interface PurchaseLine {
  id: Uuid; line_no: number; purchase_order_line_id: Uuid; pack_variant_id: Uuid;
  item_code: string; item_name: string; brand_name: string; pack_uom_name: string;
  quantity: Qty; rate: Money; amount: Money;
  on_current_po: boolean;                // false: the PO was edited and this pack is no longer on it
}
export interface Purchase extends PurchaseRow {
  revision: number; supplier_id: Uuid | null; bill_no: string | null;
  no_bill_reason: string | null; note: string | null;
  lines: PurchaseLine[]; photos: (PhotoRef & { position: 1 | 2 | 3 | 4 })[];
  received_goods_receipt_id: Uuid | null; received_by_name: string | null; receive_source: 'RECEIPT' | 'MANAGER_LINK' | null;
  cancelled_at: IsoTime | null; cancelled_by_name: string | null; cancel_reason: string | null;
  over_bought_line_ids: Uuid[];          // lines where bought (incl. this purchase) > ordered
  created_at: IsoTime;
}

export interface PoMatchingLine {
  purchase_order_line_id: Uuid; pack_variant_id: Uuid; item_name: string; brand_name: string; pack_uom_name: string;
  ordered_quantity: Qty; bought_quantity: Qty; bought_received_quantity: Qty; received_quantity: Qty;
  to_buy_quantity: Qty; difference_quantity: Qty; over_bought: boolean;
}
export interface PoPurchases {
  purchase_order_id: Uuid; po_number: string; po_status: string;
  assigned_purchaser_id: Uuid | null; assigned_purchaser_name: string | null;
  lines: PoMatchingLine[];
  purchases: Purchase[];                 // SUBMITTED, RECEIVED, CANCELLED-after-submit; no drafts
  not_on_po: PurchaseLine[];             // lines whose pack is no longer on the PO
}

export interface ReceivablePurchases {
  purchase_order_id: Uuid;
  purchases: {
    id: Uuid; purchase_number: string; purchaser_name: string; shop_name: string; shop_typed: boolean;
    purchased_on: IsoDate; no_bill: boolean; photo_count: number; submitted_at: IsoTime;
    lines: { purchase_order_line_id: Uuid; pack_variant_id: Uuid; quantity: Qty; rate: Money }[];
  }[];
}

export interface PurchaserOption { id: Uuid; display_name: string; open_po_count: number }
export interface ShopOption { id: Uuid; name: string }
export interface PurchaseListSummary { submitted: number; no_bill_30d: number; typed_shop_30d: number }
```

### 8.3 `GET /api/purchaser/orders` — My orders (`purchaser.po.view`)

→ `200 AssignedOrderRow[]` (≤ 100; contract 1 + his draft count). One request; under 200 ms (95 %).

### 8.4 `GET /api/purchaser/orders/:poId` — the order (`purchaser.po.view`)

→ `200 AssignedOrder`. One read-only REPEATABLE READ snapshot (like the PO detail today): contract 1b, "bought so far", his purchases on the PO, and — only when held — contract 2 for every line's pack (`prices`) and contract 4 (`stock`). Not assigned to him, not open, or another branch → `404 PURCHASE_ORDER_NOT_FOUND`.

### 8.5 `GET /api/purchaser/shops?search=&limit=` (`purchaser.purchase.record`)

→ `200 ShopOption[]` (contract 3; `search` 0 … 60 characters; `limit` 1 … 50, default 20). Names only.

### 8.6 `POST /api/purchaser/photos` — upload (`purchaser.purchase.record`, `Idempotency-Key`)

Body: the image bytes; `Content-Type: image/jpeg | image/png | image/webp`. → `201 { photo: PhotoRef }` (`200` on replay). Errors: 7.3.

### 8.7 `GET /api/purchaser/photos/:id`

Bytes (7.5). `404 PHOTO_NOT_FOUND`, `410 PHOTO_FILE_MISSING`, `503 PHOTO_STORAGE_UNAVAILABLE`.

### 8.8 `POST /api/purchaser/purchases` — record or start a draft (`purchaser.purchase.record`, `Idempotency-Key`)

Body `PurchaseCreateInput`. → `201 Purchase` (`200` on replay). With `submit: true` all of 6.2 applies; with `false` only: PO assigned and open, lines well-formed and on the PO (duplicates refused), photos usable, ≤ 4, field formats. Writes (one transaction): PO FOR SHARE → insert header (DRAFT) → lines → attach photos (FOR UPDATE, id order) and link rows → audit CREATE → when submitting: `UPDATE status='SUBMITTED'`, audit SUBMIT, outbox `purchaser.purchase_submitted`, live `PURCHASER_PURCHASE` → retry identity.

### 8.9 `PUT /api/purchaser/purchases/:id` — save a draft (own, `purchaser.purchase.record`)

Body `PurchaseSaveInput`. → `200 Purchase`. Not his / not found → 404; not DRAFT → `409 PURCHASE_NOT_DRAFT`; `revision` ≠ current → `409 PURCHASE_STALE` (with `current_revision`). Writes the header with `revision + 1` and a complete new line and photo set; audit SAVE. A photo removed from the draft stays attached to this purchase (it cannot be reused elsewhere) but is not in the new set.

### 8.10 `POST /api/purchaser/purchases/:id/submit` — `{ revision }` (own)

→ `200 Purchase`. All of 6.2 on the stored draft; then as in 8.8. Already SUBMITTED at the same revision → `200` (replay).

### 8.11 Cancel and link to a receipt

`POST /api/purchaser/purchases/:id/cancel` — `{ reason: string | null }`. Own (`purchaser.purchase.record`) or `purchaser.purchase.manage` (submitted purchases of the branch). → `200 Purchase`. Rules 6.3; audit CANCEL; live row when it was submitted.

`POST /api/purchaser/purchases/:id/link-receipt` — `{ goods_receipt_id }` (`purchaser.purchase.manage`). → `200 Purchase`. Rules 6.5; `404 RECEIPT_NOT_FOUND`, `409 RECEIPT_NOT_LINKABLE`, `409 PURCHASE_NOT_RECEIVABLE` (not SUBMITTED; same receipt already → 200).

### 8.12 Lists and detail

- `GET /api/purchaser/purchases` — query: `scope=mine|all` (default `mine`; `all` needs `view_all`), `status` (one or comma list), `purchase_order_id`, `purchaser_id` (all), `no_bill=true`, `typed_shop=true`, `date_from`, `date_to` (purchased_on), `search` (purchase number, PO number, shop; ≤ 60), `limit` 1 … 100 (default 50), `cursor`, `summary=true` (header `X-Purchaser-Purchase-Summary: PurchaseListSummary`, branch-wide, `all` only). Order: `scope=mine` by `created_at` desc (drafts included); `all` by `submitted_at` desc (no drafts). → `200 PurchaseRow[]` + `X-Next-Cursor`. `scope=mine` needs `purchaser.po.view`.
- `GET /api/purchaser/purchases/:id` → `200 Purchase`: own (any state) or `view_all` (submitted ones). Else 404.
- `GET /api/purchaser/purchase-orders/:poId` (`view_all`) → `200 PoPurchases` (contract 1c + purchases + matching 6.6). One request for the PO page tab.

### 8.13 `GET /api/purchaser/purchase-orders/:poId/receivable` (`receipt.create`)

→ `200 ReceivablePurchases`: the PO's SUBMITTED purchases (oldest first) with lines. PO not in the branch → 404; PO not open → `200` with an empty list. No photos, no reasons.

### 8.14 `GET /api/purchaser/purchasers` (`po.assign`)

→ `200 PurchaserOption[]`: active PURCHASER users of the branch, name order, with the count of their open assigned POs.

### 8.15 Errors (new codes; `docs/reference/ERROR-CODES.md` is regenerated)

| Status | Code | When |
|---|---|---|
| 400 | `IDEMPOTENCY_KEY_REQUIRED` / `INVALID_IDEMPOTENCY_KEY` | header missing / malformed |
| 409 | `IDEMPOTENCY_CONFLICT` | key reused with another body or photo |
| 404 | `PURCHASE_ORDER_NOT_FOUND` | not in branch, not assigned to the caller (purchaser routes), not open (8.4) |
| 409 | `PO_NOT_OPEN` | assign, create, save, submit on a final PO |
| 409 | `PO_CHANGED` | lines of an older PO revision; details `lines: AssignedOrderLine[]` (without prices / stock) |
| 400 | `PO_LINE_NOT_ON_PO`, `DUPLICATE_PO_LINE`, `AMOUNT_TOO_LARGE` | 6.2 |
| 400 | `SHOP_REQUIRED`, `INVALID_SHOP` | 6.2 |
| 400 | `PURCHASE_DATE_INVALID`, `NO_BILL_REASON_REQUIRED`, `TOO_MANY_PHOTOS`, `CANCEL_REASON_REQUIRED` | 6.2, 6.3 |
| 409 | `PHOTO_REQUIRED` | no photo and no "Bill nahi mila" |
| 409 | `PHOTO_NOT_USABLE` | photo not his, or used by another purchase; details `photo_ids` |
| 404 | `PURCHASE_NOT_FOUND` | not visible to the caller |
| 409 | `PURCHASE_NOT_DRAFT`, `PURCHASE_STALE` | 8.9, 8.10 |
| 409 | `PURCHASE_ALREADY_RECEIVED`, `PURCHASE_ALREADY_CANCELLED` | 6.3 |
| 409 | `PURCHASE_NOT_RECEIVABLE` | receipt link / manager link: not SUBMITTED, other PO or branch; details `purchases` |
| 409 | `PURCHASER_LINK_UNAVAILABLE` | receipt with ids but no port (never in the server) |
| 400 | `PURCHASER_LINK_NEEDS_PO` | `purchaser_purchase_ids` on a direct receipt |
| 404 / 409 | `RECEIPT_NOT_FOUND` / `RECEIPT_NOT_LINKABLE` | 6.5 |
| 409 | `PURCHASER_NOT_ASSIGNABLE` | not an active PURCHASER of the branch |
| 404 | `PHOTO_NOT_FOUND` | 7.5 |
| 410 | `PHOTO_FILE_MISSING` | row without file |
| 413 | `PHOTO_TOO_LARGE` | body > 5 MiB |
| 415 | `PHOTO_TYPE_NOT_ALLOWED` | header type not allowed or bytes differ |
| 400 | `PHOTO_INVALID` | broken file, animated WebP, too many pixels |
| 409 | `TOO_MANY_UNUSED_PHOTOS` | 7.3 |
| 429 | `PHOTO_RATE_LIMITED` | 7.3 |
| 503 | `PHOTO_STORAGE_UNAVAILABLE` | folder missing / unsafe |
| 507 | `PHOTO_STORAGE_FULL` | free space < 1 GiB |

---

## 9. Inventory changes

### 9.1 Assignment

- `POST /api/inventory/purchase-orders/:id/assign` — body `{ purchaser_id: Uuid | null }` (`po.assign`). → `200 PurchaseOrderView` (with the new fields). PO FOR UPDATE; final → `409 PO_NOT_OPEN`; user not an active PURCHASER of the branch → `409 PURCHASER_NOT_ASSIGNABLE`; the same assignee again → `200`, nothing written. Writes `assigned_purchaser_id`, `assigned_by = auth.userId` (null on removal; `assigned_at` is stamped), audit **ASSIGN** / **UNASSIGN** (before / after PO detail incl. the assignment), outbox `po.assigned` (new assignee only), live `PURCHASER_PO` rows for the new assignee (`assigned: true`) and the previous one (`assigned: false`, PO id only).
- `POST /api/inventory/purchase-orders` gains optional `assigned_purchaser_id` (needs `po.assign` in addition to `po.manage`; `403` otherwise) — same checks, audit CREATE carries it, notification and live row as above. PATCH does not take it.
- `PurchaseOrder` / `PurchaseOrderView` gain `assigned_purchaser_id`, `assigned_purchaser_name`, `assigned_at`; `PurchaseOrderSummary` gains `assigned_purchaser_id`, `assigned_purchaser_name`; the list query gains `purchaser_id` (uuid) and `assigned=yes|no`.

### 9.2 `PURCHASER_PO` publishing (Inventory transactions)

Create-with-assignee, assign / unassign, edit (PATCH), receipt (`refreshPurchaseOrderAfterReceipt`), cancel, close: when the PO has an assignee after the change (and for the previous assignee on a change), call `appendPurchaserChanges` (10.3) at the end of the transaction. The assignee's row: `{ purchase_order_id, po_number, supplier_name, order_date, status, assigned: true, line_count, open_line_count, assigned_at }`; a former assignee's row: `{ purchase_order_id, assigned: false }`.

### 9.3 Goods receipt

- `goodsReceiptInputSchema` gains `purchaser_purchase_ids: z.array(z.uuid()).max(20).optional()` — unique ids; only with `purchase_order_id` (`400 PURCHASER_LINK_NEEDS_PO`, in `superRefine`). The idempotency hash covers it (whole input).
- After `refreshPurchaseOrderAfterReceipt` and before `appendGoodsReceiptAudit`: when ids are present, `port.linkPurchases(client, auth, { goodsReceiptId, purchaseOrderId, purchaseIds })` (5.2).
- Nothing else in receiving changes: one stock movement and one purchase record per receipt line; S-05 / S-06 tests pass unchanged.

---

## 10. Live data

### 10.1 Types

| Type | Key / scope | Row (strict schema; ≤ 1 KB; no stock, price, amount or reason) | Who receives |
|---|---|---|---|
| `PURCHASER_PO` | `<po id>:<user id>`, `user_id` = that purchaser, `view_permission` `purchaser.po.view` | assignee: `purchase_order_id, po_number, supplier_name, order_date, status, assigned (true), line_count, open_line_count, assigned_at, live_version`; former assignee: `purchase_order_id, assigned (false), live_version` (database-enforced) | only `user_id`, holding `purchaser.po.view`, same branch |
| `PURCHASER_PURCHASE` | purchase id, `user_id` = its purchaser (taken in SQL from the row), `view_permission` `purchaser.purchase.view_all` | `id, purchase_number, purchase_order_id, po_number, purchaser_id, purchaser_name, shop_name (≤ 60), shop_typed, purchased_on, status, no_bill, line_count, photo_count, submitted_at, received_at, live_version` — only submitted purchases | `view_all` holders of the branch, and its own purchaser holding `purchaser.po.view` |

The purchaser's **stock figures do not update live** [DEFAULT]: the order page reads them on open, on pull-to-refresh, and when a `PURCHASER_PO` event for that PO arrives (a receipt changes it). Reason: he reads stock before he leaves; a separate stock type for him would add a second visibility rule for little use.

### 10.2 Visibility (`backend/src/platform/live/visibility.ts`)

- `LiveChange` gains `user_id: string | null` (`pg-live-source.ts` selects `user_id::text`).
- `canSeeChange`: STATION and KITCHEN never receive either type (fail closed, before anything else for these types); then `PURCHASER_PO` ⇔ same branch ∧ `change.user_id === context.userId` ∧ holds `purchaser.po.view`; `PURCHASER_PURCHASE` ⇔ same branch ∧ (holds `purchaser.purchase.view_all` ∨ (`change.user_id === context.userId` ∧ holds `purchaser.po.view`)). An Owner does not receive other users' `PURCHASER_PO` rows (he uses the PO list).
- `LIVE_TOPICS` gains both; `acceptedTopics`: `PURCHASER_PO` needs `purchaser.po.view`; `PURCHASER_PURCHASE` needs `purchaser.po.view` or `purchaser.purchase.view_all`. Frontend `lib/live.ts` gains both (not in `BASE_LIVE_TOPICS`; the purchaser shell and the Manager screens ask for them).

### 10.3 Writer (`backend/src/platform/outbox/data-change-writer.ts`)

`appendPurchaserChanges(client, branchId, { orders: { poId, userId, fields }[], purchases: { id, fields }[] })` — one named statement in the pattern of `appendPosChanges`: refuses records not marked locked (`PURCHASE_ORDER`, `PURCHASER_PURCHASE`), bumps `purchase_order.live_version` / `purchaser_purchase.live_version` with `FOR UPDATE NOWAIT`, takes each purchase's `user_id` from `purchaser_purchase.purchaser_id` in SQL (never from JS), draws the seqs, upserts (the upsert never sets `user_id` on conflict), `NOTIFY data_change`. The database guard (migration section 6) is the backstop. In an import (bulk mode) nothing here runs (imports do not touch these records).

---

## 11. Notifications (P1a rules)

| Event | Producer | Entity | Kind | Recipients | Title / body (no amounts, no reasons) | Link |
|---|---|---|---|---|---|---|
| `po.assigned` | Inventory (assign, create with assignee) | `PURCHASE_ORDER` | INFO | **the named assignee only** (`facts.assigned_user_id`), if active, of the branch and holding `purchaser.po.view` at processing time; never the actor | "New purchase order: PO-000045" / "Hafeez Traders · 6 items · from Ali" | `/buy/orders/<po id>` |
| `purchaser.purchase_submitted` | Purchaser (submit) | `PURCHASER_PURCHASE` | INFO | `receipt.create` holders (Store Keeper when granted, Manager, Owner) | "Purchase to receive: PUR-000123 (PO-000045)" / "Aslam · Chacha Kiryana · 3 items · No bill" | `/receiving?purchase_order_id=<po id>` |

- Facts (strict zod): `po.assigned` `{ purchase_order_id, po_number, supplier_name, line_count, assigned_user_id, assigned_by_name }`; `purchaser.purchase_submitted` `{ purchase_id, purchase_number, purchase_order_id, po_number, purchaser_name, shop_name (≤ 60), line_count, no_bill, purchased_on }`. Dedupe keys `po:<id>:assigned:<audit id>`, `pur:<id>:submitted`.
- New in the Notifications module: a definition may name `recipientFact: 'assigned_user_id'`; `NotificationWorker.recipients` then keeps only the holder whose id equals that fact (the push sender already checks the row's own recipient). Templates live in `templates.ts` like the others; the Notifications module never reads Purchaser or Inventory tables.
- `/receiving?purchase_order_id=` opens the Receive goods dialog with that PO chosen (frontend).

---

## 12. Audit (same transaction as the change)

| Change | Table, action | Snapshot |
|---|---|---|
| Assign / unassign / create with assignee | `purchase_order_audit` ASSIGN / UNASSIGN (CREATE for the create) | PO detail incl. `assigned_purchaser_id`, `assigned_at` |
| Create (draft) | `purchaser_purchase_audit` CREATE | purchase with current lines and photo ids |
| Draft save | SAVE | before / after |
| Submit | SUBMIT | before / after |
| Store receipt link | RECEIVE (`goods_receipt_id`) | before / after |
| Manager link | LINK (`goods_receipt_id`) | before / after |
| Cancel | CANCEL | before / after (reason in the row) |

Actor id, role and session id (`auth.sessionId`) on every row. Photo uploads are recorded by their own immutable row (who, when, sizes, checksum); photo views are not audited [DEFAULT].

---

## 13. Frontend

### 13.1 Shell and routes

- `lib/auth-types.ts`: role `PURCHASER`, label "Purchaser". `AuthGate`: a PURCHASER gets **`PurchaserShell`** (inside `SignedInApp`, so the notification bell and stream work): a top bar (title, bell, user menu with Logout) and a **bottom tab bar** "Orders" | "Purchases"; no sidebar. Phone-first (360 – 430 px wide), large touch targets (≥ 44 px), works on a desktop too. Owner / Manager keep the normal AppShell.
- Lazy chunk `purchaser` (`app/routes.ts`): `/buy` (My orders), `/buy/orders/:poId`, `/buy/orders/:poId/new`, `/buy/purchases`, `/buy/purchases/:id`, `/buy/purchases/:id/edit`. `HomeRedirect` sends a PURCHASER to `/buy`.
- ERP: `/purchaser-purchases` (nav "Purchaser purchases" under Purchasing, `purchaser.purchase.view_all`), PO detail tab "Purchases", the assign dialog, the receive-dialog panel.
- Texts: English labels, with Roman Urdu helper lines for the purchaser's key actions (`<span lang="ur-Latn">`, the POS pattern); "Bill nahi mila" exactly as the owner wrote it [DEFAULT, 16 O-2]. `src/features/purchaser/messages.ts` holds them.

### 13.2 My orders (`/buy`)

One request (8.3); live `PURCHASER_PO` (insert / update / remove when `assigned` is false or the status is final). Each card: PO number, supplier, order date, "4 of 6 lines to buy", a Draft badge when he has drafts. Empty: "No orders yet. Ask the Manager to send you a purchase order." Network failure: keep the last list, banner "Server se rabta nahi — WiFi par aa kar dobara kholein. List <time> ki hai."

### 13.3 The order (`/buy/orders/:poId`)

One request (8.4). Per line: item name (and code), brand, pack ("Bag × 20 kg"), **to buy** large, then ordered / bought / received small; "More than ordered" chip when `over_bought`. With `prices`: "PO rate 4 500 · last 4 600 (12 Dec, Hafeez), 4 450 (2 Dec, Bazaar)". With `stock`: "Store: 80 kg" (and per store when more than one), "as of <read_at time>". Without the permission the area is simply absent (no "hidden" text). His purchases on this PO below (status chips). Buttons: **Record purchase** (sticky bottom), Pull to refresh. Live: a `PURCHASER_PO` event for this PO re-reads the order. When the server cannot be reached, the page keeps what it showed, with the banner of 13.2 — so a list opened before leaving stays readable in the bazaar as long as the tab is not reloaded (PKQ-12; no offline storage on plain HTTP).

### 13.4 Record purchase (`/buy/orders/:poId/new`, `/buy/purchases/:id/edit`)

- Fields top to bottom: **Shop** (search box over 8.5 with results as you type, 250 ms debounce; "Not in the list? Type the name" switches to a text field, kept as typed), **Date** (today), **Bill no.** (optional), **Cash / Credit** (segmented, Cash default), **Lines**: every PO line with quantity and rate inputs (numeric keypad, `inputmode="decimal"`); a line with an empty quantity is not sent; amount and total update locally; the PO rate or last price (when allowed) shows as a hint under the rate field, never pre-filled [DEFAULT]. **Photos**: Camera and Gallery buttons, up to 4 thumbnails with spinner / Retry / remove (7.2). **"Bill nahi mila"** checkbox; when ticked a required reason field ("Wajah likhein"). **Note** (optional; "Doosra brand / pack ho to yahan likhein").
- Buttons: **Save purchase** (primary; `submit: true`) and **Save draft**. Disabled while photos upload; client-side checks mirror 6.2 (shop, ≥ 1 line, photo or reason) with inline messages; server errors mapped by code (`PO_CHANGED` → reload the order, keep entered quantities by pack, show "Order badal gaya — dobara dekh lein").
- Over-buy: before saving, when any line would make bought > ordered: confirm "More than ordered: <item> 12 of 10. Save anyway?".
- Retry safety: one `Idempotency-Key` per form (and per photo), created when the form opens, kept until success (`newIdempotencyKey()` from `stock/receiving/idempotency.ts`, moved to `lib/` for both).
- **Survives the idle logout**: the form (fields, line inputs, photo ids, keys) is kept in `sessionStorage` (`lib/safe-storage.ts`) under `itp.pur1.form.<poId|purchaseId>` on every change and restored after he logs in again; cleared on success. Uploaded photos are re-shown from the server (he may open his own).
- After success: toast "Saved: PUR-000123", back to the order.

### 13.5 My purchases (`/buy/purchases`, `/buy/purchases/:id`)

List (8.12 `scope=mine`, paged 50) with status chips: Draft (grey), Submitted "Waiting for store" (amber), Received (green), Cancelled (struck). Live `PURCHASER_PURCHASE` (own rows) turns Submitted into Received while he watches. Detail: lines, photos (tap to enlarge), shop, bill no., "Bill nahi mila" reason, receipt info when received. Actions: Edit / Discard (draft), Cancel with reason (submitted).

### 13.6 Manager: Purchaser purchases (`/purchaser-purchases`)

Tiles from `summary=true`: **To receive** (submitted), **No bill (30 days)**, **Typed shop (30 days)** — each tile sets its filter. Filters: status, purchaser, PO, date range, "No bill" only, "Typed shop" only, search. Rows: number, date, purchaser, shop (typed shown in italics with "not in list"), PO, total, status, a red **No bill** badge. Detail drawer: lines with matching, photos (lazy, blob URLs, tap to zoom), "Bill nahi mila" reason (highlighted), note, receipt link. Actions (`manage`): **Link to receipt** (picker over the PO's receipts and recent direct receipts), **Cancel** (reason). Live `PURCHASER_PURCHASE`.

### 13.7 PO screens and receiving (Inventory frontend)

- PO list: column "Purchaser", filter "Assigned to" (anyone / nobody / a name).
- PO detail: "Purchaser: Aslam (since 13 Dec 10:20)" with **Assign / Change / Remove** (`po.assign`; picker from 8.14; Remove asks for confirmation). Tab **Purchases** (`view_all`): matching table (6.6) and purchase cards with photos (8.12 `purchase-orders/:poId`). Edit warns when purchaser entries exist.
- PO create form: optional "Purchaser" picker (only with `po.assign`).
- Receive goods dialog (`features/stock/receiving/ReceiveGoodsDialog.tsx`): with a PO chosen and `receipt.create`, the "Purchaser entries" panel and the per-line "Purchaser: qty @ rate · difference" hints of 6.4; sends `purchaser_purchase_ids`. `?purchase_order_id=` on `/receiving` opens it with that PO.
- Users: role "Purchaser". Roles & permissions: PURCHASER column, the new group "Purchaser" and "Purchaser purchases".

### 13.8 Photos in the browser

`src/features/purchaser/photo-pipeline.ts` (7.2), `photo-url.ts` (authenticated fetch → object URL, an in-memory cache of at most 30, revoked on unmount / logout). Thumbnails are the same image scaled by CSS (no server thumbnails).

---

## 14. Acceptance tests and speed

### 14.1 Database (done here, 2.6; to become `purchaser-pur1-db-postgres.test.ts`)

The 55 refusals and positive paths of 2.6 point 3, the Down refusal and exact restore, the runtime-role flow, schema isolation.

### 14.2 Backend (vitest; integration against `TEST_DATABASE_URL` in a per-run schema)

1. Two purchasers: each `GET /orders` lists only his POs; the other's PO id answers 404 on every purchaser route; an unassigned PO leaves the list (live event with `assigned: false` and only the PO id, received within 1 second).
2. **Contract test over every purchaser route and live type** (MODULE-BOUNDARIES): with and without `purchaser.stock.view` / `purchaser.price.view` (role default, and Owner DENY override taking effect on the next request): without the code the `stock` / `prices` keys are absent everywhere and no answer or event contains a balance or a system price; with it, exactly the store balances (STORE + its freezers; a KITCHEN balance never appears) and their total, and the last two receipt rates with dates plus the PO rate. His own entered rates appear in his purchases either way.
3. Record with shop from list + 2 lines + photo → `201`, number, SUBMITTED, total = sum; PO page (`view_all`) shows it with the photo; **stock movements and purchase records unchanged** (counted before / after).
4. Refusals: no photo and no tick → `409 PHOTO_REQUIRED`; tick without reason → `400 NO_BILL_REASON_REQUIRED`; tick with reason and no photo → `201` and listed under `no_bill=true`; line of another PO → `400`; same PO line twice → `400`; future date → `400`; PO cancelled → `409 PO_NOT_OPEN`.
5. One PO line bought at two shops: "bought so far" is the sum; buying more than ordered is saved and `over_bought` is true.
6. Typed shop: stored as typed, no supplier row created, `typed_shop=true` filter finds it; a list shop other than the PO's supplier: saved; in both cases a receipt still requires the PO's supplier (existing rule).
7. Retry: same `Idempotency-Key` + same body → one purchase, `200` replay; different body → `409`. Photo upload replay → same id; different bytes → `409`.
8. Drafts: create draft without shop / photo; save with `revision` → `revision + 1`; stale revision → `409 PURCHASE_STALE`; submit → SUBMITTED; draft not visible to a Manager, not counted, no live row, no notification; PO edited after the draft → `409 PO_CHANGED` with current lines.
9. Cancel: own submitted with reason → CANCELLED, not counted; without reason → `400`; after RECEIVED → `409`; Manager cancels another's submitted purchase; a Manager cannot see a draft (404).
10. Receipt link: receive against the PO with `purchaser_purchase_ids` = [A] → A RECEIVED with the receipt id, B still SUBMITTED; the receipt's stock movement and purchase record exactly as before; ids of another PO / a draft / a cancelled one → `409 PURCHASE_NOT_RECEIVABLE` and **no receipt written**; ids on a direct receipt → `400 PURCHASER_LINK_NEEDS_PO`; receipt replay with the same key → same receipt, no double link.
11. Manager link: to a receipt of the same PO and to a direct receipt → RECEIVED (`MANAGER_LINK`); to a receipt of another PO → `409 RECEIPT_NOT_LINKABLE`.
12. Photos: a GIF, a text file named `.jpg`, a truncated JPEG, an animated WebP → refused with the right code; a 5 MiB + 1 body → `413` and the handler never ran; without `purchaser.purchase.record` → `403` before the body is read; JPEG with EXIF GPS + Orientation 6 → stored file has no GPS / XMP / comment, keeps Orientation 6, and `sha256` of the file on disk equals the row; PNG with tEXt / eXIf → removed, CRCs valid; only the uploader and `view_all` holders can open it (others and the Store Keeper: 404); response headers of 7.5; 13th unused photo in 24 h → `409`; storage folder missing → photo routes `503`, other routes fine.
13. Assignment: only Owner / Manager (`po.assign`); to a Store Keeper → `409 PURCHASER_NOT_ASSIGNABLE`; on a final PO → `409 PO_NOT_OPEN`; audit ASSIGN / UNASSIGN; `po.assigned` notification only to the assignee; create with `assigned_purchaser_id` without `po.assign` → `403`.
14. Notifications: `purchaser.purchase_submitted` reaches `receipt.create` holders (not the purchaser, not a Cashier), text has no amount or reason; "No bill" appears in the body.
15. Live: `PURCHASER_PURCHASE` reaches `view_all` holders and the own purchaser, not another purchaser, never a Kitchen or Station login; a `data_change` row for a former assignee holds only the PO id.
16. Role: a PURCHASER login gets a STANDARD session (30 min idle); Owner can block price / stock per person; the permission matrix lists PURCHASER.
17. Regression: the existing goods receipt, PO, permission, live data and notification suites pass unchanged (apart from additive fields).

### 14.3 Frontend (vitest + Testing Library, `fetch` stubbed)

PurchaserShell for role PURCHASER (bottom tabs, no sidebar); My orders renders and applies `PURCHASER_PO` events (remove on `assigned: false`); the order page shows stock / prices only when the answer has them and never shows a placeholder otherwise; the form blocks Save without photo or tick, requires the reason with the tick, confirms over-buy, sends one Idempotency-Key per form and keeps it on retry, restores from sessionStorage after a simulated re-login, maps `PO_CHANGED`; photo pipeline: re-encode path (canvas mocked), fallback upload of an allowed original, refusal message for an undecodable HEIC; Manager list filters and the "No bill" badge; receive dialog: entries ticked by default, unticking removes the id, difference hint; assign dialog.

### 14.4 Speed (ADR-0021 D-03; QA states the data volume)

| What | Target | Data volume to measure with (DEFAULT) |
|---|---|---|
| `GET /orders` | one request, < 200 ms (95 %) | 3 purchasers, 300 open POs (100 his), 30 lines each, 20 000 purchases |
| `GET /orders/:id` with stock and prices | one request, < 200 ms (95 %) | 30 lines, 200 000 purchase records, 300 000 stock movements |
| Save purchase (photos already uploaded) | < 300 ms after the tap | 4 lines, 2 photos |
| Photo upload, 600 KB on the restaurant WiFi | < 2 s (informative, not an ADR target) | — |
| Live update on an open screen | < 1 s | — |
| Manager list page (50) with summary | < 200 ms (95 %) | 20 000 purchases |
| Receipt with 5 linked purchases | ≤ 30 ms more than without | — |
| My orders on a mid-range phone, warm | < 2 s to first screen | — |

---

## 15. Parallel build split

| | Backend (`feat/pur-1-be`) | Frontend (`feat/pur-1-fe`) |
|---|---|---|
| Owns | `backend/migrations/202612160020_purchaser_pur1.sql` (copy 2.2 exactly), `scripts/runtime-grants.sql` (2.3); `src/purchaser/**` (api, application, domain incl. `image-meta.ts` and event schemas, persistence incl. `receipt-link.ts`, photo storage); `src/inventory/contracts/purchaser-reads.ts`, `src/inventory/application/po-receipt-link-port.ts`, PO domain / repository / service / routes (9.1, 9.2), goods receipt domain / repository (9.3), `domain/events.ts` (`po.assigned`); `src/platform/outbox/{data-change-writer,record-locks,outbox-writer}.ts`, `src/platform/live/{visibility,pg-live-source}.ts`, health details (photo storage); `src/notifications/domain/templates.ts`, worker `recipientFact`; `src/identity/domain/{permissions,user}.ts`, permission service; `app.ts` / `server.ts` wiring and `PURCHASER_PHOTO_*` config; tests 14.1, 14.2; `docs/reference/*` regenerated; deploy scripts and BACKUP-RESTORE.md / LOCAL-SERVER.md (7.7) | `src/features/purchaser/**` (types copied from 8.2, api, messages, photo pipeline, photo URL cache, form store, pages 13.2 – 13.6, `PurchaserShell`); `App.tsx`, `app/routes.ts`, `app/shell/{nav-items,HomeRedirect}.ts(x)`; `lib/{auth-types,live}.ts`, `lib/idempotency.ts` (moved); `features/purchasing/purchase-orders/*` (13.7); `features/stock/receiving/ReceiveGoodsDialog.tsx` (+ api); users and permissions screens (role); tests 14.3 |
| Must not touch | frontend | backend, migrations |
| Works against | the database and this contract | this contract with `fetch` stubs (8.2 types are the agreement) |

Order and checkpoints: (1) Backend lands the migration, grants, catalog and the read routes 8.3 – 8.5 first (the frontend can then run against a real server); (2) both agree the types file byte for byte with 8.2 (any change goes into this contract first); (3) integration on `feat/pur-1`: Master merges BE then FE; QA runs 14.2 – 14.4; Security reviews photo upload / serving, user-scoped live data, the named-recipient notification and the receipt port (16 M-6). **POS-5's migration must be on main before this one is applied anywhere persistent** (2.2).

---

## 16. Open points (each with the default used in this contract)

### 16.1 Owner (Roman Urdu question for the Master to ask; recommendation is not a rule)

| Id | Question | Recommended answer | Default used |
|---|---|---|---|
| O-1 | "Store Keeper jab maal receive kare to kya woh purchaser ke bill ki photo bhi dekh sake?" | **"Haan, sirf usi PO ki entries ki"** — option description: "Ginti aur rate bill se mila sake; doosri photos nahi." | **No** (plan PUR-1: photos only to the uploader and `view_all` holders); he sees the purchaser's quantities and rates. If the owner says yes: 7.5 adds "`receipt.create` holder, purchase SUBMITTED on an open PO" (one rule, one test) |
| O-2 | "Purchaser ki app ki zabaan kya ho?" | **"English, saath Roman Urdu madad (Recommended)"** — "Button English mein, zaroori jagah Roman Urdu line." Options: "Sirf Roman Urdu", "Urdu (اردو)" | English labels with Roman Urdu helper lines; "Bill nahi mila" as he wrote it |
| O-3 | "Kya purchaser pichhle din ki khareed bhi app mein likh sake (aaj se pehle ki tareekh)?" | **"Haan, PO ki tareekh se aaj tak (Recommended)"** — "Agle din WiFi par entry ho sake." | Any date from the PO date to today |

PKQ-15 and PKQ-16 stay open for PUR-2 (plan B.10).

### 16.2 Master / architecture

| Id | Point | Default / recommendation |
|---|---|---|
| M-1 **[BOUNDARY]** | Record in MODULE-BOUNDARIES.md: Inventory read contracts 1c and 5; the receipt link port (Inventory → Purchaser, in-transaction); Inventory writes the `PURCHASER_PO` live row; event `po.assigned` is Inventory's (5.4) | Accept. Fallback in 5.4 if the port is refused |
| M-2 | Statuses DRAFT / SUBMITTED / RECEIVED / CANCELLED instead of the plan's RECORDED / CANCELLED (1.3) | As here |
| M-3 | Notification kinds INFO (plan: ACTION) and the event name `po.assigned` | As here; ACTION can be added later with resolve events (PO final / unassigned; purchase received / cancelled) |
| M-4 | Photo limit 5 MiB and 4 per purchase (plan: 2 MB) | As here; the browser normally sends < 1 MB |
| M-5 | Photos never attached to a purchase are kept forever (never deleted) | Keep in PUR-1; a later "unused photos older than 30 days" clean-up needs the delete right the API account does not have (7.7) — an Owner-run script if ever needed |
| M-6 | Security design review before merge: raw-body upload, metadata stripping, serving headers, folder permissions (no delete for the API account), user-scoped live data, named-recipient notification, the receipt port | Required (C.0.4 pattern) |
| M-7 | Migration order with POS-5 (2.2) | POS-5 merged and applied first; otherwise renumber POS-5 after `202612160020` |
| M-8 | The purchaser's stock is not live (10.1) | As here |
| M-9 | Rate fields are not pre-filled from the PO or last price (13.4) | Hint only, so a typed rate is always his own |

---

## 17. What was verified here and what was not

Verified (2.6): the migration's SQL on PostgreSQL 16 (up, down, exact restore, refusals, runtime grants, schema isolation, coexistence with a stand-in POS-5, the merge-order refusal), the reference reads on fixtures, and Fastify 5.12.5's raw-body behaviour (size limit, media type, permission check before the body is read, parser scoped to the plugin).

Not verified: the speed targets (14.4) on a real data volume (no volume was loaded); the metadata stripper (specified, not written); camera / gallery / HEIC behaviour on real Android and iPhone browsers over plain HTTP; the PowerShell changes (7.7) on Windows (NTFS rights for LOCAL SERVICE without delete, robocopy flags) — the Backend agent runs `deploy/local-server/test/check-powershell.mjs` and the Master checks on the server PC; the notification worker's `recipientFact` change and the live writer statement (specified, not written).
