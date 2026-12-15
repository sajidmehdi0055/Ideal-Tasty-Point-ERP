# PUR-1 contract: Purchaser role, assigned purchase orders, record a purchase with the bill photo

> **Removed 2026-12-15 (owner, PKQ-86):** this slice was taken out of the software with its tables (migration 202612210010). History only. See ../decisions/2026-12-15-remove-purchaser-module.md.

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend). Nothing here is built yet.
Date: 2026-12-13. Author: Architect / DB agent for the Master. Branch `feat/pur-1` (from main ab573cf: Inventory modules, notifications, live data, POS-1 … POS-3).
Revision 2 (2026-12-13, same day): the owner's answers to O-1 … O-3 (question form of 2026-12-13, section 0) and every finding of the independent Security / Design review of 734701a (PASS WITH NOTES) applied with the Master's decisions (section 17). The migration is renumbered `202612170010` (2.2).
Revision 3 (2026-12-13): the notes of the independent re-check of 084c1bd (PASS WITH NOTES) applied with the Master's decisions X-1 and N-1 … N-8 (section 19); the owner answers O-1, O-2, O-3 are numbered **PKQ-77, PKQ-78, PKQ-79** ("PUR-1 O-1 … O-3" stays as their alias; this contract mostly writes O-1 … O-3).
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (A.8, B.8 R-82, **B.9 R-90 … R-106**, B.10 PKQ-12 … PKQ-16, C.0, the PUR-1 and PUR-2 sections, D.2, D.4, D.5; names and columns may change, rules may not); [ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md) D-05 and its **update 2026-12-10** (the purchaser sees stock and prices; the purchase is complete at the store receipt); [MODULE-BOUNDARIES.md](../architecture/MODULE-BOUNDARIES.md) (Purchaser module and the Inventory partial record, read contracts 1 … 4); ADR-0009 / ADR-0010 (goods receiving, purchase orders) and the code in `backend/src/inventory` (`pg-purchase-order-repository.ts`, `pg-goods-receipt-repository.ts`); ADR-0014 / ADR-0015 (sessions, permission matrix); ADR-0021 (speed); ADR-0022 (local server, plain HTTP on the LAN); [live-data-events-contract.md](live-data-events-contract.md); [notifications-p1a-contract.md](notifications-p1a-contract.md); [BACKUP-RESTORE.md](BACKUP-RESTORE.md) and [LOCAL-SERVER.md](LOCAL-SERVER.md); the structure and rigor of [pos-3-contract.md](pos-3-contract.md).

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 16. **[BOUNDARY]** (revision 1) = needed the Master's record in MODULE-BOUNDARIES.md before merge; all of them are accepted and recorded in revision 2 (section 5.4). Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 0 Owner answers · 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Role and permissions · 5 Module contracts · 6 Purchase lifecycle and matching · 7 Bill photos · 8 API · 9 Inventory changes · 10 Live data · 11 Notifications · 12 Audit · 13 Frontend · 14 Acceptance tests and speed · 15 Parallel build split · 16 Open points · 17 Security design review of 734701a — how each finding is applied · 18 What was verified here and what was not · 19 Re-check of 084c1bd — how each note is applied.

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

**Answered 2026-12-13** (question form; the open points O-1 … O-3 of revision 1, section 16.1; numbered PKQ-77, PKQ-78, PKQ-79 by the Master, alias "PUR-1 O-1 … O-3"). Exact words: the question, every option shown with its description, and the option he picked. Only these texts are CONFIRMED; every effect beyond them is DEFAULT (Master) or a Master decision, as marked:

| Point | Asked | Owner's answer | Effect here |
|---|---|---|---|
| **PKQ-77** (PUR-1 O-1) | "Store Keeper maal receive karte waqt purchaser ke bill ki photo dekh sake?" Options: "Haan, sirf us PO ki (Recommended)" — description: "Maal ginte waqt bill se milana aasaan."; "Nahi, sirf Manager/Owner" | "Haan, sirf us PO ki (Recommended)" — option description: "Maal ginte waqt bill se milana aasaan." | CONFIRMED: the Store Keeper sees the purchaser's bill photos of that PO while receiving. Master decision (exact rule, review MAJOR-5): a holder of `receipt.create` whose role is not KITCHEN or STATION sees a photo only when it is in the **current revision** of a **SUBMITTED** purchase of **his branch** whose PO is **ISSUED or PARTIALLY_RECEIVED**; after the purchase is RECEIVED or cancelled, or the PO is final, it answers 404 to him (7.5). The receive dialog shows the thumbnails (8.13, 13.7) |
| **PKQ-78** (PUR-1 O-2) | "Purchaser ki phone screens kis zabaan mein hon?" Options: "English, item ke Urdu naam ke saath (Recommended)" — description: "Poori Urdu screen naye design (UX-1) ke saath."; "Roman Urdu" — description: "Maslan 'Meri khareedari', 'Bill ki photo'." | "English, item ke Urdu naam ke saath (Recommended)" — option description: "Poori Urdu screen naye design (UX-1) ke saath." | CONFIRMED: the purchaser's screens are in English and show each item's Urdu name with it; a full Urdu screen comes with the new design (UX-1). Master decision: a new optional `item_master.name_ur` (trimmed, 1 … 120 characters, POS text rules), edited on the item screen, returned as `item_name_ur` by read contracts 1b and 1c, shown in `<bdi lang="ur" dir="rtl">`, never in an HTTP header (2.2 section 2b, 5.1, 9.4, 13.1). DEFAULT: an optional import column later; "Bill nahi mila" stays in the owner's words (PKQ-14) |
| **PKQ-79** (PUR-1 O-3) | "Purchaser pichle din ki khareedari aaj darj kar sake (agar kal entry bhool gaya)?" Options: "Haan, sirf 1-2 din purani (Recommended)" — description: "Asal date likhe; record mein dono dates."; "Nahi, sirf aaj ki" | "Haan, sirf 1-2 din purani (Recommended)" — option description: "Asal date likhe; record mein dono dates." | CONFIRMED: he may enter a purchase made 1 – 2 days earlier, writing the real date; the record keeps both dates. Master decisions: `purchased_on` from Asia/Karachi today − 2 to today, measured **at submit** (API `400 PURCHASE_DATE_INVALID`, submit trigger), and never before the PO's order date; both dates are `purchased_on` and `submitted_at`, shown with a **Back-dated** mark when they differ (8.2, 13.5, 13.6); a draft whose date has fallen out of the window is discarded and entered again (no Manager submit on his behalf) and the Manager sees the purchase with both dates (6.1) |

PKQ-15 (advance) and PKQ-16 (what a difference does) are **not** needed for PUR-1; they block PUR-2 only.

---

## 1. Scope

### 1.1 In scope

1. Role `PURCHASER` (own login, ADR-0014 standard session rules, phone-first screens) and seven permission codes (4.2).
2. Assigning a PO to one purchaser (Owner / Manager, `po.assign`), from the PO page and on the PO create form; changing or removing it while the PO is open; PO list column and filter (9).
3. Phone screens in English with each item's Urdu name (O-2): **My orders**, the **order** (lines, ordered / bought / received / still to buy, current store stock and the last two prices, each by permission), **Record purchase** (shop, date — today or up to 2 days back (O-3), bill number, cash / credit, quantity and rate per PO line, up to 4 bill photos from camera or gallery, "Bill nahi mila" with reason, note), drafts, **My purchases**, cancel own purchase before it is received (13.2 … 13.5).
4. Bill photos stored on the server disk under a configured folder, checked, metadata stripped, served only to authorised users (the uploader, Owner / Manager, and the Store Keeper while receiving that PO, O-1), backed up with the nightly backup (7).
5. Store receiving: the receive-goods dialog against a PO shows the purchaser's submitted entries with their bill photos; the Store Keeper ticks the ones whose goods arrived and they are linked to the receipt in the same transaction; those purchases become RECEIVED (6.4, 9.3).
6. Manager screens: **Purchaser purchases** list with "No bill" and "Typed shop" filters and the "Back-dated" mark, the purchase detail with photos, link to a receipt, cancel; the PO page **Purchases** tab with the per-line matching (13.6, 13.7).
7. Live updates (`PURCHASER_PO`, `PURCHASER_PURCHASE`), notifications (`po.assigned`, `purchaser.purchase_submitted`), audit, retry safety.
8. The item's Urdu name (`item_master.name_ur`, Inventory): an optional field on the item screen, shown to the purchaser (O-2; 9.4).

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
| Store receipt "links the purchaser entry" (shape open) | The receipt request carries `purchaser_purchase_ids`; Inventory calls a Purchaser-implemented port in its transaction | Atomic: the receipt and the RECEIVED status commit together. Accepted by the Master and recorded in MODULE-BOUNDARIES.md in this revision (5.4, M-1) |

---

## 2. Database

### 2.1 Tables (summary)

