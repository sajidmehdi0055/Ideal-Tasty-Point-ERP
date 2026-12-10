-- Up Migration
-- POS-1 (docs/engineering/pos-1-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- C.0.2 and POS-1, approved by the owner 2026-12-10): menu, departments, POS
-- counters and tables, setup only. No stock effect and no link to Inventory.
-- Additive: new tables, functions, triggers and permission seeds; the only
-- change to an existing object is one more allowed entity_type ('MENU') in
-- data_change. No existing row changes.

-- 0. Shared guard functions (POS module).
-- Masters are never deleted; history (price history, audit) is never changed.
-- Triggers fire for every role, the schema owner included.
CREATE FUNCTION pos_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'POS records are never deleted and POS history is never changed (% on %)', TG_OP, TG_TABLE_NAME;
END $$;

-- Masters: id, branch_id, created_at and the columns named in TG_ARGV are
-- fixed after creation; updated_at is stamped here (the API has no grant on it).
CREATE FUNCTION pos_guard_master_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_row jsonb := to_jsonb(OLD);
  new_row jsonb := to_jsonb(NEW);
  fixed_column text;
BEGIN
  FOREACH fixed_column IN ARRAY ARRAY['id', 'branch_id', 'created_at'] || TG_ARGV LOOP
    IF old_row -> fixed_column IS DISTINCT FROM new_row -> fixed_column THEN
      RAISE EXCEPTION '% of % is fixed after creation', fixed_column, TG_TABLE_NAME;
    END IF;
  END LOOP;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;

-- 1. Menu version: one counter per branch, raised by every menu change in the
-- same transaction (the service raises it FIRST, so it is also the lock that
-- orders all menu writes of a branch). ETag of GET /api/pos/menu and the
-- live_version of the MENU data change.
CREATE TABLE pos_menu_version (
  branch_id text PRIMARY KEY CHECK (length(btrim(branch_id)) > 0),
  version bigint NOT NULL CHECK (version > 0),
  raised_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION pos_stamp_menu_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
      RAISE EXCEPTION 'A menu version belongs to one branch';
    END IF;
    IF NEW.version <= OLD.version THEN
      RAISE EXCEPTION 'The menu version only grows';
    END IF;
  END IF;
  NEW.raised_tx := pg_current_xact_id();
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_menu_version_stamp BEFORE INSERT OR UPDATE ON pos_menu_version
FOR EACH ROW EXECUTE FUNCTION pos_stamp_menu_version();
CREATE TRIGGER pos_menu_version_no_delete BEFORE DELETE ON pos_menu_version
FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_menu_version_no_truncate BEFORE TRUNCATE ON pos_menu_version
FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Backstop (deferred to COMMIT): a transaction that inserts or updates a menu
-- record must also have raised its branch's menu version.
CREATE FUNCTION pos_check_menu_version_raised() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_menu_version v WHERE v.branch_id = NEW.branch_id AND v.raised_tx = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'A change of % must raise the menu version of branch % in the same transaction', TG_TABLE_NAME, NEW.branch_id;
  END IF;
  RETURN NULL;
END $$;

-- 2. Departments, POS counters, tables (setup lists; names unique per branch).
CREATE TABLE pos_department (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name)),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_department_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_department_branch_name_unique ON pos_department (branch_id, lower(name));
CREATE INDEX pos_department_list_idx ON pos_department (branch_id, sort_order, lower(name), id);

