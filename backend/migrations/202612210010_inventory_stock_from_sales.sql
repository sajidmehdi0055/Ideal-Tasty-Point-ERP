-- Up Migration
-- POS-6 (stock from sales); docs/engineering/pos-6-contract.md revision 1.
-- Plan docs/engineering/pos-kds-purchaser-plan.md R-80, R-83 … R-89,
-- R-107 … R-111, R-39; the write contract of rcp-1-prd-0-contract.md 9
-- (rules 1 … 10); POS-5 spares (pos-5-contract.md 5.3). ADR-0025
-- (Proposed): a SALE movement may take a department location below zero.
-- Additive: three new insert-only Inventory tables (sale_consumption, its
-- parts, its movement links), two ledger types (SALE −, SALE_REVERSAL +),
-- the sale-actor check, triggers. Changed existing objects: the stock-
-- movement type list (widened relative), its shape CHECK (re-written only
-- after checking it is the expected text), the ledger trigger function
-- inventory_validate_stock_movement (one exact phrase replaced, refused if
-- the phrase is not there exactly once), stock_movement_audit's actor_role
-- list (STATION added relative) and one new BEFORE INSERT trigger on it.
-- No existing row changes. No permission, notification or live type.
-- Order: above main's highest 202612200010; --check-order false is never used.
-- Design review of 60f545b (contract 17): Up refused while a business day or
-- a spare is open (17.2); the consumption trigger also checks location,
-- quantity, Ready actor and STATION department, and at COMMIT the add-on
-- parts (17.4); sessions must be live (17.9); a sale movement needs its
-- audit row at COMMIT (17.10); Down checks the shape CHECK text (17.5).

-- Refusal first (contract 17.2, MAJOR-2): no business day and no spare may
-- be OPEN, so no spare can name a Ready made before POS-6 (day close wastes
-- open spares). The same rule as the POS-3 / POS-4 / POS-5 updates
-- (scripts/pre-update-check.sql).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_business_day WHERE status = 'OPEN') OR EXISTS (SELECT 1 FROM pos_spare WHERE status = 'OPEN') THEN
    RAISE EXCEPTION 'POS-6 update refused: a business day or a spare is open; close the business day in POS (Business days) first';
  END IF;
END $$;