| Table | Owner | Kind | Purpose |
|---|---|---|---|
| `purchase_order` (+ `assigned_purchaser_id`, `assigned_at`, `assigned_by`, `live_version`) | Inventory | guarded (existing guard re-created with a bump-only first block) | One purchaser per PO; changeable only while open; `assigned_at` stamped by trigger |
| `item_master` (+ `name_ur`) | Inventory | existing guards | The item's optional Urdu name (O-2) |
| `purchaser_purchase` | Purchaser | guarded header | One shop bill. DRAFT → SUBMITTED → RECEIVED, or → CANCELLED. Number `PUR-000001` from a sequence (gaps possible: a refused insert uses a number) |
| `purchaser_purchase_line` | Purchaser | insert-only, by revision | Quantity (PO line's pack), rate (rupees per pack), amount = round(qty × rate, 2). Only lines of the purchase's PO |
| `purchaser_photo` | Purchaser | immutable record (`purchase_id` set once) | The record of one stored file: uploader, type, size before / after stripping, pixels, SHA-256 of the stored bytes, relative path (extension = type). Caps in the database: 150 MiB of originals per uploader in 24 hours; 8 photos attached to one purchase over all its revisions |
| `purchaser_purchase_photo` | Purchaser | insert-only, by revision | Which photos (positions 1 … 4) belong to each revision |
| `purchaser_purchase_request` | Purchaser | insert-only | `Idempotency-Key` of "record a purchase" |
| `purchaser_purchase_audit` | Purchaser | append-only | CREATE, SAVE, SUBMIT, RECEIVE, LINK, CANCEL with before / after |
| `data_change` (+ `user_id`) | Platform | existing | User-scoped live rows `PURCHASER_PO`, `PURCHASER_PURCHASE` |
| outbox / notification / action entity types | Platform | existing | `PURCHASE_ORDER`, `PURCHASER_PURCHASE` |

### 2.2 Migration `backend/migrations/202612170010_purchaser_pur1.sql` (copy exactly)

**Number and merge order (review MAJOR-4, Master decision).** POS-4 is `202612150010`, POS-5 is `202612160010`, RCP-1 is `202612160030`; this slice uses `202612170010`, after all three. Planned merge order: POS-4 → POS-5 → RCP-1 → PUR-1. node-pg-migrate refuses a not-yet-run migration that is older than one already run ("Not run migration … is preceding already run migration", checked in revision 1); `--check-order false` is **never** used. Rule: **whichever slice lands second renumbers its migration above main's highest at merge time** (and re-runs its migration tests). Section 1 widens the shared value lists **relative to their current definition** (it reads each list and appends its values; it never re-writes a list from a fixed text), so it keeps whatever POS-4, POS-5 or any earlier migration added, and its Down removes only its own values. POS-4's migration re-writes the same lists from fixed texts; that is safe only because it runs **before** this one — hence the database test of 14.1 item 2 ("every value the code uses exists after all migrations"), which fails if a later migration drops a PUR-1 value (or this one drops another slice's). Tested here on a database with POS-4's `202612150010` applied first; with POS-4 and RCP-1's `202612160030` applied first (RCP-1 at 7616c98, then its revision 2 at 3faa6fa); and with POS-4, POS-5's `202612160010` (its committed contract at 8ebc0a6) and RCP-1 3faa6fa applied first — the planned merge order (2.6). POS-5 also widens the shared lists relative to their current definition; no value of any earlier migration was lost on any set.

**Role lists (re-check X-1, Master decision).** Section 1 widens **every single-column CHECK on a column whose name ends in `_role`** that contains CASHIER — not only those named `*_actor_role_check` — selected by `JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]`, `cardinality(con.conkey) = 1 AND a.attname LIKE '%\_role'`; each must be a plain value list, else the migration refuses. Its Down narrows the same set (those containing PURCHASER), and its scan for rows written by a Purchaser reads **every column named `%_role`** of the schema (a superset: a role column without a CHECK, or with one another migration re-wrote, is covered too). With RCP-1 at 7616c98 this added `menu_recipe_version.proposed_role`, `menu_recipe_version.decided_role` and `production_batch.recorded_role` to the 24 audit lists (27 in all). RCP-1's revision 2 (3faa6fa) replaces those three non-audit CHECKs by `*_not_station` (`<> 'STATION'`, with the role stamped from `app_user`), which already accept PURCHASER and are not value lists, so section 1 leaves them alone and widens the 24 audit lists (RCP-1 builds its two from `app_user_role_check` at its run time, before PURCHASER exists); the Down scan still reads all 27 `%_role` columns. Both forms were tested (2.6).

```sql
-- Up Migration
-- PUR-1 (docs/engineering/pur-1-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- B.9 R-90 ... R-106, C.0, PUR-1, approved by the owner 2026-12-10; PKQ-12 ... PKQ-14
-- answered 2026-12-11; PKQ-77 ... PKQ-79 (PUR-1 O-1 ... O-3) answered 2026-12-13;
-- ADR-0020 D-05 and its update 2026-12-10; Security design review of 734701a
-- applied, contract 17; re-check of 084c1bd applied, contract 19):
-- role PURCHASER, the purchase order assignment (Inventory, additive), the
-- item's Urdu name (Inventory, additive, PKQ-78), purchaser purchases with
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
-- Order: numbered after POS-4 (202612150010), POS-5 (202612160010) and RCP-1
-- (202612160030).
-- node-pg-migrate refuses a not-yet-run migration older than one already run,
-- and --check-order false is never used, so whichever slice lands second
-- renumbers above main's highest migration at merge time (contract 2.2).
-- Free text (PKQ-78, review MINOR-10): every stored free-text column refuses the
-- control characters, the line / paragraph separators and the bidi controls
-- (U+061C, U+202A-202E, U+2066-2069) in a CHECK; the API applies the full POS
-- text rules first (contract 3).

-- 1. Value lists widened in place (role PURCHASER; PO audit actions ASSIGN /
-- UNASSIGN; the new live, outbox and notification entity types). Each list is
-- read from the constraint as it is now and the new values are appended, so a
-- migration that ran before this one and widened the same list (POS-4's
-- POS_RIDER and POS_RIDER_HANDOVER, POS-5's values) keeps its values; a list is
-- never re-written from a fixed text here. Only this schema (current_schema())
-- is touched.
-- A Purchaser may act wherever an Owner grants him a permission (ADR-0015), so
-- every role list that accepts a Cashier accepts him too: every single-column
-- CHECK on a column whose name ends in _role (actor_role, proposed_role,
-- decided_role, recorded_role ...) that contains CASHIER, whichever migration
-- created it (re-check X-1). Each must be a plain value list, else this refuses.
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
    SELECT con.oid, con.conrelid::regclass, con.conname, a.attname::text, ARRAY['PURCHASER'], false
    FROM pg_constraint con
    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
      AND cardinality(con.conkey) = 1 AND a.attname LIKE '%\_role'
      AND pg_get_constraintdef(con.oid) LIKE '%''CASHIER''%'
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
    RAISE EXCEPTION 'Expected at least 20 role lists with CASHIER, found %', audits;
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

-- 2b. The item's Urdu name (Inventory owns it; PKQ-78 / PUR-1 O-2, owner 2026-12-13:
-- "English, item ke Urdu naam ke saath"). Optional; trimmed, 1 ... 120
-- characters, no control or bidi control character (the API applies the POS
-- Urdu-name rules first). Edited on the item screen with item.create /
-- item.edit; shown to the purchaser through read contracts 1b and 1c.
ALTER TABLE item_master ADD COLUMN name_ur text;
ALTER TABLE item_master ADD CONSTRAINT item_master_name_ur_text CHECK (name_ur IS NULL OR (name_ur = btrim(name_ur)
  AND char_length(name_ur) BETWEEN 1 AND 120 AND name_ur !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'));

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
  -- Review MINOR-10: no control, separator or bidi control character in any free text.
  CONSTRAINT purchaser_purchase_plain_text CHECK (
    concat_ws(' ', shop_name, bill_no, no_bill_reason, note, cancel_reason) !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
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
-- of the same branch assigned to this purchaser. Every read of the PO in these
-- triggers takes FOR SHARE (review MINOR-4): an Inventory write that changes
-- the PO (FOR UPDATE: edit, assign, cancel, close, receipt) waits for this
-- transaction or this one waits for it, so the check holds at commit.
CREATE FUNCTION purchaser_check_purchase_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE po record; sequence_value text;
BEGIN
  IF NEW.purchase_number IS NOT NULL THEN
    RAISE EXCEPTION 'Purchase number must be system generated';
  END IF;
  IF NEW.status <> 'DRAFT' OR NEW.revision <> 1 OR NEW.live_version <> 0 OR NEW.submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'A new purchaser purchase starts as DRAFT, revision 1';
  END IF;
  SELECT branch_id, status, assigned_purchaser_id INTO po FROM purchase_order WHERE id = NEW.purchase_order_id FOR SHARE;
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
-- column grant). A draft save needs the PO open and still assigned to the
-- purchaser (review MINOR-5). Submit checks the whole purchase (R-103, R-98)
-- and the purchase date (PKQ-79 / PUR-1 O-3, owner 2026-12-13: "Haan, sirf 1-2 din
-- purani"): from Asia/Karachi today - 2 to today, measured at submit, and never
-- before the PO's order date.
CREATE FUNCTION purchaser_guard_purchase_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  po record; receipt record; line_count integer; line_total numeric; stale_lines integer; photo_count integer;
  karachi_today date := (now() AT TIME ZONE 'Asia/Karachi')::date;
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
    SELECT status, assigned_purchaser_id INTO po FROM purchase_order WHERE id = NEW.purchase_order_id FOR SHARE;
    IF po.status NOT IN ('ISSUED', 'PARTIALLY_RECEIVED') THEN
      RAISE EXCEPTION 'A draft is saved only against an open purchase order';
    END IF;
    IF po.assigned_purchaser_id IS DISTINCT FROM NEW.purchaser_id THEN
      RAISE EXCEPTION 'A draft is saved only against a purchase order assigned to the purchaser';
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
    SELECT status, assigned_purchaser_id, revision, order_date INTO po FROM purchase_order WHERE id = NEW.purchase_order_id FOR SHARE;
    IF po.status NOT IN ('ISSUED', 'PARTIALLY_RECEIVED') THEN
      RAISE EXCEPTION 'A purchase is submitted only against an open purchase order';
    END IF;
    IF po.assigned_purchaser_id IS DISTINCT FROM NEW.purchaser_id THEN
      RAISE EXCEPTION 'A purchase is submitted only against a purchase order assigned to the purchaser';
    END IF;
    IF NEW.purchased_on NOT BETWEEN karachi_today - 2 AND karachi_today THEN
      RAISE EXCEPTION 'The purchase date must be today or at most 2 days ago (Asia/Karachi)';
    END IF;
    IF NEW.purchased_on < po.order_date THEN
      RAISE EXCEPTION 'The purchase date cannot be before the purchase order date';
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

-- Re-check N-7 (Master decision): once a purchase against a PO is SUBMITTED
-- or RECEIVED, the PO's order date no longer changes, so a submitted purchase
-- is never dated before its PO (API: 409 PO_DATE_LOCKED first). A submit holds
-- the PO FOR SHARE and an Inventory edit FOR UPDATE, so the two never cross.
CREATE FUNCTION purchaser_lock_po_order_date() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.order_date IS DISTINCT FROM OLD.order_date
     AND EXISTS (SELECT 1 FROM purchaser_purchase p WHERE p.purchase_order_id = NEW.id AND p.status IN ('SUBMITTED', 'RECEIVED')) THEN
    RAISE EXCEPTION 'The order date of a purchase order with submitted purchaser purchases cannot change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_order_purchaser_date_lock BEFORE UPDATE OF order_date ON purchase_order
FOR EACH ROW EXECUTE FUNCTION purchaser_lock_po_order_date();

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
  -- Review MINOR-3: the file extension is the stored type.
  CONSTRAINT purchaser_photo_extension_is_type CHECK ((media_type, substring(storage_path FROM '\.([a-z]+)$'))
    IN (('image/jpeg', 'jpg'), ('image/png', 'png'), ('image/webp', 'webp'))),
  UNIQUE (branch_id, uploaded_by, request_key)
);
CREATE INDEX purchaser_photo_purchase_idx ON purchaser_photo (purchase_id) WHERE purchase_id IS NOT NULL;
CREATE INDEX purchaser_photo_uploader_idx ON purchaser_photo (uploaded_by, created_at);

-- Disk caps (review MAJOR-1). Upload: at most 150 MiB of original bytes per
-- uploader in any 24 hours (the API checks the same sum first: 409
-- PHOTO_DAILY_LIMIT); the per-uploader transaction lock makes the sum exact
-- under concurrent uploads (the API takes the same lock before its own caps).
-- Attach: at most 8 photos ever attached to one purchase, over all its
-- revisions (draft saves cannot pile up photos); the purchase row is locked
-- FOR UPDATE so two attaches cannot both pass the count.
CREATE FUNCTION purchaser_guard_photo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE header record; day_bytes bigint; attached integer;
BEGIN
  -- Re-check N-2: the sum and the count below must see what the transaction
  -- that held the lock before committed; under REPEATABLE READ or SERIALIZABLE
  -- they would read an older snapshot. Both branches.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Bill photos are uploaded and attached only in READ COMMITTED transactions (now %)', current_setting('transaction_isolation');
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.purchase_id IS NOT NULL THEN
      RAISE EXCEPTION 'A photo is uploaded first and attached to a purchase afterwards';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.uploaded_by AND u.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A photo belongs to the branch of its uploader';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('purchaser_photo_uploader:' || NEW.uploaded_by::text, 0));
    NEW.created_at := clock_timestamp();
    SELECT COALESCE(sum(original_size_bytes), 0) INTO day_bytes FROM purchaser_photo
     WHERE uploaded_by = NEW.uploaded_by AND created_at > NEW.created_at - interval '24 hours';
    IF day_bytes + NEW.original_size_bytes > 157286400 THEN
      RAISE EXCEPTION 'An uploader stores at most 150 MiB of photos in 24 hours';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'purchase_id') IS DISTINCT FROM (to_jsonb(OLD) - 'purchase_id') THEN
    RAISE EXCEPTION 'A photo record is immutable';
  END IF;
  IF OLD.purchase_id IS NOT NULL OR NEW.purchase_id IS NULL THEN
    RAISE EXCEPTION 'A photo is attached once and never moves to another purchase';
  END IF;
  SELECT status, purchaser_id, branch_id INTO header FROM purchaser_purchase WHERE id = NEW.purchase_id FOR UPDATE;
  IF header.status IS DISTINCT FROM 'DRAFT' OR header.purchaser_id IS DISTINCT FROM NEW.uploaded_by
     OR header.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A photo is attached only by its uploader to his own draft purchase';
  END IF;
  SELECT count(*) INTO attached FROM purchaser_photo WHERE purchase_id = NEW.purchase_id;
  IF attached >= 8 THEN
    RAISE EXCEPTION 'A purchase has at most 8 photos attached over all its drafts';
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
    -- Re-check N-6: each row carries exactly its field set (has every key, and nothing else).
    IF NOT (NEW.fields ->> 'assigned')::boolean
       AND (NOT NEW.fields ?& ARRAY['purchase_order_id', 'assigned', 'live_version']
            OR (NEW.fields - ARRAY['purchase_order_id', 'assigned', 'live_version']) <> '{}'::jsonb) THEN
      RAISE EXCEPTION 'A PURCHASER_PO data change for a user who is not the assignee carries only the purchase order id';
    END IF;
    IF (NEW.fields ->> 'assigned')::boolean
       AND (NOT NEW.fields ?& ARRAY['purchase_order_id', 'po_number', 'supplier_name', 'order_date', 'status', 'assigned',
                                    'line_count', 'open_line_count', 'assigned_at', 'live_version']
            OR (NEW.fields - ARRAY['purchase_order_id', 'po_number', 'supplier_name', 'order_date', 'status', 'assigned',
                                   'line_count', 'open_line_count', 'assigned_at', 'live_version']) <> '{}'::jsonb) THEN
      RAISE EXCEPTION 'A PURCHASER_PO data change for the assignee carries exactly the fields of contract 10.1';
    END IF;
  ELSIF NEW.entity_type = 'PURCHASER_PURCHASE' THEN
    IF NOT EXISTS (SELECT 1 FROM purchaser_purchase p WHERE p.id = NEW.entity_id AND p.id::text = NEW.entity_key
                   AND p.branch_id = NEW.branch_id AND p.purchaser_id = NEW.user_id AND p.submitted_at IS NOT NULL) THEN
      RAISE EXCEPTION 'A PURCHASER_PURCHASE data change is a submitted purchase of its user';
    END IF;
    -- Review MINOR-9, re-check N-6: exactly the fields of contract 10.1 (an
    -- allowlist), so no amount, rate or typed reason travels on the live stream.
    IF NOT NEW.fields ?& ARRAY['id', 'purchase_number', 'purchase_order_id', 'po_number', 'purchaser_id', 'purchaser_name',
                               'shop_name', 'shop_typed', 'purchased_on', 'back_dated', 'status', 'no_bill', 'line_count',
                               'photo_count', 'submitted_at', 'received_at', 'live_version']
       OR (NEW.fields - ARRAY['id', 'purchase_number', 'purchase_order_id', 'po_number', 'purchaser_id', 'purchaser_name',
                              'shop_name', 'shop_typed', 'purchased_on', 'back_dated', 'status', 'no_bill', 'line_count',
                              'photo_count', 'submitted_at', 'received_at', 'live_version']) <> '{}'::jsonb THEN
      RAISE EXCEPTION 'A PURCHASER_PURCHASE data change carries exactly the fields of contract 10.1 (no amount, rate or typed reason)';
    END IF;
  END IF;
  -- Re-check N-6: no nested object or array in either purchaser row.
  IF NEW.entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE')
     AND EXISTS (SELECT 1 FROM jsonb_each(NEW.fields) AS f WHERE jsonb_typeof(f.value) IN ('object', 'array')) THEN
    RAISE EXCEPTION 'A purchaser data change carries no nested object or array';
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
-- or action row of the new entity types; a per-user override of a PUR-1 code;
-- an item's Urdu name.
-- Otherwise it removes the PUR-1 objects and seeds and restores every previous
-- check and the previous purchase order guard exactly. The columns checked for
-- rows written by a Purchaser are read from the database: every column of this
-- schema whose name ends in _role (review MINOR-11, re-check X-1) -- a superset
-- of the role lists section 1 widened, so a role column another migration added
-- or left without a CHECK is covered too.
LOCK TABLE app_user, identity_audit, role_permission, user_permission_override, data_change, purchase_order, purchase_order_audit,
  outbox_event, notification, notification_action, purchaser_purchase, purchaser_photo, item_master IN SHARE MODE;
DO $$
DECLARE
  rc record;
  role_columns integer := 0;
  found boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM item_master WHERE name_ur IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of PUR-1 refused: items have Urdu names';
  END IF;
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
  FOR rc IN
    SELECT c.oid::regclass AS tbl, a.attname AS col FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind IN ('r', 'p')
       AND a.attname LIKE '%\_role' AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY c.relname, a.attname
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I::text = ''PURCHASER'')', rc.tbl, rc.col) INTO found;
    IF found THEN
      RAISE EXCEPTION 'Rollback of PUR-1 refused: %.% has rows written by a Purchaser', rc.tbl, rc.col;
    END IF;
    role_columns := role_columns + 1;
  END LOOP;
  IF role_columns < 20 THEN
    RAISE EXCEPTION 'Expected at least 20 columns named *_role, found %', role_columns;
  END IF;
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

DROP TRIGGER purchase_order_purchaser_date_lock ON purchase_order;
DROP FUNCTION purchaser_lock_po_order_date();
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
ALTER TABLE item_master DROP CONSTRAINT item_master_name_ur_text;
ALTER TABLE item_master DROP COLUMN name_ur;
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
    SELECT con.oid, con.conrelid::regclass, con.conname, a.attname::text, ARRAY['PURCHASER'], false
    FROM pg_constraint con
    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
      AND cardinality(con.conkey) = 1 AND a.attname LIKE '%\_role'
      AND pg_get_constraintdef(con.oid) LIKE '%''PURCHASER''%'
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
-- PUR-1 (migration 202612170010_purchaser_pur1, docs/engineering/pur-1-contract.md 2.3).
-- The item's Urdu name (PKQ-78 / PUR-1 O-2): set on create and edit like the item name.
GRANT INSERT (name_ur), UPDATE (name_ur) ON item_master TO :"runtime_role";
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

1. `purchase_order` row: **FOR UPDATE** in every Inventory write that changes the PO (edit, assign, cancel, close, receipt — existing `selectPurchaseOrderHeader(…, true)`); **FOR SHARE** in every Purchaser write that depends on the PO's state (create, save, submit, cancel, manager link). The purchaser triggers take the same FOR SHARE themselves (review MINOR-4), so the database check and the PO state agree at commit even if the service forgot it.
2. Stock pairs (receipt only; existing advisory locks).
3. `purchaser_purchase` rows, `FOR UPDATE`, in id order (the receipt hook locks all of its purchases in one `SELECT … ORDER BY id FOR UPDATE`). The photo attach trigger also locks its purchase `FOR UPDATE` (the 8-photo cap, MAJOR-1).
4. `purchaser_photo` rows being attached, `FOR UPDATE`, in id order.
5. Inserts of lines, photo links, request identity, audit.
6. Outbox (`appendOutboxEvent`) — any time after the record's own lock.
7. Live data rows are **queued** during the transaction (`queuePurchaserChange`, 10.3) and written by `flushPendingLiveChanges` right before COMMIT (review MINOR-6): the branch data seq is drawn last and held only to COMMIT, whichever module's transaction (a goods receipt included) queued them.

Photo upload (its own transaction, **READ COMMITTED** — the photo trigger refuses any other isolation, re-check N-2): `pg_advisory_xact_lock(hashtextextended('purchaser_photo_uploader:' || <user id>, 0))` first — the API's caps (7.3 step 5) and the insert trigger take the same per-uploader lock — then the retry-key lock of 7.3 step 4, then the insert. No other transaction takes either lock.

Every Purchaser repository marks what it locked or inserted with `markRecordLocked(client, 'PURCHASER_PURCHASE', id)`; Inventory marks `'PURCHASE_ORDER'` (two new `LockedRecordType` values).

### 2.5 Indexes and expected sizes

Expected at the restaurant (DEFAULT, for QA's data volume): 1 – 3 purchasers; 5 – 30 POs a day; about 10 000 purchases and 20 000 photos a year (≈ 10 GB of photos a year at 0.5 MB each). The partial indexes in the migration cover: my purchases (`purchaser_id, created_at`), purchases of a PO that count (`purchase_order_id` where SUBMITTED / RECEIVED), the Manager's list and its "No bill" filter (`branch_id, submitted_at` partial), the receipt link, photos per uploader by time (`uploaded_by, created_at`: the 24-hour caps, 7.3; plan checked: index range scan with `created_at > now() - interval '24 hours'`), the assigned open POs (`assigned_purchaser_id, status`). Last two rates use the existing `purchase_record_rate_lookup_idx`; store stock uses the existing movement indexes.

### 2.6 What was run on PostgreSQL

**Revision 3** (2026-12-13, PostgreSQL 16.15, Node 24, throwaway databases `pur1arch3_*` and role `pur1arch3_rt`, all dropped afterwards). The SQL of 2.2 and 2.3 as it stands (copied from the tested files and compared byte for byte) on three migration sets: **A** = the 30 repository migrations + this one; **B** = the 30 + POS-4 `202612150010` (feat/pos-4 at 06d4b50) + this one; **C** = the 30 + POS-4 + RCP-1 `202612160030` (the §2.2 of `rcp-1-prd-0-contract.md` at 7616c98; RCP-1's revision had not landed) + this one.

1. Up on A, B, C: OK. Section 1 widened 22 role lists on A and B and 27 on C (the 24 `actor_role` lists plus RCP-1's `proposed_role`, `decided_role`, `recorded_role`).
2. Down on the empty database, then `pg_dump --schema-only` compared with the same set without this migration: **identical** on A, B and C; seeds identical; Up again OK.
3. Functional script, 118 cases (the 96 of revision 2, with the live-row cases rewritten for the allowlists, plus 22 new), 118 / 118 on A, B and C. New: **N-6** — a `PURCHASER_PURCHASE` row with exactly the 10.1 fields allowed; with `total`, `no_bill_reason`, `rate`, `lines` or `note` added, with `back_dated` missing, with an object or an array as a value refused; a `PURCHASER_PO` assignee row with exactly its fields allowed, with an extra key, a missing key or a nested object refused; a former assignee's row with exactly `purchase_order_id, assigned, live_version` allowed, with `po_number` added or `live_version` missing refused. **N-2** — a photo upload under REPEATABLE READ and SERIALIZABLE refused, under READ COMMITTED allowed; an attach under REPEATABLE READ refused, under READ COMMITTED allowed. **N-7** — an order-date change of a PO with only a draft allowed; after a submit refused (later and earlier dates); after the submitted purchase was cancelled allowed; after a Manager link to a direct receipt (PO still ISSUED) refused; other PO edits and a PATCH that keeps the date allowed.
4. Locks, two sessions (8 / 8 on A, B and C): revision 2's six cases, and **N-7** both ways — an order-date edit waits for an open submit and is then refused; a submit waits for an order-date edit and then sees the new date ("cannot be before the purchase order date").
5. Down refusals, each on a fresh copy, nothing changed: an Urdu name (A); a Purchaser row in `uom_audit.actor_role` (B); a Purchaser row in RCP-1's non-audit `production_batch.recorded_role` (C, inserted with `session_replication_role = replica`); a Purchaser value in a role column **without any CHECK** (`uom_audit.approver_role`, added for the test on C) — the superset scan found it; a Purchaser user (A); data (A, C).
6. Values test of 14.1 item 2, per (table, column): A and B 22 of 22 role columns with CASHIER also allow PURCHASER, C 27 of 27; every PUR-1 value present (and POS-4's on B and C). Negative check on C: re-writing `production_batch.recorded_role` from RCP-1's fixed text makes it report `production_batch.recorded_role`.
7. Schema isolation on C: up and down inside `s_iso` of a database whose `public` already had PUR-1; `public` byte-identical.
8. Reference reads (contract 1b, 7.3, 7.5, 8.13) on C's fixtures: as in revision 2.
9. Fastify 5.12.5 probe of **N-1** (real HTTP, a 1 s deadline standing in for 60 s, limits 2 in all and 1 per user): with a stalled and a trickling (1 byte / 100 ms) upload holding both slots, a third user and the stalled user's own second upload get 429; at the deadline both sockets are destroyed, `onRequestAbort` frees both slots (0 in flight, per-user counts 0); then the third user and the first user get 200. The same probe with only `request.raw.setTimeout` (an idle timeout) shows why the contract asks for an absolute timer: the trickling upload still held its slot after 3 s.

**Revision 3, addendum** (same day, throwaway databases `pur1arch4_*` and role `pur1arch4_rt`, dropped afterwards). The same SQL (unchanged) on two more sets: **C′** = the 30 + POS-4 + RCP-1 **revision 2** (`rcp-1-prd-0-contract.md` §2.2 at **3faa6fa**) + this one; **D** = the 30 + POS-4 + **POS-5** (`pos-5-contract.md` §2.2 at its committed head **8ebc0a6**) + RCP-1 3faa6fa + this one — the planned merge order. On both: Up OK; Down with byte-identical schema and seeds, Up again OK; 118 / 118 functional cases; 8 / 8 lock cases; values test 24 of 24 role columns with CASHIER also allow PURCHASER, and a generic comparison of every CHECK value list before and after this migration found **no value lost** (88 added, all PUR-1's); RCP-1's three `*_not_station` role columns are left alone and accept PURCHASER (a row with `recorded_role = 'PURCHASER'` was stored); Down refused for a Purchaser row in `production_batch.recorded_role` (found by the `%_role` column scan, though no CHECK there names PURCHASER), in `uom_audit.actor_role`, for an Urdu name and for a Purchaser user; schema isolation on D (`public` byte-identical). Nothing needed a change.

**Revision 2** (2026-12-13, PostgreSQL 16.15, Node 24, throwaway databases `pur1arch2_*`, all dropped afterwards; role `pur1arch2_rt` dropped too). Every SQL block that changed was run as it stands in 2.2 and 2.3 (the text was copied from the tested file into this contract and compared byte for byte), on two migration sets: **A** = the 30 repository migrations + this one; **B** = the 30 + POS-4's `202612150010_pos_riders_delivery.sql` (from `feat/pos-4` at 06d4b50) + this one.

1. Up with the real CLI (`node-pg-migrate up -m … --no-single-transaction`) on A and on B: OK.
2. Down on the empty database, then `pg_dump --schema-only` compared with a database built without this migration (A: the 30; B: the 30 + POS-4): **identical** on both; role-permission seeds identical. Up again: OK on both. POS-4's `POS_RIDER` / `POS_RIDER_HANDOVER` values stayed in the widened lists.
3. Functional script, 96 cases, each in its own transaction, under the runtime role unless marked owner, on A and on B (96 / 96 each): the Urdu name (set, insert, RLM / ZWNJ inside allowed; leading space, empty, 121 characters, U+202E, U+2067, U+061C, newline, U+0085, U+2028 refused; 120 allowed); free text of a purchase (shop with U+202E, bill no. with U+2066, note with tab / newline, reason with U+061C / U+202C, cancel reason with a control character refused; Urdu note with RLM allowed); insert on a PO not assigned to him; **draft save** refused after the PO was reassigned, unassigned or cancelled (MINOR-5) and a discard still allowed on a cancelled PO; **submit dates** today, yesterday, 2 days ago allowed, 3 days ago and tomorrow refused, a date before the PO's order date refused, on it allowed, a 3-day-old date allowed in a draft; submit after reassignment, without photo and tick, without lines, wrong total refused; "Bill nahi mila" with reason and no photo allowed; **photo type = extension** (three mismatches refused); an original of 5 MiB + 1 byte refused; **150 MiB / 24 h**: 30 × 5 MiB accepted, one more byte refused, another uploader unaffected, photos aged past 24 hours (owner) no longer count, attached photos count; **8 attached per purchase**: 8 allowed, 9th refused, 4 + 4 over two revisions then the 9th refused, attach to another's draft refused; **live rows**: a `PURCHASER_PURCHASE` row with `total`, `no_bill_reason`, `rate` or `lines` refused (MINOR-9), for a draft refused, a clean one allowed; `PURCHASER_PO` assignee row allowed, former assignee with more than the PO id refused, "assigned" for a non-assignee refused; store receipt link to RECEIVED with the PO locked FOR UPDATE first (exactly one stock movement, from the receipt); regression of the unchanged branches of the changed functions (no save after submit, cancel reason, final states, status change with content, live bump alone / with a change, no way back to DRAFT, receipt of another PO, Manager link to a direct receipt, line on an old revision or of another PO, attach twice, photo immutable for owner and runtime role, assign to a Store Keeper / other branch / final PO, live bump on a final PO, delete refused); grants (no photo `created_at`, no DELETE, no `submitted_at`, no item code).
4. **Locks**, two sessions each (A and B, 6 / 6): a purchase insert waits while an Inventory PO change holds the row and passes after its rollback; after a committed cancel the waiting insert is refused ("only against an open purchase order"); a PO cancel waits for an open purchaser submit (FOR SHARE held); a concurrent 9th attach waits and is refused; a concurrent upload by the same uploader waits and is refused once the first commits 150 MiB; another uploader is not blocked.
5. Down refusals (each on a fresh copy, nothing changed): an item with an Urdu name ("items have Urdu names"); a row by a Purchaser in `uom_audit`, found through the list read from the database (A and B: "uom_audit has rows written by a Purchaser"; 22 tables with `actor_role` found on both); a Purchaser user; purchases / photos.
6. **Values test** (14.1 item 2) on A and B: every value the code uses is in its list (PUR-1's, and POS-4's on B); all 22 `*_actor_role_check` lists that allow CASHIER allow PURCHASER. Negative check: re-writing `outbox_event_entity_type_check` from POS-4's fixed text after this migration makes the test report both missing PUR-1 types.
7. Schema isolation: up and down inside schema `s_iso` of a database whose `public` already had PUR-1; `public` byte-identical before and after.
8. Reference reads (5.1 contract 1b with `item_name_ur`; 7.3 the 24-hour byte sum and the unused-photo count; 7.5 the photo access query; 8.13 the receivable photos) on fixtures: expected rows (the access rule gave 200 / 404 exactly as in 7.5 for the uploader, Manager, Store Keeper, another purchaser and a Kitchen login over a current, a removed, a draft and an unattached photo; unused = 3 of 4).
9. Fastify 5.12.5 probe (7.1, MINOR-2): inside the photo plugin after `removeAllContentTypeParsers()`, `application/json`, `text/plain` and no body answer 415 from the plugin's own error handler / the Buffer check; a JSON route outside still parses JSON; 5 MiB + 1 answers 413; three uploads at once with a limit of 2 → 200, 200, 429, and the slot count returns to 0.

**Revision 1** (734701a, databases `pur1arch_*`): the 55 refusals, Down / exact restore, runtime grants, schema isolation, a stand-in POS-5 coexistence test and the merge-order refusal of node-pg-migrate, as recorded there; its unchanged blocks are covered again by point 3's regression cases.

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
| Purchase date from today − 2 to today (Asia/Karachi), measured at submit, and not before the PO's order date | O-3 (CONFIRMED: 1 – 2 days back; window and floor: Master) | `400 PURCHASE_DATE_INVALID` (details `earliest`, `latest`; an empty window — PO dated in the future — has its own message, N-7) | submit trigger |
| A PO's order date does not change once a purchase against it is SUBMITTED or RECEIVED | re-check N-7 (Master decision) | `409 PO_DATE_LOCKED` (PO edit, through the port's `hasSubmittedPurchases`, 5.2) | `purchaser_lock_po_order_date` trigger on `purchase_order` |
| Created, saved and submitted only on an open PO still assigned to him; submitted with current PO lines | R-90, review MINOR-5 | `409 PO_NOT_OPEN`, `404 PURCHASE_ORDER_NOT_FOUND`, `409 PO_CHANGED` | insert, draft-save and submit triggers (PO read FOR SHARE) |
| Total = sum of line amounts; amounts in PostgreSQL numeric | technical | computed by the server; `400 AMOUNT_TOO_LARGE` | `…_line_amount`, submit trigger |
| A submitted purchase never changes; correction = cancel and record again | C.0.2 | `409 PURCHASE_NOT_DRAFT` | guard |
| Cancel own purchase while SUBMITTED, with a reason; never after RECEIVED | plan acc. 6 | `400 CANCEL_REASON_REQUIRED`, `409 PURCHASE_ALREADY_RECEIVED` | state CHECK, guard |
| RECEIVED only through a goods receipt of the same PO (store), or a receipt of the same PO / a direct receipt (Manager link) | PKQ-01, R-99 | `409 PURCHASE_NOT_RECEIVABLE`, `409 RECEIPT_NOT_LINKABLE` | guard |
| His entry never writes stock or a purchase record | R-82 | Purchaser code calls no Inventory write (only the read contracts of 5.1) | no purchaser trigger writes an Inventory table |
| Photos: JPEG / PNG / WebP by content, extension = type, ≤ 5 MiB, ≤ 4 per revision, ≤ 8 attached to one purchase over all revisions, ≤ 12 000 px a side, ≤ 40 MP; ≤ 150 MiB of originals per uploader in 24 h; ≤ 12 photos in 24 h not in the current revision of a submitted / received purchase; attached once to the uploader's own draft; never deleted | 7, review MAJOR-1, MINOR-3 | `415`, `413`, `400 TOO_MANY_PHOTOS`, `409 PHOTO_ATTACH_LIMIT`, `409 PHOTO_DAILY_LIMIT`, `409 TOO_MANY_UNUSED_PHOTOS`, `409 PHOTO_NOT_USABLE` | photo CHECKs and guard (type = extension, 150 MiB / 24 h, 8 attached, READ COMMITTED only); no DELETE grant; the API account has no delete right on the photo folder (7.7) |
| Uploads: at most 2 processed at once in the server and 1 per user; a body not received within 60 s is cut off | re-check N-1 | `429 PHOTO_RATE_LIMITED`; the socket is destroyed at the deadline | — (in memory, 7.3) |
| A served photo matches its checksum | re-check N-4 | `500 PHOTO_INTEGRITY`, error log, health flag | — (row SHA-256, 7.5) |
| Who sees a photo: the uploader (with `purchaser.po.view`); `view_all` holders (current revision of a submitted purchase); `receipt.create` holders other than KITCHEN / STATION (current revision of a SUBMITTED purchase of the branch on an ISSUED / PARTIALLY_RECEIVED PO); nobody else | O-1 (CONFIRMED; exact rule Master), review MAJOR-5, MINOR-12 | `404 PHOTO_NOT_FOUND` | — (read rule, 7.5) |
| Free text (shop name, bill no., reasons, note, Urdu item name, search) has no control, separator, bidi or other refused character | review MINOR-10 (POS text rules) | `400 VALIDATION_ERROR` naming the field | CHECKs refuse controls, U+2028 / 2029 and bidi controls |
| Live and notification payloads carry no stock, price, amount or typed reason | C.0.4, P1a 2.3, review MINOR-9, re-check N-6 | strict schemas | `data_change` guard: each purchaser row carries **exactly** its field set of 10.1 (an allowlist) and no nested object or array (re-check N-6); a former assignee's row only the PO id |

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

Also: `EDITABLE_ROLES` and `ROLES` gain `PURCHASER`; `PURCHASER_STARTING_CODES`; `defaultRolePermissions('PURCHASER')`; the permission service's role map; `docs/reference/PERMISSIONS.md` regenerated. Seeing purchaser entries **at receipt** (8.13), and their bill photos (O-1, owner 2026-12-13), needs `receipt.create` (no new code: whoever may receive may see what he is receiving); a KITCHEN or STATION login never sees a photo even if an Owner grants it `receipt.create` (7.5).

### 4.3 Who may do what (one table for QA)

| Action | Purchaser (own) | Store Keeper with `receipt.create` | Manager | Owner |
|---|---|---|---|---|
| See my assigned POs, lines, bought / received | yes | — | only POs assigned to him (none: only Purchasers can be assigned) | same as Manager |
| Stock / last prices on my order | yes (blockable per person) | — | — | — |
| Record, save draft, submit, cancel own (before receipt) | yes | — | — | — |
| Upload a photo; open own photos (needs `purchaser.po.view` too, MINOR-12) | yes | — | — | — |
| Assign / change / remove purchaser on a PO | — | — | yes | yes |
| See submitted entries of a PO in the receive dialog, with their bill photos (current revision, SUBMITTED, PO open; O-1), and link them | — | yes (not a KITCHEN / STATION login) | yes | yes |
| Purchaser purchases list, detail, photos (current revision), "No bill" filter, "Back-dated" mark, PO Purchases tab | — | — | yes | yes |
| Link a purchase to a receipt; cancel anyone's submitted purchase | — | — | yes | yes |

---

## 5. Module contracts

The Purchaser module (`backend/src/purchaser/`, frontend `src/features/purchaser/`) never writes an Inventory table and reads Inventory only through functions exported by **`backend/src/inventory/contracts/purchaser-reads.ts`** (Inventory-owned SQL). Besides those, Purchaser code imports from `inventory/` only the shared transaction helper `inventory/persistence/transaction.ts` (`withTransaction`, `readerFor`), exactly as the POS module does, so its transactions end with `flushPendingLiveChanges` (10.3). Every read function takes the caller's `client` (so it runs in the caller's transaction or snapshot), the branch, and returns plain rows with display names. The POS character rules (`REFUSED_CHARACTERS`, `noRefused`, `hasVisible`, `refusedMessage`, `stripVariationSelectors` and the `nameText` / `urduText` / `freeText` builders) move unchanged to `backend/src/platform/text/plain-text.ts`; `pos/domain/schemas.ts` and `order-schemas.ts` re-export them (no behaviour change; the POS tests stay as they are), and Purchaser and Inventory import them from Platform (review MINOR-10).

### 5.1 Read contracts offered by Inventory

| # | Function | Returns | Used by |
|---|---|---|---|
| 1 | `assignedOpenOrders(client, branchId, userId)` | Open POs (`ISSUED`, `PARTIALLY_RECEIVED`) whose `assigned_purchaser_id = userId`: id, number, supplier name, order date, status, assigned at, live_version, line count, open line count (ordered > received). ≤ 100, oldest order date first | 8.3 |
| 1b | `assignedOrderDetail(client, branchId, userId, poId)` | The same PO (null when not assigned to him or not open → 404) with current-revision lines: line id, line no, item id / code / name, **`item_name_ur`** (null when the item has none; O-2), base unit, brand, pack variant id, pack unit name, conversion factor, ordered, received (sum of receipt lines, packs), PO rate | 8.4 |
| 1c | `orderLinesForReview(client, branchId, poId)` | Any PO of the branch (no assignee filter) with header (number, status, supplier, assignee name) and current lines as in 1b, `item_name_ur` included; for `view_all` and `receipt.create` holders only (the Purchaser service checks the code first). Also the source of the PO status for the Store Keeper's photo rule (7.5) | 8.12, 8.13, 7.5 |
| 2 | `lastReceiptRates(client, packVariantIds)` | Per pack variant, the last two `purchase_record` rows (rate, date, supplier name), newest first (index `purchase_record_rate_lookup_idx`). Called only when the caller holds `purchaser.price.view` | 8.4 |
| 3 | `activeSupplierNames(client, search, limit)` | Active suppliers: id, name; case-insensitive substring; name order; ≤ 50 | 8.5; shop check at save |
| 4 | `storeStockOfAssignedItems(client, branchId, userId, poId)` | Per item of **that PO's current lines**, only when the PO is open and assigned to `userId` (the item set is derived inside the SQL; the caller cannot pass items): per active STORE location (its own balance plus the balances of FREEZERs under it) `{store_id, store_name, quantity}` and the total, base unit. No kitchen, department or freezer-of-kitchen balance; no movements; no values. Called only when the caller holds `purchaser.stock.view` | 8.4 |
| 5 (recorded, M-1) | `receiptForLink(client, branchId, receiptId)` | A goods receipt of the branch: id, PO id or null, receipt date, supplier, location, lines (pack variant, PO line id, pack quantity, rate) | 8.11; matching 6.6 |

Reference SQL (run on the fixtures, 2.6; the build may reshape it but not widen what it returns):

```sql
-- 1b: lines of one of my open assigned POs (1c: the same lines without the assignee condition)
SELECT l.id AS purchase_order_line_id, l.line_no, i.id AS item_id, i.item_code, i.item_name, i.name_ur AS item_name_ur,
       u.name AS base_uom, b.name AS brand_name, pv.id AS pack_variant_id, pu.name AS pack_uom_name, pv.conversion_factor::text AS conversion_factor,
       l.ordered_quantity::text AS ordered_quantity, COALESCE(r.received, 0)::text AS received_quantity, l.rate::text AS po_rate
FROM purchase_order po
JOIN purchase_order_line l ON l.purchase_order_id = po.id AND l.revision = po.revision
JOIN item_master i ON i.id = l.item_id
JOIN uom_master u ON u.id = i.base_uom_id
JOIN brand_master b ON b.id = l.brand_id
JOIN pack_variant pv ON pv.id = l.pack_variant_id
JOIN uom_master pu ON pu.id = pv.pack_uom_id
LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received FROM goods_receipt_line grl WHERE grl.purchase_order_line_id = l.id) r ON true
WHERE po.id = $3 AND po.branch_id = $1 AND po.assigned_purchaser_id = $2 AND po.status IN ('ISSUED', 'PARTIALLY_RECEIVED')
ORDER BY l.line_no;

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

### 5.2 The receipt link port (Inventory defines, Purchaser implements; accepted by the Master, recorded M-1)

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
  /**
   * Re-check N-7 (Master decision): true when the PO has a SUBMITTED or
   * RECEIVED purchaser purchase. Called by the PO edit (PATCH) inside its
   * transaction, after the PO row is locked FOR UPDATE, only when the order
   * date changes; true -> 409 PO_DATE_LOCKED. The purchaser trigger
   * purchaser_lock_po_order_date is the database backstop.
   */
  hasSubmittedPurchases(client: PoolClient, branchId: string, purchaseOrderId: string): Promise<boolean>;
}
```

- `PgGoodsReceiptRepository` and `PgPurchaseOrderRepository` get the port as an optional constructor argument; `server.ts` (and the integration harness) passes the Purchaser implementation (`backend/src/purchaser/persistence/receipt-link.ts`). Inventory never imports Purchaser code. Without a port the PO edit treats `hasSubmittedPurchases` as false and relies on the trigger (test harness only).
- The receipt body's `purchaser_purchase_ids` (9.3) is passed through untouched. `server.ts` always wires the port; non-empty ids with no port wired (only a test harness can build that) → `409 PURCHASER_LINK_UNAVAILABLE`, a programming-error guard, never a fallback. There is **no** non-atomic path (review MINOR-7: the fallback of revision 1 is dropped).
- The implementation: `SELECT … FROM purchaser_purchase WHERE id = ANY($ids) ORDER BY id FOR UPDATE`; every id must exist in the branch, belong to this PO and be SUBMITTED, else `409 PURCHASE_NOT_RECEIVABLE` with `purchases: [{ id, purchase_number|null, status|null }]`; then `UPDATE … SET status='RECEIVED', received_goods_receipt_id, received_by = auth.userId, receive_source = 'RECEIPT'`; audit RECEIVE per purchase (with `goods_receipt_id`); `PURCHASER_PURCHASE` live rows **queued** (`queuePurchaserChange`, 10.3) and written by the receipt transaction's `flushPendingLiveChanges` right before COMMIT, after every receipt write (review MINOR-6). No notification (PUR-2 adds the difference notification).
- Accepted as they are (re-check N-8, Master): `received_by` is written only by this port (the receipt's own actor, whose branch the receipt already checks) and by the Manager link (the Manager himself), so the database does not check its branch; and a Manager may link a purchase to an **older** receipt of the same PO, or to a direct receipt of any date (6.5) — the LINK audit row records which. Both writes are port- or route-only, never from a request field.

### 5.3 Purchaser data used by Inventory **screens**

The Inventory **frontend** composes Purchaser API answers (receive dialog 8.13, PO Purchases tab 8.12, assign picker 8.14). No Inventory backend code reads `purchaser_*` tables.

### 5.4 Boundary changes recorded in MODULE-BOUNDARIES.md (M-1; accepted by the Master 2026-12-13, recorded in this revision)

1. Inventory read contract **5** (receipt for linking and matching) and contract **1c** (PO lines for review, no assignee filter, for `view_all` / `receipt.create` holders) — additions to the approved contracts 1 … 4. Contracts 1b and 1c return the item's Urdu name (O-2).
2. The **receipt link port** (5.2): Inventory calls a Purchaser-implemented callback inside its receipt transaction (Inventory → Purchaser, in-transaction). It writes only Purchaser tables. The non-atomic fallback of revision 1 is dropped (review MINOR-7).
3. The `PURCHASER_PO` live row (a projection of PO data, no Purchaser data) is written by **Inventory's** PO transactions through the Platform writer (queued, written at commit, 10.3); it is the live type the Purchaser screens consume.
4. Event `po.assigned` is an Inventory event (the plan named it `purchaser.po_assigned`).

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

- **DRAFT**: visible only to him (and in his "My purchases" with a Draft chip); not counted in "bought"; never on live rows, never notified, not on the Manager's list. Shop, lines and photos may be incomplete. Every save inserts a complete new line and photo set with `revision + 1` and checks `revision` from the client (`409 PURCHASE_STALE` when another device saved first). A save needs the PO still open (`409 PO_NOT_OPEN`) and still assigned to him (`404 PURCHASE_ORDER_NOT_FOUND`); the database repeats it (review MINOR-5). Its date is checked only at submit: a draft whose `purchased_on` has fallen out of the window (today − 2 … today) cannot be submitted (`400 PURCHASE_DATE_INVALID`); he **discards it and records the purchase again** — a Manager does not submit it for him (Master decision, O-3); the Manager sees the new purchase with both dates and the Back-dated mark.
- **SUBMITTED**: counted in "bought"; shown to receivers and Managers; never edited. A mistake is corrected by cancel + record again.
- **RECEIVED**: complete (PKQ-01). Final.
- **CANCELLED**: final; kept for history. A submitted purchase needs a reason; a draft discard does not.
- "Record purchase" = `POST /purchases` with `submit: true`: one request, one transaction creates it as DRAFT, writes lines and photos, then submits (two audit rows CREATE, SUBMIT). "Save draft" = `submit: false`, later `PUT` and `POST …/submit`.

### 6.2 Submit (API checks in this order; the database repeats the essentials)

1. PO in the branch, assigned to the caller (else 404), open (else `409 PO_NOT_OPEN`); FOR SHARE.
2. Lines: 1 … 100, each `purchase_order_line_id` a **current** line of the PO (else, when it is a line of an older revision, `409 PO_CHANGED` with the current lines so the client re-maps by pack; otherwise `400 PO_LINE_NOT_ON_PO`), no PO line twice (`400 DUPLICATE_PO_LINE`), quantity > 0 (≤ 1 000 000, ≤ 6 decimals), rate > 0 (≤ 100 000 000, ≤ 2 decimals).
3. Amounts and total computed in PostgreSQL (`round(q::numeric * r::numeric, 2)`), each and the total < 1 000 000 000 000 (`400 AMOUNT_TOO_LARGE`).
4. Shop: exactly one of `{ supplier_id }` (an active supplier, contract 3; else `400 INVALID_SHOP`) or `{ name }` (2 … 100 characters, the POS `nameText` rules: NFC, plain single spaces, trimmed, no refused character); missing → `400 SHOP_REQUIRED`. Every other free text uses the POS rules too (review MINOR-10): `bill_no` `nameText(60)`, `no_bill_reason` / `note` / cancel `reason` `freeText` (300 / 500 / 300), `search` refuses the same characters; a refused character → `400 VALIDATION_ERROR` naming the field; the database CHECKs refuse controls, U+2028 / 2029 and bidi controls as a backstop.
5. Date (O-3): `purchased_on` from **today − 2 to today** in Asia/Karachi, measured at submit, and not before the PO's order date (`400 PURCHASE_DATE_INVALID` with `earliest`, `latest`; `earliest` = the later of today − 2 and the order date). The API reads "today" as `SELECT (now() AT TIME ZONE 'Asia/Karachi')::date` **in the same transaction** as the submit (re-check N-7), so it and the trigger (`now()` = the transaction's start) always agree, also around midnight. When the window is empty (`earliest > latest`: the PO is dated in the future) the answer is still `400 PURCHASE_DATE_INVALID`, with `reason: 'PO_NOT_STARTED'` and the message "This PO starts on <order date>; record purchases from that day." The client defaults the date to today and offers only that range.
6. Photos: 0 … 4 ids, each uploaded by the caller and not used by another purchase (`409 PHOTO_NOT_USABLE`), more than 4 → `400 TOO_MANY_PHOTOS`; a new id that would make more than 8 photos ever attached to this purchase → `409 PHOTO_ATTACH_LIMIT` ("Discard this draft and start again"; database backstop, MAJOR-1). No photo and `no_bill = false` → `409 PHOTO_REQUIRED`. `no_bill = true` needs `no_bill_reason` 3 … 300 characters (`400 NO_BILL_REASON_REQUIRED`); photos are still allowed with it (a photo of the goods or of a hand-written slip). **[DEFAULT]**
7. Over-buying is never refused: the answer marks `over_bought` per line (bought incl. this purchase > ordered). The client asks for a confirmation first (13.4).

### 6.3 Cancel

- His own purchase: DRAFT (no reason) or SUBMITTED (reason 3 … 300). RECEIVED → `409 PURCHASE_ALREADY_RECEIVED`; already cancelled → `409 PURCHASE_ALREADY_CANCELLED`.
- `purchaser.purchase.manage`: any SUBMITTED purchase of the branch, reason required. A Manager never discards someone's draft (404).
- A purchase can be cancelled even when its PO was later unassigned, closed or cancelled.

### 6.4 Store receipt (the purchase becomes complete)

1. The Store Keeper (or a Manager) opens Receive goods and picks the PO (existing dialog).
2. The dialog loads `GET /api/purchaser/purchase-orders/:poId/receivable` (8.13): the PO's SUBMITTED purchases with their lines. It shows a panel "Purchaser entries" with one row per purchase (number, purchaser, shop, date with the Back-dated mark, "No bill" mark, the bill photo thumbnails — tap to enlarge, O-1), **none ticked** (Master decision, review MINOR-8), and beside each receipt line "Purchaser: 10 @ 450" (sum over the ticked purchases for that pack) and, as he types, the difference "−1".
3. He **ticks** each purchase whose goods actually arrived. Saving sends `purchaser_purchase_ids` = the ticked ids (none ticked → the receipt is saved without links; the purchases stay SUBMITTED). The receipt, its stock movements and purchase records (unchanged S-05 / S-06 behaviour) and the RECEIVED status commit together (5.2).
4. The receipt quantities and rates are what he counted and typed; the purchaser's figures never write stock or rates (R-82). PUR-2 pre-fills them (R-106).

### 6.5 Manager link (when the store did not tick it, or the goods came another way)

(The receipt may be older than the purchase or a direct receipt of any date; accepted, re-check N-8, 5.2.)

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
| Edit (only while ISSUED, no receipt) | Drafts with old-revision lines get `409 PO_CHANGED` at save / submit (the client re-maps by pack). Submitted purchases keep their lines; matching goes by pack (6.6). The PO page warns "n purchaser entries exist" before an edit (frontend). Once any purchase on the PO is SUBMITTED or RECEIVED, its **order date** can no longer change: `409 PO_DATE_LOCKED` (re-check N-7, Master decision; trigger backstop); the supplier and the lines may still be edited. |
| Unassign / reassign | The old purchaser's open list loses it at once (live). His SUBMITTED purchases stay valid and visible to him; his drafts can only be discarded. |
| Receipt | `received_quantity` and `to_buy_quantity` change; live row updated. |
| Cancel / close | Removed from his open list. SUBMITTED purchases stay SUBMITTED until a Manager links or cancels them (the Manager list's "To receive" count shows them). |

---

## 7. Bill photos

### 7.1 Transport: raw image body (no new dependency) [technical]

`backend/package.json` has only `fastify`, `pg`, `zod`, `dotenv` — no multipart plugin, and none may be added without the owner (D.2). Choice: **the image is the request body** (`Content-Type: image/jpeg | image/png | image/webp`), parsed as a Buffer by a content-type parser registered **only inside the photo route's plugin** (`parseAs: 'buffer'`, `bodyLimit` 5 MiB). Checked with Fastify 5.12.5 (revision 1): a 5 MiB + 1 body → `FST_ERR_CTP_BODY_TOO_LARGE` (413); `image/gif` → `FST_ERR_CTP_INVALID_MEDIA_TYPE` (415); the permission check in `onRequest` answers 403 **before** the body is read; the parser does not exist outside the plugin.

The plugin (review MINOR-2): (1) first calls `removeAllContentTypeParsers()`, so no inherited parser (JSON, text) ever runs inside it, then adds only the image parser; (2) the handler refuses any `request.body` that is not a `Buffer` (no body, a type that slipped through) with `415 PHOTO_TYPE_NOT_ALLOWED`; (3) it has its **own** `setErrorHandler`: `FST_ERR_CTP_BODY_TOO_LARGE` → `413 PHOTO_TOO_LARGE`, `FST_ERR_CTP_INVALID_MEDIA_TYPE` → `415 PHOTO_TYPE_NOT_ALLOWED` (a request with no body and no type reaches the handler without a Buffer: (2)), everything else answered in the application's `{ error, message }` shape exactly as the global handler does (an `AppError` keeps its status and code; anything else is a logged 500). Checked (2.6 point 9).

Not chosen: base64 inside JSON (33 % larger, the whole string in memory twice, no gain); a multipart plugin (new dependency).

### 7.2 In the browser (before upload)

1. Two buttons: **Camera** (`<input type="file" accept="image/*" capture="environment">`) and **Gallery** (`accept="image/jpeg,image/png,image/webp,image/heic,image/heif"`, no `capture`) — he takes the photo in the bazaar with the phone camera and picks it on return (PKQ-12).
2. Decode with `createImageBitmap(file, { imageOrientation: 'from-image' })` (fallback: an `<img>` element), scale so the long side is ≤ 1 600 px, draw on a canvas, `toBlob('image/jpeg', 0.82)`; if the result is over 900 KB, again at 0.7. The canvas output is upright and has **no EXIF** (no GPS of the bazaar). iOS Safari decodes HEIC, so an iPhone photo becomes JPEG here.
3. If decoding fails: when the file itself is JPEG / PNG / WebP and ≤ 5 MiB it is uploaded as it is (old phones); otherwise the message "This photo could not be opened. Take it again with the camera." (HEIC on Android Chrome).
4. Upload starts as soon as the photo is chosen (at most 2 at a time), each with its own `Idempotency-Key` kept with the photo slot, so Save itself is fast (ADR-0021: under 300 ms). A spinner per photo; `429 PHOTO_RATE_LIMITED` is retried automatically after its `Retry-After` (at most 5 times, same key); any other failure shows Retry; Submit waits until every chosen photo is uploaded.

### 7.3 On the server (order of checks)

1. `onRequest` (before the body is read): authenticated (401); `purchaser.purchase.record` (403); `Idempotency-Key` present and valid (`400 IDEMPOTENCY_KEY_REQUIRED` / `400 INVALID_IDEMPOTENCY_KEY`); storage configured (`503 PHOTO_STORAGE_UNAVAILABLE`); then two **separate** in-memory limits (MAJOR-3): the per-user hourly rate (`PURCHASER_PHOTO_RATE_PER_HOUR` 60, like `session-rate-limit.ts`; every request that passes this point counts, refused files too) and the server-wide **concurrency** limit (`PURCHASER_PHOTO_MAX_CONCURRENT` = **2** uploads processed at once) together with **at most 1 upload in flight per user** (`PURCHASER_PHOTO_MAX_PER_USER` = 1, re-check N-1). Any of them → `429 PHOTO_RATE_LIMITED` with `Retry-After` (seconds; 1 for the in-flight limits). The slot (server and user) is taken here and released exactly once, in `onResponse` or `onRequestAbort`, whatever the outcome — and (21, MAJOR-1) on the reply's `close`, which also covers a client that sent the whole body and then dropped.
   **Body deadline (re-check N-1, Master decision)**: in the same hook an **absolute** timer `setTimeout(() => request.raw.destroy(), PURCHASER_PHOTO_BODY_DEADLINE_MS)` (60 000) is started and cleared in `onResponse` / `onRequestAbort`; `request.raw.setTimeout(60000, () => request.raw.destroy())` is set as well, but on its own it is only an **idle** timeout that every byte restarts, so a client trickling a byte now and then would keep its slot (probed, 2.6 point 9). When the deadline destroys the socket, Fastify runs `onRequestAbort`, which frees the slot: two slow uploads can never block a third one for longer than 60 s.
2. Type **from the bytes**: JPEG `FF D8 FF`; PNG `89 50 4E 47 0D 0A 1A 0A`; WebP `RIFF····WEBP`. It must equal the `Content-Type` (else `415 PHOTO_TYPE_NOT_ALLOWED`).
3. **Parse and strip metadata** (pure TypeScript, `backend/src/purchaser/domain/image-meta.ts`; no decoder, no dependency). Every refusal below is `400 PHOTO_INVALID`. Exactly (review MAJOR-3, items a – i):
   - **(a) Stop at the end of the image.** JPEG: the output ends at the **first EOI** after the first SOS; PNG: after the **first IEND** chunk (which must have length 0); WebP: only the first `RIFF size + 8` bytes are read (`RIFF size` little-endian, ≥ 4, and `size + 8` ≤ the body). Any byte after that end (trailing data, a second image, an appended archive) is dropped and counted (`trailing_bytes`); it is never parsed and never stored.
   - **(b) JPEG is read marker by marker.** After SOI (`FF D8` at offset 0), each step reads one marker: any number of `FF` fill bytes, then a marker byte that is not `00` and not `FF`. A segment marker is followed by its 2-byte big-endian length. After the SOS header the entropy-coded data is scanned byte by byte: `FF 00` (one stuffed `FF` data byte) and `FF D0` … `FF D7` (restart markers) are data; a **run of `FF` bytes** (`FF FF …`) is fill before a marker: the reader skips to the last `FF` of the run and reads the next byte as the marker code — `00` or `D0` … `D7` after a run of two or more `FF`s → refused (no encoder writes that), any other code ends the scan and marker-by-marker reading resumes at that marker (so progressive JPEGs with DHT between scans work). The end of the input inside a scan or between markers → refused (no EOI).
   - **(c) Segment length.** A length below 2 → refused; a segment (or PNG / WebP chunk) that runs past the end of the input (for WebP: past the RIFF end) → refused. PNG chunk lengths above 2³¹ − 1 → refused; WebP odd-sized chunks are followed by one pad byte, which must exist.
   - **(d) Unknown markers are refused.** Allowed JPEG markers (re-check N-5: only the Huffman frames browsers and phone cameras write): SOI `D8` (only at offset 0), EOI `D9`, **SOF0, SOF1, SOF2** (`C0` baseline, `C1` extended sequential, `C2` progressive; exactly one, before the first SOS), DHT `C4`, DQT `DB`, DRI `DD`, SOS `DA`, APP0 – APP15 `E0` – `EF`, COM `FE`; RST `D0` – `D7` only inside entropy data. Everything else (`01` TEM, `02` – `BF`, SOF3 and SOF5 – SOF15 — lossless, hierarchical and arithmetic frames —, DAC `CC`, DNL `DC`, DHP `DE`, EXP `DF`, `F0` – `FD`, a second SOI, an RST outside a scan) → refused. **Kept**: the SOF, DHT, DQT, DRI, SOS with its data, EOI; the **first APP0 whose payload starts `JFIF\0`**, re-written with its thumbnail removed — exactly `FF E0 00 10` `4A 46 49 46 00` (`JFIF\0`), its own version (2 bytes), units (1), X and Y density (2 + 2), then `00 00` (thumbnail 0 × 0): length field 16 (the 2 length bytes and 14 bytes of payload; 18 bytes with the marker), no thumbnail data (re-check N-5); APP2 whose payload starts `ICC_PROFILE\0` (**kept, DEFAULT**: the colour profile keeps the bill's colours right and holds no personal data); APP14 whose payload is the 12-byte `Adobe` header (21: any other length is dropped as `other_app`, not refused). **Dropped**: APP0 `JFXX` (a thumbnail extension) and every other APP0, APP1 (EXIF, GPS, XMP), APP3 – APP13 (IPTC is APP13), APP15, any other APP2 / APP14, COM. A SOF height of 0 (needs DNL) → refused. PNG: IHDR first (13 bytes), CRC of every chunk checked (`zlib.crc32` over type + data); kept IHDR, PLTE, IDAT, IEND, tRNS, gAMA, cHRM, sRGB, iCCP, sBIT, pHYs; dropped tEXt, zTXt, iTXt, eXIf, tIME and every other ancillary chunk (first letter lower case); an unknown critical chunk (first letter upper case), the animation chunks acTL / fcTL / fdAT, no IDAT or no IEND → refused. WebP: first chunk VP8, VP8L or VP8X; **exactly one image chunk** (VP8 or VP8L) — a second VP8 / VP8L → refused (re-check N-5); ALPH only in an extended file (VP8X first) whose image chunk is **VP8**, and before it (ALPH with VP8L, or without VP8X → refused); ICCP only with VP8X; kept VP8X, ICCP, ALPH, the image chunk; dropped EXIF, XMP and unknown chunks, with the VP8X EXIF (0x08) and XMP (0x04) flag bits cleared and the RIFF size rewritten; ANIM / ANMF or the VP8X animation bit (0x02) → refused.
   - **(e) Orientation from IFD0 only, bounded.** Read only from the first APP1 whose payload starts `Exif\0\0`: a TIFF header `II*\0` or `MM\0*`; the IFD0 offset and `2 + 12 × count` bytes of entries must lie inside that APP1 payload, with count ≤ 64; only IFD0's own entries are looked at (no next-IFD link, no Exif / GPS / interoperability sub-IFD is followed); tag `0x0112`, type SHORT (3), count 1, value 1 … 8. Anything else, or any bound not met → orientation 1 (not a refusal: the EXIF is dropped anyway).
   - **(f) Where the orientation goes.** When it is 2 … 8, one minimal APP1 of exactly 36 bytes is inserted — `FF E1 00 22` `45 78 69 66 00 00` (`Exif\0\0`) `4D 4D 00 2A 00 00 00 08` (big-endian TIFF, IFD0 at 8) `00 01` (one entry) `01 12 00 03 00 00 00 01 00 0v 00 00` (Orientation, SHORT, 1, value v) `00 00 00 00` (no next IFD) — **directly after SOI**, or directly after the first APP0 when the file's first segment after SOI is an APP0 (JFIF must stay first). Nothing else of the EXIF survives. (Re-check N-5: this placement rule stands as written: when the original's first segment after SOI is a JFIF APP0, the output is SOI, the re-written JFIF APP0 (length 16), the orientation APP1, then the kept segments in their order; otherwise SOI, the orientation APP1, then the kept segments.)
   - **(g) At most 1 000 segments.** A JPEG with more than 1 000 marker segments (restart markers inside entropy data are not segments), or a PNG / WebP with more than 1 000 chunks → refused.
   - **(h) Fixtures** (unit tests in `backend/tests/unit/purchaser/image-meta.test.ts`; every fixture built as bytes in the test, no binary files committed): JPEG baseline with EXIF GPS + Orientation 6 (little- and big-endian); with XMP APP1, IPTC APP13, COM, APP2 ICC_PROFILE, a non-ICC APP2, APP14 Adobe, APP0 JFXX (dropped), a JFIF APP0 with a 2 × 2 thumbnail (output: the APP0 of length 16, thumbnail gone); progressive (SOF2) with three SOS and DHT between scans; SOF1; SOF3, SOF9 and a DAC segment (refused); restart markers and stuffed bytes in the scan; fill bytes before a marker; `FF FF 00` and `FF FF D0` inside a scan (refused); trailing garbage after EOI; a second JPEG appended; segment length 0, 1 and past the end; markers `01`, `02`, `DC`, `DE`, `F0`; a second SOI; RST outside a scan; two SOF; no SOF; no SOS; no EOI; SOF height 0; EXIF with IFD0 outside the payload, count 65, a next-IFD pointing into a loop, orientation 0 / 9 / type LONG; JPEG starting SOI APP0 (orientation APP1 goes after APP0) and starting SOI DQT (goes after SOI); 1 001 segments; PNG with tEXt / zTXt / iTXt / eXIf / tIME, a bad CRC, an unknown critical chunk, acTL, data after IEND, IHDR not first, no IEND, 1 001 chunks; WebP lossy, lossless and extended with EXIF and XMP (flags cleared, size rewritten), extended VP8 + ALPH (kept), ALPH with VP8L and ALPH without VP8X (refused), two VP8 chunks and VP8 + VP8L (refused), RIFF size larger than the body, bytes after the RIFF end, a missing pad byte, ANIM, the animation flag. Each expects the exact output bytes (or the refusal) and the counters of (i).
   - **(i) Separate counters.** The stripper returns `{ segments, removed: { exif, xmp, iptc, comment, other_app, png_text, png_other, webp_exif, webp_xmp, webp_other }, trailing_bytes, orientation }`: `segments` (all segments / chunks read) is the only figure the limit of (g) uses; the removal counts are separate tallies. They are logged at debug level with the photo id (never any content) and asserted by the fixtures.
   - Width and height 1 … 12 000 each and ≤ 40 000 000 pixels: the Manager's browser must be able to open it (JPEG from SOFn, PNG from IHDR, WebP from VP8X / VP8 / VP8L).
4. One transaction: first the **per-uploader lock** `pg_advisory_xact_lock(hashtextextended('purchaser_photo_uploader:' || $user, 0))` (the insert trigger takes the same one), then `pg_advisory_xact_lock` on `['photo', branch, user, key]` (the receipt pattern): a photo row with the same (branch, uploader, key) → its `sha256` equals the SHA-256 of the stripped bytes → `200` with that photo, nothing written; different → `409 IDEMPOTENCY_CONFLICT`. Isolation READ COMMITTED (so the sums below see what a transaction that held the lock committed).
5. Caps (a replay never reaches them; review MAJOR-1, Master decisions):
   - **150 MiB of originals per uploader in 24 hours**: `SELECT COALESCE(sum(original_size_bytes), 0) FROM purchaser_photo WHERE uploaded_by = $1 AND created_at > now() - interval '24 hours'` plus this body's size above `PURCHASER_PHOTO_DAILY_BYTES` (157 286 400) → `409 PHOTO_DAILY_LIMIT`. The insert trigger refuses the same in the database (its fixed ceiling).
   - **Unused photos**: every photo of this uploader created in the last 24 hours that is **not in the current revision of a SUBMITTED or RECEIVED purchase** counts — never attached, attached to a draft, removed from a purchase by a later save, or on a purchase cancelled after submit. `count ≥ PURCHASER_PHOTO_MAX_UNUSED` (12) → `409 TOO_MANY_UNUSED_PHOTOS`:
     ```sql
     SELECT count(*)::int AS unused FROM purchaser_photo ph
     WHERE ph.uploaded_by = $1 AND ph.created_at > now() - interval '24 hours'
       AND NOT EXISTS (SELECT 1 FROM purchaser_purchase p
                       JOIN purchaser_purchase_photo pp ON pp.purchase_id = p.id AND pp.revision = p.revision AND pp.photo_id = ph.id
                       WHERE p.id = ph.purchase_id AND p.status IN ('SUBMITTED', 'RECEIVED'));
     ```
   - Free disk space below `PURCHASER_PHOTO_MIN_FREE_BYTES` = **5 GiB** (`fs.statfs` of the photo folder) → `507 PHOTO_STORAGE_FULL` (the database and its dumps need the room more than photos do).
   - At attach (8.8 – 8.10): a purchase never has more than **8** photos attached over all its revisions → `409 PHOTO_ATTACH_LIMIT` (and the attach trigger).
6. Write the file (7.4), then insert the `purchaser_photo` row (sizes before and after stripping, pixels, SHA-256 of the stored bytes, relative path with the extension of its type — CHECK, MINOR-3), commit. Answer `201 { photo }`.

### 7.4 Storage

- Folder from **`PURCHASER_PHOTO_DIR`** (absolute path; `AppOptions.purchaser.photoDir`). At start (and for `GET /api/health/details`) the server checks: absolute, an existing directory, not a symbolic link or other reparse point, **not inside** `FRONTEND_DIST` nor inside the project folder, and **writable by a real write** (re-check N-8; `fs.access W_OK` says nothing reliable about NTFS rights): it creates `probe-<pid>-<random>.tmp` with `open(…, 'wx')`, writes and `fsync`s one byte and removes it, in the dedicated subfolder **`<dir>/_probe`** — the API account may not delete in the photo folder itself, so the installer gives `_probe` its own protected rights (21: LOCAL SERVICE ReadAndExecute + CreateFiles on the folder, Modify only on the files inside, 7.7); on Linux / development the server creates `_probe` when missing. A failed probe → `not_writable`. `_probe` never holds a photo (the photo paths are `YYYY/MM/<uuid>.<ext>`), is never served and is excluded from every photo copy. If any check fails the API still starts (POS must not stop because of photos), the photo routes answer `503 PHOTO_STORAGE_UNAVAILABLE`, and `GET /api/health/details` (Owner) shows `photo_storage: "missing" | "not_writable" | "unsafe"` [DEFAULT]. A `PURCHASER_PHOTO_DAILY_BYTES` above the database ceiling (157 286 400) or a `PURCHASER_PHOTO_MAX_CONCURRENT` below 1 stops the start with a clear message (configuration error).
- File path: `<dir>/<YYYY>/<MM>/<photo-uuid>.<jpg|png|webp>` (month of upload, Asia/Karachi); the database stores the relative part (CHECK: the file name is the row's id and the extension is its type). Subfolders are created with `mkdir -p`.
- Written once: `open(path, 'wx', 0o640)` (exclusive create; the id is new, so it never exists), write, `fsync`, close; then the row is inserted. **No rename and no delete are needed**: a crash before the insert leaves an unreferenced file (logged, harmless). A failed insert tries `unlink` and logs if the account may not delete (7.7).
- Files are never changed or deleted by the application; rows are never deleted (triggers).
- Integrity (re-check N-4): every served photo is checked against its row's SHA-256 (7.5); `GET /api/health/details` shows `photo_integrity: { mismatches, last_photo_id, last_at }` since the start [DEFAULT].

### 7.5 Serving `GET /api/purchaser/photos/:id`

**Who may open a photo** (review MAJOR-5, MINOR-12; O-1). The first rule that holds allows; otherwise `404 PHOTO_NOT_FOUND` (no hint that it exists):

1. **The uploader** — `uploaded_by` is the caller **and** he holds `purchaser.po.view` — any state of his photo (drafts, removed ones).
2. **A `purchaser.purchase.view_all` holder** whose role is **not** KITCHEN or STATION (21, Master decision) — the photo is in the **current revision** of a purchase of his branch whose `submitted_at` is set (SUBMITTED, RECEIVED, or cancelled after submit). A photo a later draft save removed is not shown to him.
3. **A receiver (O-1)** — holds `receipt.create`, his role is **not** KITCHEN or STATION, the photo is in the **current revision** of a purchase of **his branch** with status **SUBMITTED**, and that purchase's PO (Inventory contract 1c, read in the same request) is **ISSUED or PARTIALLY_RECEIVED**. Once the purchase is RECEIVED or cancelled, or the PO is final, he gets 404.

Purchaser-owned reference query (run on fixtures, 2.6 point 8):

```sql
-- $1 photo id, $2 caller's branch
SELECT ph.id, ph.uploaded_by, ph.media_type, ph.size_bytes, ph.sha256, ph.storage_path,
       p.id AS purchase_id, p.purchase_number, p.status AS purchase_status, p.submitted_at IS NOT NULL AS submitted,
       p.purchase_order_id, pp.position AS current_position          -- NULL: not in the current revision