CREATE TABLE pos_counter (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_counter_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_counter_branch_name_unique ON pos_counter (branch_id, lower(name));
CREATE INDEX pos_counter_list_idx ON pos_counter (branch_id, sort_order, lower(name), id);

CREATE TABLE pos_table (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_table_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_table_branch_name_unique ON pos_table (branch_id, lower(name));
CREATE INDEX pos_table_list_idx ON pos_table (branch_id, sort_order, lower(name), id);

-- 3. Menu categories.
CREATE TABLE menu_category (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 80 AND name_ur = btrim(name_ur))),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_category_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX menu_category_branch_name_unique ON menu_category (branch_id, lower(name));
CREATE INDEX menu_category_list_idx ON menu_category (branch_id, sort_order, lower(name), id);

-- 4. Menu items and deals. An ITEM has a department, a DEAL has none (R-21, R-23).
-- (id, branch_id, kind) is unique so that child tables can demand the kind
-- through their foreign key (sizes copy it; add-on links need ITEM; deal parts need DEAL).
CREATE TABLE menu_item (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  code text CHECK (code IS NULL OR code ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,19}$'),
  category_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 120 AND name_ur = btrim(name_ur))),
  kind text NOT NULL CHECK (kind IN ('ITEM', 'DEAL')),
  department_id uuid,
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  -- "Not available today" (R-29): switched by POS-2 (menu.availability); POS-1 only reads it.
  available boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_item_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT menu_item_id_branch_kind_unique UNIQUE (id, branch_id, kind),
  CONSTRAINT menu_item_category_same_branch FOREIGN KEY (category_id, branch_id)
    REFERENCES menu_category (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_item_department_same_branch FOREIGN KEY (department_id, branch_id)
    REFERENCES pos_department (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_item_department_by_kind CHECK ((kind = 'ITEM') = (department_id IS NOT NULL))
);
CREATE UNIQUE INDEX menu_item_branch_name_unique ON menu_item (branch_id, lower(name));
CREATE UNIQUE INDEX menu_item_branch_code_unique ON menu_item (branch_id, lower(code)) WHERE code IS NOT NULL;
CREATE INDEX menu_item_list_idx ON menu_item (branch_id, lower(name), id);
CREATE INDEX menu_item_category_idx ON menu_item (category_id);
CREATE INDEX menu_item_department_idx ON menu_item (department_id) WHERE department_id IS NOT NULL;

-- 5. Sizes: every item has at least one (deferred check, section 10); a deal
-- exactly one (unique index + the same check), which cannot be switched off.
-- item_kind is copied from the item by trigger and kept by the foreign key.
CREATE TABLE menu_item_size (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  menu_item_id uuid NOT NULL,
  item_kind text NOT NULL CHECK (item_kind IN ('ITEM', 'DEAL')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 40 AND name_ur = btrim(name_ur))),
  price numeric(14,2) NOT NULL CHECK (price >= 0),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_item_size_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT menu_item_size_id_branch_kind_unique UNIQUE (id, branch_id, item_kind),
  CONSTRAINT menu_item_size_item_same_branch FOREIGN KEY (menu_item_id, branch_id, item_kind)
    REFERENCES menu_item (id, branch_id, kind) ON DELETE RESTRICT,
  CONSTRAINT menu_item_size_deal_always_active CHECK (item_kind = 'ITEM' OR active)
);
CREATE UNIQUE INDEX menu_item_size_name_unique ON menu_item_size (menu_item_id, lower(name));
CREATE UNIQUE INDEX menu_item_size_one_per_deal ON menu_item_size (menu_item_id) WHERE item_kind = 'DEAL';

-- 6. Add-on groups, add-ons, and which groups an ITEM offers (R-11, R-17).
CREATE TABLE menu_addon_group (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 80 AND name_ur = btrim(name_ur))),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_addon_group_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX menu_addon_group_branch_name_unique ON menu_addon_group (branch_id, lower(name));
CREATE INDEX menu_addon_group_list_idx ON menu_addon_group (branch_id, sort_order, lower(name), id);