-- 0. Helper (POS-5 revision 3's pos5_set_values, renamed): widens / narrows
-- a plain value-list CHECK relative to its current definition; any other
-- shape is refused, so nothing is silently dropped. pg_temp: this session only.
CREATE OR REPLACE FUNCTION pg_temp.pos6_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = p_table AND c.conname = p_constraint;
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % not found', p_constraint, p_table;
  END IF;
  SELECT array_agg(replace(r.m[1], '''''', '''') ORDER BY r.ord) INTO current_values
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format('CHECK ((%I = ANY (ARRAY[%s])))', p_column,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of % is not a plain list of values; refused: %', p_constraint, p_table, def;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_add) AS a(v) WHERE a.v IS NULL OR a.v = ANY (current_values))
     OR EXISTS (SELECT 1 FROM unnest(p_remove) AS d(v) WHERE d.v IS NULL OR NOT (d.v = ANY (current_values))) THEN
    RAISE EXCEPTION 'Constraint % of %: a value to add is already there, or a value to remove is not: %', p_constraint, p_table, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o)) z;
  IF wanted IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % would hold no value', p_constraint, p_table;
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;

-- 1. Ledger types: SALE (−, a Ready's recipe at the department location)
-- and SALE_REVERSAL (+, its take-back). Neither carries a reason (the
-- consumption row holds what caused it).
SELECT pg_temp.pos6_set_values('stock_movement', 'stock_movement_movement_type_check', 'movement_type',
  ARRAY['SALE', 'SALE_REVERSAL'], ARRAY[]::text[]);
DO $$
BEGIN
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
      WHERE c.conname = 'stock_movement_check' AND c.conrelid = 'stock_movement'::regclass)
     IS DISTINCT FROM 'CHECK ((((movement_type = ''OPENING''::text) AND (quantity_delta > (0)::numeric) AND (reason IS NULL)) OR ((movement_type = ''ADJUSTMENT''::text) AND (reason IS NOT NULL)) OR ((movement_type = ANY (ARRAY[''RECEIPT''::text, ''TRANSFER_IN''::text, ''TRANSFER_RETURN''::text, ''PRODUCTION_OUTPUT''::text])) AND (quantity_delta > (0)::numeric) AND (reason IS NULL)) OR ((movement_type = ANY (ARRAY[''TRANSFER_OUT''::text, ''TRANSFER_EXCESS_OUT''::text, ''PRODUCTION_REVERSAL''::text])) AND (quantity_delta < (0)::numeric) AND (reason IS NULL))))' THEN
    RAISE EXCEPTION 'stock_movement_check is not the expected definition; another migration changed it: merge the shapes by hand';
  END IF;
END $$;
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check CHECK (
  (movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
  OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'PRODUCTION_OUTPUT', 'SALE_REVERSAL') AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'PRODUCTION_REVERSAL', 'SALE') AND quantity_delta < 0 AND reason IS NULL));

-- 2. ADR-0025 (R-89): a SALE may take a balance below zero (and lower an
-- already negative one), like ADR-0018's two transfer types; every other
-- outgoing movement keeps the rule. The ledger trigger is re-created from
-- its current text with exactly one phrase changed; refused if the phrase is
-- not there exactly once (another migration changed the function).
DO $$
DECLARE
  src text := pg_get_functiondef('inventory_validate_stock_movement'::regproc);
  old_phrase text := 'NEW.movement_type NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'')';
  new_phrase text := 'NEW.movement_type NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE'')';
BEGIN
  IF (length(src) - length(replace(src, old_phrase, ''))) / length(old_phrase) <> 1 OR position(new_phrase IN src) > 0 THEN
    RAISE EXCEPTION 'inventory_validate_stock_movement is not the expected definition; merge by hand';
  END IF;
  EXECUTE replace(src, old_phrase, new_phrase);
END $$;

-- 3. The sale actor (rcp-1-prd-0-contract.md 9 rule 8): the user row read
-- FOR SHARE, active, of the branch, and his EFFECTIVE permissions (Owner:
-- all; else role defaults + GRANT − DENY, ADR-0015) hold the code of the
-- action that causes the movement and the codes it requires
-- (identity/domain/permissions.ts): READY / SPARE / TAKE_BACK — marking
-- Ready, using a spare, taking a Ready back on a department screen
-- (kds.ticket.ready, kds.ticket.view); HANDOVER — Done or a rider hand-over
-- confirming lines not Ready (R-39; pos.order.done, pos.order.view). No
-- fixed role list. Returns the role to stamp.
CREATE FUNCTION inventory_sale_actor_role(p_user_id uuid, p_branch_id text, p_cause text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE u record; codes text[];
BEGIN
  codes := CASE p_cause
    WHEN 'READY' THEN ARRAY['kds.ticket.ready', 'kds.ticket.view']
    WHEN 'SPARE' THEN ARRAY['kds.ticket.ready', 'kds.ticket.view']
    WHEN 'TAKE_BACK' THEN ARRAY['kds.ticket.ready', 'kds.ticket.view']
    WHEN 'HANDOVER' THEN ARRAY['pos.order.done', 'pos.order.view'] END;
  IF codes IS NULL THEN
    RAISE EXCEPTION 'SALE_ACTOR_INVALID: unknown cause %', p_cause;
  END IF;
  SELECT role, branch_id, active INTO u FROM app_user WHERE id = p_user_id FOR SHARE;
  IF u.role IS NULL OR NOT u.active OR u.branch_id <> p_branch_id THEN
    RAISE EXCEPTION 'SALE_ACTOR_INVALID: user % is not an active user of branch %', p_user_id, p_branch_id;
  END IF;
  IF u.role = 'OWNER' THEN
    RETURN u.role;
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(codes) AS c(code)
    WHERE (u.role = 'STATION' AND c.code NOT LIKE 'kds.%')
       OR EXISTS (SELECT 1 FROM user_permission_override o WHERE o.user_id = p_user_id AND o.permission_code = c.code AND o.effect = 'DENY')
       OR NOT (EXISTS (SELECT 1 FROM role_permission rp WHERE rp.role = u.role AND rp.permission_code = c.code)
               OR EXISTS (SELECT 1 FROM user_permission_override o WHERE o.user_id = p_user_id AND o.permission_code = c.code AND o.effect = 'GRANT'))) THEN
    RAISE EXCEPTION 'SALE_ACTOR_INVALID: user % may not do % (%)', p_user_id, p_cause, array_to_string(codes, ', ');
  END IF;
  RETURN u.role;
END $$;

-- 4. One consumption per (order line, Ready sequence) (rule 5). Kinds:
-- DEDUCTED (recipes in force found; 0 … n SALE movements), FROM_SPARE (the
-- line was made Ready from a spare: no movement, linked to the spare's
-- source consumption, rule 3), NO_RECIPE (the size or an add-on has no
-- version in force: nothing deducted, rule 1), NO_LOCATION (the department
-- has no stock location: nothing deducted). Insert-only except the one
-- take-back stamp (reversed_*), which the partial unique index needs.
CREATE TABLE sale_consumption (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_line_id uuid NOT NULL,
  ready_seq integer NOT NULL CHECK (ready_seq > 0),
  kind text NOT NULL CHECK (kind IN ('DEDUCTED', 'FROM_SPARE', 'NO_RECIPE', 'NO_LOCATION')),
  cause text NOT NULL CHECK (cause IN ('READY', 'SPARE', 'HANDOVER')),
  location_id uuid REFERENCES stock_location(id) ON DELETE RESTRICT,
  menu_item_size_id uuid NOT NULL,
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  movement_count smallint NOT NULL DEFAULT 0 CHECK (movement_count BETWEEN 0 AND 200),
  spare_id uuid,
  source_consumption_id uuid REFERENCES sale_consumption(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  -- Stamped from app_user by the insert trigger (rule 8).
  actor_role text NOT NULL,
  session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  reversed_by uuid REFERENCES app_user(id) ON DELETE RESTRICT,
  -- Stamped by the update guard.
  reversed_role text,
  reversed_session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  reversed_at timestamptz,
  reversed_tx xid8,
  CONSTRAINT sale_consumption_line FOREIGN KEY (order_line_id, branch_id) REFERENCES pos_order_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT sale_consumption_size FOREIGN KEY (menu_item_size_id, branch_id) REFERENCES menu_item_size (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT sale_consumption_spare FOREIGN KEY (spare_id, branch_id) REFERENCES pos_spare (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT sale_consumption_once UNIQUE (order_line_id, ready_seq),
  CONSTRAINT sale_consumption_shape CHECK (CASE kind
    WHEN 'DEDUCTED' THEN location_id IS NOT NULL AND cause <> 'SPARE' AND spare_id IS NULL AND source_consumption_id IS NULL
    WHEN 'NO_RECIPE' THEN location_id IS NOT NULL AND cause <> 'SPARE' AND spare_id IS NULL AND source_consumption_id IS NULL AND movement_count = 0
    WHEN 'NO_LOCATION' THEN location_id IS NULL AND cause <> 'SPARE' AND spare_id IS NULL AND source_consumption_id IS NULL AND movement_count = 0
    WHEN 'FROM_SPARE' THEN cause = 'SPARE' AND spare_id IS NOT NULL AND source_consumption_id IS NOT NULL AND movement_count = 0
  END),
  CONSTRAINT sale_consumption_reversed CHECK ((reversed_by IS NULL) = (reversed_at IS NULL) AND (reversed_by IS NULL) = (reversed_role IS NULL)
    AND (reversed_by IS NULL) = (reversed_tx IS NULL) AND (reversed_by IS NOT NULL OR reversed_session_id IS NULL))
);
-- Rule 5 (review M-4 (c)): at most one un-reversed consumption per line.
CREATE UNIQUE INDEX sale_consumption_one_open ON sale_consumption (order_line_id) WHERE reversed_at IS NULL;
CREATE INDEX sale_consumption_branch_time_idx ON sale_consumption (branch_id, created_at);
CREATE INDEX sale_consumption_location_time_idx ON sale_consumption (location_id, created_at) WHERE location_id IS NOT NULL;
CREATE INDEX sale_consumption_missing_idx ON sale_consumption (branch_id, created_at) WHERE kind IN ('NO_RECIPE', 'NO_LOCATION');
CREATE INDEX sale_consumption_source_idx ON sale_consumption (source_consumption_id) WHERE source_consumption_id IS NOT NULL;

-- Both role columns hold any app_user role (a STATION screen marks Ready).
DO $$
DECLARE roles text[];
BEGIN
  SELECT array_agg(replace(r.m[1], '''''', '''') ORDER BY r.ord) INTO roles
    FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''((?:[^'']|'''')*)''', 'g') WITH ORDINALITY AS r(m, ord)
    WHERE c.conrelid = 'app_user'::regclass AND c.conname = 'app_user_role_check';
  IF roles IS NULL OR NOT roles @> ARRAY['OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'STATION'] THEN
    RAISE EXCEPTION 'app_user_role_check lacks a known role: %', roles;
  END IF;
  EXECUTE format('ALTER TABLE sale_consumption ADD CONSTRAINT sale_consumption_actor_role_check CHECK (actor_role IN (%s))',
    (SELECT string_agg(quote_literal(r), ', ') FROM unnest(roles) AS r));
  EXECUTE format('ALTER TABLE sale_consumption ADD CONSTRAINT sale_consumption_reversed_role_check CHECK (reversed_role IN (%s))',
    (SELECT string_agg(quote_literal(r), ', ') FROM unnest(roles) AS r));
END $$;

CREATE FUNCTION inventory_validate_sale_consumption() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record; loc record; src record; spare_line uuid; link uuid; station_department uuid;
BEGIN
  IF NEW.reversed_by IS NOT NULL OR NEW.reversed_role IS NOT NULL OR NEW.reversed_at IS NOT NULL OR NEW.reversed_session_id IS NOT NULL THEN
    RAISE EXCEPTION 'SALE_CONSUMPTION_INVALID: a consumption is written un-reversed';
  END IF;
  NEW.actor_role := inventory_sale_actor_role(NEW.actor_id, NEW.branch_id, NEW.cause);
  -- 17.9: the actor's own session, not revoked, not past idle or absolute expiry (the route's session test).
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.actor_id AND revoked_at IS NULL
         AND clock_timestamp() < idle_expires_at AND clock_timestamp() < absolute_expires_at) THEN
    RAISE EXCEPTION 'SALE_ACTOR_INVALID: session % is not a live session of the actor', NEW.session_id;
  END IF;
  -- The line is Ready now with this sequence; a deal line is never consumed (its parts are).
  SELECT line_kind, menu_item_size_id, ready_seq, status, quantity, department_id, ready_by,
         pos_line_cancelled_quantity(id) AS cancelled INTO l FROM pos_order_line WHERE id = NEW.order_line_id;
  IF l.line_kind = 'DEAL' OR l.menu_item_size_id <> NEW.menu_item_size_id THEN
    RAISE EXCEPTION 'SALE_LINE_INVALID: line % is a deal line or of another size', NEW.order_line_id;
  END IF;
  IF l.status IS DISTINCT FROM 'READY' OR l.ready_seq <> NEW.ready_seq THEN
    RAISE EXCEPTION 'SALE_LINE_NOT_READY: line % is not Ready with sequence %', NEW.order_line_id, NEW.ready_seq;
  END IF;
  -- 17.4 (b): the quantity left on the line (POS-5: quantity less what was cancelled).
  IF NEW.quantity <> l.quantity - l.cancelled THEN
    RAISE EXCEPTION 'SALE_LINE_INVALID: quantity % is not the % left on line %', NEW.quantity, l.quantity - l.cancelled, NEW.order_line_id;
  END IF;
  -- 17.4 (d): the actor is who made the line Ready.
  IF l.ready_by IS DISTINCT FROM NEW.actor_id THEN
    RAISE EXCEPTION 'SALE_ACTOR_INVALID: user % did not make line % Ready', NEW.actor_id, NEW.order_line_id;
  END IF;
  -- 17.4 (e): a department screen acts only for its own department's lines.
  IF NEW.actor_role = 'STATION' THEN
    SELECT pos_department_id INTO station_department FROM app_user WHERE id = NEW.actor_id;
    IF station_department IS DISTINCT FROM l.department_id THEN
      RAISE EXCEPTION 'SALE_ACTOR_INVALID: the screen of another department may not consume line %', NEW.order_line_id;
    END IF;
  END IF;
  -- 17.4 (a), P6-3: the location is the stock link of the line's (ticket's) department now; NO_LOCATION exactly when it has none.
  SELECT d.stock_location_id INTO link FROM pos_department d WHERE d.id = l.department_id;
  IF NEW.location_id IS DISTINCT FROM link THEN
    RAISE EXCEPTION 'SALE_LOCATION_INVALID: location % is not the stock link of line %''s department', NEW.location_id, NEW.order_line_id;
  END IF;
  IF NEW.location_id IS NOT NULL THEN
    SELECT branch_id, location_type INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
    IF loc.branch_id <> NEW.branch_id OR loc.location_type <> 'KITCHEN' THEN
      RAISE EXCEPTION 'SALE_LOCATION_INVALID: location % is not a kitchen location of branch %', NEW.location_id, NEW.branch_id;
    END IF;
  END IF;
  -- Rule 3: FROM_SPARE exactly when POS recorded the spare's use for this Ready.
  IF NEW.kind = 'FROM_SPARE' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_spare_use u WHERE u.spare_id = NEW.spare_id AND u.line_id = NEW.order_line_id AND u.ready_seq = NEW.ready_seq) THEN
      RAISE EXCEPTION 'SALE_SPARE_INVALID: no use of spare % for this Ready', NEW.spare_id;
    END IF;
    SELECT cl.line_id INTO spare_line FROM pos_spare s JOIN pos_cancellation_line cl ON cl.id = s.cancellation_line_id WHERE s.id = NEW.spare_id;
    SELECT branch_id, order_line_id, menu_item_size_id, reversed_at INTO src FROM sale_consumption WHERE id = NEW.source_consumption_id;
    IF src.branch_id IS DISTINCT FROM NEW.branch_id OR src.menu_item_size_id <> NEW.menu_item_size_id OR src.reversed_at IS NOT NULL
       OR src.order_line_id IS DISTINCT FROM spare_line OR src.order_line_id = NEW.order_line_id THEN
      RAISE EXCEPTION 'SPARE_SOURCE_NOT_FOUND: consumption % is not the open consumption of spare %''s line', NEW.source_consumption_id, NEW.spare_id;
    END IF;
  ELSIF EXISTS (SELECT 1 FROM pos_spare_use u WHERE u.line_id = NEW.order_line_id AND u.ready_seq = NEW.ready_seq) THEN
    RAISE EXCEPTION 'SALE_SPARE_INVALID: this Ready came from a spare and deducts nothing';
  END IF;
  NEW.created_at := clock_timestamp();
  NEW.created_tx := pg_current_xact_id();
  RETURN NEW;
END $$;
CREATE TRIGGER sale_consumption_validate BEFORE INSERT ON sale_consumption
  FOR EACH ROW EXECUTE FUNCTION inventory_validate_sale_consumption();

-- The take-back (rule 5, 6): once, by a user allowed to take a Ready back,
-- after POS put the line back to NEW with the same sequence; nothing else
-- changes. No delete.
CREATE FUNCTION inventory_guard_sale_consumption_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record;
BEGIN
  IF OLD.reversed_at IS NOT NULL OR NEW.reversed_by IS NULL
     OR (to_jsonb(NEW) - ARRAY['reversed_by', 'reversed_role', 'reversed_session_id', 'reversed_at', 'reversed_tx'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['reversed_by', 'reversed_role', 'reversed_session_id', 'reversed_at', 'reversed_tx']) THEN
    RAISE EXCEPTION 'SALE_CONSUMPTION_IMMUTABLE: a consumption changes only once, by its take-back';
  END IF;
  NEW.reversed_role := inventory_sale_actor_role(NEW.reversed_by, NEW.branch_id, 'TAKE_BACK');
  IF NEW.reversed_session_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM user_session WHERE id = NEW.reversed_session_id AND user_id = NEW.reversed_by AND revoked_at IS NULL
         AND clock_timestamp() < idle_expires_at AND clock_timestamp() < absolute_expires_at) THEN
    RAISE EXCEPTION 'SALE_ACTOR_INVALID: session % is not a live session of the actor', NEW.reversed_session_id;
  END IF;
  SELECT status, ready_seq INTO l FROM pos_order_line WHERE id = OLD.order_line_id;
  IF l.status IS DISTINCT FROM 'NEW' OR l.ready_seq <> OLD.ready_seq THEN
    RAISE EXCEPTION 'SALE_LINE_NOT_TAKEN_BACK: line % is not back to NEW after Ready %', OLD.order_line_id, OLD.ready_seq;
  END IF;
  NEW.reversed_at := clock_timestamp();
  NEW.reversed_tx := pg_current_xact_id();
  RETURN NEW;
END $$;
CREATE TRIGGER sale_consumption_guard_update BEFORE UPDATE ON sale_consumption
  FOR EACH ROW EXECUTE FUNCTION inventory_guard_sale_consumption_update();
CREATE TRIGGER sale_consumption_no_delete BEFORE DELETE ON sale_consumption
  FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER sale_consumption_no_truncate BEFORE TRUNCATE ON sale_consumption
  FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 5. What was looked up (rule 1): the size (part 1) and each add-on of the
-- line, with the version in force at the call (NULL = none; the size NULL
-- makes NO_RECIPE, an add-on NULL is listed only, P6-13).
-- Written for DEDUCTED and NO_RECIPE only, in the consumption's transaction.
CREATE TABLE sale_consumption_part (
  consumption_id uuid NOT NULL REFERENCES sale_consumption(id) ON DELETE RESTRICT,
  part_no smallint NOT NULL CHECK (part_no BETWEEN 1 AND 50),
  target_kind text NOT NULL CHECK (target_kind IN ('SIZE', 'ADDON')),
  target_id uuid NOT NULL,
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  recipe_version_id uuid REFERENCES menu_recipe_version(id) ON DELETE RESTRICT,
  PRIMARY KEY (consumption_id, part_no),
  CONSTRAINT sale_consumption_part_target_once UNIQUE (consumption_id, target_id),
  CONSTRAINT sale_consumption_part_size_first CHECK ((part_no = 1) = (target_kind = 'SIZE'))
);
CREATE INDEX sale_consumption_part_missing_idx ON sale_consumption_part (target_id) WHERE recipe_version_id IS NULL;

CREATE FUNCTION inventory_validate_sale_consumption_part() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c record; in_force uuid;
BEGIN
  SELECT kind, created_tx, order_line_id, menu_item_size_id INTO c FROM sale_consumption WHERE id = NEW.consumption_id;
  IF c.kind NOT IN ('DEDUCTED', 'NO_RECIPE') OR c.created_tx <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'SALE_PART_INVALID: parts only with a new DEDUCTED or NO_RECIPE consumption';
  END IF;
  IF NEW.target_kind = 'SIZE' AND (NEW.target_id <> c.menu_item_size_id OR NEW.quantity <> 1) THEN
    RAISE EXCEPTION 'SALE_PART_INVALID: part 1 is the line''s size';
  END IF;
  IF NEW.target_kind = 'ADDON' AND NOT EXISTS (SELECT 1 FROM pos_order_line_addon a WHERE a.line_id = c.order_line_id AND a.addon_id = NEW.target_id) THEN
    RAISE EXCEPTION 'SALE_PART_INVALID: add-on % is not on the line', NEW.target_id;
  END IF;
  SELECT v.id INTO in_force FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE' WHERE r.target_id = NEW.target_id;
  IF NEW.recipe_version_id IS DISTINCT FROM in_force THEN
    RAISE EXCEPTION 'SALE_PART_INVALID: % is not the version in force of %', NEW.recipe_version_id, NEW.target_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sale_consumption_part_validate BEFORE INSERT ON sale_consumption_part
  FOR EACH ROW EXECUTE FUNCTION inventory_validate_sale_consumption_part();
CREATE TRIGGER sale_consumption_part_no_update BEFORE UPDATE OR DELETE ON sale_consumption_part
  FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER sale_consumption_part_no_truncate BEFORE TRUNCATE ON sale_consumption_part
  FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 6. Each SALE / SALE_REVERSAL movement belongs to its consumption (rule 2:
-- one SALE per stock item; rule 5/6: one reversal per SALE, the same item,
-- location and quantity as stored, never the current link or recipe).
CREATE TABLE sale_movement (
  movement_id uuid PRIMARY KEY REFERENCES stock_movement(id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  consumption_id uuid NOT NULL REFERENCES sale_consumption(id) ON DELETE RESTRICT,
  direction text NOT NULL CHECK (direction IN ('SALE', 'SALE_REVERSAL')),
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES stock_location(id) ON DELETE RESTRICT,
  quantity_base numeric(18,6) NOT NULL CHECK (quantity_base > 0),
  reverses_movement_id uuid UNIQUE REFERENCES sale_movement(movement_id) ON DELETE RESTRICT,
  CONSTRAINT sale_movement_reversal_link CHECK ((direction = 'SALE_REVERSAL') = (reverses_movement_id IS NOT NULL)),
  CONSTRAINT sale_movement_item_once UNIQUE (consumption_id, direction, item_id)
);

CREATE FUNCTION inventory_validate_sale_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m record; c record; s record;
BEGIN
  SELECT movement_type, item_id, location_id, quantity_delta INTO m FROM stock_movement WHERE id = NEW.movement_id;
  SELECT branch_id, kind, location_id, created_tx, reversed_at, reversed_tx INTO c FROM sale_consumption WHERE id = NEW.consumption_id;
  IF m.movement_type IS DISTINCT FROM NEW.direction OR m.item_id <> NEW.item_id OR m.location_id <> NEW.location_id
     OR c.branch_id <> NEW.branch_id OR c.location_id IS DISTINCT FROM NEW.location_id
     OR m.quantity_delta <> (CASE NEW.direction WHEN 'SALE' THEN -NEW.quantity_base ELSE NEW.quantity_base END) THEN
    RAISE EXCEPTION 'SALE_MOVEMENT_INVALID: movement % does not match its link', NEW.movement_id;
  END IF;
  IF NEW.direction = 'SALE' THEN
    IF c.kind <> 'DEDUCTED' OR c.reversed_at IS NOT NULL OR c.created_tx <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'SALE_MOVEMENT_INVALID: SALE only with a new DEDUCTED consumption';
    END IF;
  ELSE
    SELECT consumption_id, direction, item_id, location_id, quantity_base INTO s FROM sale_movement WHERE movement_id = NEW.reverses_movement_id;
    IF c.reversed_at IS NULL OR c.reversed_tx <> pg_current_xact_id() OR s.consumption_id IS DISTINCT FROM NEW.consumption_id
       OR s.direction <> 'SALE' OR s.item_id <> NEW.item_id OR s.location_id <> NEW.location_id OR s.quantity_base <> NEW.quantity_base THEN
      RAISE EXCEPTION 'SALE_MOVEMENT_INVALID: a reversal takes back exactly a SALE of the consumption it reverses now';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sale_movement_validate BEFORE INSERT ON sale_movement
  FOR EACH ROW EXECUTE FUNCTION inventory_validate_sale_movement();
CREATE TRIGGER sale_movement_no_update BEFORE UPDATE OR DELETE ON sale_movement
  FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER sale_movement_no_truncate BEFORE TRUNCATE ON sale_movement
  FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- At COMMIT: every SALE / SALE_REVERSAL movement has its link and (17.10) its audit row.
-- SECURITY DEFINER because the runtime role may never read audit tables (the
-- precedent of inventory_check_approval_item_kitchen_stock_up_audited): owned
-- by the migration owner, fixed search_path (this schema, then pg_temp), no
-- EXECUTE for PUBLIC.
CREATE FUNCTION inventory_check_sale_movement_linked() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM sale_movement WHERE movement_id = NEW.id) THEN
    RAISE EXCEPTION 'SALE movement % is not linked to a consumption', NEW.id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM stock_movement_audit WHERE stock_movement_id = NEW.id) THEN
    RAISE EXCEPTION 'SALE movement % has no audit row', NEW.id;
  END IF;
  RETURN NULL;