FROM purchaser_photo ph
LEFT JOIN purchaser_purchase p ON p.id = ph.purchase_id
LEFT JOIN purchaser_purchase_photo pp ON pp.purchase_id = p.id AND pp.revision = p.revision AND pp.photo_id = ph.id
WHERE ph.id = $1 AND ph.branch_id = $2;
```

**Checksum on every serve (re-check N-4, Master decision).** The file (≤ 5 MiB) is read into memory, its SHA-256 computed and compared with the row's `sha256` before a byte is sent. A mismatch → `500 PHOTO_INTEGRITY` ("This photo was changed on the server; tell the Owner"), an **error** log line (photo id, relative path, expected and actual hash; no image bytes) and the health flag of 7.4 [DEFAULT: log + health flag; an Owner notification is not cheap in PUR-1 — it needs a new event, template and recipient rule — and is left for later]. The bytes are never sent. A missing file stays `410 PHOTO_FILE_MISSING`.

Headers: `Content-Type` = the stored type; `Content-Length`; `X-Content-Type-Options: nosniff`; `Content-Disposition: inline; filename="<purchase_number or photo>-<position or x>.<ext>"` (ASCII only: never the Urdu item name or any typed text); **`Cache-Control: no-store`**; **no `ETag`, no `Last-Modified`, no 304** (review MINOR-1: a revoked right or a shared phone must not leave a copy in a browser cache); `Content-Security-Policy: default-src 'none'; sandbox`; `Cross-Origin-Resource-Policy: same-origin`. Streamed from disk; never compressed by the gzip hook (images are excluded by type).

- A missing file on disk (restore without photos) → `410 PHOTO_FILE_MISSING` and a warning log with the id; the screens show "Photo missing on the server".
- The page shows a photo by fetching it with the session's bearer token and `URL.createObjectURL` (CSP already allows `img-src blob:`); an `<img src="/api/…">` cannot send the token.

### 7.6 Limits (configurable by environment, defaults here) [technical; the Master's values from the review]

`PURCHASER_PHOTO_MAX_BYTES` 5 242 880 (the database CHECK is the ceiling) · 4 per revision (CHECK) · 8 attached per purchase over all revisions (trigger; fixed) · `PURCHASER_PHOTO_RATE_PER_HOUR` 60 · `PURCHASER_PHOTO_MAX_CONCURRENT` 2 (server-wide) · `PURCHASER_PHOTO_MAX_PER_USER` 1 (in flight, N-1) · `PURCHASER_PHOTO_BODY_DEADLINE_MS` 60 000 (absolute, N-1) · `PURCHASER_PHOTO_SERVE_DEADLINE_MS` 60 000 (absolute send deadline of one photo GET, 21) · `PURCHASER_PHOTO_MAX_UNUSED` 12 per 24 h · `PURCHASER_PHOTO_DAILY_BYTES` 157 286 400 (150 MiB per uploader per 24 h; the trigger's fixed ceiling) · `PURCHASER_PHOTO_MIN_FREE_BYTES` 5 368 709 120 (5 GiB) · serving (21, fixed): 4 photos in flight per user, 8 server-wide. Worst case one stolen purchaser login can add: 150 MiB a day; three purchasers: 450 MiB a day.

### 7.7 Local server, backup and restore (changes owned by the Backend agent in this slice)

1. `deploy/local-server/install.ps1` creates `C:\ITP-ERP\data\purchaser-photos` (inside the locked-down install root) and sets its rights with a new helper in `common.ps1` (review MAJOR-2):
   ```powershell
   # Bill photo folder: the API account (LOCAL SERVICE) may read and create, never delete or re-permission.
   function Set-ItpPhotoFolderAcl([string]$Path) {
       $acl = New-Object System.Security.AccessControl.DirectorySecurity
       $acl.SetAccessRuleProtection($true, $false)             # nothing inherited from C:\ITP-ERP\data
       $oici = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
       $none = [System.Security.AccessControl.PropagationFlags]::None
       $only = [System.Security.AccessControl.PropagationFlags]::InheritOnly
       $allow = [System.Security.AccessControl.AccessControlType]::Allow
       $full = [System.Security.AccessControl.FileSystemRights]::FullControl
       $photo = [System.Security.AccessControl.FileSystemRights]'ReadAndExecute, CreateFiles, CreateDirectories, WriteData, AppendData, WriteAttributes'
       foreach ($sid in @($script:ItpSidSystem, $script:ItpSidAdministrators)) {
           $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($sid)), $full, $oici, $none, $allow)))
       }
       $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($script:ItpSidLocalService)), $photo, $oici, $none, $allow)))
       # OWNER RIGHTS (S-1-3-4), inherited by every file and folder created inside: the API account owns what it
       # creates, and this entry replaces the owner's implicit READ_CONTROL / WRITE_DAC, so it cannot re-permission
       # its own files to give itself Delete.
       $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier('S-1-3-4')), $photo, $oici, $only, $allow)))
       Set-Acl -LiteralPath $Path -AclObject $acl
   }
   ```
   (`CreateFiles` and `WriteData` are the same NTFS bit, as are `CreateDirectories` and `AppendData`; both names are written so the intent is plain.) The probe subfolder `purchaser-photos\_probe` (7.4) is created by the installer with `Set-ItpAcl -Path <photo dir>\_probe -ModifySids @($ItpSidLocalService) -Directory` (protected: nothing inherited from the photo folder), so the health probe can create and remove its file there. `Get-ItpPaths` gains `Data` (`C:\ITP-ERP\data`) and `PurchaserPhotos` (`C:\ITP-ERP\data\purchaser-photos`), and the installer's reparse-point checks (`Test-ItpReparsePoint`) cover both and `_probe`: a junction or symbolic link there stops the install (re-check N-8). Not granted to LOCAL SERVICE or OWNER RIGHTS: Delete, DeleteSubdirectoriesAndFiles, WriteExtendedAttributes, ChangePermissions, TakeOwnership. It writes `PURCHASER_PHOTO_DIR=C:\ITP-ERP\data\purchaser-photos` into `erp.env` with `Set-EnvLine`. Re-running the installer keeps the folder and its files (the rights are re-applied; files created earlier keep their inherited entries). Its `icacls /setowner … /T` over the install root makes Administrators the owner of the photos the API created; that is harmless (re-check N-8): the API account never needed ownership, and the inherited OWNER RIGHTS entry then limits only Administrators, who hold Full Control by their own entry.
   **What this guarantees** (reworded, MAJOR-2): the API account **cannot delete** a bill photo (nor rename it away or change its permissions); it could overwrite a file's bytes (writing a new file needs WriteData), but **a change is caught by the checksum** (the row's SHA-256, checked by the restore test, point 3), and **the backup copy is never overwritten** (point 2). **The Master verifies the rights on the server PC** before the trial: `icacls` output of the folder and of a photo the API wrote, and a delete / rename / `icacls /grant` attempt as LOCAL SERVICE that must fail.
2. `deploy/local-server/backup-nightly.ps1`: after the database dump succeeded, copies new photos with `robocopy "<photo dir>" "<BackupFolder>\purchaser-photos" /E /XC /XN /XO /XD _probe /R:1 /W:1 /NP /NFL /NDL` — only files not yet in the mirror are copied; a file already there is **never overwritten**, whether the source copy is changed, newer or older (never `/MIR`, never `/PURGE`, never deletes in the target; robocopy exit codes 0 – 7 are success, 8 and above failure). The same into `<CopyFolder>\purchaser-photos` when a copy folder (the weekly USB) is set. Order matters: **dump first, then photos** — every photo a dump references was on disk before its row committed and photos are never deleted, so it is in the copy. `last-backup.json` gains `photos_ok`, `photos_copied`, `photos_message`; a photo copy failure gives exit code 2 (backup written, copy failed) and `status.ps1` shows **Photos WARN**. The photo mirror is never pruned by retention (dumps of the last 14 days reference photos of any age).
3. `deploy/local-server/restore-test.ps1`: after restoring the dump into the test database, reads `storage_path, size_bytes, sha256` of every `purchaser_photo` row from it and checks that each file exists in `<BackupFolder>\purchaser-photos` with that size, and computes the SHA-256 (`Get-FileHash -Algorithm SHA256`) of **every** photo on **every** run (re-check N-3: no rotation; about 10 GB a year of photos hashes in a few minutes on the server PC's disk). It prints `Photos: n present, m missing, k changed` and fails the test when `m > 0` or `k > 0` (a changed backup copy is restored from an older USB copy; the Master is told).
4. Full restore (LOCAL-SERVER.md section 10): before starting the ERP on the restored database, `robocopy "<BackupFolder>\purchaser-photos" "C:\ITP-ERP\data\purchaser-photos" /E /XC /XN /XO /XD _probe` (missing files), then — re-check N-4 — for **every** row of the restored database, a live file whose SHA-256 differs from its row is **replaced** by the backup copy whose SHA-256 matches (`Copy-Item -Force`, run as Administrator; the old file is first moved to `C:\ITP-ERP\data\purchaser-photos-replaced\<date>\` so nothing is lost); a row whose backup copy does not match either is listed for the Master (older USB copy); then `Set-ItpPhotoFolderAcl` again.
5. Development (Docker) scripts `backend/scripts/backup/backup.ps1` / `backup.sh`: optional `-PhotoFolder` / `--photo-folder` mirrors photos next to the dumps the same way (no overwrite: `robocopy /XC /XN /XO`, `rsync --ignore-existing`).
6. Docs: **BACKUP-RESTORE.md** (new section "Bill photos": where they are, that they are private like the dumps, the mirror that is never overwritten, the weekly USB copy includes the `purchaser-photos` folder, the checksum of every photo in each restore test, restore copies missing files back and replaces changed ones from a matching copy) and **LOCAL-SERVER.md** (folder table row, its rights, `PURCHASER_PHOTO_DIR` in API settings, status line, restore step, disk space: about 10 GB a year).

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
  item_id: Uuid; item_code: string; item_name: string; item_name_ur: string | null; base_uom: string;   // item_name_ur: O-2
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
  back_dated: boolean;                  // O-3: purchased_on is before the Asia/Karachi date of submitted_at (false for drafts)
}
export interface PurchaseLine {
  id: Uuid; line_no: number; purchase_order_line_id: Uuid; pack_variant_id: Uuid;
  item_code: string; item_name: string; item_name_ur: string | null; brand_name: string; pack_uom_name: string;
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
  purchase_order_line_id: Uuid; pack_variant_id: Uuid; item_name: string; item_name_ur: string | null; brand_name: string; pack_uom_name: string;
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
    purchased_on: IsoDate; back_dated: boolean; no_bill: boolean; photo_count: number; submitted_at: IsoTime;
    photos: { id: Uuid; position: 1 | 2 | 3 | 4 }[];   // O-1: the current revision's photos, opened through 8.7 (rule 3 of 7.5)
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

Body `PurchaseCreateInput`. → `201 Purchase` (`200` on replay). With `submit: true` all of 6.2 applies; with `false` only: PO assigned and open, lines well-formed and on the PO (duplicates refused), photos usable, ≤ 4, field formats. Writes (one transaction): PO FOR SHARE → insert header (DRAFT) → lines → attach photos (FOR UPDATE, id order) and link rows → audit CREATE → when submitting: `UPDATE status='SUBMITTED'`, audit SUBMIT, outbox `purchaser.purchase_submitted`, `PURCHASER_PURCHASE` live row queued (written at commit, 10.3) → retry identity.

### 8.9 `PUT /api/purchaser/purchases/:id` — save a draft (own, `purchaser.purchase.record`)

Body `PurchaseSaveInput`. → `200 Purchase`. Not his / not found → 404; not DRAFT → `409 PURCHASE_NOT_DRAFT`; `revision` ≠ current → `409 PURCHASE_STALE` (with `current_revision`); the PO no longer assigned to him → `404 PURCHASE_ORDER_NOT_FOUND`, PO final → `409 PO_NOT_OPEN` (review MINOR-5; the draft-save trigger repeats both); a new photo beyond 8 ever attached → `409 PHOTO_ATTACH_LIMIT`. Writes the header with `revision + 1` and a complete new line and photo set; audit SAVE. A photo removed from the draft stays attached to this purchase (it cannot be reused elsewhere) but is not in the new set.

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

→ `200 ReceivablePurchases`: the PO's SUBMITTED purchases (oldest first) with lines and the ids / positions of their current-revision photos (O-1). PO not in the branch → 404; PO not open → `200` with an empty list. No reasons, no note, no totals. Photo ids come from the Purchaser-owned query below; each photo is opened through 8.7 (rule 3 of 7.5):

```sql
SELECT pp.purchase_id, pp.photo_id AS id, pp.position FROM purchaser_purchase p
JOIN purchaser_purchase_photo pp ON pp.purchase_id = p.id AND pp.revision = p.revision
WHERE p.purchase_order_id = $1 AND p.branch_id = $2 AND p.status = 'SUBMITTED'
ORDER BY p.submitted_at, p.id, pp.position;
```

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
| 400 | `PURCHASE_DATE_INVALID` (details `earliest`, `latest`, and `reason: 'PO_NOT_STARTED'` when the PO is dated in the future), `NO_BILL_REASON_REQUIRED`, `TOO_MANY_PHOTOS`, `CANCEL_REASON_REQUIRED` | 6.2, 6.3 |
| 400 | `VALIDATION_ERROR` | also a refused (control, bidi, hidden) character in a free-text field, naming the field (MINOR-10) |
| 409 | `PHOTO_ATTACH_LIMIT` | a purchase would have more than 8 photos attached over all its revisions |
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
| 409 | `TOO_MANY_UNUSED_PHOTOS` | 12 photos in 24 h not in the current revision of a submitted / received purchase (7.3) |
| 409 | `PHOTO_DAILY_LIMIT` | more than 150 MiB of originals by this uploader in 24 h (7.3) |
| 429 | `PHOTO_RATE_LIMITED` | hourly rate, 2 uploads already being processed, or this user already has one in flight; `Retry-After` (7.3) |
| 503 | `PHOTO_STORAGE_UNAVAILABLE` | folder missing / unsafe |
| 507 | `PHOTO_STORAGE_FULL` | free space < 5 GiB |
| 500 | `PHOTO_INTEGRITY` | the stored file's SHA-256 differs from its row (7.5); logged, health flag |
| 409 | `PO_DATE_LOCKED` | PO edit changing the order date while a purchaser purchase on it is SUBMITTED or RECEIVED (6.7, 9.1) |

---

## 9. Inventory changes

### 9.1 Assignment

- `POST /api/inventory/purchase-orders/:id/assign` — body `{ purchaser_id: Uuid | null }` (`po.assign`). → `200 PurchaseOrderView` (with the new fields). PO FOR UPDATE; final → `409 PO_NOT_OPEN`; user not an active PURCHASER of the branch → `409 PURCHASER_NOT_ASSIGNABLE`; the same assignee again → `200`, nothing written. Writes `assigned_purchaser_id`, `assigned_by = auth.userId` (null on removal; `assigned_at` is stamped), audit **ASSIGN** / **UNASSIGN** (before / after PO detail incl. the assignment), outbox `po.assigned` (new assignee only), live `PURCHASER_PO` rows for the new assignee (`assigned: true`) and the previous one (`assigned: false`, PO id only).
- `POST /api/inventory/purchase-orders` gains optional `assigned_purchaser_id` (needs `po.assign` in addition to `po.manage`; `403` otherwise) — same checks, audit CREATE carries it, notification and live row as above. PATCH does not take it.
- `PATCH /api/inventory/purchase-orders/:id` (re-check N-7, Master decision): when the body changes `order_date` and the port's `hasSubmittedPurchases` (5.2) is true → `409 PO_DATE_LOCKED` "Purchaser entries exist on this PO; its date cannot change." (checked after the PO row is locked FOR UPDATE; the trigger `purchaser_lock_po_order_date` is the backstop). Other edits are unchanged.
- `PurchaseOrder` / `PurchaseOrderView` gain `assigned_purchaser_id`, `assigned_purchaser_name`, `assigned_at`; `PurchaseOrderSummary` gains `assigned_purchaser_id`, `assigned_purchaser_name`; the list query gains `purchaser_id` (uuid) and `assigned=yes|no`.

### 9.2 `PURCHASER_PO` publishing (Inventory transactions)

Create-with-assignee, assign / unassign, edit (PATCH), receipt (`refreshPurchaseOrderAfterReceipt`), cancel, close: when the PO has an assignee after the change (and for the previous assignee on a change), **queue** the row with `queuePurchaserChange` (10.3); the transaction's `flushPendingLiveChanges` writes it right before COMMIT (review MINOR-6). The assignee's row: `{ purchase_order_id, po_number, supplier_name, order_date, status, assigned: true, line_count, open_line_count, assigned_at }`; a former assignee's row: `{ purchase_order_id, assigned: false }`.

### 9.3 Goods receipt

- `goodsReceiptInputSchema` gains `purchaser_purchase_ids: z.array(z.uuid()).max(20).optional()` — unique ids; only with `purchase_order_id` (`400 PURCHASER_LINK_NEEDS_PO`, in `superRefine`). The idempotency hash covers it (whole input).
- After `refreshPurchaseOrderAfterReceipt` and before `appendGoodsReceiptAudit`: when ids are present, `port.linkPurchases(client, auth, { goodsReceiptId, purchaseOrderId, purchaseIds })` (5.2).
- Nothing else in receiving changes: one stock movement and one purchase record per receipt line; S-05 / S-06 tests pass unchanged.

### 9.4 The item's Urdu name (O-2)

- `item_master.name_ur` (migration section 2b): optional, trimmed, 1 … 120 characters; the API uses the POS `urduText(120)` rules (refused characters → `400 VALIDATION_ERROR`; empty → null); the CHECK refuses controls, U+2028 / 2029 and bidi controls.
- `POST /api/inventory/items` (`item.create`) and `PATCH /api/inventory/items/:id` (`item.edit`) accept `name_ur: string | null`; `Item` / item list rows return `name_ur`; `inventory_audit` CREATE / UPDATE snapshots carry it. Runtime grants: INSERT / UPDATE (`name_ur`) on `item_master` (2.3).
- Item screen (Inventory frontend): an optional field "Urdu name" (`<input lang="ur" dir="rtl">`), shown in the item detail and list in `<bdi lang="ur" dir="rtl">`.
- Read contracts 1b and 1c return it as `item_name_ur` (5.1). It is never put in an HTTP header (`Content-Disposition`, `X-…` headers) [Master decision].
- An optional `name_ur` column in the item import: **DEFAULT, later** (not in PUR-1).

---

## 10. Live data

### 10.1 Types

| Type | Key / scope | Row (strict schema; ≤ 1 KB; no stock, price, amount or reason) | Who receives |
|---|---|---|---|
| `PURCHASER_PO` | `<po id>:<user id>`, `user_id` = that purchaser, `view_permission` `purchaser.po.view` | assignee: exactly `purchase_order_id, po_number, supplier_name, order_date, status, assigned (true), line_count, open_line_count, assigned_at, live_version`; former assignee: exactly `purchase_order_id, assigned (false), live_version`; scalars only (database-enforced allowlists, re-check N-6) | only `user_id`, holding `purchaser.po.view`, same branch |
| `PURCHASER_PURCHASE` | purchase id, `user_id` = its purchaser (taken in SQL from the row), `view_permission` `purchaser.purchase.view_all` | `id, purchase_number, purchase_order_id, po_number, purchaser_id, purchaser_name, shop_name (≤ 60), shop_typed, purchased_on, back_dated, status, no_bill, line_count, photo_count, submitted_at, received_at, live_version` — exactly these keys, every value a scalar (re-check N-6: the database refuses any other key, a missing key, or a nested object or array); only submitted purchases; so never `total`, `amount`, `rate`, `lines`, `no_bill_reason`, `note`, `cancel_reason` (MINOR-9) | `view_all` holders of the branch, and its own purchaser holding `purchaser.po.view` |

The purchaser's **stock figures do not update live** [DEFAULT]: the order page reads them on open, on pull-to-refresh, and when a `PURCHASER_PO` event for that PO arrives (a receipt changes it). Reason: he reads stock before he leaves; a separate stock type for him would add a second visibility rule for little use.

### 10.2 Visibility (`backend/src/platform/live/visibility.ts`)

- `LiveChange` gains `user_id: string | null` (`pg-live-source.ts` selects `user_id::text`).
- `canSeeChange`: STATION and KITCHEN never receive either type (fail closed, before anything else for these types); then `PURCHASER_PO` ⇔ same branch ∧ `change.user_id === context.userId` ∧ holds `purchaser.po.view`; `PURCHASER_PURCHASE` ⇔ same branch ∧ (holds `purchaser.purchase.view_all` ∨ (`change.user_id === context.userId` ∧ holds `purchaser.po.view`)). An Owner does not receive other users' `PURCHASER_PO` rows (he uses the PO list).
- `LIVE_TOPICS` gains both; `acceptedTopics`: `PURCHASER_PO` needs `purchaser.po.view`; `PURCHASER_PURCHASE` needs `purchaser.po.view` or `purchaser.purchase.view_all`. Frontend `lib/live.ts` gains both (not in `BASE_LIVE_TOPICS`; the purchaser shell and the Manager screens ask for them).

### 10.3 Writer (`backend/src/platform/outbox/data-change-writer.ts`)

**Queued, written at commit** (review MINOR-6). Repositories never write purchaser live rows in the middle of a transaction: they call `queuePurchaserChange(client, branchId, { kind: 'order', poId, userId, fields } | { kind: 'purchase', id, fields })` (`record-locks.ts`, kept per client like the moved stock pairs, a later entry for the same key replacing an earlier one, cleared by `clearRecordLocks`). `flushPendingLiveChanges` (called by `withTransaction` right before COMMIT, 2.4 point 7) then calls, per branch, `appendPurchaserChanges(client, branchId, { orders: { poId, userId, fields }[], purchases: { id, fields }[] })` — one named statement in the pattern of `appendPosChanges`: refuses records not marked locked (`PURCHASE_ORDER`, `PURCHASER_PURCHASE`), bumps `purchase_order.live_version` / `purchaser_purchase.live_version` with `FOR UPDATE NOWAIT`, takes each purchase's `user_id` from `purchaser_purchase.purchaser_id` in SQL (never from JS), draws the seqs, upserts (the upsert never sets `user_id` on conflict), `NOTIFY data_change`. The database guard (migration section 6) is the backstop. In an import (bulk mode) nothing here runs (imports do not touch these records). A goods receipt that links purchases (5.2) and refreshes its PO therefore writes both its `PURCHASER_PO` and `PURCHASER_PURCHASE` rows in the same flush, after every other write of the receipt. A unit test asserts that `appendPurchaserChanges` is never called outside `flushPendingLiveChanges`, and an integration test that the rows of a receipt with linked purchases carry seqs above every other `data_change` row of that transaction.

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
| Item Urdu name set / changed (9.4) | `inventory_audit` CREATE / UPDATE (existing) | item snapshot incl. `name_ur` |

Actor id, role and session id (`auth.sessionId`) on every row. Photo uploads are recorded by their own immutable row (who, when, sizes, checksum); photo views are not audited [DEFAULT].

---

## 13. Frontend

### 13.1 Shell and routes

- `lib/auth-types.ts`: role `PURCHASER`, label "Purchaser". `AuthGate`: a PURCHASER gets **`PurchaserShell`** (inside `SignedInApp`, so the notification bell and stream work): a top bar (title, bell, user menu with Logout) and a **bottom tab bar** "Orders" | "Purchases"; no sidebar. Phone-first (360 – 430 px wide), large touch targets (≥ 44 px), works on a desktop too. Owner / Manager keep the normal AppShell.
- Lazy chunk `purchaser` (`app/routes.ts`): `/buy` (My orders), `/buy/orders/:poId`, `/buy/orders/:poId/new`, `/buy/purchases`, `/buy/purchases/:id`, `/buy/purchases/:id/edit`. `HomeRedirect` sends a PURCHASER to `/buy`.
- ERP: `/purchaser-purchases` (nav "Purchaser purchases" under Purchasing, `purchaser.purchase.view_all`), PO detail tab "Purchases", the assign dialog, the receive-dialog panel.
- Texts (O-2, owner 2026-12-13: "English, item ke Urdu naam ke saath"): every label and message in **English**; each item shows its Urdu name next to the English name when it has one, in `<bdi lang="ur" dir="rtl">` (so a mixed line keeps its order), with an Urdu-capable font stack; never in an HTTP header. "Bill nahi mila" stays exactly as the owner wrote it (PKQ-14) [DEFAULT]. The full Urdu screen comes with UX-1 (the option's description), not in PUR-1. `src/features/purchaser/messages.ts` holds the texts.

### 13.2 My orders (`/buy`)

One request (8.3); live `PURCHASER_PO` (insert / update / remove when `assigned` is false or the status is final). Each card: PO number, supplier, order date, "4 of 6 lines to buy", a Draft badge when he has drafts. Empty: "No orders yet. Ask the Manager to send you a purchase order." Network failure: keep the last list, banner "Cannot reach the server. Open it again on the restaurant WiFi. List from <time>."

### 13.3 The order (`/buy/orders/:poId`)

One request (8.4). Per line: item name, its Urdu name (`<bdi lang="ur" dir="rtl">`, when set) and code, brand, pack ("Bag × 20 kg"), **to buy** large, then ordered / bought / received small; "More than ordered" chip when `over_bought`. With `prices`: "PO rate 4 500 · last 4 600 (12 Dec, Hafeez), 4 450 (2 Dec, Bazaar)". With `stock`: "Store: 80 kg" (and per store when more than one), "as of <read_at time>". Without the permission the area is simply absent (no "hidden" text). His purchases on this PO below (status chips). Buttons: **Record purchase** (sticky bottom), Pull to refresh. Live: a `PURCHASER_PO` event for this PO re-reads the order. When the server cannot be reached, the page keeps what it showed, with the banner of 13.2 — so a list opened before leaving stays readable in the bazaar as long as the tab is not reloaded (PKQ-12; no offline storage on plain HTTP).

### 13.4 Record purchase (`/buy/orders/:poId/new`, `/buy/purchases/:id/edit`)

- Fields top to bottom: **Shop** (search box over 8.5 with results as you type, 250 ms debounce; "Not in the list? Type the name" switches to a text field, kept as typed), **Date** (today by default; the picker offers only today − 2 … today and never before the PO date (O-3); a date before today shows "Back-dated: the record keeps both dates"), **Bill no.** (optional), **Cash / Credit** (segmented, Cash default), **Lines**: every PO line with quantity and rate inputs (numeric keypad, `inputmode="decimal"`); a line with an empty quantity is not sent; amount and total update locally; the PO rate or last price (when allowed) shows as a hint under the rate field, never pre-filled [DEFAULT]. **Photos**: Camera and Gallery buttons, up to 4 thumbnails with spinner / Retry / remove (7.2). **"Bill nahi mila"** checkbox; when ticked a required reason field ("Reason"). **Note** (optional; "Another brand or pack? Write it here"). Client-side checks refuse the same characters as the server (POS text rules, MINOR-10) with the field named.
- Buttons: **Save purchase** (primary; `submit: true`) and **Save draft**. Disabled while photos upload; client-side checks mirror 6.2 (shop, ≥ 1 line, photo or reason) with inline messages; server errors mapped by code (`PO_CHANGED` → reload the order, keep entered quantities by pack, show "The order was changed. Please check it again."; `PURCHASE_DATE_INVALID` on a draft → "This draft is older than 2 days. Discard it and record the purchase again." with a Discard button (O-3); `PHOTO_ATTACH_LIMIT` → "Too many photos on this draft. Discard it and start again.").
- Over-buy: before saving, when any line would make bought > ordered: confirm "More than ordered: <item> 12 of 10. Save anyway?".
- Retry safety: one `Idempotency-Key` per form (and per photo), created when the form opens, kept until success (`newIdempotencyKey()` from `stock/receiving/idempotency.ts`, moved to `lib/` for both).
- **Survives the idle logout**: the form (fields, line inputs, photo ids, keys) is kept in `sessionStorage` (`lib/safe-storage.ts`) under `itp.pur1.form.<poId|purchaseId>` on every change and restored after he logs in again; cleared on success. Uploaded photos are re-shown from the server (he may open his own).
- After success: toast "Saved: PUR-000123", back to the order.

### 13.5 My purchases (`/buy/purchases`, `/buy/purchases/:id`)

List (8.12 `scope=mine`, paged 50) with status chips: Draft (grey), Submitted "Waiting for store" (amber), Received (green), Cancelled (struck); each row shows the purchase date and, when `back_dated`, a "Back-dated" chip with the submit date. Live `PURCHASER_PURCHASE` (own rows) turns Submitted into Received while he watches. Detail: lines, photos (tap to enlarge), shop, bill no., "Bill nahi mila" reason, receipt info when received. Actions: Edit / Discard (draft), Cancel with reason (submitted).

### 13.6 Manager: Purchaser purchases (`/purchaser-purchases`)

Tiles from `summary=true`: **To receive** (submitted), **No bill (30 days)**, **Typed shop (30 days)** — each tile sets its filter. Filters: status, purchaser, PO, date range, "No bill" only, "Typed shop" only, search. Rows: number, purchase date and submit date (a **Back-dated** chip when `back_dated`, O-3), purchaser, shop (typed shown in italics with "not in list"), PO, total, status, a red **No bill** badge. Detail drawer: lines with matching, photos (lazy, blob URLs, tap to zoom), "Bill nahi mila" reason (highlighted), note, receipt link. Actions (`manage`): **Link to receipt** (picker over the PO's receipts and recent direct receipts), **Cancel** (reason). Live `PURCHASER_PURCHASE`.

### 13.7 PO screens and receiving (Inventory frontend)

- PO list: column "Purchaser", filter "Assigned to" (anyone / nobody / a name).
- PO detail: "Purchaser: Aslam (since 13 Dec 10:20)" with **Assign / Change / Remove** (`po.assign`; picker from 8.14; Remove asks for confirmation). Tab **Purchases** (`view_all`): matching table (6.6) and purchase cards with photos (8.12 `purchase-orders/:poId`). Edit warns when purchaser entries exist.
- PO create form: optional "Purchaser" picker (only with `po.assign`).
- Receive goods dialog (`features/stock/receiving/ReceiveGoodsDialog.tsx`): with a PO chosen and `receipt.create`, the "Purchaser entries" panel with the bill photo thumbnails (O-1; blob URLs as 13.8), **every entry unticked** until the Store Keeper ticks it (MINOR-8), and the per-line "Purchaser: qty @ rate · difference" hints of 6.4; sends `purchaser_purchase_ids` = the ticked ones.
- Item screen: the optional "Urdu name" field (9.4). `?purchase_order_id=` on `/receiving` opens it with that PO.
- Users: role "Purchaser". Roles & permissions: PURCHASER column, the new group "Purchaser" and "Purchaser purchases".

### 13.8 Photos in the browser

`src/features/purchaser/photo-pipeline.ts` (7.2), `photo-url.ts` (authenticated fetch with `cache: 'no-store'` → object URL, an in-memory cache of at most 30, revoked on unmount / logout; nothing is kept by the browser's HTTP cache, 7.5). Thumbnails are the same image scaled by CSS (no server thumbnails).

---

## 14. Acceptance tests and speed

### 14.1 Database (done here, 2.6; to become `purchaser-pur1-db-postgres.test.ts`)

1. The cases of 2.6 points 3 – 5 (revision 2) and revision 1's refusals, the Down refusals and exact restore, the runtime-role flow, the lock cases of point 4 (two pool clients), schema isolation.
2. **Every value the code uses exists after all migrations** (review MAJOR-4): after `runAuthoritativeMigrate` of the whole directory, read each value list from `pg_constraint` and assert that it contains every value the code writes, taken **from the code's own constants** (not retyped): `ROLES` (`app_user_role_check`, `role_permission_role_check`), the PO audit actions, `LIVE_TOPICS` / the data-change entity types, the outbox and notification entity types of every event definition, and — **per (table, column)**, not grouped by constraint name (re-check X-1) — that every single-column CHECK on a column named `%_role` that allows CASHIER allows PURCHASER, naming each failing `table.column`. It runs on main after every merge, so a later migration that re-writes a list from a fixed text (dropping a PUR-1 value, or PUR-1 dropping another slice's) fails it. The SQL used here is in 2.6 point 6.
3. A unit test that the migration directory is ordered as node-pg-migrate reads it and that no script or test passes `--check-order false`.
4. Revision 3 database cases (2.6 points 3 – 5): the live-row allowlists (N-6), READ COMMITTED only for photo upload and attach (N-2: REPEATABLE READ and SERIALIZABLE refused), the PO order-date lock with its two lock orders (N-7), and the Down scan over every `%_role` column (X-1), including a role column of another slice without a CHECK.

### 14.2 Backend (vitest; integration against `TEST_DATABASE_URL` in a per-run schema)

1. Two purchasers: each `GET /orders` lists only his POs; the other's PO id answers 404 on every purchaser route; an unassigned PO leaves the list (live event with `assigned: false` and only the PO id, received within 1 second).
2. **Contract test over every purchaser route and live type** (MODULE-BOUNDARIES): with and without `purchaser.stock.view` / `purchaser.price.view` (role default, and Owner DENY override taking effect on the next request): without the code the `stock` / `prices` keys are absent everywhere and no answer or event contains a balance or a system price; with it, exactly the store balances (STORE + its freezers; a KITCHEN balance never appears) and their total, and the last two receipt rates with dates plus the PO rate. His own entered rates appear in his purchases either way.
3. Record with shop from list + 2 lines + photo → `201`, number, SUBMITTED, total = sum; PO page (`view_all`) shows it with the photo; **stock movements and purchase records unchanged** (counted before / after).
4. Refusals: no photo and no tick → `409 PHOTO_REQUIRED`; tick without reason → `400 NO_BILL_REASON_REQUIRED`; tick with reason and no photo → `201` and listed under `no_bill=true`; line of another PO → `400`; same PO line twice → `400`; PO cancelled → `409 PO_NOT_OPEN`.
4a. **Dates (O-3)**: submit dated today, yesterday and 2 days ago → `201`, `back_dated` false / true / true, both dates in the answer, the Manager list and the live row; 3 days ago and tomorrow → `400 PURCHASE_DATE_INVALID` with `earliest` / `latest`; before the PO's order date → `400`; a draft saved with a date that later falls out of the window → submit `400`, discard `200`, a new purchase with an allowed date `201` (the window is measured at submit: tests set the date relative to the database's Asia/Karachi today).
4b. **Text (MINOR-10)**: shop name, bill no., reason, note, cancel reason and `search` with U+202E, U+2066, U+0000 – U+001F, U+2028, a zero-width space, U+FFF9 → `400 VALIDATION_ERROR` naming the field; Urdu text with ZWNJ / RLM inside → accepted.
4c. **Draft save (MINOR-5)**: after the PO is reassigned → `404 PURCHASE_ORDER_NOT_FOUND`; after it is cancelled or closed → `409 PO_NOT_OPEN`; discard still works.
4d. **Dates and the PO date (N-7)**: the service takes "today" from `SELECT (now() AT TIME ZONE 'Asia/Karachi')::date` on the submit's own transaction client (checked by a spy on the query) and the API and trigger never disagree (a submit whose date is the API's today passes the trigger); a PO dated tomorrow → `400 PURCHASE_DATE_INVALID` with `reason: 'PO_NOT_STARTED'` and the message naming the PO date; a PATCH changing the order date of a PO with a SUBMITTED or RECEIVED purchase → `409 PO_DATE_LOCKED`; with only drafts or only cancelled purchases → `200`.
5. One PO line bought at two shops: "bought so far" is the sum; buying more than ordered is saved and `over_bought` is true.
6. Typed shop: stored as typed, no supplier row created, `typed_shop=true` filter finds it; a list shop other than the PO's supplier: saved; in both cases a receipt still requires the PO's supplier (existing rule).
7. Retry: same `Idempotency-Key` + same body → one purchase, `200` replay; different body → `409`. Photo upload replay → same id; different bytes → `409`.
8. Drafts: create draft without shop / photo; save with `revision` → `revision + 1`; stale revision → `409 PURCHASE_STALE`; submit → SUBMITTED; draft not visible to a Manager, not counted, no live row, no notification; PO edited after the draft → `409 PO_CHANGED` with current lines.
9. Cancel: own submitted with reason → CANCELLED, not counted; without reason → `400`; after RECEIVED → `409`; Manager cancels another's submitted purchase; a Manager cannot see a draft (404).
10. Receipt link: receive against the PO with `purchaser_purchase_ids` = [A] → A RECEIVED with the receipt id, B still SUBMITTED; the receipt's stock movement and purchase record exactly as before; ids of another PO / a draft / a cancelled one → `409 PURCHASE_NOT_RECEIVABLE` and **no receipt written**; ids on a direct receipt → `400 PURCHASER_LINK_NEEDS_PO`; receipt replay with the same key → same receipt, no double link.
11. Manager link: to a receipt of the same PO and to a direct receipt → RECEIVED (`MANAGER_LINK`); to a receipt of another PO → `409 RECEIPT_NOT_LINKABLE`.
12. Photos: a GIF, a text file named `.jpg`, a truncated JPEG, an animated WebP → refused with the right code; a 5 MiB + 1 body → `413` and the handler never ran; without `purchaser.purchase.record` → `403` before the body is read; `application/json` and an empty body to the photo route → `415` from the photo plugin (MINOR-2); JPEG with EXIF GPS + Orientation 6 → stored file has no GPS / XMP / comment, keeps Orientation 6 in the 36-byte APP1 right after SOI / APP0, keeps APP2 ICC_PROFILE, ends at the first EOI, and `sha256` of the file on disk equals the row; PNG with tEXt / eXIf → removed, CRCs valid; response headers of 7.5 with `Cache-Control: no-store` and **no** `ETag` (an `If-None-Match` gets `200`, never `304`, MINOR-1); storage folder missing → photo routes `503`, other routes fine.
12a. **Caps (MAJOR-1)**: the 13th photo in 24 h not in the current revision of a submitted / received purchase → `409 TOO_MANY_UNUSED_PHOTOS`, counting drafts' photos and photos removed by a draft save, not counting photos of submitted purchases; a draft saved many times cannot attach a 9th photo (`409 PHOTO_ATTACH_LIMIT`); 150 MiB of originals in 24 h, then one more upload → `409 PHOTO_DAILY_LIMIT`; free space below 5 GiB (statfs stubbed) → `507`; three uploads at once → one `429 PHOTO_RATE_LIMITED` with `Retry-After: 1`, and after an aborted upload the slot is free again.
12b. **Who opens a photo (O-1, MAJOR-5, MINOR-12)**, one row per case, each `200` or `404`: uploader with `purchaser.po.view` 200 (any state), uploader whose `purchaser.po.view` an Owner denied 404; Manager (`view_all`) 200 for a current-revision photo of a SUBMITTED, a RECEIVED and a cancelled-after-submit purchase, 404 for a photo removed by a draft save and for a draft's photo; Store Keeper with `receipt.create` 200 for a current-revision photo of a SUBMITTED purchase of his branch on an ISSUED and on a PARTIALLY_RECEIVED PO; 404 for him after the purchase is RECEIVED, after it is cancelled, after the PO is closed or cancelled, for a removed photo, for a draft's photo, for another branch's photo; a KITCHEN and a STATION login granted `receipt.create` 404; a Store Keeper without `receipt.create` 404; another purchaser 404; `GET …/receivable` lists exactly the current-revision photo ids and positions.
12c. **Slow uploads (N-1)**: with the deadline set to 1 s in the test, two uploads that send their headers and then stall (one silent, one trickling a byte every 100 ms) hold both server slots; a third user gets `429`, the stalled user's second upload gets `429`; after the deadline both sockets are closed, the slots are free (in-flight counters 0), and the third user's upload then succeeds — so two slow uploads never block a third beyond the deadline.
12d. **Integrity (N-4)**: a stored file changed on disk after upload → `GET /photos/:id` answers `500 PHOTO_INTEGRITY`, no image bytes, one error log line with the id and both hashes, and `photo_integrity.mismatches` = 1 in the health details; an unchanged file → 200 (the hash is checked on every serve).
12e. **Health (N-8)**: a photo folder where files can be created but `_probe` is read-only → `photo_storage: "not_writable"`; a reparse point as the folder → `unsafe`; the probe leaves no file behind.
13. Assignment: only Owner / Manager (`po.assign`); to a Store Keeper → `409 PURCHASER_NOT_ASSIGNABLE`; on a final PO → `409 PO_NOT_OPEN`; audit ASSIGN / UNASSIGN; `po.assigned` notification only to the assignee; create with `assigned_purchaser_id` without `po.assign` → `403`.
14. Notifications: `purchaser.purchase_submitted` reaches `receipt.create` holders (not the purchaser, not a Cashier), text has no amount or reason; "No bill" appears in the body.
15. Live: `PURCHASER_PURCHASE` reaches `view_all` holders and the own purchaser, not another purchaser, never a Kitchen or Station login; a `data_change` row for a former assignee holds only the PO id; **no `PURCHASER_PURCHASE` row ever has a `total`, `amount`, `rate`, `lines`, `no_bill_reason`, `note` or `cancel_reason` key** (MINOR-9: checked over every row written by tests 3 – 11, and the database refuses such a row); purchaser live rows are written only at commit (MINOR-6, 10.3).
15a. **Urdu name (O-2)**: an item with `name_ur` → `item_name_ur` in `GET /orders/:id`, `GET /purchases/:id` and the PO Purchases tab; null without it; never in a response header (the photo `Content-Disposition` stays ASCII); item create / PATCH with refused characters → `400`; the item audit carries it.
16. Role: a PURCHASER login gets a STANDARD session (30 min idle); Owner can block price / stock per person; the permission matrix lists PURCHASER.
17. Regression: the existing goods receipt, PO, permission, live data and notification suites pass unchanged (apart from additive fields).

### 14.3 Frontend (vitest + Testing Library, `fetch` stubbed)

PurchaserShell for role PURCHASER (bottom tabs, no sidebar); My orders renders and applies `PURCHASER_PO` events (remove on `assigned: false`); the order page shows stock / prices only when the answer has them and never shows a placeholder otherwise; the form blocks Save without photo or tick, requires the reason with the tick, confirms over-buy, sends one Idempotency-Key per form and keeps it on retry, restores from sessionStorage after a simulated re-login, maps `PO_CHANGED`; photo pipeline: re-encode path (canvas mocked), fallback upload of an allowed original, refusal message for an undecodable HEIC, automatic retry after `429`; the Urdu item name rendered inside `<bdi lang="ur" dir="rtl">` and absent when null; the date picker allows only today − 2 … today (not before the PO date) and the Back-dated note; the "Back-dated" chip in My purchases and the Manager list; Manager list filters and the "No bill" badge; receive dialog: **entries unticked by default**, ticking adds the id, unticking removes it, photo thumbnails shown, difference hint; item screen Urdu name field; assign dialog.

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
| Owns | `backend/migrations/202612170010_purchaser_pur1.sql` (copy 2.2 exactly; renumbered above main's highest if another slice's migration lands first, 2.2), `scripts/runtime-grants.sql` (2.3); `src/purchaser/**` (api incl. the photo plugin of 7.1, application, domain incl. `image-meta.ts` and its fixtures and event schemas, persistence incl. `receipt-link.ts`, photo storage, upload limits); `src/platform/text/plain-text.ts` (the POS text rules moved, re-exported by `pos/domain/schemas.ts` / `order-schemas.ts`, 5); `src/inventory/contracts/purchaser-reads.ts`, `src/inventory/application/po-receipt-link-port.ts`, PO domain / repository / service / routes (9.1, 9.2), goods receipt domain / repository (9.3), item domain / repository / routes and import untouched except `name_ur` (9.4), `domain/events.ts` (`po.assigned`); `src/platform/outbox/{data-change-writer,record-locks,live-flush,outbox-writer}.ts`, `src/platform/live/{visibility,pg-live-source}.ts`, health details (photo storage probe and integrity flag, 7.4); `src/notifications/domain/templates.ts`, worker `recipientFact`; `src/identity/domain/{permissions,user}.ts`, permission service; `app.ts` / `server.ts` wiring and `PURCHASER_PHOTO_*` config; tests 14.1, 14.2; `docs/reference/*` regenerated; deploy scripts and BACKUP-RESTORE.md / LOCAL-SERVER.md (7.7) | `src/features/purchaser/**` (types copied from 8.2, api, messages, photo pipeline, photo URL cache, form store, pages 13.2 – 13.6, `PurchaserShell`); `App.tsx`, `app/routes.ts`, `app/shell/{nav-items,HomeRedirect}.ts(x)`; `lib/{auth-types,live}.ts`, `lib/idempotency.ts` (moved); `features/purchasing/purchase-orders/*` (13.7); `features/stock/receiving/ReceiveGoodsDialog.tsx` (+ api); the item screen's Urdu name field (9.4); users and permissions screens (role); tests 14.3 |
| Must not touch | frontend | backend, migrations |
| Works against | the database and this contract | this contract with `fetch` stubs (8.2 types are the agreement) |

Order and checkpoints: (1) Backend lands the migration, grants, catalog and the read routes 8.3 – 8.5 first (the frontend can then run against a real server); (2) both agree the types file byte for byte with 8.2 (any change goes into this contract first); (3) integration on `feat/pur-1`: Master merges BE then FE; QA runs 14.1 – 14.4; Security reviews the build: photo upload / stripping / serving, folder rights, user-scoped live data, the named-recipient notification and the receipt port (16 M-6). **Migration order** (2.2): POS-4 `202612150010` and POS-5 `202612160010` come before this one; whichever slice lands second renumbers above main's highest at merge time; never `--check-order false`.

---

## 16. Open points (each with the default used in this contract)

### 16.1 Owner

O-1, O-2 and O-3 — numbered **PKQ-77, PKQ-78, PKQ-79** (alias "PUR-1 O-1 … O-3") — were **answered on 2026-12-13** (section 0, exact words). The questions as asked replaced the drafts of revision 1:

| Id | Asked (exact) | Picked | Now in this contract |
|---|---|---|---|
| ~~PKQ-77~~ (PUR-1 O-1) | "Store Keeper maal receive karte waqt purchaser ke bill ki photo dekh sake?" | "Haan, sirf us PO ki (Recommended)" — "Maal ginte waqt bill se milana aasaan." | 7.5 rule 3, 8.13, 13.7 (the revision-1 default "No" is replaced) |
| ~~PKQ-78~~ (PUR-1 O-2) | "Purchaser ki phone screens kis zabaan mein hon?" | "English, item ke Urdu naam ke saath (Recommended)" — "Poori Urdu screen naye design (UX-1) ke saath." | 9.4, 13.1 (the revision-1 default "Roman Urdu helper lines" is replaced) |
| ~~PKQ-79~~ (PUR-1 O-3) | "Purchaser pichle din ki khareedari aaj darj kar sake (agar kal entry bhool gaya)?" | "Haan, sirf 1-2 din purani (Recommended)" — "Asal date likhe; record mein dono dates." | 6.1, 6.2 point 5, 8.2 `back_dated`, 13.4 – 13.6 (the revision-1 default "from the PO date to today" is replaced) |

PKQ-15 and PKQ-16 stay open for PUR-2 (plan B.10). No new owner question is raised by this revision (see M-10 for a point the Master may take to him).

### 16.2 Master / architecture

| Id | Point | Default / recommendation |
|---|---|---|
| ~~M-1~~ | MODULE-BOUNDARIES.md: Inventory read contracts 1c and 5; the receipt link port (Inventory → Purchaser, in-transaction); Inventory writes the `PURCHASER_PO` live row; event `po.assigned` is Inventory's (5.4) | **Accepted** by the Master (review MINOR-7) and recorded in MODULE-BOUNDARIES.md in this revision; the non-atomic fallback is dropped |
| M-2 | Statuses DRAFT / SUBMITTED / RECEIVED / CANCELLED instead of the plan's RECORDED / CANCELLED (1.3) | As here |
| M-3 | Notification kinds INFO (plan: ACTION) and the event name `po.assigned` | As here; ACTION can be added later with resolve events (PO final / unassigned; purchase received / cancelled) |
| M-4 | Photo limit 5 MiB and 4 per revision (plan: 2 MB); 8 attached per purchase; 150 MiB per uploader per 24 h; 5 GiB free-space floor (review MAJOR-1) | As here (Master's values) |
| M-5 | Photos never attached to a purchase are kept forever (never deleted) | Keep in PUR-1; a later "unused photos older than 30 days" clean-up needs the delete right the API account does not have (7.7) — an Owner-run script if ever needed |
| M-6 | Security / Review of the **build** before merge: raw-body upload and the photo plugin, the metadata stripper against its fixtures, serving headers and the photo access rule, folder rights, user-scoped live data, named-recipient notification, the receipt port | Required (the design review of 734701a is done, 17) |
| ~~M-7~~ | Migration order with POS-4 / POS-5 (2.2) | Decided (MAJOR-4): `202612170010`; whichever slice lands second renumbers above main's highest; values test 14.1 item 2 |
| M-8 | The purchaser's stock is not live (10.1) | As here |
| M-9 | Rate fields are not pre-filled from the PO or last price (13.4) | Hint only, so a typed rate is always his own |
| M-10 | A purchase made **more than 2 days** before he enters it cannot carry its real date (O-3 allows 1 – 2 days); his draft out of the window is discarded and entered again (Master), but a re-entry must also be within the window | DEFAULT: the app refuses such a date; the goods still reach stock through the Store Keeper's receipt, and the Manager sees from the receipt that no purchaser entry matches it (PUR-2 matching). If the owner wants such late entries, the Master asks him (e.g. "Manager ki ijazat se purani date") — not built in PUR-1 |
| M-11 | Upload concurrency is server-wide (2 at a time) | As the Master decided; with 1 – 3 purchasers a third upload waits about a second (the client retries `429` by itself, 7.2) |
| M-12 | DEFAULTs added in revision 2: the JPEG colour profile (APP2 ICC_PROFILE) is kept (7.3 d); the item import gets a `name_ur` column later, not in PUR-1 (9.4); "Bill nahi mila" keeps the owner's words on English screens (13.1) | As here |
| ~~M-13~~ | Re-check N-7 needs the PO edit to know whether a submitted purchaser purchase exists: a second method `hasSubmittedPurchases` on the same Inventory-defined, Purchaser-implemented port (5.2), recorded in MODULE-BOUNDARIES.md with the port; Inventory still reads no Purchaser table (the trigger is the backstop) | **Confirmed** by the Master 2026-12-13; marked confirmed in MODULE-BOUNDARIES.md |

---

## 17. Security design review of 734701a — how each finding is applied

The independent Security / Design review of revision 1 (734701a) answered **PASS WITH NOTES**. Each finding, the Master's decision, and where this revision applies it ("tested" = run on PostgreSQL / Fastify here, 2.6; "specified" = a build obligation with its test in 14):

| Finding | Master's decision | Applied in | Status |
|---|---|---|---|
| **MAJOR-1** The disk caps could be bypassed through draft saves: each save could attach new photos, and only photos "attached to no purchase" counted as unused | (a) the attach trigger refuses when the purchase already has 8 attached photos (any revision); (b) every photo not in the current revision of a SUBMITTED / RECEIVED purchase counts against `PURCHASER_PHOTO_MAX_UNUSED`; (c) 150 MiB of originals per user per 24 h, checked in SQL; (d) `PURCHASER_PHOTO_MIN_FREE_BYTES` = 5 GiB | 2.2 `purchaser_guard_photo` (8 attached, row locked; 150 MiB with a per-uploader lock), index `purchaser_photo_uploader_idx`; 2.4; 7.3 step 5 (unused query, daily sum, 5 GiB); 7.6; 8.15 `PHOTO_ATTACH_LIMIT`, `PHOTO_DAILY_LIMIT`; 14.2 item 12a | Tested (SQL, locks, queries); API specified |
| **MAJOR-2** NTFS rights: `(R,W)` for LOCAL SERVICE lets the owner of a file re-permission it (implicit WRITE_DAC) and W includes rights beyond creating; the backup mirror could be overwritten with a changed file; "even a compromised API cannot remove bill photos" over-promised | Helper granting LOCAL SERVICE ReadAndExecute, CreateFiles, CreateDirectories, WriteData, AppendData, WriteAttributes on (OI)(CI) plus an inherited OWNER RIGHTS (S-1-3-4) entry with the same rights; robocopy `/E /XC /XN /XO` for the backup mirror and the USB copy; restore test checks SHA-256 (7 days + a rotating seventh); guarantee reworded; the Master verifies on the server PC | 7.7 points 1 – 5 (`Set-ItpPhotoFolderAcl`, robocopy flags, restore-test hashing — every photo since revision 3, N-3 —, the reworded guarantee, the Master's check) | Specified; **not run on Windows here** (18) |
| **MAJOR-3** The metadata stripper was under-specified (where to stop, how to read the scan, bad lengths, unknown markers, orientation parsing bounds and placement, segment count, fixtures, counters) and uploads were not limited in parallel | All of (a) – (i) exactly; at most 2 uploads processed at once → `429 PHOTO_RATE_LIMITED`; APP2 ICC_PROFILE kept (DEFAULT) | 7.3 step 1 (separate hourly and concurrency limits, slot release), step 3 (a) – (i); 7.2 point 4 (client retry); 7.6; 14.2 item 12, 12a | Concurrency behaviour probed on Fastify; stripper specified (not written) |
| **MAJOR-4** Migration order with POS-5 depended on merge luck, and a later migration that re-writes a shared list from a fixed text would silently drop PUR-1 values | Renumber to `202612170010` (after POS-4 `202612150010` and POS-5 `202612160010`); shared lists only widened relative to the current list; a DB test that every value the code uses exists after all migrations; never `--check-order false`; whichever slice lands second renumbers above main's highest at merge time | 2.2 (number, intro, header comments); 14.1 items 2 – 3; 15; 16.2 M-7 | Tested with POS-4's real migration applied first (Up, Down exact restore, values test and its negative check) |
| **MAJOR-5** The Store Keeper's photo access (after O-1) and the `view_all` rule did not say which revision's photos, which states, or what happens after receipt | `receipt.create`; role not KITCHEN / STATION; photo in the current revision; purchase SUBMITTED in the caller's branch; PO ISSUED or PARTIALLY_RECEIVED; 404 after RECEIVED / cancel; `ReceivablePurchases.purchases[]` gains `photos {id, position}` (current revision); the same current-revision rule for `view_all` holders; tests listed | 0 (O-1), 4.2, 4.3, 7.5 (three rules, reference query), 8.2, 8.13 (query), 13.7, 14.2 item 12b | Access query and rule tested on fixtures |
| **MINOR-1** `Cache-Control: private, max-age=86400, immutable` and ETag / 304 leave bill photos in browser caches | `Cache-Control: no-store`, no ETag / 304 | 7.5 headers; 13.8 (`cache: 'no-store'`); 14.2 item 12 | Specified |
| **MINOR-2** The photo plugin inherited the app's JSON / text parsers and error handler | Remove inherited parsers; refuse a non-Buffer body with 415; own error handler | 7.1 | Probed on Fastify 5.12.5 |
| **MINOR-3** Nothing tied the file extension to the stored type | CHECK: extension matches `media_type` | 2.2 `purchaser_photo_extension_is_type` | Tested |
| **MINOR-4** The triggers read the PO without a lock, so a concurrent PO change could slip between check and commit | FOR SHARE on PO reads in the triggers | 2.2 insert, draft-save and submit branches; 2.4 point 1 | Tested (three lock cases) |
| **MINOR-5** A draft could be saved on a PO no longer assigned to him or no longer open | Save requires the PO assigned to him and open (404 / `PO_NOT_OPEN`), also in the database | 2.2 draft-save branch; 3; 6.1; 8.9; 14.2 item 4c | Tested (DB) |
| **MINOR-6** Purchaser live rows were written mid-transaction, so in a receipt the seq was drawn before later writes | Queue the rows and write them at commit in `flushPendingLiveChanges` | 2.4 point 7; 5.2; 9.2; 10.3 (with two tests) | Specified |
| **MINOR-7** The receipt port needed the Master's acceptance; the fallback was not atomic | Port accepted (Inventory receipt calls the Purchaser link port in the same transaction); MODULE-BOUNDARIES additions M-1 recorded in this commit (contracts 1c and 5, the receipt → Purchaser link hook, Inventory PO transactions writing `PURCHASER_PO` rows, `po.assigned` an Inventory event); fallback dropped | 1.3; 5.2; 5.4; 16.2 M-1; `docs/architecture/MODULE-BOUNDARIES.md` (Purchaser and Inventory records) | Done (documentation) |
| **MINOR-8** Entries ticked by default could mark purchases RECEIVED whose goods did not come | Unticked by default; the Store Keeper ticks what actually arrived | 6.4 points 2 – 3; 13.7; 14.3 | Specified |
| **MINOR-9** Nothing asserted that the purchase live row never carries amounts or reasons | A test that `PURCHASER_PURCHASE` rows have no `total` / `rate` / `no_bill_reason` keys | 10.1; 14.2 item 15; plus a database backstop in `platform_guard_data_change_user` (also `amount`, `lines`, `note`, `cancel_reason`) | Tested (DB backstop); API test specified |
| **MINOR-10** Free text could carry control or bidi-override characters (spoofed shop names, reasons) | Refuse them in every free-text field, reusing the POS text rules | 5 (rules moved to Platform), 6.2 point 4, 9.4, 13.4; 2.2 CHECKs `purchaser_purchase_plain_text`, `item_master_name_ur_text`; 14.2 item 4b | DB CHECKs tested; API specified |
| **MINOR-11** The Down's hard-coded list of audit tables misses tables added by later migrations | Build the list from the database | 2.2 Down (every table of the schema with an `actor_role` column; at least 20 expected) | Tested (A and B) |
| **MINOR-12** The uploader could open his photos without `purchaser.po.view` (e.g. after an Owner blocked him) | Uploader access also needs `purchaser.po.view` | 4.3; 7.5 rule 1; 14.2 item 12b | Specified |
| Owner O-2 (implementation) | Nullable `item_master.name_ur` (trimmed, 1 – 120, POS text rules), runtime grants, editable on the item screen (import column later, DEFAULT), `item_name_ur` in contracts 1b / 1c, `<bdi lang="ur" dir="rtl">`, never in headers | 2.2 section 2b and Down; 2.3; 5.1; 8.2; 9.4; 12; 13 | Tested (DB, grants, contract 1b read) |
| Owner O-3 (implementation) | `purchased_on` between Karachi today − 2 and today (API `PURCHASE_DATE_INVALID` + submit trigger; window measured at submit); keep the PO order-date floor; an out-of-window draft is cancelled and re-entered (Manager sees it); show `purchased_on` and `submitted_at` with a "Back-dated" mark | 2.2 submit branch; 3; 6.1; 6.2; 8.2 `back_dated`; 10.1; 13.4 – 13.6; 14.2 item 4a; 16.2 M-10 | Tested (DB window and floor) |

---

## 18. What was verified here and what was not

Verified in revision 3 (2.6, revision 3): every changed SQL block on PostgreSQL 16.15 — Up, Down with byte-identical schema restore and identical seeds, Up again, on the 30 repository migrations, with POS-4's real migration first, and with POS-4 and RCP-1 (7616c98) first; 118 functional cases and 8 lock cases on all three; the Down refusals including a non-audit RCP-1 role column and a role column without a CHECK; the per-(table, column) values test and its negative check; schema isolation; the reference reads; a Fastify 5.12.5 probe of the upload deadline and the per-user / server in-flight limits over real sockets. Revision 2's and revision 1's checks stand for the blocks they cover.

Not verified: the final POS-5 and RCP-1 migrations as merged (tested with POS-5's committed contract at 8ebc0a6 and RCP-1 revision 2 at 3faa6fa; repeat the 2.6 runs if either changes before merge); the speed targets (14.4) on a real data volume; the metadata stripper and its fixtures (specified, not written); the API layer (routes, the access rule, the integrity check on serve, the live-row queue and flush, the port's two methods, the notification worker's `recipientFact`) — specified, not written; camera / gallery / HEIC behaviour on real phones over plain HTTP; **the PowerShell changes (7.7) on Windows** — the NTFS rights of `Set-ItpPhotoFolderAcl` and of `_probe`, the reparse-point checks, robocopy `/XC /XN /XO /XD _probe`, the restore test's full hashing time, the restore step that replaces changed files — the Backend agent runs `deploy/local-server/test/check-powershell.mjs` and **the Master verifies on the server PC**; right-to-left rendering of the Urdu names in a real browser.

---

## 19. Re-check of 084c1bd — how each note is applied

The independent re-check of revision 2 (084c1bd) answered **PASS WITH NOTES**: every finding of 734701a fixed, with the notes below. Each note, the Master's decision, and where revision 3 applies it ("tested" = run here, 2.6 revision 3; "specified" = a build obligation with its test in 14):

| Note | Master's decision | Applied in | Status |
|---|---|---|---|
| **X-1** Role lists: section 1 widened only CHECKs named `*_actor_role_check`; other role lists that accept a Cashier (RCP-1's `proposed_role`, `decided_role`, `recorded_role`) would refuse a Purchaser, and the Down scan and values test missed them | Select every single-column CHECK on a column named `%_role` containing CASHIER (Down: PURCHASER), by `pg_attribute` on `conkey[1]`; Down's Purchaser-row scan uses the same column set; the values test checks every role column per (table, column). Merge order POS-4 → POS-5 → RCP-1 `202612160030` → PUR-1 `202612170010`; test with RCP-1's §2.2 (its revision if landed, else 7616c98) | 2.2 section 1 and Down (the scan reads every `%_role` column — a superset of the constraint set, so a role column without a CHECK is covered); 2.2 intro; 14.1 items 2 and 4 | Tested on A, B and C (C with RCP-1 at 7616c98: 27 lists widened, Down exact, a Purchaser row in `production_batch.recorded_role` and in a CHECK-less role column refused, negative values check); then on C′ (RCP-1 revision 2, 3faa6fa) and D (POS-4 → POS-5 8ebc0a6 → RCP-1 3faa6fa → PUR-1): all green, no change needed (2.6, revision 3 addendum) |
| **N-1** A slow body could hold an upload slot indefinitely | Body deadline 60 s (`request.raw.setTimeout(60000, destroy)` in `onRequest`, slot freed through `onRequestAbort` / `onResponse`) and at most 1 upload in flight per user (`429 PHOTO_RATE_LIMITED`); test that two slow uploads don't block a third after the deadline | 7.3 step 1 (with an **absolute** timer as well: `request.raw.setTimeout` alone is an idle timeout that a trickling client defeats, as the probe showed); 7.6; 8.15; 3; 14.2 item 12c | Probed on Fastify 5.12.5 over real sockets (both slow uploads cut at the deadline, slots freed, third upload 200) |
| **N-2** The photo trigger's 24-hour sum and attach count are exact only in READ COMMITTED | The trigger raises unless `transaction_isolation = 'read committed'` (both branches); test | 2.2 `purchaser_guard_photo`; 2.4; 7.3 step 4; 14.1 item 4 | Tested (REPEATABLE READ and SERIALIZABLE refused for upload; REPEATABLE READ refused for attach; READ COMMITTED allowed) |
| **N-3** The restore test hashed only a rotating seventh of the older photos, so "every photo fully checked once a week" held only if the test ran every day | Hash **every** photo on every run; fix the claim | 7.7 point 3; 17 (MAJOR-2 row annotated) | Specified (not run on Windows) |
| **N-4** A changed live file was caught only by the restore test, and restore never repaired it | Compare SHA-256 when serving (mismatch → `500 PHOTO_INTEGRITY` + log; Owner notification if cheap, else log only; DEFAULT log + health flag); the restore step replaces any live file whose hash differs from its row | 7.5 (checksum on every serve), 7.4 (health flag), 7.7 point 4 (replace from a matching copy, old file moved aside), 8.15, 3, 14.2 item 12d | Specified; DEFAULT taken: log + health flag (an Owner notification needs a new event and is not cheap in PUR-1) |
| **N-5** Stripper details: JFIF thumbnails, JFXX, WebP image-chunk rules, the orientation placement wording, the `FF FF` fill wording, which SOFs | JFIF kept with the thumbnail forced to 0 (16-byte length), JFXX dropped; WebP exactly one VP8 / VP8L (ALPH only with VP8 under VP8X), a second image chunk refused; (f) placement as stated; (b) `FF FF` fill wording; only SOF0 – SOF2 | 7.3 step 3 (b), (d), (f), (h) | Specified (fixtures listed) |
| **N-6** The live-row backstop was a deny-list | Allowlists: the exact key sets of 10.1 for `PURCHASER_PURCHASE` and for the assignee's `PURCHASER_PO` (the former assignee's set was already fixed); nested objects refused | 2.2 `platform_guard_data_change_user` (exact sets for all three row kinds, scalars only, collation-independent: "has every key and nothing else"); 10.1; 3 | Tested (18 live cases) |
| **N-7** "Today" in the API and in the trigger could differ (different clocks or transactions); a PO dated in the future gave an empty window with a confusing message; moving a PO's order date later could put submitted purchases before it | API reads `(now() AT TIME ZONE 'Asia/Karachi')::date` in the same transaction; an empty window gets "This PO starts on <date>; record purchases from that day"; a PO PATCH of `order_date` is refused once any purchase against it is SUBMITTED (`409 PO_DATE_LOCKED`) | 6.2 point 5; 6.7; 8.15; 9.1; 5.2 (`hasSubmittedPurchases` on the port, M-13); 2.2 trigger `purchaser_lock_po_order_date` (SUBMITTED or RECEIVED; Down drops it); 3; 14.2 item 4d | DB trigger tested (7 cases, both lock orders); API specified; the port method confirmed by the Master (16.2 M-13) |
| **N-8** Smaller points: the health state `not_writable` used `fs.access`, which does not reflect NTFS rights; the data and photo folders were not in `Get-ItpPaths` or the reparse-point checks; an installer re-run resets owners; `received_by` of another branch and links to older receipts | Test writability by creating and removing a probe file in a dedicated probe subfolder (or drop the state on Windows); add `C:\ITP-ERP\data` and `purchaser-photos` to `Get-ItpPaths` and the reparse-point checks; note that the owner reset is harmless; accept `received_by` of another branch / an older receipt link with a note (port-only writes) | 7.4 (`_probe` with its own rights; the probe subfolder option was taken, not dropping the state), 7.7 points 1 – 2 (`Get-ItpPaths`, reparse points, owner reset note, `/XD _probe`), 5.2 and 6.5 (accepted, with the note), 14.2 item 12e | Specified (Windows parts not run here) |
| Owner answer numbering | O-1, O-2, O-3 are **PKQ-77, PKQ-78, PKQ-79**; "PUR-1 O-x" stays as the alias; no other PKQ number changes | 0, 16.1, the migration's comments; plan B.10, OWNER-QUESTIONS.md, the requirements file, MODULE-BOUNDARIES.md | Done |

## 20. Integration notes (branch `feat/pur-1`, 2026-12-13)

Integration of `feat/pur-1-be` (09da75d) and `feat/pur-1-fe` (6f125c4) on `feat/pur-1`, after main 06be95f (POS-4 merged) was brought in. No 8.2 shape was changed; no code change was needed on either side for the contract.

**Merge with POS-4** (both slices touched the same shared lists; every conflict resolved as a union, POS-4 first): `runtime-grants.sql` (the POS-4 block, then the PUR-1 block), the permission catalog and requires (group order … Customers and credit, Riders and delivery, Kitchen screens, Purchaser, Purchaser purchases, Administration; 76 codes, 72 grantable, 60 with requires), notification templates and the payload allow-list (`pos.rider_overdue*` and `po.assigned`, `purchaser.purchase_submitted`), `LIVE_TOPICS` in the backend and in `frontend/src/lib/live.ts` (`POS_RIDER`, `PURCHASER_PO`, `PURCHASER_PURCHASE`), outbox entity types (`POS_RIDER_HANDOVER`, `PURCHASE_ORDER`, `PURCHASER_PURCHASE`), locked record types, `app.ts` / `server.ts` options. The migration's section 1 widens the CHECK lists additively, so POS-4's values stay (verified on a fresh database with both migrations). Tests: the POS-3 and POS-4 Down tests first roll back to their own migration (`runAuthoritativeMigrateDownTo`), since later slices have no data there; the counts in the permission tests and the frontend catalog fixture are the sums of both slices. `docs/reference/` regenerated on a fresh migrated `_test` database.

**Frontend against the real API** (built app served by the API on a fresh migrated database, runtime role with `runtime-grants.sql`, Owner from `user:create-owner`, demo data; Playwright end to end):

| Point | Finding | Change |
|---|---|---|
| Routes | Every route the frontend calls exists with the method and path it uses: 8.3 – 8.14, `POST /api/inventory/purchase-orders/:id/assign`, `assigned_purchaser_id` on PO create, `purchaser_id` / `assigned` on the PO list, `purchaser_purchase_ids` on the goods receipt, `purchase_order_id` / `date_from` on the receipt list, `name_ur` on the item | None |
| 8.2 shapes | `backend/src/purchaser/domain/types.ts` and `frontend/src/features/purchaser/types.ts` hold the same 8.2 block | None |
| `LineStock.stores[].location_id` | Read contract 4 returns `store_id` / `store_name`; `pg-purchaser-repository.ts` maps them to `location_id` / `name` before answering. Seen in the real answer of 8.4 | None |
| `ReceivablePurchases.purchases[].shop_name` (string) | A SUBMITTED purchase has exactly one of supplier and typed shop (CHECK `purchaser_purchase_submitted_shop`), and a supplier is never deleted, so the name is always found; the `?? ''` fallback in `receivable()` never fires. Seen with a supplier shop and a typed shop | None |
| Photo upload / read | `api.ts` uses its own `fetch` with the bearer token and one refresh on a 401 `UNAUTHENTICATED`; upload `201 { photo }`, read `200 image/jpeg`, `Cache-Control: no-store`. The refresh-on-401 branch is covered by the frontend unit tests only (the access token did not expire during the run) | None |
| Live rows thinner than list rows | `PURCHASER_PURCHASE` rows have no `total`; with the purchaser's list open, a receipt linking his purchase turned it to Received without a reload and the row kept its total (list fields kept) | None |
| Bill photo metadata | A JPEG with EXIF GPS through the browser (canvas re-encode) and the same file sent raw to 8.6: both stored files have no APP1 / EXIF / GPS (the raw one keeps JFIF only; the browser one keeps JFIF and the ICC profile, kept by 7.3 (d)) | None |

Notes, no change: the Store Keeper role has no receiving codes by default; the Owner grants `receipt.create` per user, and the permission screen requires its whole closure (`receipt.view`, `po.view`, `supplier.view`, `pack_variant.view`, `brand.view`, `uom.view`) or the grant has no effect (shown as "needs …"). The frontend test fixture `src/test/permissions.ts` lists `po.view` / `receipt.view` without `pack_variant.view` (the backend catalog has it); it is test data only — the app reads `GET /api/permissions`.

## 21. Build review fixes (branch `feat/pur-1`, from 46ab804)

The independent Security review of the built slice answered **FAIL (1 MAJOR)** and QA **PASS WITH NOTES**. Every finding, the Master's decision, and where it is applied ("tested" = a test added in the same commit):

| Finding | Decision | Applied in | Status |
|---|---|---|---|
| **MAJOR-1** Upload slot leak: a client that sent the whole body and then dropped the connection got neither `onResponse` (the reply never finished) nor `onRequestAbort` (the request was complete), so its server and user slot stayed taken | In `onRequest`, right after the slot is taken, `reply.raw.once('close', () => release(request))`; `release` is idempotent and also clears the deadline timer; `onResponse` / `onRequestAbort` stay. When the connection already closed while the hook awaited the login, the slot is released at once (the `close` event had fired before the listener) | `backend/src/purchaser/api/photo-routes.ts` (7.3 step 1 amended) | Tested (`purchaser-pur1-uploads-postgres.test.ts`: full body then the socket destroyed at once → `state()` back to `{ inFlight: 0, users: 0 }`, next upload 201; the same for two users at once — the server-wide slots). Shown to fail without the fix (`{ inFlight: 1, users: 1 }`). Note: the handler of a dropped request still runs to its end after its slot is freed; the hourly rate (60) still counts it |
| **Security MINOR-1** Serving photos had no concurrency cap (each serve reads and hashes up to 5 MiB in memory) | In-flight serving slots: **4 per user, 8 server-wide** (fixed, `PHOTO_DEFAULTS.serveMaxPerUser` / `serveMaxConcurrent`) → `429 PHOTO_RATE_LIMITED`, `Retry-After: 1`; taken in the GET route's `onRequest` after the login, released on response, abort or `close` as above. `InFlightSlots` (shared with the upload limits, which keep their hourly rate) | `upload-limits.ts`, `photo-routes.ts`, `config.ts`, `app.ts`; 7.6 amended | Tested (`purchaser-pur1-photos-postgres.test.ts`: 4 held for the user → 429 with Retry-After 1, another user unaffected, one freed → 200; 8 held server-wide → 429; all freed → 0/0) |
| **Security MINOR-2** Photo copies could follow a junction or symbolic link planted in the photo folder | `/XJ` on every photo `robocopy` (`Copy-ItpPhotos` in `deploy/local-server/common.ps1`, used by `backup-nightly.ps1` and the restore path `restore-photos.ps1`; the development `backend/scripts/backup/backup.ps1`). Copied files are counted by a walk that never enters a link (`Get-ItpTreeItems` / `Get-ItpPhotoFileCount`; the same walk in `backup.ps1`), not by `Get-ChildItem -Recurse`. `install.ps1` (WARN per link) and `status.ps1` (**Photos WARN**; the folder itself a link: FAIL) report every reparse point under `data\purchaser-photos` (`Find-ItpReparsePoints`); nothing is removed. The static check gains rule 10 (every `robocopy` call has `/XJ`) and now also checks `backend/scripts/backup/*.ps1`. `backup.sh` unchanged (`rsync -a` copies a link as a link; its fallback `find` does not follow links) | the scripts above; `LOCAL-SERVER.md`, `BACKUP-RESTORE.md`; 7.7 points 2, 4, 5 read with `/XJ` | Static check OK (13 files), mutation-checked (removing `/XJ` from `common.ps1` or `backup.ps1` fails it). **Not run on Windows** |
| **Security MINOR-3** `_probe` gave LOCAL SERVICE Modify on the folder itself (it could delete or rename `_probe`) | `Set-ItpProbeFolderAcl`: protected; SYSTEM and Administrators full; LOCAL SERVICE **ReadAndExecute + CreateFiles on the folder itself only** (no Delete, no subfolders), and **Modify only through an inherit-only `(OI)(IO)` entry** for the files created inside (it writes and removes its probe file). Used by `install.ps1` and `restore-photos.ps1` | `common.ps1`, `install.ps1`, `restore-photos.ps1`; `LOCAL-SERVER.md` folder table and the Master's pre-trial `icacls` check; 7.4 amended | Static check OK; **not run on Windows** (the Master checks `icacls …\_probe` and a delete / rename of `_probe` as LOCAL SERVICE before the trial) |
| Nit: APP14 Adobe kept whatever its length | Kept only when its payload (from `Adobe`) is **exactly 12 bytes**; any other length is dropped and counted as `other_app` — never refused | `image-meta.ts`; 7.3 step 3 (d) amended | Tested (unit: a longer one carrying text and a shorter one dropped, the standard one kept) |
| Nit: health details | `GET /api/health/details` gains `photo_uploads: { in_flight, users }` — counts only, never a user id | `health-routes.ts`, `app.ts` | Tested |
| Nit: kept purchase forms after sign-out | `itp.pur1.form.*` is removed from sessionStorage on sign-out (`clearPurchaseFormStorage`, beside the POS pending-send cleanup); a session that ends on its own (idle logout) still keeps it (13.4) | `frontend/src/lib/pending-send-owner.ts`, `lib/auth.tsx`, `form-store.ts` | Tested (both) |
| **Master decision on Kitchen** | Photo rule 2 (`purchaser.purchase.view_all`) also excludes KITCHEN and STATION, consistent with the live rows (10.2) | `photo-store.ts`; 7.5 rule 2 amended | Tested (a Kitchen login with `view_all` over the API → 404; `photoForCaller` for KITCHEN and STATION → none, MANAGER with the same set → allowed). Shown to fail without the fix |
| Nit: goods-receipt replay answers 201 | Pre-existing Inventory behaviour, outside PUR-1: **left as it is** (note only) | — | Not changed |
| **QA MINOR-1** Picking more photos than there is room for added some silently | The form adds what fits and shows "Only 4 photos fit — N not added" (role `status`) until the next pick | `use-photo-slots.ts` (`add` returns how many did not fit), `PurchaseFormPage.tsx`, `messages.ts` | Tested |
| **QA MINOR-2** My orders offline with no kept list said it twice (banner and card) | The card alone (with Try again); no banner in that state. With a kept list the banner stays as before | `MyOrdersPage.tsx` | Tested (shown to fail without the fix) |
| QA note: Edit on an old purchaser's draft after reassignment | The draft detail asks 8.4 for the draft's PO; a 404 (not on his list any more: reassigned or final) hides Edit and shows "No longer on your list"; Discard stays. Offline keeps Edit (the form says what it can) | `MyPurchasesPage.tsx`, `messages.ts` | Tested (404 → hidden; own PO → Edit) |
| QA note: photo viewer keys | Left / Right arrow keys page the viewer (stopping at the first and last photo) | `ui.tsx` (`PhotoViewer`) | Tested |
| **Re-check MINOR-NEW-1** (independent re-check of 3ccaa24) A client that asks for a photo and never reads it keeps the reply from finishing (no `onResponse`), so its serving slot was held for as long as the connection stayed open | An **absolute send deadline** on `GET /api/purchaser/photos/:id`: a timer started in `onRequest` right after the serving slot is taken (`PURCHASER_PHOTO_SERVE_DEADLINE_MS`, default 60 000, at least 1 000, read like the upload body deadline); when it fires the connection is destroyed (`reply.raw.destroy()`), and the reply's `close` frees the slot through the existing idempotent `release`, which also clears the timer when the reply ends first. A photo still being sent at 60 s is cut (the browser shows the thumbnail's Retry) | `photo-routes.ts`, `config.ts`, `app.ts`, `backend/.env.example`; 7.6 amended | Tested (`purchaser-pur1-uploads-postgres.test.ts`, real socket, a paused reader, a photo near the 5 MiB cap, deadline 1 s, one serving slot: the slot is held and another user gets 429; after the deadline the slot is free, the other user gets 200, the reader's reply is cut short; a reading client gets the whole photo; unit: the setting's default and its floor). Shown to fail without the destroy (`{ inFlight: 1, users: 1 }`) |
| Re-check nit: `backup.ps1` comment order | `Get-PhotoFileCount` moved above the `Resolve-RealPath` comment, so `Resolve-RealPath` keeps its own comment again | `backend/scripts/backup/backup.ps1` | Static check OK; not run on Windows |
| Re-check nit: static-check rule 10 missed some call forms | A robocopy call is also `Start-Process … robocopy(.exe)` in any form and an unquoted `-FilePath robocopy(.exe)` (also `-FilePath:robocopy`); `/XJ` must be on the same line | `deploy/local-server/test/check-powershell.mjs` | Tested (`backend/tests/unit/purchaser/powershell-robocopy-check.test.ts`: 13 call forms reported, 7 lines accepted, mutated copies of `common.ps1` / `backup.ps1` — `/XJ` dropped, the call rewritten as `Start-Process` or unquoted `-FilePath` — reported, shipped copies pass). Against the previous rule 10 of the 21 cases fail |
| Re-check nit: photos while the server is busy | A photo fetch answered `429 PHOTO_RATE_LIMITED` is tried again after its `Retry-After` (same reading as uploads, at most 120 s), **at most 3 tries in all**; a sign-out during the wait stops it. Thumbnails and the viewer share this (`photoUrl`). A thumbnail that still fails ("Server busy." or any other error) shows a **Retry** button ("Retry Bill photo N") that fetches it again | `frontend/src/features/purchaser/photo-url.ts`, `ui.tsx` (`PhotoThumb`), `messages.ts` | Tested (`photo-pipeline.test.ts`: retried with the Retry-After waits, gives up after 3 tries, other errors not retried, sign-out stops it; `PurchaseLists.test.tsx`: busy thumbnail → Retry → photo, another failure → Retry, the viewer waits out a busy answer). Shown to fail with 1 try or a Retry that does not fetch again |

**Master note (Store Keeper photo access, PKQ-77).** A Store Keeper's photo access stays exactly as 7.5 rule 3: any photo in the current revision of a SUBMITTED purchase on an open (ISSUED or PARTIALLY_RECEIVED) PO of his branch, with `receipt.create`, not KITCHEN or STATION. The receive dialog shows only the chosen PO's photos (8.13). Together these implement PKQ-77 (PUR-1 O-1); no change.