CREATE TABLE menu_addon (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  addon_group_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 80 AND name_ur = btrim(name_ur))),
  price numeric(14,2) NOT NULL CHECK (price >= 0),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_addon_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT menu_addon_group_same_branch FOREIGN KEY (addon_group_id, branch_id)
    REFERENCES menu_addon_group (id, branch_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX menu_addon_name_unique ON menu_addon (addon_group_id, lower(name));

CREATE TABLE menu_item_addon_group (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  menu_item_id uuid NOT NULL,
  item_kind text NOT NULL DEFAULT 'ITEM' CHECK (item_kind = 'ITEM'),
  addon_group_id uuid NOT NULL,
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_item_addon_group_item FOREIGN KEY (menu_item_id, branch_id, item_kind)
    REFERENCES menu_item (id, branch_id, kind) ON DELETE RESTRICT,
  CONSTRAINT menu_item_addon_group_group FOREIGN KEY (addon_group_id, branch_id)
    REFERENCES menu_addon_group (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_item_addon_group_unique UNIQUE (menu_item_id, addon_group_id)
);
CREATE INDEX menu_item_addon_group_group_idx ON menu_item_addon_group (addon_group_id);

-- 7. Deal parts (FIXED: exactly one option; CHOICE: at least two) and their
-- options, each an ITEM size (never a deal's size, never a nested deal) (R-13, R-17, R-23).
CREATE TABLE menu_deal_part (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  deal_item_id uuid NOT NULL,
  deal_kind text NOT NULL DEFAULT 'DEAL' CHECK (deal_kind = 'DEAL'),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80 AND label = btrim(label)),
  label_ur text CHECK (label_ur IS NULL OR (char_length(label_ur) BETWEEN 1 AND 80 AND label_ur = btrim(label_ur))),
  quantity smallint NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 99),
  kind text NOT NULL CHECK (kind IN ('FIXED', 'CHOICE')),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_deal_part_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT menu_deal_part_deal FOREIGN KEY (deal_item_id, branch_id, deal_kind)
    REFERENCES menu_item (id, branch_id, kind) ON DELETE RESTRICT
);
CREATE INDEX menu_deal_part_deal_idx ON menu_deal_part (deal_item_id, sort_order);

CREATE TABLE menu_deal_part_option (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  deal_part_id uuid NOT NULL,
  menu_item_size_id uuid NOT NULL,
  size_item_kind text NOT NULL DEFAULT 'ITEM' CHECK (size_item_kind = 'ITEM'),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_deal_part_option_part FOREIGN KEY (deal_part_id, branch_id)
    REFERENCES menu_deal_part (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_deal_part_option_size FOREIGN KEY (menu_item_size_id, branch_id, size_item_kind)
    REFERENCES menu_item_size (id, branch_id, item_kind) ON DELETE RESTRICT,
  CONSTRAINT menu_deal_part_option_unique UNIQUE (deal_part_id, menu_item_size_id)
);
CREATE INDEX menu_deal_part_option_size_idx ON menu_deal_part_option (menu_item_size_id);

-- 8. Fill item_kind of a new size from its item (the API never sends it).
CREATE FUNCTION pos_fill_size_item_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT kind INTO NEW.item_kind FROM menu_item WHERE id = NEW.menu_item_id AND branch_id = NEW.branch_id;
  RETURN NEW;   -- unknown item: item_kind stays NULL and the NOT NULL / foreign key refuses the row
END $$;
CREATE TRIGGER menu_item_size_fill_kind BEFORE INSERT ON menu_item_size
FOR EACH ROW EXECUTE FUNCTION pos_fill_size_item_kind();

-- 9. Switched-off records are not offered for new use (acceptance 5, ADR-0016
-- principle): a reference may only be set or switched on while its target is
-- active. Existing references are kept when a target is switched off later
-- (the selling menu then hides what depends on it, contract section 5.3).
CREATE FUNCTION pos_check_active_references() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'menu_item' THEN
    IF (TG_OP = 'INSERT' OR NEW.category_id IS DISTINCT FROM OLD.category_id)
       AND NOT EXISTS (SELECT 1 FROM menu_category WHERE id = NEW.category_id AND active) THEN
      RAISE EXCEPTION 'A menu item needs an active category';
    END IF;
    IF NEW.department_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.department_id IS DISTINCT FROM OLD.department_id)
       AND NOT EXISTS (SELECT 1 FROM pos_department WHERE id = NEW.department_id AND active) THEN
      RAISE EXCEPTION 'A menu item needs an active department';
    END IF;
  ELSIF TG_TABLE_NAME = 'menu_addon' THEN
    IF TG_OP = 'INSERT' AND NOT EXISTS (SELECT 1 FROM menu_addon_group WHERE id = NEW.addon_group_id AND active) THEN
      RAISE EXCEPTION 'An add-on needs an active add-on group';
    END IF;
  ELSIF TG_TABLE_NAME = 'menu_item_addon_group' THEN
    IF NEW.active AND (TG_OP = 'INSERT' OR NOT OLD.active)
       AND NOT EXISTS (SELECT 1 FROM menu_addon_group WHERE id = NEW.addon_group_id AND active) THEN
      RAISE EXCEPTION 'An item can only offer an active add-on group';
    END IF;
  ELSIF TG_TABLE_NAME = 'menu_deal_part_option' THEN
    IF NEW.active AND (TG_OP = 'INSERT' OR NOT OLD.active) AND NOT EXISTS (
      SELECT 1 FROM menu_item_size s JOIN menu_item i ON i.id = s.menu_item_id
      WHERE s.id = NEW.menu_item_size_id AND s.active AND i.active) THEN
      RAISE EXCEPTION 'A deal option needs an active size of an active item';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_item_active_refs BEFORE INSERT OR UPDATE OF category_id, department_id ON menu_item
FOR EACH ROW EXECUTE FUNCTION pos_check_active_references();
CREATE TRIGGER menu_addon_active_refs BEFORE INSERT ON menu_addon
FOR EACH ROW EXECUTE FUNCTION pos_check_active_references();
CREATE TRIGGER menu_item_addon_group_active_refs BEFORE INSERT OR UPDATE OF active ON menu_item_addon_group
FOR EACH ROW EXECUTE FUNCTION pos_check_active_references();
CREATE TRIGGER menu_deal_part_option_active_refs BEFORE INSERT OR UPDATE OF active ON menu_deal_part_option
FOR EACH ROW EXECUTE FUNCTION pos_check_active_references();

-- 10. Structure, checked at COMMIT (deferred), so a whole item or deal can be
-- written in any order inside one transaction:
--   every active item has at least one active size (a deal: its one size);
--   every active deal has at least one active part;
--   every active part: FIXED exactly one active option, CHOICE at least two.
CREATE FUNCTION pos_check_menu_structure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item_id uuid;
  deal_id uuid;
  part record;
  option_count integer;
BEGIN
  IF TG_TABLE_NAME = 'menu_item' THEN
    item_id := NEW.id;
    IF NEW.kind = 'DEAL' THEN deal_id := NEW.id; END IF;
  ELSIF TG_TABLE_NAME = 'menu_item_size' THEN
    item_id := NEW.menu_item_id;
  ELSIF TG_TABLE_NAME = 'menu_deal_part' THEN
    deal_id := NEW.deal_item_id;
  ELSIF TG_TABLE_NAME = 'menu_deal_part_option' THEN
    SELECT deal_item_id INTO deal_id FROM menu_deal_part WHERE id = NEW.deal_part_id;
  END IF;

  IF item_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM menu_item WHERE id = item_id AND active)
     AND NOT EXISTS (SELECT 1 FROM menu_item_size WHERE menu_item_id = item_id AND active) THEN
    RAISE EXCEPTION 'An active menu item needs at least one active size';
  END IF;

  IF deal_id IS NOT NULL AND EXISTS (SELECT 1 FROM menu_item WHERE id = deal_id AND active) THEN
    IF NOT EXISTS (SELECT 1 FROM menu_deal_part WHERE deal_item_id = deal_id AND active) THEN
      RAISE EXCEPTION 'An active deal needs at least one active part';
    END IF;
    FOR part IN SELECT id, kind FROM menu_deal_part WHERE deal_item_id = deal_id AND active LOOP
      SELECT count(*) INTO option_count FROM menu_deal_part_option WHERE deal_part_id = part.id AND active;
      IF part.kind = 'FIXED' AND option_count <> 1 THEN
        RAISE EXCEPTION 'A fixed deal part needs exactly one active option';
      ELSIF part.kind = 'CHOICE' AND option_count < 2 THEN
        RAISE EXCEPTION 'A choice deal part needs at least two active options';
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER menu_item_structure AFTER INSERT OR UPDATE ON menu_item
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_menu_structure();
CREATE CONSTRAINT TRIGGER menu_item_size_structure AFTER INSERT OR UPDATE ON menu_item_size
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_menu_structure();
CREATE CONSTRAINT TRIGGER menu_deal_part_structure AFTER INSERT OR UPDATE ON menu_deal_part
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_menu_structure();
CREATE CONSTRAINT TRIGGER menu_deal_part_option_structure AFTER INSERT OR UPDATE ON menu_deal_part_option
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_menu_structure();