END $$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_check_sale_movement_linked() SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_check_sale_movement_linked() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER stock_movement_sale_linked AFTER INSERT ON stock_movement
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type IN ('SALE', 'SALE_REVERSAL'))
  EXECUTE FUNCTION inventory_check_sale_movement_linked();

-- At COMMIT: a consumption has movement_count SALE links and its parts; a
-- reversed one has a reversal for every SALE. 17.4 (c): the add-on parts of a
-- DEDUCTED / NO_RECIPE consumption are exactly the line's add-ons, quantity 1
-- each (pos_order_line_addon has one row per add-on and unit).
CREATE FUNCTION inventory_check_sale_consumption_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sales int; reversals int; parts int; missing int; size_missing boolean; addons_differ boolean;
BEGIN
  IF NEW.kind IN ('DEDUCTED', 'NO_RECIPE') THEN
    SELECT EXISTS (
      (SELECT a.addon_id, 1::smallint FROM pos_order_line_addon a WHERE a.line_id = NEW.order_line_id
       EXCEPT SELECT p.target_id, p.quantity FROM sale_consumption_part p WHERE p.consumption_id = NEW.id AND p.target_kind = 'ADDON')
      UNION ALL
      (SELECT p.target_id, p.quantity FROM sale_consumption_part p WHERE p.consumption_id = NEW.id AND p.target_kind = 'ADDON'
       EXCEPT SELECT a.addon_id, 1::smallint FROM pos_order_line_addon a WHERE a.line_id = NEW.order_line_id)) INTO addons_differ;
    IF addons_differ THEN
      RAISE EXCEPTION 'SALE_CONSUMPTION_INCOMPLETE: consumption % does not name exactly the add-ons of its line', NEW.id;
    END IF;
  END IF;
  SELECT count(*) FILTER (WHERE direction = 'SALE'), count(*) FILTER (WHERE direction = 'SALE_REVERSAL') INTO sales, reversals
    FROM sale_movement WHERE consumption_id = NEW.id;
  SELECT count(*), count(*) FILTER (WHERE recipe_version_id IS NULL), coalesce(bool_or(part_no = 1 AND recipe_version_id IS NULL), false)
    INTO parts, missing, size_missing FROM sale_consumption_part WHERE consumption_id = NEW.id;
  IF sales <> NEW.movement_count
     OR (NEW.reversed_at IS NOT NULL AND reversals <> sales) OR (NEW.reversed_at IS NULL AND reversals <> 0)
     -- P6-13: DEDUCTED needs the size's recipe; an add-on part may be missing (listed, deducts nothing).
     OR (NEW.kind = 'DEDUCTED' AND (parts = 0 OR size_missing))
     OR (NEW.kind = 'NO_RECIPE' AND NOT size_missing)
     OR (NEW.kind IN ('FROM_SPARE', 'NO_LOCATION') AND parts <> 0) THEN
    RAISE EXCEPTION 'SALE_CONSUMPTION_INCOMPLETE: consumption % (% SALE of %, % reversals, % parts, % missing)',
      NEW.id, sales, NEW.movement_count, reversals, parts, missing;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sale_consumption_complete AFTER INSERT OR UPDATE ON sale_consumption
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_sale_consumption_complete();

