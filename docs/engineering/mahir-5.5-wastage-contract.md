# Mahir slice 5.5 — Wastage (raw, WIP and food; written, then approved): contract

Status: CONTRACT for the build. Date 2026-12-18. Branch `feat/mahir-5-recipe-production` (at main `fd9eeb6`, after 5.3). Authority: ERP-ROADMAP 4a Phase 5; screen list and slice table [5-recipe-production-wastage.md](../requirements/mahir-parity/5-recipe-production-wastage.md) (rows "Ingredient / Department / Food wastage", "Wastage reports"); approved design `docs/design/mahir-5/Wastage.dc.html`; owner answer **PKQ-111** (CONFIRMED 2026-12-18: "Kitchen ya Store wastage likhe; Manager ya Owner manzoor kare tab stock kam ho"); **PKQ-21 / PKQ-23** (the night count difference is wastage; nothing is cut twice); **PKQ-68 / PKQ-69** (cancelled food is a spare, not wastage; POS-5 spares stay POS's). Same format, ledger-widening pattern, location rules and cost rule as [5.3](mahir-5.3-batch-recipe-contract.md) and [5.4](mahir-5.4-production-contract.md); nothing here restates them differently.

Money: no bill, payment, cash or price; it lowers stock and stores a cost figure. Not on the AGENTS.md money list; Master's call (if in doubt, two reviewers).

## 1. What is built

1. **Wastage entry, three kinds** (design): **Kacha maal** (`RAW`: any stock item that is not WIP — raw, packing, bought-and-sold), **Tayyar cheez** (`WIP`: a WIP / batch item), **Food item** (`FOOD`: a menu item size + order type, whole plates). Each has Jagah (location), Miqdar (quantity; RAW / WIP in base unit or a pack), Wajah (reason, fixed list: `SPOILED` Kharab ho gaya, `DROPPED` Gir gaya, `EXPIRED` Expiry guzar gayi, `BURNT` Jal gaya, `OTHER` Doosri — note required), Note (≤ 200). Number `WST-000001` (gaps possible, as `PB-`).
2. **Status PENDING → APPROVED or REJECTED (PKQ-111).** A Kitchen or Store login's entry waits; **stock does not change while it waits**. An Owner or Manager of the branch (holding `wastage.approve`) approves or rejects (note 3 … 200 required to reject). **An entry written by an Owner or Manager who holds `wastage.approve` is approved in the same save** (audit RECORD + APPROVE, no notification) — DEFAULT D-3. Decided once; never edited, reversed or deleted (D-10).
3. **Approval = one transaction, idempotent:** one `WASTAGE` movement (−) per stock item at the entry's location, costs stamped, status APPROVED. RAW / WIP: the item itself. **FOOD: the size's recipe in force at approval, only the lines that fit the entry's order type (5.1 rule, exactly as at Ready), × plates, summed per item** — so a box line limited to Takeaway / Delivery goes only when the wasted food was packed (D-1). The form's preview shows the same lines ("Recipe se kam hoga (2 plate, Dine-in): …").
4. **Count interplay (PKQ-21 / PKQ-23, no double counting):** approved wastage is a ledger movement **before** the night count, so the count's book already holds it and the count difference shrinks by that much (it is not cut twice). **A line whose item was counted at that location after the entry was written in a FINALISED count** (`counted_at` > entry `created_at`) moves nothing: the count difference already took that loss; the line names the count line (`covered_by_count_line_id`) and keeps its cost for the report (D-7). A finalised count is frozen (no reopen, cancel or line change), so the cover never changes after approval. **If no finalised count covers the item but a count still open (`COUNTING` or `SUBMITTED`) has counted it there after the entry was written, approval is refused (`409 WASTAGE_COUNT_OPEN`: approve after the count is finalised or cancelled)**; a CANCELLED count, or a line cleared in an open count, covers nothing and holds nothing (the approval then moves stock). Review fix 2026-12-18 (Master): before, any non-cancelled count covered, so a count cancelled after approval left the loss never taken from stock. The database enforces every direction.
5. **Below zero — one shared rule with 5.4 (Q-2, pending owner card "Production Finalize par saamaan stock mein kam ho to kya karein?"):** DEFAULT allowed with a warning, like `SALE` (ADR-0025): `WASTAGE` joins the same `NOT IN (…)` phrase as `PRODUCTION_INPUT`. If the owner says refuse, both slices drop their phrase (section 3.1 step 2 here) and add `409 …_STOCK_SHORT`; no other change.
6. **Value (Rs), only with `purchase.view`** (RCP-1 5.5): rate per base unit by the 5.3 / 5.4 rule (non-WIP → last purchase rate; WIP → unit cost of its batch recipe in force; else none), **stored at approval**; line cost = round(qty × rate, 2); total only when every line has a rate, else "n lines without rate". Pending rows show the same rule at today's rates marked "≈" (not stored). Phase 4 average cost later replaces the rate in that one function. **Replaced by PKQ-313 (2026-12-31): average rate, else default price, instead of the last purchase rate; stored amounts stay.** [contract](fix-average-cost-and-item-list-contract.md)
7. **List and report** (design): filters Sab / Manzoori baqi / Manzoor / Rad (+ date range, location, kind, reason); cards **Aaj ki wastage** (Rs of today's approved entries — `purchase.view` — and today's entries not rejected), **Manzoori baqi** (all pending, "stock abhi kam nahi hua"), **Sab se zyada wajah** (most frequent reason of non-rejected entries in the last 7 days); **Export Excel** = CSV like the order export. **Old POS-5 spares a Manager closed as Wasted** appear in "Sab" read-only as **"Spare (cancel)"** (department, item size, quantity, "Cancel #<order>"), no Rs (their value in POS is a selling price — D-11), not in the cards.
8. **Notification** `wastage.approval_needed` to holders of `wastage.approve` (Open only; reject needs a note, so no buttons) and its resolve on decision — the RCP-1 recipe-approval pattern. **Live** list under 1 s: new live type `WASTAGE` (ADR-0021, the COUNT pattern).

## 2. Who may write and decide where (from the code: `allowedLocationIds` in `kitchen-scope.ts`, 5.4 section 2, ADR-0019 D-02)

- **New permission codes** (implied by PKQ-111; listed for the owner): `wastage.view` (requires location.view, item.view) "See wastage (a Kitchen login: its own kitchen)"; `wastage.record` (requires wastage.view) "Write wastage for approval"; `wastage.approve` (requires wastage.view) "Approve or reject wastage (works only for Owner and Manager logins)". Defaults: **Owner** all (implicit); **Manager** all three (ADR-0015: every new grantable code); **Kitchen** view + record (`KITCHEN_STARTING_CODES`); **Store Keeper** view + record (`STORE_KEEPER_STARTING_CODES`); Cashier, Purchaser, Station none. `wastage.approve` stays grantable (an Owner may take it from a Manager), but the API and the database refuse any decider whose role is not OWNER / MANAGER (PKQ-111), so granting it to another role has no effect (the permission screen shows the label).
- **Role `KITCHEN`:** its **kitchen set** (main kitchen + that kitchen's freezers, the rule transfers and stock views already use; D-5); `location_id` optional (= main kitchen); outside → `404 LOCATION_NOT_FOUND`; no kitchen → 404 / empty lists; lists, detail, summary, export and live rows only for its set (spare rows by the department's location).
- **Every other role with the code:** any active `STORE`, `KITCHEN` or `FREEZER` of the branch (no location scope exists for them in code); `location_id` required (`400 LOCATION_REQUIRED`). **FOOD only at a `KITCHEN`** (`409 WASTAGE_LOCATION_INVALID`).
- **Decide:** `wastage.approve` and role OWNER / MANAGER (`403 WASTAGE_DECIDER_NOT_MANAGER` otherwise), any location of the branch. Role always from the caller's `app_user` row (M-1); the database repeats every rule.

## 3. Database — migration `202612310070_inventory_wastage.sql`

Provisional number: main's highest is `202612310020`; 5.4 takes `202612310030`; both are renumbered above main's highest at merge. Up starts with `pg_temp.wst55_set_values` = `pg_temp.pos6_set_values` copied verbatim from `202612210010` section 0, renamed (Down starts with it too). Text in `wastage_entry_plain_text` uses the exact control-character class of `menu_recipe_version_plain_text`. Run as written below on PG 16 (section 3.4).

### 3.1 Up

```sql
-- 1. Ledger type WASTAGE (−, reason NULL; the reason lives on the entry). Value list relative (POS-6 way);
--    the shape CHECK by one phrase replaced exactly once, so it works on top of 5.4's PRODUCTION_INPUT too.
SELECT pg_temp.wst55_set_values('stock_movement', 'stock_movement_movement_type_check', 'movement_type', ARRAY['WASTAGE'], ARRAY[]::text[]);
DO $$ DECLARE def text := pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'stock_movement_check' AND conrelid = 'stock_movement'::regclass));
  old_phrase text := '''SALE''::text'; new_phrase text := '''SALE''::text, ''WASTAGE''::text';
BEGIN
  IF def IS NULL OR (length(def) - length(replace(def, old_phrase, ''))) / length(old_phrase) <> 1 OR position('WASTAGE' IN def) > 0 THEN
    RAISE EXCEPTION 'stock_movement_check is not the expected shape; merge by hand';
  END IF;
  EXECUTE 'ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check, ADD CONSTRAINT stock_movement_check ' || replace(def, old_phrase, new_phrase);
END $$;
-- 2. Shared below-zero rule (5.4 Q-2, DEFAULT allowed): WASTAGE may take a balance below zero, like SALE.
DO $$ DECLARE src text := pg_get_functiondef('inventory_validate_stock_movement'::regproc);
  old_phrase text := 'NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE''';
  new_phrase text := 'NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE'', ''WASTAGE''';
BEGIN
  IF (length(src) - length(replace(src, old_phrase, ''))) / length(old_phrase) <> 1 OR position('''WASTAGE''' IN src) > 0 THEN
    RAISE EXCEPTION 'inventory_validate_stock_movement is not the expected definition; merge by hand';
  END IF;
  EXECUTE replace(src, old_phrase, new_phrase);
END $$;

-- 3. The entry (one thing wasted). Stamped (no grant): wastage_number, conversion_factor, quantity_base, base_uom_id,
--    recorded_role, created_at, business_date, decided_role, decided_at, total_cost, unpriced_lines.
CREATE SEQUENCE wastage_no_seq;
CREATE TABLE wastage_entry (
  id uuid PRIMARY KEY, branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0), wastage_number text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('RAW', 'WIP', 'FOOD')),
  location_id uuid NOT NULL REFERENCES stock_location(id) ON DELETE RESTRICT,
  item_id uuid REFERENCES item_master(id) ON DELETE RESTRICT, pack_variant_id uuid REFERENCES pack_variant(id) ON DELETE RESTRICT,
  menu_item_size_id uuid REFERENCES menu_item_size(id) ON DELETE RESTRICT,
  order_type text CHECK (order_type IS NULL OR inventory_recipe_order_types_ok(ARRAY[order_type])),
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0 AND quantity <= 100000),
  conversion_factor numeric(18,6) CHECK (conversion_factor > 0), quantity_base numeric(18,6) CHECK (quantity_base > 0),
  base_uom_id uuid REFERENCES uom_master(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (reason IN ('SPOILED', 'DROPPED', 'EXPIRED', 'BURNT', 'OTHER')),
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  recorded_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT, recorded_role text NOT NULL CONSTRAINT wastage_entry_recorded_role_not_station CHECK (recorded_role <> 'STATION'),
  session_id uuid, request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'), request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL, business_date date NOT NULL,
  decided_by uuid REFERENCES app_user(id) ON DELETE RESTRICT, decided_role text CONSTRAINT wastage_entry_decided_role_owner_manager CHECK (decided_role IN ('OWNER', 'MANAGER')),
  decided_at timestamptz, decision_note text CHECK (decision_note IS NULL OR (char_length(decision_note) BETWEEN 3 AND 200 AND decision_note = btrim(decision_note))),
  decide_key text CHECK (decide_key ~ '^[A-Za-z0-9_-]{1,128}$'), decide_hash text CHECK (decide_hash ~ '^[0-9a-f]{64}$'),
  recipe_version_id uuid REFERENCES menu_recipe_version(id) ON DELETE RESTRICT,
  total_cost numeric(14,2), unpriced_lines smallint CHECK (unpriced_lines >= 0),
  live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0),
  CONSTRAINT wastage_entry_plain_text CHECK (concat_ws(' ', note, decision_note) !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT wastage_entry_request UNIQUE (branch_id, recorded_by, request_key),
  CONSTRAINT wastage_entry_decide UNIQUE (branch_id, decided_by, decide_key),
  CONSTRAINT wastage_entry_shape CHECK (
    ((kind = 'FOOD') = (menu_item_size_id IS NOT NULL)) AND ((kind = 'FOOD') = (order_type IS NOT NULL))
    AND ((kind = 'FOOD') = (item_id IS NULL)) AND (kind <> 'FOOD' OR (pack_variant_id IS NULL AND quantity = trunc(quantity) AND quantity <= 1000))
    AND ((kind = 'FOOD') = (conversion_factor IS NULL)) AND ((conversion_factor IS NULL) = (quantity_base IS NULL)) AND ((quantity_base IS NULL) = (base_uom_id IS NULL))
    AND (reason <> 'OTHER' OR note IS NOT NULL)
    AND ((status = 'PENDING') = (decided_by IS NULL)) AND ((decided_by IS NULL) = (decided_role IS NULL)) AND ((decided_by IS NULL) = (decided_at IS NULL))
    AND (status <> 'REJECTED' OR decision_note IS NOT NULL) AND ((decide_key IS NULL) = (decide_hash IS NULL)) AND (decide_key IS NULL OR decided_by IS NOT NULL)
    AND ((request_key IS NULL) = (request_hash IS NULL))
    AND ((status = 'APPROVED') = (unpriced_lines IS NOT NULL)) AND (total_cost IS NULL OR unpriced_lines = 0)
    AND ((kind = 'FOOD' AND status = 'APPROVED') = (recipe_version_id IS NOT NULL))));
CREATE INDEX wastage_entry_list_idx ON wastage_entry (branch_id, business_date DESC, created_at DESC, id);
CREATE INDEX wastage_entry_pending_idx ON wastage_entry (branch_id, created_at) WHERE status = 'PENDING';

CREATE FUNCTION inventory_validate_wastage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE main_kitchen uuid; loc record; it record; pv record; seq text;
BEGIN
  IF NEW.wastage_number IS NOT NULL THEN RAISE EXCEPTION 'The wastage number is system generated'; END IF;
  NEW.recorded_role := inventory_actor_role(NEW.recorded_by, NEW.branch_id);
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.recorded_by) THEN
    RAISE EXCEPTION 'ACTOR_INVALID: the session is not the recorder''s';
  END IF;
  IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.decide_key IS NOT NULL OR NEW.recipe_version_id IS NOT NULL THEN
    RAISE EXCEPTION 'A wastage entry starts as PENDING (approval is a separate change)';
  END IF;
  seq := nextval('wastage_no_seq')::text;
  NEW.wastage_number := 'WST-' || lpad(seq, greatest(6, length(seq)), '0');
  NEW.created_at := clock_timestamp(); NEW.business_date := (now() AT TIME ZONE 'Asia/Karachi')::date; NEW.live_version := 0;
  NEW.decided_role := NULL; NEW.decided_at := NULL; NEW.total_cost := NULL; NEW.unpriced_lines := NULL;
  SELECT branch_id, location_type, parent_id, active INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
  IF loc.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A wastage entry names a location of its branch'; END IF;
  IF NOT loc.active THEN RAISE EXCEPTION 'LOCATION_INACTIVE: wastage is written at an active location'; END IF;
  IF NEW.kind = 'FOOD' AND loc.location_type <> 'KITCHEN' THEN RAISE EXCEPTION 'WASTAGE_LOCATION_INVALID: food wastage is written at a kitchen'; END IF;
  IF NEW.recorded_role = 'KITCHEN' THEN
    SELECT kitchen_location_id INTO main_kitchen FROM app_user WHERE id = NEW.recorded_by;
    IF main_kitchen IS NULL OR NOT (NEW.location_id = main_kitchen OR (loc.location_type = 'FREEZER' AND loc.parent_id = main_kitchen)) THEN
      RAISE EXCEPTION 'WASTAGE_NOT_YOUR_KITCHEN: a Kitchen login writes wastage only at its own kitchen and its freezers';
    END IF;
  END IF;
  IF NEW.kind = 'FOOD' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_menu_recipe_target t WHERE t.target_kind = 'SIZE' AND t.target_id = NEW.menu_item_size_id AND t.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A food wastage names a menu item size (not a deal) of its branch';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE' WHERE r.target_id = NEW.menu_item_size_id) THEN
      RAISE EXCEPTION 'WASTAGE_NO_RECIPE: this size has no recipe in force';
    END IF;
    RETURN NEW;
  END IF;
  SELECT branch_id, active, primary_item_type, base_uom_id INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A wastage entry names an item of its branch'; END IF;
  IF NOT it.active THEN RAISE EXCEPTION 'ITEM_INACTIVE: wastage is written for an active item'; END IF;
  IF (NEW.kind = 'WIP') <> (it.primary_item_type = 'WIP_SEMI_FINISHED') THEN
    RAISE EXCEPTION 'WASTAGE_ITEM_KIND: Tayyar cheez is a WIP item; Kacha maal is any other stock item';
  END IF;
  NEW.conversion_factor := 1;
  IF NEW.pack_variant_id IS NOT NULL THEN
    SELECT item_id, active, conversion_factor INTO pv FROM pack_variant WHERE id = NEW.pack_variant_id FOR SHARE;
    IF pv.item_id IS DISTINCT FROM NEW.item_id OR NOT pv.active THEN RAISE EXCEPTION 'BATCH_PACK_INVALID: the pack is not an active pack of this item'; END IF;
    NEW.conversion_factor := pv.conversion_factor;
  END IF;
  NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6); NEW.base_uom_id := it.base_uom_id;
  RETURN NEW;
END $$;
CREATE TRIGGER wastage_entry_validate BEFORE INSERT ON wastage_entry FOR EACH ROW EXECUTE FUNCTION inventory_validate_wastage();

-- 4. Lines: written only by the approval, before the header UPDATE (one per stock item that goes down).
CREATE TABLE wastage_line (
  id uuid PRIMARY KEY, branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  wastage_id uuid NOT NULL REFERENCES wastage_entry(id) ON DELETE RESTRICT, line_no smallint NOT NULL CHECK (line_no BETWEEN 1 AND 60),
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT, quantity_base numeric(18,6) NOT NULL CHECK (quantity_base > 0),
  base_uom_id uuid NOT NULL REFERENCES uom_master(id) ON DELETE RESTRICT,
  rate numeric(18,6) CHECK (rate >= 0), rate_source text CHECK (rate_source IN ('PURCHASE', 'BATCH_RECIPE')), cost numeric(14,2),
  stock_movement_id uuid UNIQUE REFERENCES stock_movement(id) ON DELETE RESTRICT,
  covered_by_count_line_id uuid REFERENCES stock_count_line(id) ON DELETE RESTRICT,
  CONSTRAINT wastage_line_no UNIQUE (wastage_id, line_no), CONSTRAINT wastage_line_item UNIQUE (wastage_id, item_id),
  CONSTRAINT wastage_line_rate CHECK ((rate IS NULL) = (rate_source IS NULL) AND (rate IS NULL) = (cost IS NULL)),
  CONSTRAINT wastage_line_effect CHECK ((stock_movement_id IS NULL) <> (covered_by_count_line_id IS NULL)));

CREATE FUNCTION inventory_validate_wastage_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record; it record; mv record; cover uuid;
BEGIN
  SELECT branch_id, status, kind, item_id, location_id, created_at INTO h FROM wastage_entry WHERE id = NEW.wastage_id;
  IF h.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A wastage line belongs to an entry of its branch'; END IF;
  IF h.status <> 'PENDING' THEN RAISE EXCEPTION 'WASTAGE_NOT_PENDING: lines are written only while approving a pending entry'; END IF;
  IF h.kind <> 'FOOD' AND NEW.item_id <> h.item_id THEN RAISE EXCEPTION 'A raw / WIP wastage line is the entry''s own item'; END IF;
  SELECT branch_id, base_uom_id INTO it FROM item_master WHERE id = NEW.item_id;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A wastage line names an item of its branch'; END IF;
  NEW.base_uom_id := it.base_uom_id; NEW.cost := CASE WHEN NEW.rate IS NULL THEN NULL ELSE round(NEW.quantity_base * NEW.rate, 2) END;
  -- Count interplay (PKQ-21 / PKQ-23): a FINALISED count of this item here, counted after the entry was written,
  -- already holds this loss in its difference; the line then moves nothing (no double counting). Without such a
  -- cover, a count still open (COUNTING / SUBMITTED) that counted the item after the entry refuses the approval.
  SELECT l.id INTO cover FROM stock_count_line l JOIN stock_count c ON c.id = l.stock_count_id
   WHERE c.location_id = h.location_id AND l.item_id = NEW.item_id AND c.status = 'FINALISED' AND l.counted_at > h.created_at
   ORDER BY l.counted_at, l.id LIMIT 1;
  IF cover IS NULL AND EXISTS (SELECT 1 FROM stock_count_line l JOIN stock_count c ON c.id = l.stock_count_id
      WHERE c.location_id = h.location_id AND l.item_id = NEW.item_id AND c.status IN ('COUNTING', 'SUBMITTED') AND l.counted_at > h.created_at) THEN
    RAISE EXCEPTION 'WASTAGE_COUNT_OPEN: a stock count still open has counted this item here; approve after it is finalised or cancelled';
  END IF;
  IF NEW.covered_by_count_line_id IS DISTINCT FROM cover THEN
    RAISE EXCEPTION 'WASTAGE_COUNT_COVER: the line must name exactly the first finalised count line that already counted this loss (or none)';
  END IF;
  IF NEW.stock_movement_id IS NOT NULL THEN
    SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
    IF mv.movement_type IS DISTINCT FROM 'WASTAGE' OR mv.item_id <> NEW.item_id OR mv.location_id <> h.location_id OR mv.quantity_delta <> -NEW.quantity_base THEN
      RAISE EXCEPTION 'A wastage line names its own WASTAGE movement (item, location, quantity)';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wastage_line_validate BEFORE INSERT ON wastage_line FOR EACH ROW EXECUTE FUNCTION inventory_validate_wastage_line();
CREATE TRIGGER wastage_line_no_change BEFORE UPDATE OR DELETE ON wastage_line FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE FUNCTION inventory_check_wastage_line_approved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM wastage_entry WHERE id = NEW.wastage_id) <> 'APPROVED' THEN
    RAISE EXCEPTION 'Wastage line % belongs to an entry that was not approved in the same transaction', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER wastage_line_approved AFTER INSERT ON wastage_line DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION inventory_check_wastage_line_approved();

-- 5. Only a pending entry is decided (once); live_version may only grow, alone, in any status.
CREATE FUNCTION inventory_guard_wastage_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE dec_cols text[] := ARRAY['status', 'decided_by', 'decided_role', 'decided_at', 'decision_note', 'decide_key', 'decide_hash',
                                 'recipe_version_id', 'total_cost', 'unpriced_lines', 'live_version'];
  v record; agg record; bad integer;
BEGIN
  IF (to_jsonb(NEW) - 'live_version') = (to_jsonb(OLD) - 'live_version') THEN
    IF NEW.live_version < OLD.live_version THEN RAISE EXCEPTION 'live_version only grows'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'PENDING' THEN RAISE EXCEPTION 'WASTAGE_NOT_PENDING: this wastage was already decided'; END IF;
  IF (to_jsonb(NEW) - dec_cols) <> (to_jsonb(OLD) - dec_cols) THEN RAISE EXCEPTION 'WASTAGE_FIXED: only the decision changes an entry'; END IF;
  IF NEW.status NOT IN ('APPROVED', 'REJECTED') OR NEW.decided_by IS NULL THEN RAISE EXCEPTION 'A decision approves or rejects, by a user'; END IF;
  NEW.decided_role := inventory_actor_role(NEW.decided_by, NEW.branch_id);
  IF NEW.decided_role NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'WASTAGE_DECIDER_NOT_MANAGER: only an Owner or Manager approves or rejects wastage (PKQ-111)';
  END IF;
  NEW.decided_at := clock_timestamp(); NEW.total_cost := NULL; NEW.unpriced_lines := NULL;
  IF NEW.status = 'REJECTED' THEN
    IF EXISTS (SELECT 1 FROM wastage_line WHERE wastage_id = NEW.id) THEN RAISE EXCEPTION 'A rejected wastage has no lines'; END IF;
    NEW.recipe_version_id := NULL;
    RETURN NEW;
  END IF;
  IF NEW.kind = 'FOOD' THEN
    SELECT v2.status, r.target_id INTO v FROM menu_recipe_version v2 JOIN menu_recipe r ON r.id = v2.recipe_id WHERE v2.id = NEW.recipe_version_id FOR SHARE OF v2;
    IF v.status IS DISTINCT FROM 'ACTIVE' OR v.target_id IS DISTINCT FROM NEW.menu_item_size_id THEN
      RAISE EXCEPTION 'WASTAGE_RECIPE_NOT_IN_FORCE: food wastage is approved by the size''s recipe in force';
    END IF;
    -- Lines = recipe lines that fit the order type (5.1 rule, as at Ready) x plates, summed per item.
    SELECT count(*) INTO bad FROM (
      SELECT item_id, round(sum(quantity_base) * NEW.quantity, 6) AS q FROM menu_recipe_line
       WHERE version_id = NEW.recipe_version_id AND (order_types IS NULL OR NEW.order_type = ANY (order_types)) GROUP BY item_id) e
      FULL JOIN (SELECT item_id, quantity_base AS q FROM wastage_line WHERE wastage_id = NEW.id) w ON w.item_id = e.item_id
     WHERE e.q IS DISTINCT FROM w.q;
    IF bad > 0 THEN RAISE EXCEPTION 'WASTAGE_LINES_MISMATCH: food wastage lines are its recipe lines for the order type times the quantity'; END IF;
  ELSE
    NEW.recipe_version_id := NULL;
    IF (SELECT count(*) FROM wastage_line WHERE wastage_id = NEW.id AND item_id = NEW.item_id AND quantity_base = NEW.quantity_base) <> 1
       OR (SELECT count(*) FROM wastage_line WHERE wastage_id = NEW.id) <> 1 THEN
      RAISE EXCEPTION 'WASTAGE_LINES_MISMATCH: a raw / WIP wastage has exactly its own item and quantity as one line';
    END IF;
  END IF;
  SELECT count(*) AS n, COALESCE(sum(cost), 0) AS total, count(*) FILTER (WHERE rate IS NULL) AS unpriced INTO agg FROM wastage_line WHERE wastage_id = NEW.id;
  IF agg.n = 0 THEN RAISE EXCEPTION 'WASTAGE_NO_RECIPE: nothing to reduce (no recipe line fits this order type)'; END IF;
  NEW.unpriced_lines := agg.unpriced;
  IF agg.unpriced = 0 THEN NEW.total_cost := agg.total; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wastage_entry_update BEFORE UPDATE ON wastage_entry FOR EACH ROW EXECUTE FUNCTION inventory_guard_wastage_update();
CREATE TRIGGER wastage_entry_no_delete BEFORE DELETE ON wastage_entry FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();

-- 6. Every WASTAGE movement is named by a wastage line and has its stock audit row (as SALE).
CREATE FUNCTION inventory_check_wastage_movement_linked() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wastage_line WHERE stock_movement_id = NEW.id) THEN RAISE EXCEPTION 'WASTAGE movement % is not linked to a wastage line', NEW.id; END IF;
  IF NOT EXISTS (SELECT 1 FROM stock_movement_audit WHERE stock_movement_id = NEW.id) THEN RAISE EXCEPTION 'WASTAGE movement % has no audit row', NEW.id; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_movement_wastage_linked AFTER INSERT ON stock_movement DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.movement_type = 'WASTAGE') EXECUTE FUNCTION inventory_check_wastage_movement_linked();

-- 7. Audit (append-only): RECORD by the recorder, APPROVE / REJECT by the decider; role stamped.
CREATE TABLE wastage_audit (
  id uuid PRIMARY KEY, branch_id text NOT NULL, wastage_id uuid NOT NULL REFERENCES wastage_entry(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('RECORD', 'APPROVE', 'REJECT')), actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL CONSTRAINT wastage_audit_actor_role_not_station CHECK (actor_role <> 'STATION'), session_id uuid,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'), occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT wastage_audit_one_per_action UNIQUE (wastage_id, action));
CREATE FUNCTION inventory_stamp_wastage_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h record;
BEGIN
  SELECT branch_id, status, recorded_by, decided_by INTO h FROM wastage_entry WHERE id = NEW.wastage_id;
  IF h.branch_id IS DISTINCT FROM NEW.branch_id THEN RAISE EXCEPTION 'A wastage audit row belongs to an entry of its branch'; END IF;
  IF (NEW.action = 'RECORD' AND NEW.actor_id IS DISTINCT FROM h.recorded_by)
     OR (NEW.action = 'APPROVE' AND (h.status <> 'APPROVED' OR NEW.actor_id IS DISTINCT FROM h.decided_by))
     OR (NEW.action = 'REJECT' AND (h.status <> 'REJECTED' OR NEW.actor_id IS DISTINCT FROM h.decided_by)) THEN
    RAISE EXCEPTION 'A wastage audit row names the user and state of its action';
  END IF;
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id); NEW.occurred_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER wastage_audit_stamp BEFORE INSERT ON wastage_audit FOR EACH ROW EXECUTE FUNCTION inventory_stamp_wastage_audit();
CREATE TRIGGER wastage_audit_immutable BEFORE UPDATE OR DELETE ON wastage_audit FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();

-- 8. Live type WASTAGE (view wastage.view) and notification entity type WASTAGE, relative to the current lists.
SELECT pg_temp.wst55_set_values('data_change', 'data_change_entity_type_check', 'entity_type', ARRAY['WASTAGE'], ARRAY[]::text[]);
ALTER TABLE data_change ADD CONSTRAINT data_change_wastage_permission CHECK (entity_type <> 'WASTAGE' OR view_permission = 'wastage.view');
SELECT pg_temp.wst55_set_values('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY['WASTAGE'], ARRAY[]::text[]);
SELECT pg_temp.wst55_set_values('notification', 'notification_entity_type_check', 'entity_type', ARRAY['WASTAGE'], ARRAY[]::text[]);
SELECT pg_temp.wst55_set_values('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY['WASTAGE'], ARRAY[]::text[]);

-- 9. POS read contract (new, POS-owned object): spares a Manager closed as WASTED (POS-5), read-only "Spare (cancel)" rows.
CREATE VIEW pos_spare_wastage_read AS
SELECT sp.id, sp.branch_id, sp.closed_at AS wasted_at, sp.closed_by, sp.close_reason, sp.menu_item_size_id,
       (sp.quantity - COALESCE((SELECT sum(u.quantity) FROM pos_spare_use u WHERE u.spare_id = sp.id), 0))::integer AS wasted_quantity,
       d.stock_location_id AS location_id, d.name AS department_name, o.order_number
FROM pos_spare sp JOIN pos_department d ON d.id = sp.department_id
JOIN pos_cancellation_line cl ON cl.id = sp.cancellation_line_id JOIN pos_cancellation c ON c.id = cl.cancellation_id
JOIN pos_order o ON o.id = c.order_id
WHERE sp.status = 'WASTED';

-- 10. Permissions (PKQ-111). Manager gets every new grantable code (ADR-0015); Kitchen and Store Keeper write.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'wastage.view'), ('MANAGER', 'wastage.record'), ('MANAGER', 'wastage.approve'),
  ('KITCHEN', 'wastage.view'), ('KITCHEN', 'wastage.record'), ('STORE_KEEPER', 'wastage.view'), ('STORE_KEEPER', 'wastage.record')
ON CONFLICT (role, permission_code) DO NOTHING;
```

### 3.2 Down, grants

**Down** (starts with the same helper): `LOCK TABLE wastage_entry, wastage_line, wastage_audit, stock_movement, data_change, outbox_event, notification, notification_action, user_permission_override IN SHARE MODE`; **refuses and changes nothing** if any wastage entry, `WASTAGE` movement, `WASTAGE` live / outbox / notification row, or per-user override of the three codes exists ("Rollback of slice 5.5 refused: wastage history … is never deleted"). Otherwise, in reverse order: delete the seven `role_permission` seeds; drop the view; narrow the three notification lists and the live list (drop `data_change_wastage_permission` first); drop the link trigger, the three tables, the six functions and the sequence; replace the below-zero phrase back and the shape phrase back (each refused unless the new phrase is there exactly once); narrow the movement type list. Verified: Up → Down leaves `pg_dump -s` identical to before Up.

**Grants** — append to `backend/scripts/runtime-grants.sql`:

```sql
-- Mahir parity slice 5.5 (migration 202612310070_inventory_wastage, docs/engineering/mahir-5.5-wastage-contract.md 3.2).
-- Stamped (no grant): wastage_number, conversion_factor, quantity_base, base_uom_id, recorded_role, created_at, business_date,
-- decided_role, decided_at, total_cost, unpriced_lines; lines: base_uom_id, cost; audit: actor_role, occurred_at. No DELETE / TRUNCATE.
GRANT SELECT, INSERT (id, branch_id, kind, location_id, item_id, pack_variant_id, menu_item_size_id, order_type, quantity, reason, note,
  recorded_by, session_id, request_key, request_hash) ON wastage_entry TO :"runtime_role";
GRANT UPDATE (status, decided_by, decision_note, decide_key, decide_hash, recipe_version_id, live_version) ON wastage_entry TO :"runtime_role";
GRANT SELECT, INSERT (id, branch_id, wastage_id, line_no, item_id, quantity_base, rate, rate_source, stock_movement_id, covered_by_count_line_id)
  ON wastage_line TO :"runtime_role";
GRANT INSERT (id, branch_id, wastage_id, action, actor_id, session_id, after_data) ON wastage_audit TO :"runtime_role";  -- no SELECT: nothing in the runtime reads it (review NIT, 2026-12-18)
GRANT USAGE ON SEQUENCE wastage_no_seq TO :"runtime_role";
GRANT SELECT ON pos_spare_wastage_read TO :"runtime_role";
```

### 3.3 Lock order (one order everywhere; same shape as POS-6 2.4 and 5.4 3.3)

**Create:** retry identity (advisory `wastage:<branch>:<user>:<key>`) → caller's `app_user` FOR SHARE → location FOR SHARE → item + pack FOR SHARE (RAW / WIP) or the size's recipe lock shared (FOOD, `menu_recipe:<id>`, POS-6 17.3) → INSERT entry (`markRecordLocked('WASTAGE', id)`) → audit RECORD → self-approval (below, same transaction) or outbox NEED → live row at the end. **Decide:** retry identity (advisory `wastage-decide:<id>:<key>`) → caller FOR SHARE → entry FOR UPDATE (not PENDING → replay or `WASTAGE_NOT_PENDING`) → location FOR SHARE → FOOD: recipe lock shared + version in force + its lines → items FOR SHARE **in item-id order** → rates (reads) → covering count lines (reads) → **pair locks in item-id order in one statement** (`markPairLocked`) → `WASTAGE` movements + `stock_movement_audit` (actor = decider) → lines → header UPDATE → audit APPROVE / REJECT → outbox resolve → live rows (entry + STOCK_POSITION via `markPairMoved`). Reject skips movements and lines. Triggers re-lock rows already held (no-ops).

### 3.4 Run while writing this contract (PG 16, throwaway databases `wst55_tmp` / `wst55_fresh` under a throwaway superuser role, dropped afterwards; never `erp_local`)

DB migrated to main's head (`202612310020`) → Up in one transaction OK → Down OK, `pg_dump -s` identical (only the `\restrict` token differs) → Up again OK. node-pg-migrate on a fresh DB with the file added: up OK, second up "No migrations to run!", down OK (with stock, menu and recipe fixtures present), up OK. **Order with 5.4:** 5.4's two phrase changes simulated first → Up OK (`'SALE', 'WASTAGE', 'PRODUCTION_INPUT'` in both places) → Down OK leaves 5.4's phrases intact. Scenarios (Kitchen login at Biryani kitchen; recipe Chicken 0.18 kg, Rice 0.25 kg, Box 1 only Takeaway / Delivery): RAW chicken 2 kg → `PENDING`, audit stamped KITCHEN; WIP raita at the kitchen's freezer OK; Manager approves (rate 100) → `APPROVED`, total 200.00, chicken 10 → 8; FOOD 2 plates Dine-in approved by the Owner (chicken priced, rice not) → chicken −0.36, rice −0.5, no box, `unpriced_lines` 1, total NULL; FOOD 1 Takeaway with chicken + box + rice → total 50.50; WIP without rate → unpriced 1; Store Keeper RAW at Store OK; rice at Pizza to −3 (below zero allowed); count line counted after the entry → line covered, rice unchanged (8.5), a later entry moves (8.0). Refused: Kitchen login at another kitchen / Store (`WASTAGE_NOT_YOUR_KITCHEN`), WIP kind with a raw item (`WASTAGE_ITEM_KIND`), OTHER without note, food fraction, FOOD at Store (`WASTAGE_LOCATION_INVALID`), session of another user, Kitchen as decider (`WASTAGE_DECIDER_NOT_MANAGER`), second decision (`WASTAGE_NOT_PENDING`), Takeaway lines without the box and wrong raw quantity (`WASTAGE_LINES_MISMATCH`), food without version (`WASTAGE_RECIPE_NOT_IN_FORCE`), reject without note, movement despite a covering count (`WASTAGE_COUNT_COVER`), edit of a pending entry's quantity (`WASTAGE_FIXED`), DELETE of entry / line, unlinked `WASTAGE` movement and positive `WASTAGE` at commit, lines left on a pending entry at commit, audit by the wrong actor, `live_version` going down (going up OK on an approved entry). Runtime role with the grants: entry + RECORD audit, full approval (total 80.00, rice at Store −2); refused: stamped column on insert, UPDATE of `total_cost`, DELETE, TRUNCATE. Down refused with data.

## 4. API (inventory; PRD-0 8.1 common rules; quantities decimal strings; zod `.strict()`)

| Method and path | Permission | Body / query → answer | Errors (besides 400 VALIDATION_ERROR, 403 FORBIDDEN) |
|---|---|---|---|
| `GET /api/inventory/wastage` | view | `?status=PENDING\|APPROVED\|REJECTED` (absent = Sab, with spares) `&kind&location_id&reason&date_from&date_to&limit&cursor` (default today; PENDING ignores dates) → `WastageRow[]` newest first (entries ∪ spare rows by `at`, id) | — |
| `GET /api/inventory/wastage/summary` | view | `?date` (default today) → `WastageSummary` | — |
| `GET /api/inventory/wastage/export.csv` | view | list filters → CSV, at most 5 000 rows (as `ORDER_EXPORT_MAX_ROWS`); Rs columns only with `purchase.view` | 400 `WASTAGE_EXPORT_TOO_LARGE` (as `ORDER_EXPORT_TOO_LARGE`) |
| `GET /api/inventory/wastage/preview` | record or approve | `?kind&location_id&item_id&pack_variant_id&menu_item_size_id&order_type&quantity` → `WastagePreview` | 404 `ITEM_NOT_FOUND`, `WASTAGE_SIZE_NOT_FOUND`; 409 `WASTAGE_NO_RECIPE`, `WASTAGE_ITEM_KIND` |
| `GET /api/inventory/wastage/:id` | view | → `WastageDetail` | 404 `WASTAGE_NOT_FOUND` |
| `POST /api/inventory/wastage` | record | `WastageCreate`, `Idempotency-Key` (route `WASTAGE`) → `201 WastageDetail` (PENDING, or APPROVED when self-approved) | 400 `LOCATION_REQUIRED`, `WASTAGE_NOTE_REQUIRED`; 404 `LOCATION_NOT_FOUND`, `ITEM_NOT_FOUND`, `WASTAGE_SIZE_NOT_FOUND`; 409 `WASTAGE_LOCATION_INVALID`, `LOCATION_INACTIVE`, `ITEM_INACTIVE`, `WASTAGE_ITEM_KIND`, `WASTAGE_NO_RECIPE`, `BATCH_PACK_INVALID`, `IDEMPOTENCY_CONFLICT` |
| `POST /api/inventory/wastage/:id/decision` | approve | `{ decision: 'APPROVE' \| 'REJECT', note? }`, `Idempotency-Key` (route `DECIDE:<id>`) → `200 WastageDetail`; same key → stored result, `Idempotent-Replay: true` | 400 `WASTAGE_NOTE_REQUIRED`; 403 `WASTAGE_DECIDER_NOT_MANAGER`; 404; 409 `WASTAGE_NOT_PENDING` (`{ current }`), `WASTAGE_NO_RECIPE`, `WASTAGE_COUNT_OPEN` (a count still open counted the item after the entry; approve after it is finalised or cancelled), `IDEMPOTENCY_CONFLICT` |

```ts
type Reason = 'SPOILED' | 'DROPPED' | 'EXPIRED' | 'BURNT' | 'OTHER';
WastageCreate = { kind: 'RAW' | 'WIP' | 'FOOD'; location_id?; item_id? /* RAW, WIP */; pack_variant_id?: string | null; menu_item_size_id? /* FOOD */;
  order_type?: OrderType /* FOOD, default DINE_IN */; quantity: Qty /* FOOD whole 1 … 1000; else > 0 … 100000 */; reason: Reason; note?: string /* 1 … 200; OTHER: required */ }
WastageRow = { source: 'ENTRY' | 'SPARE'; id; wastage_number: string | null; kind: 'RAW' | 'WIP' | 'FOOD' | null; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SPARE';
  at; business_date; location: { id, name } | null; department_name: string | null; item: { id, code, name, name_ur, base_uom } | null;
  size: { id, item_name, size_name } | null; order_type; quantity: Qty; pack_label; quantity_base: Qty | null; reason: Reason | null; note;
  spare_reason: string | null; order_number: number | null /* SPARE */; recorded_by: Person | null; decided_by: Person | null; decided_at; decision_note;
  can_decide: boolean; value?: Money | null; value_is_estimate?: boolean /* purchase.view; never for SPARE */ }
WastageDetail = WastageRow & { recipe: { version_id, version_no } | null; unpriced_lines?: number;
  lines: { line_no; item; quantity_base; stock_now?: Qty /* PENDING, stock.view */; rate?; rate_source?; cost?; covered_by_count: { count_number } | null }[] }
WastagePreview = { recipe: { version_id, version_no } | null; lines: { item; quantity_base; stock_now?; rate?; cost? }[]; total?: Money | null; unpriced_lines? }
WastageSummary = { date; entries_today: number; pending_count: number; top_reason_week: Reason | null; value_today?: Money /* purchase.view */ }
```

- **Reuse, no copy:** rates through 5.4's `readLineRates` + 5.3 `batchLineRate` / `batchUnitCosts` in `recipe-sql.ts` (whichever slice builds first adds `readLineRates`, exactly as 5.4 section 4 words it); FOOD lines through a pure `recipeTotals(lines, orderType, multiplier)` **extracted** from `pg-stock-from-sales.ts` (the 5.1 filter + per-item micro-unit sums) into `inventory/domain/recipe-totals.ts`, used by POS-6 and wastage (POS-6 behaviour and suite unchanged); kitchen scope `allowedLocationIds`; idempotency `requestHash` / `assertSameRequest`; movements + audits as `appendStockMovementAudit`; CSV cells: `Cell` / `csvCell` / `csvRow` **moved** from `pos/domain/report-csv.ts` to `platform/text/csv.ts` (POS imports them back; no behaviour change).
- **Notifications:** `wastage.approval_needed` (NEED, ACTION, `requiredPermission: 'wastage.approve'`, `kitchenOnly: false`, actions `[]`, link `/stock/wastage?open=<id>`; facts strict: wastage_id, wastage_number, kind, item_name, size_name, quantity, unit, location_name, reason, recorded_by_name — **no value, no note**, events.ts privacy rule) on a pending create; `wastage.approval_resolved` (outcome APPROVED / REJECTED, by_name, at) on the decision. Entity type `WASTAGE` (outbox-writer list, `action-audit.ts` type union). No lock-screen token.
- **Live:** `DataChangeType` + `HEADER_TABLE` gain `WASTAGE: 'wastage_entry'`; `LockedRecordType` + `LIVE_TOPICS` + `TOPIC_PERMISSION` (`wastage.view`); strict row = `{ id, status, location_ids, live_version }` (no figures); written on create and decide; Kitchen scoping by `location_ids` (existing rule).
- **Ledger:** `movement_type` filter accepts `WASTAGE`; the row shows `wastage_number` (join `wastage_line`). DB refusals → API in `mapRace` (prefix → code; `WASTAGE_FIXED`, `WASTAGE_LINES_MISMATCH`, `WASTAGE_RECIPE_NOT_IN_FORCE` → 500, they mean a bug: the recipe is read under its shared lock; `WASTAGE_COUNT_OPEN` → 409 as the API check; `WASTAGE_COUNT_COVER` → the decision is re-read and retried once, since a count line may be saved during the approval). New in `ERROR-CODES.md`: the `WASTAGE_*` codes above.

## 5. Frontend (`frontend/src/features/stock/wastage/`, beside 5.4's `production/`)

- **Nav / routes:** `nav-items.ts` `{ to: '/stock/wastage', label: 'Wastage', permissions: ['wastage.view'], badgeNoun: 'waiting' }` after Production (badge = pending count via `setNavBadge`, approvers only); `App.tsx` `/stock/wastage`; `routes.ts` chunk; `breadcrumbs.ts` ("Stock › Wastage"); `Tags.tsx` `WASTAGE` "Wastage" (danger tone); `MovementTypeFilter` option.
- **"Wastage likhein" form** (design, `wastage.record`): kind chips; Jagah chip (Kitchen login: its kitchen preselected, its freezers selectable); item via the existing `RecipeItemPicker` (WIP-only / non-WIP filter) + unit / pack, or menu size via the target search of `CopyFromDialog` (`listRecipes({ kind: SIZE, state: DONE, search })` = sizes with a recipe in force) + order type chips (Dine-in default; labels from `features/pos/order-types.ts`); Miqdar; Wajah select; Note (required for Doosri). FOOD shows the preview line "Recipe se kam hoga (2 plate, Dine-in): …"; Rs only with `purchase.view`; red "Stock abhi" only with `stock.view`. Button "Manzoori ke liye bhejo" (Owner / Manager: "Likho aur manzoor karo"); one `Idempotency-Key` per form, kept for Retry.
- **List:** three cards; tabs Sab / Manzoori baqi / Manzoor / Rad; date range, location, kind, reason filters; table Waqt · Qism · Cheez · Miqdar · Jagah · Wajah · Rs* · Status (chips Baqi / Manzoor / Rad / POS-5 grey); Manzoor / Rad buttons on pending rows when `can_decide` (Rad opens a note dialog; `WASTAGE_NOT_PENDING` reloads the row with a message); row opens the detail (lines, covered-by-count note, who decided). Footnote text of the design. **Export Excel** through `downloadCsv`, **moved** from `features/pos/api.ts` to `lib/api-client.ts` (POS imports it). Paging `lib/paging`; live `useLiveRows('WASTAGE', …)` refetches page + cards (debounced). Bilingual labels as today.

## 6. Not touched; coordination

Not touched: POS-6 behaviour and SQL (only the pure-function extraction), POS-5 spares (read through the new view only), recipes / batch recipes tables and editor, production (5.4), stock counts and their screens, transfers, demands, KDS, Phase 4 files (adjustment reasons, closing inventory, average cost, purchase records), expiry labels (5.6). **Phase 4:** `WASTAGE` is its own ledger type, not an adjustment reason (reason lists stay separate); closing inventory / average cost should count `WASTAGE` as an outflow; when average cost lands, only `readLineRates` changes. A later count screen may show pending wastage of the location (Phase 4 / S3 files). **5.4:** whichever lands second re-checks both phrase steps; 5.4's exact-text shape check (its 3.1 step 1) fails after 5.5 — switch it to this slice's phrase replacement (tested in both orders). **Boundaries (Master, on merge):** MODULE-BOUNDARIES gains POS's read contract `pos_spare_wastage_read` (POS-owned view created here, as RCP-1 created `pos_menu_recipe_target`) and the CSV helper move. Shared files: `runtime-grants.sql`, generated `DATABASE.md` / `ERROR-CODES.md`, migration-list and values tests, `permissions.ts`, nav files, `Tags.tsx`.

## 7. Tests

- **Backend unit:** body schemas (kinds, FOOD whole plates, OTHER needs note, reject needs note, strict); `recipeTotals` (filter by order type, sums, 0 dropped) with POS-6's unit tests unchanged; self-approval rule; event fact schemas (no value / note); permissions catalog + starting codes + `requires`.
- **Integration (throwaway test PostgreSQL via `TEST_DATABASE_URL` only, never `erp_local`)** — new `wastage-postgres.test.ts` + `wastage-db-postgres.test.ts`: migration fresh, re-run no-op, upgrade from main's head with stock / recipes present, Down refused with data and clean without; grants; every 3.4 scenario through the API; idempotent create / decide replay and conflict; concurrent decisions (one wins, other `WASTAGE_NOT_PENDING` or replay); Kitchen scope (kitchen + freezers; other kitchen / Store 404; lists, summary, export, live rows scoped); Store Keeper at Store; Owner / Manager self-approval; decider rules (Kitchen with the code granted still refused); FOOD order-type filter and recipe change between entry and approval (approval uses the version then in force); count cover (finalised count after entry → no movement; count before entry → movement; open count after entry → 409 `WASTAGE_COUNT_OPEN`, then cancelled → movement; line cleared → movement; finalised count frozen); the API's own decider check with the trigger's role check switched off; below zero allowed (Q-2 default); costs (all priced, one unpriced, WIP from batch recipe) and nothing without `purchase.view` / `stock.view`; spare rows in Sab only; notification NEED / resolve and none on self-approval; ledger shows `WASTAGE` + `WST-`; POS-6 and POS-5 suites unchanged.
- **Frontend:** form per kind (pickers, order type, preview, note rule), Owner button text, decide buttons and reject dialog, conflict reload, tabs / filters / cards with and without `purchase.view`, spare rows, export call, live refetch, nav badge, ledger tag.
- Full backend and frontend suites, typecheck, lint; `DATABASE.md` / `ERROR-CODES.md` regenerated; migration-list test updated.

## 8. Decisions and questions

**DEFAULT (Master)**, told to the owner with the build report:
1. FOOD: an order type is chosen (Dine-in default); only the recipe lines for that type go, as at Ready (packing only when packed); only the size's own recipe (no add-ons); deals are wasted as their item sizes.
2. FOOD uses the recipe in force **at approval** (stock goes down then); the entry's preview may differ if the recipe changed meanwhile.
3. An Owner or Manager (with `wastage.approve`) who writes wastage approves it in the same save. Other entries wait for an Owner / Manager; the entrant cannot withdraw (a Manager rejects).
4. Deciders: Owner or Manager of the branch only (PKQ-111), even if the code is given to another role.
5. Locations: RAW / WIP at Store, kitchen or freezer; FOOD only at a kitchen; Kitchen login: its kitchen and its freezers (the existing kitchen-set rule; expired stock often sits in a freezer — the brief said "main kitchen only", trim to that if the Master prefers: one condition in the trigger).
6. Below zero: the shared 5.4 rule (Q-2), allowed with a warning.
7. Count cover: a line counted after the entry in a **finalised** count moves nothing (no double counting); while a count that counted the item after the entry is still open (`COUNTING` / `SUBMITTED`), approval waits (`409 WASTAGE_COUNT_OPEN`); a cancelled count or a cleared line covers nothing. Finalised counts are frozen, so the cover never changes after approval (review fix 2026-12-18).
8. Cost: 5.3 / 5.4 rule, stored at approval; total only when every line is priced; pending rows show a "≈" estimate.
9. Reasons: fixed five now (Doosri needs a note); an editable list later.
10. No reversal of a decided entry (a wrong approval is corrected by the night count / Phase 4 adjustment).
11. POS-5 spare rows: read-only in Sab, no Rs (POS values them at selling price), not in the cards.
12. Notification "Open" only; live type `WASTAGE`; nav badge for approvers.
13. Limits: FOOD 1 … 1 000 plates; RAW / WIP ≤ 100 000; ≤ 60 lines; notes ≤ 200 [technical].

**Open owner questions (business rules):** none new. **Open point for the owner (no code now):** a late entry — the night count is taken first and the wastage is written the next morning — still takes the stock twice by this rule (the count difference already took the loss, and the approval moves it again), because the count was not taken after the entry. **Q-2** (shared with 5.4, card pending) decides below zero for both slices. If the owner wants a Manager's own wastage approved by the Owner, D-3 becomes "only an Owner's entry self-approves" (one condition).

Documents on merge (Master): ADR-0025 update or new ADR for Q-2; MODULE-BOUNDARIES (POS read contract, CSV helper); README / ERP-ROADMAP slice status.