-- 11. Price history (R-16): append-only; one row per price set or changed.
-- tx_id and changed_at are stamped by the database (no grant on them).
CREATE TABLE menu_price_history (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  menu_item_size_id uuid,
  menu_addon_id uuid,
  old_price numeric(14,2) CHECK (old_price >= 0),          -- NULL: first price (record created)
  new_price numeric(14,2) NOT NULL CHECK (new_price >= 0),
  source text NOT NULL CHECK (source IN ('SCREEN', 'IMPORT')),
  import_batch_id uuid REFERENCES import_batch (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  actor_id text NOT NULL CHECK (length(btrim(actor_id)) > 0),
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN')),
  tx_id xid8 NOT NULL DEFAULT pg_current_xact_id(),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_price_history_one_target CHECK (num_nonnulls(menu_item_size_id, menu_addon_id) = 1),
  CONSTRAINT menu_price_history_changed CHECK (old_price IS DISTINCT FROM new_price),
  CONSTRAINT menu_price_history_import CHECK ((source = 'IMPORT') = (import_batch_id IS NOT NULL)),
  CONSTRAINT menu_price_history_size FOREIGN KEY (menu_item_size_id, branch_id)
    REFERENCES menu_item_size (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_price_history_addon FOREIGN KEY (menu_addon_id, branch_id)
    REFERENCES menu_addon (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX menu_price_history_size_idx ON menu_price_history (menu_item_size_id, changed_at DESC, id DESC)
  WHERE menu_item_size_id IS NOT NULL;
CREATE INDEX menu_price_history_addon_idx ON menu_price_history (menu_addon_id, changed_at DESC, id DESC)
  WHERE menu_addon_id IS NOT NULL;
CREATE FUNCTION pos_stamp_price_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.tx_id := pg_current_xact_id();
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER menu_price_history_stamp BEFORE INSERT ON menu_price_history
FOR EACH ROW EXECUTE FUNCTION pos_stamp_price_history();
CREATE TRIGGER menu_price_history_immutable BEFORE UPDATE OR DELETE ON menu_price_history
FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER menu_price_history_no_truncate BEFORE TRUNCATE ON menu_price_history
FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- Backstop (deferred): a price set on a new size / add-on, or a changed price,
-- must have its history row (old -> new) written in the same transaction.
CREATE FUNCTION pos_check_price_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_value numeric(14,2);
BEGIN
  IF TG_OP = 'UPDATE' THEN old_value := OLD.price; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM menu_price_history h
    WHERE h.tx_id = pg_current_xact_id()
      AND h.new_price = NEW.price AND h.old_price IS NOT DISTINCT FROM old_value
      AND CASE WHEN TG_TABLE_NAME = 'menu_item_size' THEN h.menu_item_size_id = NEW.id ELSE h.menu_addon_id = NEW.id END) THEN
    RAISE EXCEPTION 'A price of % must be recorded in menu_price_history in the same transaction', TG_TABLE_NAME;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER menu_item_size_price_created AFTER INSERT ON menu_item_size
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_price_history();
CREATE CONSTRAINT TRIGGER menu_item_size_price_changed AFTER UPDATE OF price ON menu_item_size
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.price IS DISTINCT FROM NEW.price)
EXECUTE FUNCTION pos_check_price_history();
CREATE CONSTRAINT TRIGGER menu_addon_price_created AFTER INSERT ON menu_addon
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_price_history();
CREATE CONSTRAINT TRIGGER menu_addon_price_changed AFTER UPDATE OF price ON menu_addon
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.price IS DISTINCT FROM NEW.price)
EXECUTE FUNCTION pos_check_price_history();

-- 12. Audit of every POS-1 setup change (menu, departments, counters, tables,
-- imports): append-only, written by the service in the same transaction.
CREATE TABLE menu_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entity_type text NOT NULL CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'CATEGORY', 'ITEM', 'SIZE',
    'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT')),
  entity_id uuid,
  action text NOT NULL CHECK (action IN ('CREATE', 'UPDATE', 'PRICE_CHANGE', 'IMPORT')),
  actor_id text NOT NULL CHECK (length(btrim(actor_id)) > 0),
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN')),
  menu_version bigint CHECK (menu_version > 0),             -- the version this change raised; NULL for counters / tables
  import_batch_id uuid REFERENCES import_batch (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_audit_entity CHECK ((entity_type IN ('PRICES', 'IMPORT')) = (entity_id IS NULL)),
  CONSTRAINT menu_audit_before CHECK ((action IN ('CREATE', 'IMPORT')) = (before_data IS NULL)),
  CONSTRAINT menu_audit_action CHECK (
    (entity_type = 'PRICES') = (action = 'PRICE_CHANGE') AND (entity_type = 'IMPORT') = (action = 'IMPORT')),
  CONSTRAINT menu_audit_version CHECK ((entity_type IN ('COUNTER', 'TABLE')) = (menu_version IS NULL))
);
CREATE INDEX menu_audit_entity_idx ON menu_audit (entity_id, occurred_at) WHERE entity_id IS NOT NULL;
CREATE INDEX menu_audit_branch_idx ON menu_audit (branch_id, occurred_at);
CREATE TRIGGER menu_audit_immutable BEFORE UPDATE OR DELETE ON menu_audit
FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER menu_audit_no_truncate BEFORE TRUNCATE ON menu_audit
FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 13. Guards on every master: fixed columns, updated_at, no DELETE / TRUNCATE,
-- and (menu records and departments) the menu-version backstop.
CREATE TRIGGER pos_department_guard_update BEFORE UPDATE ON pos_department
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER pos_counter_guard_update BEFORE UPDATE ON pos_counter
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER pos_table_guard_update BEFORE UPDATE ON pos_table
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER menu_category_guard_update BEFORE UPDATE ON menu_category
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER menu_item_guard_update BEFORE UPDATE ON menu_item
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('kind');
CREATE TRIGGER menu_item_size_guard_update BEFORE UPDATE ON menu_item_size
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('menu_item_id', 'item_kind');
CREATE TRIGGER menu_addon_group_guard_update BEFORE UPDATE ON menu_addon_group
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER menu_addon_guard_update BEFORE UPDATE ON menu_addon
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('addon_group_id');
CREATE TRIGGER menu_item_addon_group_guard_update BEFORE UPDATE ON menu_item_addon_group
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('menu_item_id', 'item_kind', 'addon_group_id');
CREATE TRIGGER menu_deal_part_guard_update BEFORE UPDATE ON menu_deal_part
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('deal_item_id', 'deal_kind', 'kind');
CREATE TRIGGER menu_deal_part_option_guard_update BEFORE UPDATE ON menu_deal_part_option
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('deal_part_id', 'menu_item_size_id', 'size_item_kind');