-- 7. The movement audit of a sale (rule 8): actor_role may be STATION (added
-- relative to the current list; every other app_user role is already
-- there), and for a SALE / SALE_REVERSAL movement the actor and role are
-- stamped from its consumption (the link is written before the audit).
SELECT pg_temp.pos6_set_values('stock_movement_audit', 'stock_movement_audit_actor_role_check', 'actor_role', ARRAY['STATION'], ARRAY[]::text[]);
DO $$
DECLARE roles text[]; audit_roles text[];
BEGIN
  SELECT array_agg(replace(r.m[1], '''''', '''')) INTO roles
    FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''((?:[^'']|'''')*)''', 'g') AS r(m)
    WHERE c.conrelid = 'app_user'::regclass AND c.conname = 'app_user_role_check';
  SELECT array_agg(replace(r.m[1], '''''', '''')) INTO audit_roles
    FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''((?:[^'']|'''')*)''', 'g') AS r(m)
    WHERE c.conrelid = 'stock_movement_audit'::regclass AND c.conname = 'stock_movement_audit_actor_role_check';
  IF NOT audit_roles @> roles THEN
    RAISE EXCEPTION 'stock_movement_audit_actor_role_check (%) lacks an app_user role (%)', audit_roles, roles;
  END IF;
END $$;

CREATE FUNCTION inventory_stamp_sale_movement_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  SELECT sm.direction, c.actor_id, c.actor_role, c.reversed_by, c.reversed_role INTO r
    FROM sale_movement sm JOIN sale_consumption c ON c.id = sm.consumption_id WHERE sm.movement_id = NEW.stock_movement_id;
  IF r.direction IS NULL THEN
    IF EXISTS (SELECT 1 FROM stock_movement WHERE id = NEW.stock_movement_id AND movement_type IN ('SALE', 'SALE_REVERSAL')) THEN
      RAISE EXCEPTION 'SALE_MOVEMENT_INVALID: the audit of a sale movement comes after its link';
    END IF;
    RETURN NEW;
  END IF;
  IF r.direction = 'SALE' THEN
    NEW.actor_id := r.actor_id::text;
    NEW.actor_role := r.actor_role;
  ELSE
    NEW.actor_id := r.reversed_by::text;
    NEW.actor_role := r.reversed_role;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movement_audit_sale_stamp BEFORE INSERT ON stock_movement_audit
  FOR EACH ROW EXECUTE FUNCTION inventory_stamp_sale_movement_audit();

-- 8. The day report's department links and moves (contract 7.4, rcp-1 9
-- rule 10): the menu_audit rows of a business day [opened_at, closed_at or
-- now] where a department's stock link or an item's department changed. The
-- runtime role may never read audit tables, so this one narrow read is a
-- SECURITY DEFINER function (owner = the migration owner, fixed search_path,
-- no EXECUTE for PUBLIC; the runtime role gets EXECUTE in runtime-grants.sql)
-- returning only ids, names, who and when; never an audit row's other data.
CREATE FUNCTION pos_day_stock_links(p_day_id uuid, p_branch_id text)
RETURNS TABLE (entity_type text, entity_id uuid, actor_id text, occurred_at timestamptz, name text,
               before_location_id text, after_location_id text, before_department_name text, after_department_name text)
LANGUAGE sql STABLE SECURITY DEFINER AS $$
  WITH t AS (SELECT d.branch_id, d.opened_at, COALESCE(d.closed_at, clock_timestamp()) AS at
             FROM pos_business_day d WHERE d.id = p_day_id AND d.branch_id = p_branch_id)
  SELECT a.entity_type, a.entity_id, a.actor_id, a.occurred_at, a.after_data ->> 'name',
         a.before_data ->> 'stock_location_id', a.after_data ->> 'stock_location_id',
         a.before_data ->> 'department_name', a.after_data ->> 'department_name'
  FROM t JOIN menu_audit a ON a.branch_id = t.branch_id AND a.occurred_at >= t.opened_at AND a.occurred_at <= t.at
  WHERE (a.entity_type = 'DEPARTMENT' AND (a.after_data ->> 'stock_location_id') IS DISTINCT FROM (a.before_data ->> 'stock_location_id'))
     OR (a.entity_type = 'ITEM' AND a.before_data IS NOT NULL AND (a.after_data ->> 'department_id') IS DISTINCT FROM (a.before_data ->> 'department_id'))
  ORDER BY a.occurred_at, a.id
$$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION pos_day_stock_links(uuid, text) SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION pos_day_stock_links(uuid, text) FROM PUBLIC;

-- Down Migration
-- Refuses (and changes nothing) once any POS-6 record exists: a
-- consumption, a SALE / SALE_REVERSAL movement, or a movement audit row of a
-- STATION. Otherwise removes every object and value it added: the type list
-- and the audit role list lose only POS-6's values; the shape CHECK and the
-- ledger trigger function get their earlier text back.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sale_consumption) OR EXISTS (SELECT 1 FROM stock_movement WHERE movement_type IN ('SALE', 'SALE_REVERSAL'))
     OR EXISTS (SELECT 1 FROM stock_movement_audit WHERE actor_role = 'STATION') THEN
    RAISE EXCEPTION 'Rollback of POS-6 refused: sale consumptions or sale movements exist (stock history is never deleted)';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.pos6_set_values(p_table regclass, p_constraint text, p_column text, p_add text[], p_remove text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = p_table AND c.conname = p_constraint;
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % not found', p_constraint, p_table;
  END IF;
  SELECT array_agg(replace(r.m[1], '''''', '''') ORDER BY r.ord) INTO current_values
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format('CHECK ((%I = ANY (ARRAY[%s])))', p_column,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of % is not a plain list of values; refused: %', p_constraint, p_table, def;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_add) AS a(v) WHERE a.v IS NULL OR a.v = ANY (current_values))
     OR EXISTS (SELECT 1 FROM unnest(p_remove) AS d(v) WHERE d.v IS NULL OR NOT (d.v = ANY (current_values))) THEN
    RAISE EXCEPTION 'Constraint % of %: a value to add is already there, or a value to remove is not: %', p_constraint, p_table, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o)) z;
  IF wanted IS NULL THEN
    RAISE EXCEPTION 'Constraint % of % would hold no value', p_constraint, p_table;
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', p_table, p_constraint);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table, p_constraint, p_column,
    (SELECT string_agg(quote_literal(v), ', ') FROM unnest(wanted) AS v));
END $$;

DROP FUNCTION pos_day_stock_links(uuid, text);
DROP TRIGGER stock_movement_audit_sale_stamp ON stock_movement_audit;
DROP FUNCTION inventory_stamp_sale_movement_audit();
SELECT pg_temp.pos6_set_values('stock_movement_audit', 'stock_movement_audit_actor_role_check', 'actor_role', ARRAY[]::text[], ARRAY['STATION']);

DROP TRIGGER sale_consumption_complete ON sale_consumption;
DROP FUNCTION inventory_check_sale_consumption_complete();
DROP TRIGGER stock_movement_sale_linked ON stock_movement;
DROP FUNCTION inventory_check_sale_movement_linked();
DROP TABLE sale_movement;
DROP FUNCTION inventory_validate_sale_movement();
DROP TABLE sale_consumption_part;
DROP FUNCTION inventory_validate_sale_consumption_part();
DROP TABLE sale_consumption;
DROP FUNCTION inventory_guard_sale_consumption_update();
DROP FUNCTION inventory_validate_sale_consumption();
DROP FUNCTION inventory_sale_actor_role(uuid, text, text);

DO $$
DECLARE
  src text := pg_get_functiondef('inventory_validate_stock_movement'::regproc);
  old_phrase text := 'NEW.movement_type NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'', ''SALE'')';
  new_phrase text := 'NEW.movement_type NOT IN (''TRANSFER_OUT'', ''TRANSFER_EXCESS_OUT'')';
BEGIN
  IF (length(src) - length(replace(src, old_phrase, ''))) / length(old_phrase) <> 1 THEN
    RAISE EXCEPTION 'inventory_validate_stock_movement is not the POS-6 definition; restore by hand';
  END IF;
  EXECUTE replace(src, old_phrase, new_phrase);
END $$;

-- 17.5: the shape CHECK is rewritten only if it is exactly POS-6's text.
DO $$
BEGIN
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
      WHERE c.conname = 'stock_movement_check' AND c.conrelid = 'stock_movement'::regclass)
     IS DISTINCT FROM 'CHECK ((((movement_type = ''OPENING''::text) AND (quantity_delta > (0)::numeric) AND (reason IS NULL)) OR ((movement_type = ''ADJUSTMENT''::text) AND (reason IS NOT NULL)) OR ((movement_type = ANY (ARRAY[''RECEIPT''::text, ''TRANSFER_IN''::text, ''TRANSFER_RETURN''::text, ''PRODUCTION_OUTPUT''::text, ''SALE_REVERSAL''::text])) AND (quantity_delta > (0)::numeric) AND (reason IS NULL)) OR ((movement_type = ANY (ARRAY[''TRANSFER_OUT''::text, ''TRANSFER_EXCESS_OUT''::text, ''PRODUCTION_REVERSAL''::text, ''SALE''::text])) AND (quantity_delta < (0)::numeric) AND (reason IS NULL))))' THEN
    RAISE EXCEPTION 'stock_movement_check is not the POS-6 definition; another migration changed it: restore by hand';
  END IF;
END $$;
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check CHECK (
  (movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
  OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'PRODUCTION_OUTPUT') AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'PRODUCTION_REVERSAL') AND quantity_delta < 0 AND reason IS NULL));
SELECT pg_temp.pos6_set_values('stock_movement', 'stock_movement_movement_type_check', 'movement_type',
  ARRAY[]::text[], ARRAY['SALE', 'SALE_REVERSAL']);
