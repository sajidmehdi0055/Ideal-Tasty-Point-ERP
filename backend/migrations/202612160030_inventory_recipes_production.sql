-- Up Migration
-- RCP-1 (menu recipes) and PRD-0 (Upper Kitchen batch entry);
-- docs/engineering/rcp-1-prd-0-contract.md revision 3. Plan
-- docs/engineering/pos-kds-purchaser-plan.md R-83 … R-89, R-107 … R-111;
-- owner answers PKQ-18 … PKQ-25 (2026-12-10) and PKQ-26, PKQ-72 … PKQ-76
-- (2026-12-13): every recipe change after a recipe's first version by
-- anyone but an Owner takes effect only after an Owner's approval; each
-- department's location is served by its own Kitchen login. Security
-- design review of 7616c98 applied: roles stamped from app_user (M-1), the
-- base unit frozen while a recipe uses an item (M-2), value lists widened
-- relative to their current definition (M-3), plain-text CHECKs (m-3).
-- Re-check of 3faa6fa applied: strict value-list helpers (MINOR-1), audit
-- actor checked and role stamped (MINOR-2), a batch of an Owner / Manager
-- or of an approval item reversed only by them (MINOR-6). Revision 3b: one
-- audit row per version action / batch, a session named is the actor's own,
-- the helpers refuse NULL or absent values.
-- Additive: new tables, functions, triggers, a POS read-contract view, one
-- new column (pos_department.stock_location_id), two new ledger types
-- (PRODUCTION_OUTPUT, PRODUCTION_REVERSAL), the notification entity type
-- RECIPE_CHANGE, permission seeds. Changed existing objects: the
-- stock-movement type list (widened relative), its shape CHECK (re-written
-- only after checking it is the expected text), the three notification
-- entity-type lists (widened relative). No existing row changes.
-- Order (contract 2.2): POS-4 202612150010, POS-5 202612160010, this
-- 202612160030, PUR-1 202612170010; whichever slice lands second renumbers
-- above main's highest migration; --check-order false is never used.
-- No stock effect of recipes; POS-6 builds the stock-from-sales contract.