DO $$
DECLARE
  master text;
BEGIN
  FOREACH master IN ARRAY ARRAY['pos_department', 'pos_counter', 'pos_table', 'menu_category', 'menu_item', 'menu_item_size',
    'menu_addon_group', 'menu_addon', 'menu_item_addon_group', 'menu_deal_part', 'menu_deal_part_option'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation()',
      master || '_no_delete', master);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation()',
      master || '_no_truncate', master);
  END LOOP;
  -- Counters and tables are not part of the selling menu: no version backstop.
  FOREACH master IN ARRAY ARRAY['pos_department', 'menu_category', 'menu_item', 'menu_item_size',
    'menu_addon_group', 'menu_addon', 'menu_item_addon_group', 'menu_deal_part', 'menu_deal_part_option'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER %I AFTER INSERT OR UPDATE ON %I DEFERRABLE INITIALLY DEFERRED '
      'FOR EACH ROW EXECUTE FUNCTION pos_check_menu_version_raised()', master || '_menu_version', master);
  END LOOP;
END $$;

-- 14. Live data: one MENU row per branch (a "read the menu again" signal for
-- menu.view holders; contract section 6).
ALTER TABLE data_change DROP CONSTRAINT data_change_entity_type_check;
ALTER TABLE data_change ADD CONSTRAINT data_change_entity_type_check
  CHECK (entity_type IN ('TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'BULK', 'MENU'));

-- 15. Permissions (contract section 4). Manager starts with every new code
-- (ADR-0015); Store Keeper and Kitchen with none. Owners always have all.
-- ON CONFLICT: an Owner's earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'menu.view'), ('MANAGER', 'menu.manage'), ('MANAGER', 'menu.price'), ('MANAGER', 'pos.setup')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any POS-1 record, menu version, audit or
-- price history row, MENU data change or per-user override of a POS-1 code
-- exists: menu, prices and their history are never deleted. Otherwise it
-- removes the POS-1 objects, the four role rows and the MENU entity type.
LOCK TABLE pos_menu_version, pos_department, pos_counter, pos_table, menu_category, menu_item, menu_item_size,
  menu_addon_group, menu_addon, menu_item_addon_group, menu_deal_part, menu_deal_part_option,
  menu_price_history, menu_audit, data_change IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pos_menu_version) OR EXISTS (SELECT 1 FROM pos_department)
     OR EXISTS (SELECT 1 FROM pos_counter) OR EXISTS (SELECT 1 FROM pos_table)
     OR EXISTS (SELECT 1 FROM menu_category) OR EXISTS (SELECT 1 FROM menu_item)
     OR EXISTS (SELECT 1 FROM menu_addon_group) OR EXISTS (SELECT 1 FROM menu_price_history)
     OR EXISTS (SELECT 1 FROM menu_audit) OR EXISTS (SELECT 1 FROM data_change WHERE entity_type = 'MENU') THEN
    RAISE EXCEPTION 'Rollback of POS-1 refused: POS setup or menu records exist and their history is never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override
             WHERE permission_code IN ('menu.view', 'menu.manage', 'menu.price', 'pos.setup')) THEN
    RAISE EXCEPTION 'Rollback of POS-1 refused: per-user overrides of POS-1 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('menu.view', 'menu.manage', 'menu.price', 'pos.setup');

ALTER TABLE data_change DROP CONSTRAINT data_change_entity_type_check;
ALTER TABLE data_change ADD CONSTRAINT data_change_entity_type_check
  CHECK (entity_type IN ('TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'BULK'));

DROP TABLE menu_audit;
DROP TABLE menu_price_history;
DROP TABLE menu_deal_part_option;
DROP TABLE menu_deal_part;
DROP TABLE menu_item_addon_group;
DROP TABLE menu_addon;
DROP TABLE menu_addon_group;
DROP TABLE menu_item_size;
DROP TABLE menu_item;
DROP TABLE menu_category;
DROP TABLE pos_table;
DROP TABLE pos_counter;
DROP TABLE pos_department;
DROP TABLE pos_menu_version;
DROP FUNCTION pos_check_price_history();
DROP FUNCTION pos_stamp_price_history();
DROP FUNCTION pos_check_menu_structure();
DROP FUNCTION pos_check_active_references();
DROP FUNCTION pos_fill_size_item_kind();
DROP FUNCTION pos_check_menu_version_raised();
DROP FUNCTION pos_stamp_menu_version();
DROP FUNCTION pos_guard_master_update();
DROP FUNCTION pos_reject_mutation();