-- 0. Helpers, in pg_temp (they exist only in this migration's session).
-- Reads the values of a plain value-list CHECK of one table (re-check
-- MINOR-1): found by table and name; values un-doubled ('O''X' is O'X, ''
-- is the empty value); refused unless the definition is exactly
-- CHECK ((col = ANY (ARRAY[...]))) re-rendered from those values for p_col
-- (for one value PostgreSQL's own CHECK ((col = 'v'::text))).
CREATE OR REPLACE FUNCTION pg_temp.rcp1_list_values(p_table text, p_con text, p_col text) RETURNS text[] LANGUAGE plpgsql AS $$
DECLARE def text; vals text[]; rendered text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c
  WHERE c.conrelid = p_table::regclass AND c.conname = p_con AND c.contype = 'c';
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % on % not found', p_con, p_table;
  END IF;
  SELECT array_agg(replace(m.v[1], '''''', '''') ORDER BY m.n) INTO vals
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''::text', 'g') WITH ORDINALITY AS m(v, n);
  rendered := format('CHECK ((%I = ANY (ARRAY[%s])))', p_col,
    (SELECT string_agg(quote_literal(u.v) || '::text', ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
  IF cardinality(vals) = 1 THEN
    -- PostgreSQL shows a one-value IN list as CHECK ((col = 'v'::text)).
    rendered := format('CHECK ((%I = %L::text))', p_col, vals[1]);
  END IF;
  IF vals IS NULL OR def IS DISTINCT FROM rendered THEN
    RAISE EXCEPTION 'Constraint % on % is not a plain value list of %: %', p_con, p_table, p_col, def;
  END IF;
  RETURN vals;
END $$;
-- Appends values to a plain value-list CHECK, keeping whatever it holds now.
CREATE OR REPLACE FUNCTION pg_temp.rcp1_widen(p_table text, p_con text, p_col text, p_add text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE vals text[]; v text;
BEGIN
  IF p_add IS NULL OR cardinality(p_add) = 0 OR array_position(p_add, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Values to add to % must be given and not NULL: %', p_con, p_add;
  END IF;
  vals := pg_temp.rcp1_list_values(p_table, p_con, p_col);
  FOREACH v IN ARRAY p_add LOOP
    IF v = ANY (vals) THEN
      RAISE EXCEPTION 'Constraint % already allows %', p_con, v;
    END IF;
    vals := vals || v;
  END LOOP;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table::regclass, p_con, p_con, p_col,
    (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
END $$;

-- 1. POS menu read contract (MODULE-BOUNDARIES: POS offers Inventory the
-- menu item sizes and add-ons: ids, names, active). Owned by POS; Inventory
-- only reads it. Deal sizes are not recipe targets (R-87).
CREATE VIEW pos_menu_recipe_target AS
  SELECT 'SIZE'::text AS target_kind, s.id AS target_id, s.branch_id,
         i.id AS menu_item_id, i.code AS item_code, i.name AS item_name, i.name_ur AS item_name_ur,
         s.name AS size_name, s.name_ur AS size_name_ur, c.name AS category_name,
         i.department_id, d.name AS department_name,
         (i.active AND s.active) AS active, i.sort_order AS item_sort, s.sort_order AS size_sort
  FROM menu_item_size s
  JOIN menu_item i ON i.id = s.menu_item_id
  JOIN menu_category c ON c.id = i.category_id
  JOIN pos_department d ON d.id = i.department_id
  WHERE s.item_kind = 'ITEM'
  UNION ALL
  SELECT 'ADDON'::text, a.id, a.branch_id,
         NULL::uuid, NULL::text, g.name, g.name_ur,
         a.name, a.name_ur, NULL::text,
         NULL::uuid, NULL::text,
         (g.active AND a.active), g.sort_order, a.sort_order
  FROM menu_addon a
  JOIN menu_addon_group g ON g.id = a.addon_group_id;

-- 2. Who acts (review M-1): the database reads the acting user's row
-- instead of trusting a role label. An active user of the branch, never a
-- department screen (STATION). Returns the role to stamp. FOR SHARE: a
-- concurrent role change or deactivation commits first or waits.
CREATE FUNCTION inventory_actor_role(p_user_id uuid, p_branch_id text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE u record;
BEGIN
  SELECT role, branch_id, active INTO u FROM app_user WHERE id = p_user_id FOR SHARE;
  IF u.role IS NULL THEN
    RAISE EXCEPTION 'ACTOR_INVALID: unknown user %', p_user_id;
  END IF;
  IF NOT u.active OR u.branch_id <> p_branch_id THEN
    RAISE EXCEPTION 'ACTOR_INVALID: user % is not an active user of branch %', p_user_id, p_branch_id;
  END IF;
  IF u.role = 'STATION' THEN
    RAISE EXCEPTION 'ACTOR_INVALID: a department screen does not write recipes or batches';
  END IF;
  RETURN u.role;
END $$;

-- 3. Recipes (R-87): one head per menu size (ITEM kind only) or add-on;
-- versions are insert-only in content; lines are insert-only.
CREATE TABLE menu_recipe (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  target_kind text NOT NULL CHECK (target_kind IN ('SIZE', 'ADDON')),
  menu_item_size_id uuid,
  size_item_kind text NOT NULL DEFAULT 'ITEM' CHECK (size_item_kind = 'ITEM'),
  menu_addon_id uuid,
  -- The size or add-on id (ids are unique across both tables): one join key
  -- for the recipe list against pos_menu_recipe_target.target_id.
  target_id uuid GENERATED ALWAYS AS (COALESCE(menu_item_size_id, menu_addon_id)) STORED NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_recipe_target CHECK ((target_kind = 'SIZE') = (menu_item_size_id IS NOT NULL)
                                       AND (target_kind = 'ADDON') = (menu_addon_id IS NOT NULL)),
  CONSTRAINT menu_recipe_size FOREIGN KEY (menu_item_size_id, branch_id, size_item_kind)
    REFERENCES menu_item_size(id, branch_id, item_kind) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_addon FOREIGN KEY (menu_addon_id, branch_id) REFERENCES menu_addon(id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX menu_recipe_target_unique ON menu_recipe (target_id);
CREATE TRIGGER menu_recipe_no_update BEFORE UPDATE OR DELETE ON menu_recipe
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_no_truncate BEFORE TRUNCATE ON menu_recipe
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE TABLE menu_recipe_version (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  recipe_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  status text NOT NULL CHECK (status IN ('PENDING', 'ACTIVE', 'REPLACED', 'REJECTED', 'WITHDRAWN')),
  base_version_id uuid REFERENCES menu_recipe_version(id) ON DELETE RESTRICT,
  line_count smallint NOT NULL CHECK (line_count BETWEEN 0 AND 40),
  change_note text CHECK (change_note IS NULL OR (char_length(change_note) BETWEEN 3 AND 300 AND change_note = btrim(change_note))),
  proposed_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  -- Stamped from app_user by the insert trigger (review M-1).
  proposed_role text NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  needs_approval boolean NOT NULL,
  decided_by uuid REFERENCES app_user(id) ON DELETE RESTRICT,
  -- Stamped from app_user by the update guard (review M-1).
  decided_role text,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR (char_length(decision_note) BETWEEN 1 AND 300 AND decision_note = btrim(decision_note))),
  effective_from timestamptz,
  effective_to timestamptz,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  -- Idempotency-Key of the save (C.0.5); NULL only for writers without a
  -- request (a later import).
  request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT menu_recipe_version_proposed_role_not_station CHECK (proposed_role <> 'STATION'),
  CONSTRAINT menu_recipe_version_decided_role_not_station CHECK (decided_role <> 'STATION'),
  -- Review m-3 (the PUR-1 set): no control character, line / paragraph
  -- separator or bidi control in a free text.
  CONSTRAINT menu_recipe_version_plain_text CHECK (
    concat_ws(' ', change_note, decision_note) !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT menu_recipe_version_request CHECK ((request_key IS NULL) = (request_hash IS NULL)),
  CONSTRAINT menu_recipe_version_request_unique UNIQUE (branch_id, proposed_by, request_key),
  CONSTRAINT menu_recipe_version_recipe FOREIGN KEY (recipe_id, branch_id) REFERENCES menu_recipe(id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_version_no_unique UNIQUE (recipe_id, version_no),
  CONSTRAINT menu_recipe_version_id_branch_unique UNIQUE (id, branch_id),
  -- A change of a recipe that was already in force says why (DEFAULT).
  CONSTRAINT menu_recipe_version_note CHECK (base_version_id IS NULL OR change_note IS NOT NULL),
  CONSTRAINT menu_recipe_version_decided CHECK ((decided_by IS NULL) = (decided_at IS NULL) AND (decided_by IS NULL) = (decided_role IS NULL)),
  CONSTRAINT menu_recipe_version_shape CHECK (CASE status
    WHEN 'PENDING' THEN needs_approval AND decided_by IS NULL AND effective_from IS NULL AND effective_to IS NULL AND decision_note IS NULL
    WHEN 'ACTIVE' THEN effective_from IS NOT NULL AND effective_to IS NULL
      AND (CASE WHEN needs_approval THEN decided_role = 'OWNER' AND decided_by <> proposed_by ELSE decided_by IS NULL END)
    WHEN 'REPLACED' THEN effective_from IS NOT NULL AND effective_to IS NOT NULL AND effective_to >= effective_from
      AND (CASE WHEN needs_approval THEN decided_role = 'OWNER' AND decided_by <> proposed_by ELSE decided_by IS NULL END)
    WHEN 'REJECTED' THEN needs_approval AND decided_role = 'OWNER' AND decided_by <> proposed_by AND effective_from IS NULL AND effective_to IS NULL
    WHEN 'WITHDRAWN' THEN needs_approval AND decided_by = proposed_by AND effective_from IS NULL AND effective_to IS NULL
  END)
);
CREATE UNIQUE INDEX menu_recipe_version_one_active ON menu_recipe_version (recipe_id) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX menu_recipe_version_one_pending ON menu_recipe_version (recipe_id) WHERE status = 'PENDING';
CREATE INDEX menu_recipe_version_pending_idx ON menu_recipe_version (branch_id, proposed_at) WHERE status = 'PENDING';
CREATE INDEX menu_recipe_version_history_idx ON menu_recipe_version (recipe_id, version_no DESC);

-- May this role's version take effect without approval? (PKQ-26, owner
-- 2026-12-13: "Haan, Owner ke ilawa har tabdeeli Owner ki manzoori se".)
-- Owner: always. Manager: only the recipe's first version (no version of it
-- was ever in force). Anyone else: never.
CREATE FUNCTION inventory_recipe_direct_allowed(p_recipe_id uuid, p_role text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_role = 'OWNER'
      OR (p_role = 'MANAGER'
          AND NOT EXISTS (SELECT 1 FROM menu_recipe_version WHERE recipe_id = p_recipe_id AND effective_from IS NOT NULL))
$$;

-- The version that was in force last (ACTIVE, or the newest REPLACED); NULL
-- when the recipe was never in force. A new version is always based on it.
CREATE FUNCTION inventory_recipe_last_in_force(p_recipe_id uuid, p_except uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM menu_recipe_version
  WHERE recipe_id = p_recipe_id AND effective_from IS NOT NULL AND id IS DISTINCT FROM p_except
  ORDER BY effective_from DESC, version_no DESC LIMIT 1
$$;

CREATE FUNCTION inventory_validate_recipe_version_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE direct boolean;
BEGIN
  -- Serialise versions of one recipe (the service took the same lock first;
  -- an advisory lock because the runtime role has no UPDATE on menu_recipe).
  PERFORM pg_advisory_xact_lock(hashtextextended('menu_recipe:' || NEW.recipe_id::text, 0));
  -- Review M-1: the role is the proposer's own, read under a share lock.
  NEW.proposed_role := inventory_actor_role(NEW.proposed_by, NEW.branch_id);
  NEW.version_no := COALESCE((SELECT max(version_no) FROM menu_recipe_version WHERE recipe_id = NEW.recipe_id), 0) + 1;
  NEW.created_tx := pg_current_xact_id();
  NEW.proposed_at := clock_timestamp();
  IF NEW.base_version_id IS DISTINCT FROM inventory_recipe_last_in_force(NEW.recipe_id, NULL) THEN
    RAISE EXCEPTION 'RECIPE_BASE_STALE: a new recipe version must be based on the version in force';
  END IF;
  IF NEW.decided_by IS NOT NULL OR NEW.decided_role IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decision_note IS NOT NULL
     OR NEW.effective_to IS NOT NULL THEN
    RAISE EXCEPTION 'A new recipe version carries no decision and no end';
  END IF;
  direct := inventory_recipe_direct_allowed(NEW.recipe_id, NEW.proposed_role);
  IF NEW.needs_approval = direct THEN
    RAISE EXCEPTION 'RECIPE_APPROVAL_RULE: this version % approval', CASE WHEN direct THEN 'does not need' ELSE 'needs' END;
  END IF;
  IF direct THEN
    IF NEW.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'A version that needs no approval takes effect at once (ACTIVE)';
    END IF;
    IF EXISTS (SELECT 1 FROM menu_recipe_version WHERE recipe_id = NEW.recipe_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'RECIPE_CHANGE_PENDING: a change of this recipe is waiting for approval';
    END IF;
    NEW.effective_from := now();
  ELSE
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION 'A version that needs approval starts PENDING';
    END IF;
    NEW.effective_from := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_version_validate_insert BEFORE INSERT ON menu_recipe_version
FOR EACH ROW EXECUTE FUNCTION inventory_validate_recipe_version_insert();

CREATE FUNCTION inventory_guard_recipe_version_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE decider_role text;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.recipe_id IS DISTINCT FROM OLD.recipe_id
     OR NEW.version_no IS DISTINCT FROM OLD.version_no OR NEW.base_version_id IS DISTINCT FROM OLD.base_version_id
     OR NEW.line_count IS DISTINCT FROM OLD.line_count OR NEW.change_note IS DISTINCT FROM OLD.change_note
     OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by OR NEW.proposed_role IS DISTINCT FROM OLD.proposed_role
     OR NEW.proposed_at IS DISTINCT FROM OLD.proposed_at OR NEW.needs_approval IS DISTINCT FROM OLD.needs_approval
     OR NEW.created_tx IS DISTINCT FROM OLD.created_tx OR NEW.request_key IS DISTINCT FROM OLD.request_key
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash THEN
    RAISE EXCEPTION 'The content of a recipe version never changes';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('menu_recipe:' || NEW.recipe_id::text, 0));
  IF OLD.status = 'PENDING' AND NEW.status IN ('ACTIVE', 'REJECTED', 'WITHDRAWN') THEN
    IF NEW.decided_by IS NULL THEN
      RAISE EXCEPTION 'A decision names who decided';
    END IF;
    -- Review M-1: the decider's role comes from his user row.
    decider_role := inventory_actor_role(NEW.decided_by, NEW.branch_id);
    NEW.decided_role := decider_role;
    IF NEW.status IN ('ACTIVE', 'REJECTED') AND decider_role <> 'OWNER' THEN
      RAISE EXCEPTION 'RECIPE_DECIDER_NOT_OWNER: only an active Owner of the branch approves or rejects a recipe change';
    END IF;
    IF NEW.status = 'WITHDRAWN' AND NEW.decided_by <> OLD.proposed_by THEN
      RAISE EXCEPTION 'RECIPE_NOT_YOUR_CHANGE: only the proposer withdraws a recipe change';
    END IF;
    NEW.decided_at := clock_timestamp();
    IF NEW.status = 'ACTIVE' THEN
      IF NEW.base_version_id IS DISTINCT FROM inventory_recipe_last_in_force(NEW.recipe_id, NEW.id) THEN
        RAISE EXCEPTION 'RECIPE_BASE_STALE: the recipe changed after this version was proposed';
      END IF;
      NEW.effective_from := now();
    ELSIF NEW.effective_from IS NOT NULL OR NEW.effective_to IS NOT NULL THEN
      RAISE EXCEPTION 'A rejected or withdrawn version never takes effect';
    END IF;
    IF NEW.effective_to IS NOT NULL THEN
      RAISE EXCEPTION 'A version taking effect has no end';
    END IF;
  ELSIF OLD.status = 'ACTIVE' AND NEW.status = 'REPLACED' THEN
    IF NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_role IS DISTINCT FROM OLD.decided_role
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at OR NEW.decision_note IS DISTINCT FROM OLD.decision_note
       OR NEW.effective_from IS DISTINCT FROM OLD.effective_from THEN
      RAISE EXCEPTION 'Replacing a version changes only its status and end';
    END IF;
    NEW.effective_to := now();
  ELSE
    RAISE EXCEPTION 'Recipe version % cannot change from % to %', OLD.version_no, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_version_guard_update BEFORE UPDATE ON menu_recipe_version
FOR EACH ROW EXECUTE FUNCTION inventory_guard_recipe_version_update();
CREATE TRIGGER menu_recipe_version_no_delete BEFORE DELETE ON menu_recipe_version
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_version_no_truncate BEFORE TRUNCATE ON menu_recipe_version
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- At COMMIT: a new version has exactly line_count lines; a replaced version
-- has a successor in force (one recipe never ends up with none).
CREATE FUNCTION inventory_check_recipe_version_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND (SELECT count(*) FROM menu_recipe_line WHERE version_id = NEW.id) <> NEW.line_count THEN
    RAISE EXCEPTION 'Recipe version % must have exactly % lines', NEW.version_no, NEW.line_count;
  END IF;
  IF NEW.status = 'REPLACED' AND NOT EXISTS (SELECT 1 FROM menu_recipe_version WHERE recipe_id = NEW.recipe_id AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'RECIPE_NO_SUCCESSOR: a replaced recipe version needs a version in force after it';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER menu_recipe_version_state AFTER INSERT OR UPDATE ON menu_recipe_version
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_recipe_version_state();

CREATE TABLE menu_recipe_line (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  version_id uuid NOT NULL,
  line_no smallint NOT NULL CHECK (line_no BETWEEN 1 AND 40),
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  pack_variant_id uuid REFERENCES pack_variant(id) ON DELETE RESTRICT,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0 AND quantity <= 100000),
  conversion_factor numeric(18,6) NOT NULL CHECK (conversion_factor > 0),
  quantity_base numeric(18,6) NOT NULL CHECK (quantity_base > 0),
  -- The item's base unit when the line was saved (review M-2), stamped.
  base_uom_id uuid NOT NULL REFERENCES uom_master(id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_line_version FOREIGN KEY (version_id, branch_id) REFERENCES menu_recipe_version(id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_line_no_unique UNIQUE (version_id, line_no),
  CONSTRAINT menu_recipe_line_item_unique UNIQUE (version_id, item_id)
);
CREATE INDEX menu_recipe_line_item_idx ON menu_recipe_line (item_id);

-- Lines only with their version, in its transaction; the stock item must be
-- active and of the branch; a pack must be the item's and active; the base
-- quantity comes from the pack's factor (ADR-0007: never guessed) and the
-- item's base unit is stamped.
CREATE FUNCTION inventory_validate_recipe_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v record; it record; pv record;
BEGIN
  SELECT status, created_tx INTO v FROM menu_recipe_version WHERE id = NEW.version_id;
  IF v.created_tx IS DISTINCT FROM pg_current_xact_id() OR v.status NOT IN ('PENDING', 'ACTIVE') THEN
    RAISE EXCEPTION 'Recipe lines are written only together with their new version';
  END IF;
  -- FOR SHARE: the item can neither be switched off nor get another base
  -- unit before this line commits (and such a change that committed first is seen here).
  SELECT branch_id, active, base_uom_id INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A recipe line names a stock item of the same branch';
  END IF;
  IF NOT it.active THEN
    RAISE EXCEPTION 'RECIPE_ITEM_INACTIVE: an inactive stock item cannot be put in a recipe';
  END IF;
  NEW.base_uom_id := it.base_uom_id;
  IF NEW.pack_variant_id IS NULL THEN
    NEW.conversion_factor := 1;
  ELSE
    SELECT item_id, active, conversion_factor INTO pv FROM pack_variant WHERE id = NEW.pack_variant_id FOR SHARE;
    IF pv.item_id IS DISTINCT FROM NEW.item_id THEN
      RAISE EXCEPTION 'RECIPE_PACK_NOT_OF_ITEM: the pack is not a pack of this item';
    END IF;
    IF NOT pv.active THEN
      RAISE EXCEPTION 'RECIPE_PACK_INACTIVE: an inactive pack cannot be used';
    END IF;
    NEW.conversion_factor := pv.conversion_factor;
  END IF;
  NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6);
  IF NEW.quantity_base <= 0 THEN
    RAISE EXCEPTION 'RECIPE_QUANTITY_TOO_SMALL: the quantity is below 0.000001 of the base unit';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_line_validate BEFORE INSERT ON menu_recipe_line
FOR EACH ROW EXECUTE FUNCTION inventory_validate_recipe_line();
CREATE TRIGGER menu_recipe_line_no_update BEFORE UPDATE OR DELETE ON menu_recipe_line
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_line_no_truncate BEFORE TRUNCATE ON menu_recipe_line
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- An item named by a recipe version in force or waiting can neither be
-- switched off (POS-6 would deduct an inactive item) nor get another base
-- unit (review M-2: its stored base quantities would silently mean another
-- unit). Change the recipes first.
CREATE FUNCTION inventory_block_item_change_in_active_recipe() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_recipe_line l JOIN menu_recipe_version v ON v.id = l.version_id
             WHERE l.item_id = NEW.id AND v.status IN ('ACTIVE', 'PENDING')) THEN
    RAISE EXCEPTION 'ITEM_IN_ACTIVE_RECIPE: this item is used by a recipe in force or waiting for approval; its % cannot change',
      CASE WHEN OLD.base_uom_id IS DISTINCT FROM NEW.base_uom_id THEN 'base unit' ELSE 'active status' END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_master_recipe_in_force BEFORE UPDATE ON item_master
FOR EACH ROW WHEN ((OLD.active AND NOT NEW.active) OR OLD.base_uom_id IS DISTINCT FROM NEW.base_uom_id)
EXECUTE FUNCTION inventory_block_item_change_in_active_recipe();

-- actor_role is stamped (trigger below) and gets its value-list CHECK in
-- section 7.
CREATE TABLE menu_recipe_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  version_id uuid NOT NULL REFERENCES menu_recipe_version(id) ON DELETE RESTRICT,
  recipe_id uuid NOT NULL REFERENCES menu_recipe(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('PROPOSE', 'ACTIVATE', 'APPROVE', 'REJECT', 'WITHDRAW')),
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  before_data jsonb,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX menu_recipe_audit_recipe_idx ON menu_recipe_audit (recipe_id, occurred_at);
-- Re-check 3b N-1: one audit row per action of a version.
CREATE UNIQUE INDEX menu_recipe_audit_one_per_action ON menu_recipe_audit (version_id, action);
-- Re-check MINOR-2: the actor is the version's proposer (PROPOSE, ACTIVATE,
-- WITHDRAW) or decider (APPROVE, REJECT), the action fits the version, and
-- actor_role is stamped from the actor's user row (whatever the caller sent).
CREATE FUNCTION inventory_stamp_recipe_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v record; fits boolean; expected uuid;
BEGIN
  SELECT recipe_id, branch_id, status, needs_approval, proposed_by, decided_by INTO v FROM menu_recipe_version WHERE id = NEW.version_id;
  fits := CASE NEW.action
    WHEN 'PROPOSE' THEN v.needs_approval
    WHEN 'ACTIVATE' THEN NOT v.needs_approval
    WHEN 'APPROVE' THEN v.needs_approval AND v.status IN ('ACTIVE', 'REPLACED')
    WHEN 'REJECT' THEN v.status = 'REJECTED'
    WHEN 'WITHDRAW' THEN v.status = 'WITHDRAWN' END;
  IF v.recipe_id IS DISTINCT FROM NEW.recipe_id OR v.branch_id IS DISTINCT FROM NEW.branch_id OR NOT COALESCE(fits, false) THEN
    RAISE EXCEPTION 'AUDIT_ACTION_MISMATCH: % does not fit recipe version %', NEW.action, NEW.version_id;
  END IF;
  expected := CASE WHEN NEW.action IN ('APPROVE', 'REJECT') THEN v.decided_by ELSE v.proposed_by END;
  IF NEW.actor_id IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: % of a recipe version is recorded for its %', NEW.action,
      CASE WHEN NEW.action IN ('APPROVE', 'REJECT') THEN 'decider' ELSE 'proposer' END;
  END IF;
  -- Re-check 3b N-2: a session named is the actor's own.
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.actor_id) THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: the session is not the actor''s';
  END IF;
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_audit_stamp BEFORE INSERT ON menu_recipe_audit
FOR EACH ROW EXECUTE FUNCTION inventory_stamp_recipe_audit();
CREATE TRIGGER menu_recipe_audit_immutable BEFORE UPDATE OR DELETE ON menu_recipe_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_audit_no_truncate BEFORE TRUNCATE ON menu_recipe_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 4. Department stock locations (R-83, PKQ-18): each POS department may be
-- linked to one KITCHEN location of its branch; a location serves at most
-- one department. POS owns the column (MODULE-BOUNDARIES); Inventory keeps
-- the location from being switched off while an active department uses it.
-- Each department location is served by its own Kitchen login whose main
-- kitchen is that location (PKQ-73, owner 2026-12-13: "Har department ka
-- apna login"): no new Kitchen-user link.
ALTER TABLE pos_department ADD COLUMN stock_location_id uuid;
ALTER TABLE pos_department ADD CONSTRAINT pos_department_stock_location
  FOREIGN KEY (stock_location_id, branch_id) REFERENCES stock_location(id, branch_id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX pos_department_stock_location_unique ON pos_department (stock_location_id) WHERE stock_location_id IS NOT NULL;

-- Linking: a KITCHEN location, active. Review m-6: an existing link is not
-- changed or cleared while a business day of the branch is OPEN (all of a
-- day's sales deduct at one place); a first link may be set any time.
CREATE FUNCTION pos_check_department_stock_location() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE loc record;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.stock_location_id IS NOT NULL AND NEW.stock_location_id IS DISTINCT FROM OLD.stock_location_id
     AND EXISTS (SELECT 1 FROM pos_business_day WHERE branch_id = NEW.branch_id AND status = 'OPEN' FOR SHARE) THEN
    RAISE EXCEPTION 'DEPARTMENT_LOCATION_DAY_OPEN: a department''s stock location is changed only while no business day is open';
  END IF;
  -- Build review MINOR-1: the type is checked on every new or changed link,
  -- the department active or not; an active department also needs the
  -- location active (a new link, or switching the department back on).
  IF NEW.stock_location_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.stock_location_id IS DISTINCT FROM OLD.stock_location_id OR (NEW.active AND NOT OLD.active)) THEN
    SELECT location_type, active INTO loc FROM stock_location WHERE id = NEW.stock_location_id FOR SHARE;
    IF loc.location_type IS DISTINCT FROM 'KITCHEN' THEN
      RAISE EXCEPTION 'DEPARTMENT_LOCATION_NOT_KITCHEN: a department is linked to a KITCHEN location';
    END IF;
    IF NEW.active AND NOT loc.active THEN
      RAISE EXCEPTION 'DEPARTMENT_LOCATION_INACTIVE: a department is linked to an active location';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_department_stock_location_check BEFORE INSERT OR UPDATE OF stock_location_id, active ON pos_department
FOR EACH ROW EXECUTE FUNCTION pos_check_department_stock_location();

CREATE FUNCTION inventory_block_deactivation_with_departments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_department WHERE stock_location_id = NEW.id AND active) THEN
    RAISE EXCEPTION 'LOCATION_LINKED_TO_DEPARTMENT: a location linked to an active POS department cannot be deactivated';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_location_departments BEFORE UPDATE ON stock_location
FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION inventory_block_deactivation_with_departments();

-- 5. Ledger: PRODUCTION_OUTPUT (+, the batch entry, R-111) and
-- PRODUCTION_REVERSAL (−, its linked correction). Neither carries a reason
-- on the movement (the batch row holds note and reason). The reversal is an
-- ordinary outgoing movement: it may not take a balance below zero
-- (inventory_validate_stock_movement unchanged; ADR-0018 D-01 "everywhere else").
-- The type list is widened relative to its current definition; the shape
-- CHECK is re-written only after checking it is exactly the text this
-- migration expects (any other text refuses the migration).
SELECT pg_temp.rcp1_widen('stock_movement', 'stock_movement_movement_type_check', 'movement_type',
  ARRAY['PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL']);
DO $$
BEGIN
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
      WHERE c.conname = 'stock_movement_check' AND c.connamespace = current_schema()::regnamespace)
     IS DISTINCT FROM 'CHECK ((((movement_type = ''OPENING''::text) AND (quantity_delta > (0)::numeric) AND (reason IS NULL)) OR ((movement_type = ''ADJUSTMENT''::text) AND (reason IS NOT NULL)) OR ((movement_type = ANY (ARRAY[''RECEIPT''::text, ''TRANSFER_IN''::text, ''TRANSFER_RETURN''::text])) AND (quantity_delta > (0)::numeric) AND (reason IS NULL)) OR ((movement_type = ANY (ARRAY[''TRANSFER_OUT''::text, ''TRANSFER_EXCESS_OUT''::text])) AND (quantity_delta < (0)::numeric) AND (reason IS NULL))))' THEN
    RAISE EXCEPTION 'stock_movement_check is not the expected definition; another migration changed it: merge the shapes by hand';
  END IF;
END $$;
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check CHECK (
  (movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
  OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'PRODUCTION_OUTPUT') AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'PRODUCTION_REVERSAL') AND quantity_delta < 0 AND reason IS NULL));

-- 6. Upper Kitchen batch entry (PRD-0, R-111). Insert-only. A BATCH raises
-- a WIP item at a KITCHEN location by its PRODUCTION_OUTPUT movement; a
-- REVERSAL (with a reason) takes exactly that back by a PRODUCTION_REVERSAL.
-- No raw material is deducted (until the Production module).
CREATE SEQUENCE production_batch_no_seq;
CREATE TABLE production_batch (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  batch_number text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('BATCH', 'REVERSAL')),
  location_id uuid NOT NULL,
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  pack_variant_id uuid REFERENCES pack_variant(id) ON DELETE RESTRICT,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0 AND quantity <= 100000),
  conversion_factor numeric(18,6) NOT NULL CHECK (conversion_factor > 0),
  quantity_base numeric(18,6) NOT NULL CHECK (quantity_base > 0),
  -- The item's base unit at recording (stamped; a reversal copies its batch's).
  base_uom_id uuid NOT NULL REFERENCES uom_master(id) ON DELETE RESTRICT,
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  reversal_of uuid UNIQUE REFERENCES production_batch(id) ON DELETE RESTRICT,
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason))),
  stock_movement_id uuid NOT NULL UNIQUE REFERENCES stock_movement(id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  recorded_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  -- Stamped from app_user (review M-1).
  recorded_role text NOT NULL,
  session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  business_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT production_batch_recorded_role_not_station CHECK (recorded_role <> 'STATION'),
  CONSTRAINT production_batch_plain_text CHECK (
    concat_ws(' ', note, reason) !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT production_batch_location FOREIGN KEY (location_id, branch_id) REFERENCES stock_location(id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT production_batch_request_unique UNIQUE (branch_id, recorded_by, request_key),
  CONSTRAINT production_batch_kind CHECK ((kind = 'REVERSAL') = (reversal_of IS NOT NULL) AND (kind = 'REVERSAL') = (reason IS NOT NULL)
                                         AND (kind = 'BATCH' OR note IS NULL))
);
CREATE INDEX production_batch_list_idx ON production_batch (branch_id, business_date DESC, created_at DESC, id DESC);
CREATE INDEX production_batch_location_idx ON production_batch (location_id, business_date DESC, created_at DESC);
CREATE INDEX production_batch_item_idx ON production_batch (item_id);

CREATE FUNCTION inventory_validate_production_batch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE main_kitchen uuid; loc record; it record; pv record; orig record; mv record; seq text; want_type text; want_delta numeric;
BEGIN
  IF NEW.batch_number IS NOT NULL THEN
    RAISE EXCEPTION 'The batch number is system generated';
  END IF;
  -- Review M-1: the recorder's role from his user row (active, this branch, not a STATION).
  NEW.recorded_role := inventory_actor_role(NEW.recorded_by, NEW.branch_id);
  -- Re-check 3b N-2: a session named is the recorder's own.
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.recorded_by) THEN
    RAISE EXCEPTION 'ACTOR_INVALID: the session is not the recorder''s';
  END IF;
  SELECT kitchen_location_id INTO main_kitchen FROM app_user WHERE id = NEW.recorded_by;
  seq := nextval('production_batch_no_seq')::text;
  NEW.batch_number := 'PB-' || lpad(seq, greatest(6, length(seq)), '0');
  NEW.business_date := (now() AT TIME ZONE 'Asia/Karachi')::date;
  NEW.created_at := clock_timestamp();
  -- FOR SHARE in the service's order (location, item, pack): none can be
  -- switched off before this batch commits.
  SELECT location_type, active INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
  IF loc.location_type IS DISTINCT FROM 'KITCHEN' THEN
    RAISE EXCEPTION 'BATCH_LOCATION_NOT_KITCHEN: batches are recorded at a KITCHEN location';
  END IF;
  -- Review m-1: a Kitchen login records and reverses batches only at its own (main) kitchen.
  IF NEW.recorded_role = 'KITCHEN' AND NEW.location_id IS DISTINCT FROM main_kitchen THEN
    RAISE EXCEPTION 'BATCH_NOT_YOUR_KITCHEN: a Kitchen login records batches only at its own kitchen';
  END IF;
  SELECT branch_id, active, primary_item_type, needs_kitchen_approval, base_uom_id INTO it
    FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A batch names an item of the same branch';
  END IF;
  IF NEW.kind = 'BATCH' THEN
    IF NOT loc.active THEN
      RAISE EXCEPTION 'LOCATION_INACTIVE: batches are recorded at an active location';
    END IF;
    IF NOT it.active THEN
      RAISE EXCEPTION 'ITEM_INACTIVE: batches are recorded for an active item';
    END IF;
    IF it.primary_item_type <> 'WIP_SEMI_FINISHED' THEN
      RAISE EXCEPTION 'BATCH_ITEM_NOT_WIP: only WIP / semi-finished items are recorded as batches';
    END IF;
    -- Q-046 (ADR-0019) for the batch entry, from the user row (review M-1; PKQ-72 keeps it as the backstop).
    IF it.needs_kitchen_approval AND NEW.recorded_role NOT IN ('OWNER', 'MANAGER') THEN
      RAISE EXCEPTION 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY: only an Owner or Manager records a batch of an item that needs kitchen approval';
    END IF;
    NEW.base_uom_id := it.base_uom_id;
    IF NEW.pack_variant_id IS NULL THEN
      NEW.conversion_factor := 1;
    ELSE
      SELECT item_id, active, conversion_factor INTO pv FROM pack_variant WHERE id = NEW.pack_variant_id FOR SHARE;
      IF pv.item_id IS DISTINCT FROM NEW.item_id THEN
        RAISE EXCEPTION 'BATCH_PACK_NOT_OF_ITEM: the pack is not a pack of this item';
      END IF;
      IF NOT pv.active THEN
        RAISE EXCEPTION 'BATCH_PACK_INACTIVE: an inactive pack cannot be used';
      END IF;
      NEW.conversion_factor := pv.conversion_factor;
    END IF;
    NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6);
  ELSE
    -- Review m-2: a reversal takes back exactly what its batch stored (factor,
    -- base quantity, base unit), whatever the pack looks like now; it is never
    -- refused because the item, pack or kitchen was switched off since.
    SELECT * INTO orig FROM production_batch WHERE id = NEW.reversal_of;
    IF orig.kind IS DISTINCT FROM 'BATCH' OR orig.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'A reversal takes back a batch of the same branch';
    END IF;
    IF orig.location_id <> NEW.location_id OR orig.item_id <> NEW.item_id
       OR orig.pack_variant_id IS DISTINCT FROM NEW.pack_variant_id OR orig.quantity <> NEW.quantity THEN
      RAISE EXCEPTION 'A reversal takes back exactly its batch (location, item, pack, quantity)';
    END IF;
    IF NEW.recorded_role NOT IN ('OWNER', 'MANAGER') AND orig.business_date <> NEW.business_date THEN
      RAISE EXCEPTION 'BATCH_REVERSAL_DAY_PASSED: only an Owner or Manager reverses a batch of an earlier day';
    END IF;
    -- Re-check MINOR-6 (DEFAULT): a batch an Owner or Manager recorded, or a
    -- batch of an item that needs kitchen approval, only they reverse.
    IF NEW.recorded_role NOT IN ('OWNER', 'MANAGER') AND (orig.recorded_role IN ('OWNER', 'MANAGER') OR it.needs_kitchen_approval) THEN
      RAISE EXCEPTION 'BATCH_REVERSAL_OWNER_MANAGER_ONLY: only an Owner or Manager reverses this batch';
    END IF;
    NEW.conversion_factor := orig.conversion_factor;
    NEW.quantity_base := orig.quantity_base;
    NEW.base_uom_id := orig.base_uom_id;
  END IF;
  SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
  want_type := 'PRODUCTION_OUTPUT';
  want_delta := NEW.quantity_base;
  IF NEW.kind = 'REVERSAL' THEN
    want_type := 'PRODUCTION_REVERSAL';
    want_delta := -NEW.quantity_base;
  END IF;
  IF mv.movement_type IS DISTINCT FROM want_type OR mv.item_id <> NEW.item_id OR mv.location_id <> NEW.location_id
     OR mv.quantity_delta <> want_delta THEN
    RAISE EXCEPTION 'A batch row names its own production movement (type, item, location, quantity)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER production_batch_validate BEFORE INSERT ON production_batch
FOR EACH ROW EXECUTE FUNCTION inventory_validate_production_batch();
CREATE TRIGGER production_batch_no_update BEFORE UPDATE OR DELETE ON production_batch
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER production_batch_no_truncate BEFORE TRUNCATE ON production_batch
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- At COMMIT every production movement belongs to its batch row.
CREATE FUNCTION inventory_check_production_movement_linked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM production_batch WHERE stock_movement_id = NEW.id) THEN
    RAISE EXCEPTION 'PRODUCTION movement % is not linked to a batch', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_movement_production_linked AFTER INSERT ON stock_movement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type IN ('PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL'))
EXECUTE FUNCTION inventory_check_production_movement_linked();

-- actor_role is stamped (trigger below) and gets its value-list CHECK in
-- section 7.
CREATE TABLE production_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  batch_id uuid NOT NULL REFERENCES production_batch(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('RECORD', 'REVERSE')),
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Re-check 3b N-1: one audit row per batch row (RECORD for a BATCH, REVERSE for
-- a REVERSAL); also the batch_id lookup index.
CREATE UNIQUE INDEX production_audit_one_per_batch ON production_audit (batch_id);
-- Re-check MINOR-2: the actor is the batch's recorder, the action fits the
-- batch's kind, and actor_role is stamped from the actor's user row.
CREATE FUNCTION inventory_stamp_production_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b record; expected text;
BEGIN
  SELECT branch_id, kind, recorded_by INTO b FROM production_batch WHERE id = NEW.batch_id;
  expected := CASE b.kind WHEN 'BATCH' THEN 'RECORD' WHEN 'REVERSAL' THEN 'REVERSE' END;
  IF b.branch_id IS DISTINCT FROM NEW.branch_id OR NEW.action IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'AUDIT_ACTION_MISMATCH: % does not fit batch %', NEW.action, NEW.batch_id;
  END IF;
  IF NEW.actor_id IS DISTINCT FROM b.recorded_by THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: a production audit row is recorded for the batch''s recorder';
  END IF;
  -- Re-check 3b N-2: a session named is the actor's own.
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.actor_id) THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: the session is not the actor''s';
  END IF;
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  RETURN NEW;
END $$;
CREATE TRIGGER production_audit_stamp BEFORE INSERT ON production_audit
FOR EACH ROW EXECUTE FUNCTION inventory_stamp_production_audit();
CREATE TRIGGER production_audit_immutable BEFORE UPDATE OR DELETE ON production_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER production_audit_no_truncate BEFORE TRUNCATE ON production_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 7. The two audits' actor_role lists (review M-3): the roles app_user
-- allows now, without STATION, as plain value lists named
-- *_actor_role_check, so a later migration that adds a role to every
-- actor_role list containing CASHIER (PUR-1's PURCHASER) widens these too;
-- if such a migration ran first, its role is already in app_user's list here.
DO $$
DECLARE roles text[]; t text;
BEGIN
  roles := array_remove(pg_temp.rcp1_list_values('app_user', 'app_user_role_check', 'role'), 'STATION');
  IF NOT roles @> ARRAY['OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER'] THEN
    RAISE EXCEPTION 'app_user_role_check lacks a known role: %', roles;
  END IF;
  FOREACH t IN ARRAY ARRAY['menu_recipe_audit', 'production_audit'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (actor_role IN (%s))', t, t || '_actor_role_check',
      (SELECT string_agg(quote_literal(r), ', ') FROM unnest(roles) AS r));
  END LOOP;
END $$;

-- 8. Notifications: entity type RECIPE_CHANGE (recipe.change_approval_needed
-- and its resolve), widened relative to the current lists. No lock-screen
-- token (notification_action_token unchanged).
SELECT pg_temp.rcp1_widen('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);
SELECT pg_temp.rcp1_widen('notification', 'notification_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);
SELECT pg_temp.rcp1_widen('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);

-- 9. Permissions (contract 4). Manager starts with every new grantable code
-- (ADR-0015); Kitchen with production.batch.view only (review m-1: the
-- Owner gives "Record batches" to the Upper Kitchen login per person).
-- recipe.approve is Owner-only and never stored. ON CONFLICT: an Owner's
-- earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'recipe.view'), ('MANAGER', 'recipe.manage'),
  ('MANAGER', 'production.batch.view'), ('MANAGER', 'production.batch.record'),
  ('KITCHEN', 'production.batch.view')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any RCP-1 / PRD-0 record exists: a
-- recipe, version, line or audit row, a batch or production movement, a
-- department linked to a location, a recipe notification, or a per-user
-- override of a new code. Otherwise removes every object and its values:
-- each widened list loses only this migration's values (whatever else it
-- holds stays); the stock-movement shape CHECK gets its earlier text back.
LOCK TABLE menu_recipe, menu_recipe_version, production_batch, stock_movement, pos_department,
  outbox_event, notification, notification_action, user_permission_override IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_recipe) OR EXISTS (SELECT 1 FROM menu_recipe_version) OR EXISTS (SELECT 1 FROM menu_recipe_audit) THEN
    RAISE EXCEPTION 'Rollback of RCP-1 refused: recipes exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM production_batch) OR EXISTS (SELECT 1 FROM production_audit)
     OR EXISTS (SELECT 1 FROM stock_movement WHERE movement_type IN ('PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL')) THEN
    RAISE EXCEPTION 'Rollback of PRD-0 refused: batches exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_department WHERE stock_location_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of RCP-1 refused: departments are linked to stock locations';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'RECIPE_CHANGE')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'RECIPE_CHANGE')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'RECIPE_CHANGE') THEN
    RAISE EXCEPTION 'Rollback of RCP-1 refused: recipe notifications exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('recipe.view', 'recipe.manage', 'recipe.approve',
       'production.batch.view', 'production.batch.record')) THEN
    RAISE EXCEPTION 'Rollback of RCP-1 refused: per-user overrides of the new permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('recipe.view', 'recipe.manage', 'recipe.approve',
  'production.batch.view', 'production.batch.record');

-- Reads the values of a plain value-list CHECK of one table (re-check
-- MINOR-1): found by table and name; values un-doubled ('O''X' is O'X, ''
-- is the empty value); refused unless the definition is exactly
-- CHECK ((col = ANY (ARRAY[...]))) re-rendered from those values for p_col
-- (for one value PostgreSQL's own CHECK ((col = 'v'::text))).
CREATE OR REPLACE FUNCTION pg_temp.rcp1_list_values(p_table text, p_con text, p_col text) RETURNS text[] LANGUAGE plpgsql AS $$
DECLARE def text; vals text[]; rendered text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c
  WHERE c.conrelid = p_table::regclass AND c.conname = p_con AND c.contype = 'c';
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % on % not found', p_con, p_table;
  END IF;
  SELECT array_agg(replace(m.v[1], '''''', '''') ORDER BY m.n) INTO vals
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''::text', 'g') WITH ORDINALITY AS m(v, n);
  rendered := format('CHECK ((%I = ANY (ARRAY[%s])))', p_col,
    (SELECT string_agg(quote_literal(u.v) || '::text', ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
  IF cardinality(vals) = 1 THEN
    -- PostgreSQL shows a one-value IN list as CHECK ((col = 'v'::text)).
    rendered := format('CHECK ((%I = %L::text))', p_col, vals[1]);
  END IF;
  IF vals IS NULL OR def IS DISTINCT FROM rendered THEN
    RAISE EXCEPTION 'Constraint % on % is not a plain value list of %: %', p_con, p_table, p_col, def;
  END IF;
  RETURN vals;
END $$;
-- Removes values from a plain value-list CHECK, keeping the rest (never all);
-- every value to remove must be in the list now.
CREATE OR REPLACE FUNCTION pg_temp.rcp1_narrow(p_table text, p_con text, p_col text, p_remove text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE cur text[]; vals text[]; v text;
BEGIN
  IF p_remove IS NULL OR cardinality(p_remove) = 0 THEN
    RAISE EXCEPTION 'Values to remove from % must be given', p_con;
  END IF;
  cur := pg_temp.rcp1_list_values(p_table, p_con, p_col);
  FOREACH v IN ARRAY p_remove LOOP
    IF v IS NULL OR NOT (v = ANY (cur)) THEN
      RAISE EXCEPTION 'Constraint % on % does not allow %', p_con, p_table, v;
    END IF;
  END LOOP;
  SELECT array_agg(u.v ORDER BY u.n) INTO vals
    FROM unnest(cur) WITH ORDINALITY AS u(v, n) WHERE u.v <> ALL (p_remove);
  IF vals IS NULL THEN
    RAISE EXCEPTION 'Removing % would leave % on % empty', p_remove, p_con, p_table;
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table::regclass, p_con, p_con, p_col,
    (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
END $$;
SELECT pg_temp.rcp1_narrow('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);
SELECT pg_temp.rcp1_narrow('notification', 'notification_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);
SELECT pg_temp.rcp1_narrow('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);

DROP TABLE production_audit;
DROP FUNCTION inventory_stamp_production_audit();
DROP TRIGGER stock_movement_production_linked ON stock_movement;
DROP FUNCTION inventory_check_production_movement_linked();
DROP TABLE production_batch;
DROP FUNCTION inventory_validate_production_batch();
DROP SEQUENCE production_batch_no_seq;

ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check CHECK (
  (movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
  OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN') AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT') AND quantity_delta < 0 AND reason IS NULL));
SELECT pg_temp.rcp1_narrow('stock_movement', 'stock_movement_movement_type_check', 'movement_type',
  ARRAY['PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL']);

DROP TRIGGER stock_location_departments ON stock_location;
DROP FUNCTION inventory_block_deactivation_with_departments();
DROP TRIGGER pos_department_stock_location_check ON pos_department;
DROP FUNCTION pos_check_department_stock_location();
DROP INDEX pos_department_stock_location_unique;
ALTER TABLE pos_department DROP CONSTRAINT pos_department_stock_location;
ALTER TABLE pos_department DROP COLUMN stock_location_id;

DROP TRIGGER item_master_recipe_in_force ON item_master;
DROP FUNCTION inventory_block_item_change_in_active_recipe();
DROP TABLE menu_recipe_audit;
DROP FUNCTION inventory_stamp_recipe_audit();
DROP TABLE menu_recipe_line;
DROP FUNCTION inventory_validate_recipe_line();
DROP TABLE menu_recipe_version;
DROP FUNCTION inventory_check_recipe_version_state();
DROP FUNCTION inventory_guard_recipe_version_update();
DROP FUNCTION inventory_validate_recipe_version_insert();
DROP FUNCTION inventory_recipe_last_in_force(uuid, uuid);
DROP FUNCTION inventory_recipe_direct_allowed(uuid, text);
DROP TABLE menu_recipe;
DROP FUNCTION inventory_actor_role(uuid, text);
DROP VIEW pos_menu_recipe_target;
