# POS-1 contract: menu, departments, POS counters, tables (setup only)

Status: **DESIGN + CONTRACT for the parallel build** (Backend and Frontend). Nothing here is built yet.
Date: 2026-12-10. Author: Architect / DB agent for the Master. Branch `feat/pos-1`.
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (approved by the owner on 2026-12-10; C.0 and the POS-1 section bind: names and columns may change, rules may not); [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) (POS-06 … POS-09, POS-23); plan rules R-10 … R-23, R-29; ADR-0005, ADR-0014, ADR-0015 (permission matrix), ADR-0016 (switched-off masters), ADR-0017 (import), ADR-0020, ADR-0021 (speed), ADR-0022 (local server). Patterns copied from: [stock-count-contract.md](stock-count-contract.md), [live-data-events-contract.md](live-data-events-contract.md), [perf-batch-1-contract.md](perf-batch-1-contract.md) (paging, search, ETag, compression), [import-contract.md](import-contract.md).

Every rule below is marked when it is not taken straight from the plan: **[technical]** = a routine technical choice made here; **[default]** = a business-facing default that the Master may change (also listed in section 11).

Contents: 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Permissions · 5 API · 6 Live · 7 Audit · 8 Frontend · 9 Menu import (POS-1b, separable) · 10 Acceptance tests and speed · 11 Parallel build split · 12 Open points for the Master.

---

## 1. Scope

**In scope (plan, POS-1):** menu categories; menu items with sizes and prices (R-10); paid add-on groups and add-ons (R-11) and which groups an item offers; deals with one fixed price and FIXED / CHOICE parts (R-13, R-17); price changes with history (R-15, R-16); departments and each item's department (R-21, R-23); POS counters (R-30); table list (R-34); the whole selling menu in one cached answer for the future POS screen; the `MENU` live signal; the menu import (POS-1b, section 9, **built last, separable**).

**Out of scope (plan):** taking orders, the Cashier and Station roles, "not available today" switching (POS-2; the `available` column exists now and is only read), tax, item photos, prices per order type (R-14: one price) or per time of day, recipes, **any stock effect or any link to Inventory** (R-19, R-81). Kitchen instructions (R-12) are free text typed at order time in POS-2; nothing is stored for them in POS-1.

**Module:** POS (`backend/src/pos/`, frontend `src/features/pos/`). POS-1 reads and writes only POS tables, plus: Identity (permission catalog, `app_user` display names for "changed by"), Platform (data-change writer, live topics), and `import_batch` (POS-1b, through the existing import tool). Nothing from Inventory is read or written.

---

## 2. Database

### 2.1 Tables (summary)

| Table | Purpose | Key rules |
|---|---|---|
| `pos_menu_version` | one row per branch: `version` (bigint), `raised_tx`, `changed_at` | raised by every menu change in the same transaction; only grows; never deleted |
| `pos_department` | department (Pizza, Biryani, Cold drinks …) | unique name per branch (case-insensitive); `active`; never deleted; part of the selling menu (raises the version) |
| `pos_counter` | POS counter (POS 1 … POS 5) | as above; **not** part of the menu (no version raise) |
| `pos_table` | dine-in table (name only, R-34) | as above; not part of the menu |
| `menu_category` | category, `name_ur` optional | unique name per branch |
| `menu_item` | ITEM or DEAL; `code` optional; `department_id` required for ITEM, empty for DEAL; `active`; `available` (POS-2) | unique name per branch; unique code per branch; `kind` fixed |
| `menu_item_size` | size with `price numeric(14,2) >= 0` | ≥ 1 active size per active item; a deal exactly one, always active; unique name per item |
| `menu_addon_group`, `menu_addon` | paid add-ons with price | unique names (group per branch, add-on per group) |
| `menu_item_addon_group` | which groups an ITEM offers | ITEM only (foreign key on kind); `active` instead of delete |
| `menu_deal_part`, `menu_deal_part_option` | deal parts: FIXED (exactly one option) / CHOICE (≥ 2 options); option = a size of an ITEM | DEAL only / ITEM sizes only (foreign keys on kind) |
| `menu_price_history` | append-only: target, old, new, who, when, source | written in the same transaction as every price set / change (DB backstop) |
| `menu_audit` | append-only audit of every POS-1 setup change | written by the service in the same transaction |

All ids are `uuid` made by the service (`randomUUID()`), never reused; no row of any POS-1 table is ever deleted. Every table has `branch_id`; child rows reach their parent through a **composite foreign key `(parent_id, branch_id)`**, so a row can never point into another branch. There is **no `live_version` column** on any POS-1 table: the only live type is `MENU` (section 6), whose version is `pos_menu_version.version` [technical].

### 2.2 Migration `backend/migrations/202612120010_pos_menu_setup.sql` (copy exactly)

Checked on PostgreSQL 16.15 (2026-12-10) on a throwaway database built from all 24 existing migrations: Up applies; 40 refusal cases behave as commented (section 10.1 lists them); Down refuses with data, succeeds on an empty database and leaves no POS object; Up applies again after Down. The throwaway databases were dropped.

```sql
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
```

Notes for the backend agent:

- **Write order inside one transaction:** (1) raise the menu version (2.4) — always first (only the price lock shared with the day close comes before it, in a price write: POS-5 2.4, PKQ-359), it is the lock that orders all menu writes of the branch, so menu writes never deadlock; (2) insert / update the records, parent before child (foreign keys are immediate); (3) insert each `menu_price_history` row **after** the size / add-on it points to; (4) `menu_audit`; (5) the `MENU` data change (6.1). The structure, price-history and version checks are deferred to COMMIT, so steps 2–4 may come in any order among siblings.
- The trigger messages are a backstop. The service checks every rule first and answers the error codes of 5.8; a trigger message reaching a client is a bug (500), except a lost race on a unique index, which the repository maps by constraint name to the `DUPLICATE_*` code (as `pg-stock-location-repository.ts` does).
- `menu_item_size.item_kind`, `menu_item_addon_group.item_kind`, `menu_deal_part.deal_kind`, `menu_deal_part_option.size_item_kind` are filled by the database (trigger or default); the API never sends them (no grant).
- `updated_at` is stamped by `pos_guard_master_update`; `menu_price_history.tx_id` / `changed_at` by `pos_stamp_price_history`; the API has no grant on them.

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- POS-1 (migration 202612120010_pos_menu_setup, docs/engineering/pos-1-contract.md 2.3).
-- Masters: INSERT and UPDATE of the editable columns only; no DELETE / TRUNCATE
-- (also refused by triggers). kind, item_kind, menu_item_id, addon_group_id,
-- deal_item_id, deal_part_id, menu_item_size_id and created_at are fixed;
-- updated_at, raised_tx, tx_id and changed_at are stamped by triggers.
-- `available` gets its UPDATE grant in POS-2 (menu.availability).
-- Price history and audit are INSERT-only.
GRANT SELECT ON pos_menu_version, pos_department, pos_counter, pos_table, menu_category, menu_item, menu_item_size,
  menu_addon_group, menu_addon, menu_item_addon_group, menu_deal_part, menu_deal_part_option, menu_price_history
  TO :"runtime_role";
GRANT INSERT (branch_id, version), UPDATE (version) ON pos_menu_version TO :"runtime_role";
GRANT INSERT (id, branch_id, name, sort_order), UPDATE (name, sort_order, active)
  ON pos_department, pos_counter, pos_table TO :"runtime_role";
GRANT INSERT (id, branch_id, name, name_ur, sort_order), UPDATE (name, name_ur, sort_order, active)
  ON menu_category, menu_addon_group TO :"runtime_role";
GRANT INSERT (id, branch_id, code, category_id, name, name_ur, kind, department_id, sort_order),
  UPDATE (code, category_id, name, name_ur, department_id, sort_order, active) ON menu_item TO :"runtime_role";
GRANT INSERT (id, branch_id, menu_item_id, name, name_ur, price, sort_order),
  UPDATE (name, name_ur, price, sort_order, active) ON menu_item_size TO :"runtime_role";
GRANT INSERT (id, branch_id, addon_group_id, name, name_ur, price, sort_order),
  UPDATE (name, name_ur, price, sort_order, active) ON menu_addon TO :"runtime_role";
GRANT INSERT (id, branch_id, menu_item_id, addon_group_id, sort_order), UPDATE (sort_order, active)
  ON menu_item_addon_group TO :"runtime_role";
GRANT INSERT (id, branch_id, deal_item_id, label, label_ur, quantity, kind, sort_order),
  UPDATE (label, label_ur, quantity, sort_order, active) ON menu_deal_part TO :"runtime_role";
GRANT INSERT (id, branch_id, deal_part_id, menu_item_size_id, sort_order), UPDATE (sort_order, active)
  ON menu_deal_part_option TO :"runtime_role";
GRANT INSERT (id, branch_id, menu_item_size_id, menu_addon_id, old_price, new_price, source, import_batch_id, actor_id, actor_role)
  ON menu_price_history TO :"runtime_role";
GRANT INSERT (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version, import_batch_id, before_data, after_data)
  ON menu_audit TO :"runtime_role";
```

Without these grants every POS-1 write fails with a permission error. Note: `INSERT … ON CONFLICT DO UPDATE` on `pos_menu_version` needs the table `SELECT` grant (included).

### 2.4 Raising the menu version (exact statement)

Once per transaction (a second call in the same transaction, e.g. the next row of an import, returns the same number and raises nothing):

```sql
WITH raised AS (
  INSERT INTO pos_menu_version AS v (branch_id, version) VALUES ($1, 1)
  ON CONFLICT (branch_id) DO UPDATE SET version = v.version + 1 WHERE v.raised_tx <> pg_current_xact_id()
  RETURNING version)
SELECT version::text FROM raised UNION ALL
SELECT version::text FROM pos_menu_version WHERE branch_id = $1 AND NOT EXISTS (SELECT 1 FROM raised);
```

It locks the branch's version row until COMMIT (also when the `WHERE` is false). Which writes raise it: every insert / update of `pos_department`, `menu_category`, `menu_item`, `menu_item_size`, `menu_addon_group`, `menu_addon`, `menu_item_addon_group`, `menu_deal_part`, `menu_deal_part_option` (enforced at COMMIT by `pos_check_menu_version_raised`). Counters and tables do not raise it. A request that changes nothing (all values equal to the stored ones) opens no write transaction, raises nothing and writes no audit [technical].

### 2.5 Indexes and expected sizes

Expected sizes [technical estimate, used for all speed checks]: ≤ 50 departments, ≤ 10 counters, ≤ 150 tables, ≤ 60 categories, ≤ 600 items + deals, ≤ 1 500 sizes, ≤ 40 add-on groups × 10 add-ons, ≤ 100 deals × 4 parts × 6 options. Indexes in the migration: unique name / code indexes (they also serve exact-name lookups for import); list order indexes `(branch_id, sort_order, lower(name), id)` for departments, counters, tables, categories, add-on groups and `(branch_id, lower(name), id)` for items (keyset paging); foreign-key indexes for `category_id`, `department_id`, `addon_group_id`, `menu_item_size_id`, `deal_item_id`; price history by target, newest first. Substring search (`ILIKE '%…%'`) runs over at most a few thousand rows of one branch and needs no trigram index (no extension) [technical].

---

## 3. Rules and where each is enforced

| # | Rule | Source | API (service, clean error) | Database backstop |
|---|---|---|---|---|
| 3.1 | An item may have sizes, each with its own price; an item created without sizes gets one size "Regular" | R-10, acceptance 1 | create body: `sizes` or `price` (5.5) | deferred trigger: active item ≥ 1 active size |
| 3.2 | A deal has exactly one price (its one size, named "Regular", always active) | R-13 | create DEAL with `price`; adding / switching off a deal size → `409 DEAL_SIZE_FIXED` | unique index `menu_item_size_one_per_deal`; check `menu_item_size_deal_always_active` |
| 3.3 | An ITEM needs a department; a DEAL has none | R-21, R-23, acceptance 3 | `400 DEPARTMENT_REQUIRED`; DEAL body has no `department_id` (`400 VALIDATION_ERROR`) | check `menu_item_department_by_kind` |
| 3.4 | Deal part FIXED = exactly one option; CHOICE = at least two; options are sizes of ITEMs (no nested deals, not the deal's own size) | R-13, R-17 | `400 DEAL_PART_OPTIONS_INVALID`, `400 DEAL_OPTION_NOT_ITEM` | deferred trigger; foreign keys on kind |
| 3.5 | An active deal has at least one active part | R-13 | `400 VALIDATION_ERROR` (`parts` min 1) | deferred trigger |
| 3.6 | Add-on groups attach to ITEMs only (an add-on on an item inside a deal adds its own price, through the option's item) | R-17 | `400 VALIDATION_ERROR` on a deal | foreign key on kind |
| 3.7 | Every price set or changed needs `menu.price`; every change is recorded (who, when, old, new) in the same transaction | R-15, R-16, acceptance 2 | `403 FORBIDDEN` before anything is read or written | deferred trigger `pos_check_price_history` |
| 3.8 | Prices: `numeric(14,2)`, ≥ 0; one price for every order type | R-14 | `price` string `^(0\|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$` (0 … 9 999 999.99) [technical cap against typing errors] | check `price >= 0` |
| 3.9 | Names: English required, Urdu optional; unique per branch (sizes per item, add-ons per group), ignoring letter case; stored trimmed | R-18 | `409 DUPLICATE_*` | unique indexes, `name = btrim(name)` checks |
| 3.10 | Nothing is deleted; a record is switched off (`active = false`) and may be switched on again | R-18, R-06, acceptance 5 | no DELETE route | triggers refuse DELETE / TRUNCATE (also for the schema owner) |
| 3.11 | A switched-off record is not offered for new use: an item can be put only into an active category / department; a group linked only while active; a deal option set only to an active size of an active item; an add-on created only in an active group | acceptance 5, ADR-0016 | `409 MENU_CATEGORY_INACTIVE`, `DEPARTMENT_INACTIVE`, `ADDON_GROUP_INACTIVE`, `MENU_SIZE_INACTIVE` | trigger `pos_check_active_references` |
| 3.12 | Switching off a category or a department is allowed; its items (and every deal that needs one of them) disappear from the selling menu until it is switched on again **[default, 12 O-2]** | acceptance 5 | the UI asks for confirmation with the counts (8.4) | — (selling menu rules 5.3) |
| 3.13 | The last active size of an active item cannot be switched off (switch off the item instead) | 3.1 | `409 LAST_ACTIVE_SIZE` | deferred trigger |
| 3.14 | `kind`, the item of a size, the group of an add-on, the deal of a part and the size of an option never change | [technical] | not in any PATCH schema | `pos_guard_master_update` |
| 3.15 | Every menu change raises the branch's menu version in the same transaction | plan POS-1 | 2.4 | deferred trigger `pos_check_menu_version_raised` |
| 3.16 | Every change writes `menu_audit` in the same transaction | C.0.2 | section 7 | append-only triggers |
| 3.17 | No stock effect, no Inventory link | R-19, R-81 | — | no column or key to Inventory |

---

## 4. Permissions

| Code | Group | Label (catalog text) | Requires | Owner-only | Starting roles |
|---|---|---|---|---|---|
| `menu.view` | POS menu | See the menu, deals, add-ons, prices and departments | — | No | Owner, Manager |
| `menu.manage` | POS menu | Create and edit categories, items, sizes, add-ons and deals; switch them on or off; set an item's department | `menu.view` | No | Owner, Manager |
| `menu.price` | POS menu | Set and change prices of sizes, deals and add-ons; see price history | `menu.view` | No | Owner, Manager |
| `pos.setup` | POS setup | Departments, POS counters and tables | — | No | Owner, Manager |

- Owners always hold every code. Manager starts with all four (ADR-0015: Manager starts with every new grantable code); Store Keeper and Kitchen start with none. The Owners change this on the matrix.
- Creating a record that carries a price (item with sizes, deal, size, add-on, group with add-ons) needs `menu.manage` **and** `menu.price` **[default, 12 O-3]**.
- The menu import (POS-1b) uses the existing Owner-only code `data.import` (ADR-0017 D-01); no new code.

**Where they are registered (all in the same change):**

1. `backend/src/identity/domain/permissions.ts`: add to `REQUIRES` `'menu.manage': ['menu.view']`, `'menu.price': ['menu.view']`; add to `PERMISSION_CATALOG`, after the Stock count entries and before Administration:
   `p('POS menu', 'menu.view', …)`, `p('POS menu', 'menu.manage', …)`, `p('POS menu', 'menu.price', …)`, `p('POS setup', 'pos.setup', …)` with the labels above. No change to `EDITABLE_ROLES`, `KITCHEN_STARTING_CODES` or the Store Keeper lists. `defaultRolePermissions('MANAGER')` then includes them automatically.
2. Migration seed: section 2.2 part 15 (`('MANAGER', …)` rows, `ON CONFLICT DO NOTHING`).
3. Tests: `backend/tests/unit/permissions.test.ts` — the Manager seed of all migrations equals `GRANTABLE_CODES` (extend the existing check to include migration 202612120010); `frontend/src/test/permissions.ts` (the test copy of the catalog: add the four codes and the two `REQUIRES` rows).
4. Regenerate `docs/reference/PERMISSIONS.md`, `ERROR-CODES.md` and `DATABASE.md` with `npm run db:reference` (backend), against a `_test` database migrated to this head.
5. Frontend: `PermissionCode` is a plain string and the Roles & permissions screen reads `GET /api/permissions`, so the matrix shows the new group without code changes.

---

## 5. API

### 5.1 Common rules

- All bodies JSON; unknown properties are refused (`400 VALIDATION_ERROR` with `issues`, zod `.strict()`). Errors: `{ "error": CODE, "message": "…", …details }`. Every route checks login, then its permission (`403 FORBIDDEN`), then reads anything. Another branch's id answers `404 …_NOT_FOUND`.
- Money: **decimal strings** with two decimals in answers (`"1250.00"`); requests accept `^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$`. Never a JSON number.
- Text: `name` trimmed, 1 … max characters (department 60, counter / table 40, category 80, item 120, size 40, group / add-on / deal-part label 80); `name_ur` / `label_ur`: trimmed, empty string → `null`, same max; refused in every name and label (`name`, `name_ur`, `label`, `label_ur`): control characters (`\u0000-\u001f`, `\u007f-\u009f`), bidi embeddings / overrides (`\u202a-\u202e`) and isolates (`\u2066-\u2069`), `\ufeff` and `\u200b`; a value must contain at least one visible character (not only white space or format characters). ZWNJ / ZWJ (`\u200c` / `\u200d`) and LRM / RLM (`\u200e` / `\u200f`) are allowed (Urdu uses them). `code`: `^[A-Za-z0-9][A-Za-z0-9._/-]{0,19}$` or `null`. `sort_order`: integer 0 … 9999 (default 0). `quantity` (deal part): integer 1 … 99.
- Ids in bodies / paths: uuid; a malformed id → `400 VALIDATION_ERROR`.
- **Paging** (every list, perf-batch-1 rules): `limit` 1 … 500, default 100; `cursor` opaque; `X-Next-Cursor` + `X-Result-Truncated: true` when more rows follow; keyset only; a foreign or broken cursor (also one with a NUL character in a text part) → `400 VALIDATION_ERROR` "cursor is not valid; use the X-Next-Cursor value of the previous page". `search`: trimmed, ≤ 100 characters, case-insensitive substring, `%` `_` `\` literal, blank = no filter. `active=true|false` filters where listed.
- **`X-Menu-Version: <n>`** (decimal string) on every answer of a `/api/pos/menu/**` route and of the department routes: the menu version the answer reflects (lists: read **before** the list query in the same request; writes: the version the write raised, or the current one when nothing changed). The frontend uses it to ignore its own `MENU` events (6.3). Counter and table routes do not send it.
- **No `Idempotency-Key`** in POS-1 [technical]: every create is protected by a unique name (a retried create answers `409 DUPLICATE_…`, and the screen then reloads that list); prices use `expected_price` (5.6). C.0.5 applies to orders and payments from POS-2 on.
- Compression: the existing hook (≥ 1 KB, br / gzip). Body limit: default (1 MB) except the import (section 9).

### 5.2 Rows and records (TypeScript shapes = the contract; the frontend copies them into `src/features/pos/types.ts`)

```ts
type Money = string;                                   // "1250.00"
type Kind = 'ITEM' | 'DEAL';

interface SetupRow {                                   // pos_counter, pos_table
  id: string; name: string; sort_order: number; active: boolean; created_at: string; updated_at: string;
}
interface DepartmentRow extends SetupRow { active_item_count: number }   // active ITEM items in it
interface CategoryRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean;
  active_item_count: number;                           // active items and deals in it
  created_at: string; updated_at: string;
}
type NotSellableReason = 'INACTIVE' | 'NOT_AVAILABLE' | 'CATEGORY_INACTIVE' | 'DEPARTMENT_INACTIVE' | 'DEAL_PART_UNAVAILABLE';
interface MenuItemRow {                                // list row (items and deals)
  id: string; code: string | null; name: string; name_ur: string | null; kind: Kind;
  category_id: string; category_name: string;
  department_id: string | null; department_name: string | null;   // null for a deal
  sort_order: number; active: boolean; available: boolean;
  size_count: number;                                  // active sizes
  price_from: Money; price_to: Money;                  // over active sizes (a deal: both its price)
  addon_group_count: number;                           // active links (0 for a deal)
  sellable: boolean;                                   // offered in GET /api/pos/menu now (rules 5.3)
  not_sellable_reason: NotSellableReason | null;       // first that applies, in the order of the type
  updated_at: string;
}
interface MenuSize {
  id: string; name: string; name_ur: string | null; price: Money; sort_order: number; active: boolean;
  used_in_deals: number;                               // active options of active parts of active deals using this size
}
interface ItemAddonGroupLink { addon_group_id: string; name: string; name_ur: string | null; sort_order: number; group_active: boolean }
interface DealOption {
  id: string; size_id: string; item_id: string; item_name: string; size_name: string; price: Money; // the size's own price, for information
  sort_order: number;
  offered: boolean;                                    // size and item active and available, item's department active
}
interface DealPart {
  id: string; label: string; label_ur: string | null; quantity: number; kind: 'FIXED' | 'CHOICE'; sort_order: number;
  options: DealOption[];                               // active options only
}
interface MenuItem extends Omit<MenuItemRow, 'size_count' | 'price_from' | 'price_to' | 'addon_group_count'> {
  category_active: boolean; department_active: boolean | null;
  sizes: MenuSize[];                                   // all sizes, active first, then sort_order, name
  addon_groups: ItemAddonGroupLink[];                  // active links only, in order ([] for a deal)
  deal_parts: DealPart[] | null;                       // active parts in order; null for an ITEM
  created_at: string;
}
interface AddonRow { id: string; name: string; name_ur: string | null; price: Money; sort_order: number; active: boolean }
interface AddonGroupRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean;
  item_count: number;                                  // active links
  addons: AddonRow[];                                  // all add-ons of the group, active first
  created_at: string; updated_at: string;
}
interface PriceRow {                                   // the price grid (5.6)
  target: 'SIZE' | 'ADDON'; id: string;
  parent_id: string; parent_name: string; parent_name_ur: string | null;   // item / deal, or add-on group
  item_kind: Kind | null;                              // SIZE only
  category_name: string | null;                        // SIZE only
  name: string; name_ur: string | null;                // size or add-on
  price: Money;
  active: boolean;                                     // the row itself
  parent_active: boolean;
  last_changed_at: string | null; last_changed_by_name: string | null;   // newest history row; both null unless the caller holds menu.price (O-4)
}
interface PriceHistoryRow {
  id: string; target: 'SIZE' | 'ADDON'; target_id: string; parent_name: string; name: string;
  old_price: Money | null;                             // null = first price (record created)
  new_price: Money; source: 'SCREEN' | 'IMPORT';
  changed_by: string; changed_by_name: string | null; changed_at: string;
}
```

### 5.3 `GET /api/pos/menu` — the selling menu (one answer, cached)

Permission `menu.view`. No query parameters. The answer the future POS screen (POS-2) builds its cart from.

**Conditional GET (exact rules):**
1. Login and `menu.view` are checked first (`401` / `403`, also for a request with `If-None-Match`).
2. The server reads `pos_menu_version.version` of the caller's branch (primary-key lookup; `0` when the branch has no row).
3. `ETag: W/"pos-menu-1-<branch_id>-<version>"` (`1` = answer format; raise it if the shape changes). If `If-None-Match` contains this tag (comma list or `*`, weak comparison, as `ifNoneMatchHits` in `src/http/performance-hooks.ts`) → **`304`**, no body, with `ETag`, `X-Menu-Version`, `Cache-Control: private, no-cache`.
4. Otherwise `200` with the body, the same three headers, compressed by the existing hook. The body is built by **one statement** in a `READ ONLY` transaction (5.3.2) and kept in process memory per branch together with its version (`Map<branchId, { version, body }>`); the next request at the same version is served from memory without a database query. The version in the ETag is the one the statement returned (same snapshot as the menu). The route is **not** added to `ETAG_ROUTES` (that hook hashes bodies; this route makes its own tag).

**Body:**

```json
{
  "menu_version": "58",
  "departments": [ { "id": "d1…", "name": "Pizza" }, { "id": "d2…", "name": "Cold drinks" } ],
  "categories": [
    { "id": "c1…", "name": "Pizza", "name_ur": "پیزا",
      "items": [
        { "id": "a1…", "code": "PZ-01", "kind": "ITEM", "name": "Chicken Tikka Pizza", "name_ur": null,
          "department_id": "d1…",
          "sizes": [ { "id": "b1…", "name": "Medium", "name_ur": null, "price": "1200.00" },
                     { "id": "b2…", "name": "Large",  "name_ur": null, "price": "1650.00" } ],
          "addon_group_ids": [ "f1…" ],
          "deal_parts": null } ] },
    { "id": "c2…", "name": "Deals", "name_ur": null,
      "items": [
        { "id": "de1…", "code": null, "kind": "DEAL", "name": "Deal 1", "name_ur": null, "department_id": null,
          "sizes": [ { "id": "b0de…", "name": "Regular", "name_ur": null, "price": "1500.00" } ],
          "addon_group_ids": [],
          "deal_parts": [
            { "id": "e1…", "label": "Medium pizza", "label_ur": null, "quantity": 1, "kind": "FIXED",
              "options": [ { "size_id": "b1…", "item_id": "a1…", "item_name": "Chicken Tikka Pizza", "item_name_ur": null,
                             "size_name": "Medium", "size_name_ur": null, "department_id": "d1…", "addon_group_ids": [ "f1…" ] } ] },
            { "id": "e2…", "label": "Drink", "label_ur": null, "quantity": 2, "kind": "CHOICE",
              "options": [ { "size_id": "b3…", "item_id": "a2…", "item_name": "Pepsi", "item_name_ur": null,
                             "size_name": "Regular", "size_name_ur": null, "department_id": "d2…", "addon_group_ids": [] },
                           { "size_id": "b4…", "item_id": "a3…", "item_name": "7up", "item_name_ur": null,
                             "size_name": "Regular", "size_name_ur": null, "department_id": "d2…", "addon_group_ids": [] } ] } ] } ] }
  ],
  "addon_groups": [
    { "id": "f1…", "name": "Extras", "name_ur": null,
      "addons": [ { "id": "f2…", "name": "Extra cheese", "name_ur": null, "price": "150.00" } ] }
  ]
}
```

Keys inside objects may come in any order (the statement builds `jsonb`). A deal option carries **no price** (R-17: a choice never changes the deal price); an add-on chosen on a deal part adds its own price (R-17), found through the option's `addon_group_ids`.

#### 5.3.1 What is offered (only active and available records)

| Record | Offered when |
|---|---|
| department | `active` (listed for the POS's department slip fallback, R-27) |
| category | `active` **and** it has at least one offered item (empty categories are left out) |
| sellable size (also usable as a deal option) | size `active`; its item `kind = ITEM`, `active`, `available`; the item's department `active` |
| ITEM | `active`, `available`, category `active`, ≥ 1 sellable size (only sellable sizes are listed) |
| add-on group | group `active` with ≥ 1 `active` add-on (only active add-ons listed); an item lists a group only through an `active` link |
| deal part | part `active`; listed options = `active` options whose size is sellable |
| DEAL | `active`, `available`, category `active`, and **every** active part has ≥ 1 listed option (a FIXED part's one option must be sellable; a CHOICE part may have fewer than at save time, but at least one) |

Order everywhere: `sort_order`, then name ignoring case, then id. The same rules give `MenuItemRow.sellable` / `not_sellable_reason` (5.5) and `DealOption.offered`.

#### 5.3.2 Reference statement (checked; the backend may restructure it but must keep the result)

`$1` = branch id. Run inside `BEGIN READ ONLY` … `COMMIT` (one statement = one snapshot). Measured on PostgreSQL 16 with 400 items + deals, 1 000 sizes, 40 categories, 10 departments, 20 groups × 6 add-ons, 40 deals × 3 parts: **p50 16.4 ms, p95 17.8 ms** in the database (400 runs, prepared); body 329 KB, 62 KB gzipped; the version lookup alone 0.01 ms.

```sql
WITH
dept AS (SELECT id, name, sort_order FROM pos_department WHERE branch_id = $1 AND active),
cat AS (SELECT id, name, name_ur, sort_order FROM menu_category WHERE branch_id = $1 AND active),
grp AS (
  SELECT g.id, g.name, g.name_ur, g.sort_order,
         jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'name_ur', a.name_ur, 'price', a.price::text)
                   ORDER BY a.sort_order, lower(a.name), a.id) AS addons
  FROM menu_addon_group g JOIN menu_addon a ON a.addon_group_id = g.id AND a.active
  WHERE g.branch_id = $1 AND g.active
  GROUP BY g.id),
sel_size AS (
  SELECT s.id, s.menu_item_id, s.name, s.name_ur, s.price, s.sort_order
  FROM menu_item_size s
  JOIN menu_item i ON i.id = s.menu_item_id AND i.kind = 'ITEM' AND i.active AND i.available
  JOIN dept d ON d.id = i.department_id
  WHERE s.branch_id = $1 AND s.active),
item_groups AS (
  SELECT l.menu_item_id, jsonb_agg(l.addon_group_id ORDER BY l.sort_order, grp.sort_order, lower(grp.name), l.addon_group_id) AS ids
  FROM menu_item_addon_group l JOIN grp ON grp.id = l.addon_group_id
  WHERE l.branch_id = $1 AND l.active
  GROUP BY l.menu_item_id),
opt AS (
  SELECT o.deal_part_id, count(*) AS n,
         jsonb_agg(jsonb_build_object('size_id', ss.id, 'item_id', i.id, 'item_name', i.name, 'item_name_ur', i.name_ur,
                     'size_name', ss.name, 'size_name_ur', ss.name_ur, 'department_id', i.department_id,
                     'addon_group_ids', COALESCE(ig.ids, '[]'::jsonb)) ORDER BY o.sort_order, o.id) AS options
  FROM menu_deal_part_option o
  JOIN sel_size ss ON ss.id = o.menu_item_size_id
  JOIN menu_item i ON i.id = ss.menu_item_id
  LEFT JOIN item_groups ig ON ig.menu_item_id = i.id
  WHERE o.branch_id = $1 AND o.active
  GROUP BY o.deal_part_id),
deal AS (
  SELECT p.deal_item_id,
         jsonb_agg(jsonb_build_object('id', p.id, 'label', p.label, 'label_ur', p.label_ur, 'quantity', p.quantity,
                     'kind', p.kind, 'options', opt.options) ORDER BY p.sort_order, p.id) AS parts
  FROM menu_deal_part p LEFT JOIN opt ON opt.deal_part_id = p.id
  WHERE p.branch_id = $1 AND p.active
  GROUP BY p.deal_item_id
  HAVING bool_and(COALESCE(opt.n, 0) >= 1)),
item_sizes AS (
  SELECT menu_item_id, jsonb_agg(jsonb_build_object('id', id, 'name', name, 'name_ur', name_ur, 'price', price::text)
                                 ORDER BY sort_order, lower(name), id) AS sizes
  FROM sel_size GROUP BY menu_item_id),
items AS (
  SELECT i.category_id,
         jsonb_agg(jsonb_build_object('id', i.id, 'code', i.code, 'name', i.name, 'name_ur', i.name_ur, 'kind', i.kind,
           'department_id', i.department_id,
           'sizes', CASE WHEN i.kind = 'ITEM' THEN isz.sizes
                         ELSE jsonb_build_array(jsonb_build_object('id', ds.id, 'name', ds.name, 'name_ur', ds.name_ur, 'price', ds.price::text)) END,
           'addon_group_ids', COALESCE(ig.ids, '[]'::jsonb),
           'deal_parts', d.parts) ORDER BY i.sort_order, lower(i.name), i.id) AS items
  FROM menu_item i
  JOIN cat ON cat.id = i.category_id
  LEFT JOIN item_sizes isz ON i.kind = 'ITEM' AND isz.menu_item_id = i.id
  LEFT JOIN menu_item_size ds ON i.kind = 'DEAL' AND ds.menu_item_id = i.id
  LEFT JOIN deal d ON i.kind = 'DEAL' AND d.deal_item_id = i.id
  LEFT JOIN item_groups ig ON i.kind = 'ITEM' AND ig.menu_item_id = i.id
  WHERE i.branch_id = $1 AND i.active AND i.available
    AND ((i.kind = 'ITEM' AND isz.sizes IS NOT NULL) OR (i.kind = 'DEAL' AND d.parts IS NOT NULL))
  GROUP BY i.category_id)
SELECT (SELECT version FROM pos_menu_version WHERE branch_id = $1)::text AS menu_version,
  jsonb_build_object(
    'departments', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY sort_order, lower(name), id) FROM dept), '[]'::jsonb),
    'categories', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', cat.id, 'name', cat.name, 'name_ur', cat.name_ur, 'items', items.items)
                                             ORDER BY cat.sort_order, lower(cat.name), cat.id)
                            FROM cat JOIN items ON items.category_id = cat.id), '[]'::jsonb),
    'addon_groups', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'name_ur', name_ur, 'addons', addons)
                                               ORDER BY sort_order, lower(name), id) FROM grp), '[]'::jsonb)
  ) AS menu;
```

Map the result to the body above by adding `"menu_version"` (the first column) to the `menu` object.

### 5.4 Departments, counters, tables, categories

| Method and path | Permission | Body / query | Success |
|---|---|---|---|
| `GET /api/pos/departments` | `menu.view` **or** `pos.setup` | `?active&search&limit&cursor`; order `sort_order`, name, id | 200 `DepartmentRow[]` |
| `POST /api/pos/departments` | `pos.setup` | `{ name, sort_order? }` | 201 `DepartmentRow` |
| `PATCH /api/pos/departments/:id` | `pos.setup` | `{ name?, sort_order?, active? }` (at least one) | 200 `DepartmentRow` |
| `GET /api/pos/counters` | `pos.setup` | as departments | 200 `SetupRow[]` |
| `POST /api/pos/counters` | `pos.setup` | `{ name, sort_order? }` | 201 `SetupRow` |
| `PATCH /api/pos/counters/:id` | `pos.setup` | `{ name?, sort_order?, active? }` | 200 `SetupRow` |
| `GET /api/pos/tables` | `pos.setup` | as departments | 200 `SetupRow[]` |
| `POST /api/pos/tables` | `pos.setup` | `{ name, sort_order? }` | 201 `SetupRow` |
| `PATCH /api/pos/tables/:id` | `pos.setup` | `{ name?, sort_order?, active? }` | 200 `SetupRow` |
| `GET /api/pos/menu/categories` | `menu.view` | as departments; search on `name`, `name_ur` | 200 `CategoryRow[]` |
| `POST /api/pos/menu/categories` | `menu.manage` | `{ name, name_ur?, sort_order? }` | 201 `CategoryRow` |
| `PATCH /api/pos/menu/categories/:id` | `menu.manage` | `{ name?, name_ur?, sort_order?, active? }` | 200 `CategoryRow` |

Department writes raise the menu version (departments are in the selling menu); counter and table writes do not. POS-2 will widen the read permission of counters and tables for the order screen; that is its contract.

### 5.5 Items and deals

| Method and path | Permission | Body / query | Success |
|---|---|---|---|
| `GET /api/pos/menu/items` | `menu.view` | `?kind=ITEM\|DEAL&category_id&department_id&active&search&limit&cursor`; search on `name`, `name_ur`, `code`; order name (ignoring case), id | 200 `MenuItemRow[]` |
| `GET /api/pos/menu/items/:id` | `menu.view` | — | 200 `MenuItem` |
| `POST /api/pos/menu/items` | `menu.manage` + `menu.price` | `CreateItem` or `CreateDeal` (below) | 201 `MenuItem` |
| `PATCH /api/pos/menu/items/:id` | `menu.manage` | `{ code?, name?, name_ur?, category_id?, department_id? (ITEM only), sort_order?, active? }` — no price, no kind | 200 `MenuItem` |
| `POST /api/pos/menu/items/:id/sizes` | `menu.manage` + `menu.price` | `{ name, name_ur?, price, sort_order? }` — ITEM only | 201 `MenuItem` |
| `PATCH /api/pos/menu/items/:id/sizes/:sizeId` | `menu.manage` | `{ name?, name_ur?, sort_order?, active? }` — no price (prices: 5.6) | 200 `MenuItem` |
| `PUT /api/pos/menu/items/:id/addon-groups` | `menu.manage` | `{ addon_group_ids: uuid[] }` (0 … 20, each once, in display order) — ITEM only | 200 `MenuItem` |
| `PUT /api/pos/menu/items/:id/deal-parts` | `menu.manage` | `{ parts: DealPartInput[] }` (1 … 20) — DEAL only | 200 `MenuItem` |

```ts
interface CreateItem {
  kind: 'ITEM'; code?: string | null; name: string; name_ur?: string | null;
  category_id: string; department_id: string; sort_order?: number;
  // exactly one of:
  sizes?: { name: string; name_ur?: string | null; price: Money; sort_order?: number }[];   // 1 … 20, names unique (ignoring case)
  price?: Money;                                                                           // → one size "Regular"
  addon_group_ids?: string[];                                                              // 0 … 20, active groups
}
interface CreateDeal {
  kind: 'DEAL'; code?: string | null; name: string; name_ur?: string | null;
  category_id: string; sort_order?: number;
  price: Money;                                                                            // → its one size "Regular"
  parts: DealPartInput[];                                                                  // 1 … 20
}
interface DealPartInput {
  id?: string;                 // PUT only: an existing active part of this deal (kept, edited); absent = new part
  label: string; label_ur?: string | null; quantity: number; kind: 'FIXED' | 'CHOICE';
  option_size_ids: string[];   // FIXED exactly 1; CHOICE 2 … 30; each once; sizes of ITEM items, active, item active
}
```

`PUT …/deal-parts` replaces the deal's composition, in one transaction, by difference: a part named by `id` keeps its id and gets the new label, quantity and order (its `kind` cannot change: send it without `id` to make a new part); an active part not in the list is switched off; options of a kept part are matched by `size_id` (kept, switched on again, or switched off); new ones are inserted; display order = list order (`sort_order` 0, 1, 2 …). `PUT …/addon-groups` does the same for links (by `addon_group_id`). An id of another deal or an inactive part → `400 VALIDATION_ERROR` (`issues` names it).

Switching off a size used by deals is allowed; the item answer shows `used_in_deals` so the screen can warn first (8.4). Renaming a deal's size is allowed; adding a size to a deal or switching its size off → `409 DEAL_SIZE_FIXED`.

`MenuItem` example (a deal):

```json
{ "id": "de1…", "code": null, "name": "Deal 1", "name_ur": null, "kind": "DEAL",
  "category_id": "c2…", "category_name": "Deals", "category_active": true,
  "department_id": null, "department_name": null, "department_active": null,
  "sort_order": 0, "active": true, "available": true, "sellable": true, "not_sellable_reason": null,
  "sizes": [ { "id": "b0de…", "name": "Regular", "name_ur": null, "price": "1500.00", "sort_order": 0, "active": true, "used_in_deals": 0 } ],
  "addon_groups": [],
  "deal_parts": [
    { "id": "e1…", "label": "Medium pizza", "label_ur": null, "quantity": 1, "kind": "FIXED", "sort_order": 0,
      "options": [ { "id": "o1…", "size_id": "b1…", "item_id": "a1…", "item_name": "Chicken Tikka Pizza", "size_name": "Medium",
                     "price": "1200.00", "sort_order": 0, "offered": true } ] },
    { "id": "e2…", "label": "Drink", "label_ur": null, "quantity": 2, "kind": "CHOICE", "sort_order": 1,
      "options": [ { "id": "o2…", "size_id": "b3…", "item_id": "a2…", "item_name": "Pepsi", "size_name": "Regular",
                     "price": "120.00", "sort_order": 0, "offered": true },
                   { "id": "o3…", "size_id": "b4…", "item_id": "a3…", "item_name": "7up", "size_name": "Regular",
                     "price": "120.00", "sort_order": 1, "offered": true } ] } ],
  "created_at": "2026-12-12T09:00:00.000Z", "updated_at": "2026-12-12T09:00:00.000Z" }
```

### 5.6 Add-on groups, prices, price history

| Method and path | Permission | Body / query | Success |
|---|---|---|---|
| `GET /api/pos/menu/addon-groups` | `menu.view` | `?active&search&limit&cursor` (search: group or add-on name); order `sort_order`, name, id | 200 `AddonGroupRow[]` |
| `POST /api/pos/menu/addon-groups` | `menu.manage` (+ `menu.price` when `addons` is not empty) | `{ name, name_ur?, sort_order?, addons?: { name, name_ur?, price, sort_order? }[] (0 … 50) }` | 201 `AddonGroupRow` |
| `PATCH /api/pos/menu/addon-groups/:id` | `menu.manage` | `{ name?, name_ur?, sort_order?, active? }` | 200 `AddonGroupRow` |
| `POST /api/pos/menu/addon-groups/:id/addons` | `menu.manage` + `menu.price` | `{ name, name_ur?, price, sort_order? }` | 201 `AddonGroupRow` |
| `PATCH /api/pos/menu/addon-groups/:id/addons/:addonId` | `menu.manage` | `{ name?, name_ur?, sort_order?, active? }` — no price | 200 `AddonGroupRow` |
| `GET /api/pos/menu/prices` | `menu.view` | `?target=SIZE\|ADDON` (default `SIZE`) `&item_kind=ITEM\|DEAL&category_id&active&search&limit&cursor`; `active=true` = row and parent active; search: parent or own name (and item code). Order: SIZE — parent name, parent id, size `sort_order`, size name, id; ADDON — group `sort_order`, group name, group id, add-on `sort_order`, name, id | 200 `PriceRow[]` (`last_changed_at` / `last_changed_by_name` are `null` without `menu.price`, O-4) |
| `PUT /api/pos/menu/prices` | `menu.price` | `{ changes: { target: 'SIZE'\|'ADDON', id, price, expected_price }[] }` (1 … 500, each target + id once) | 200 `PriceChangeResult` |
| `GET /api/pos/menu/price-history` | `menu.price` **[default, 12 O-4]** | exactly one of `?size_id`, `?addon_id`, `?item_id` (all sizes of the item) `&limit&cursor`; newest first (`changed_at`, `id`) | 200 `PriceHistoryRow[]` |

`GET /api/pos/menu/prices?target=SIZE&item_kind=ITEM&active=true&search=…&limit=20` is also the **option picker** of the deal form (no separate route).

```json
// PUT /api/pos/menu/prices
{ "changes": [ { "target": "SIZE",  "id": "b2…", "price": "1700", "expected_price": "1650.00" },
               { "target": "ADDON", "id": "f2…", "price": "150.00", "expected_price": "150.00" } ] }
// 200 PriceChangeResult
{ "menu_version": "59",
  "changed":   [ { "target": "SIZE", "id": "b2…", "old_price": "1650.00", "new_price": "1700.00" } ],
  "unchanged": [ { "target": "ADDON", "id": "f2…" } ],
  "rows": [ /* PriceRow of every changed target, for the grid */ ] }
```

- `expected_price` = the price the screen showed. If any target's current price differs: **nothing is saved**, `409 PRICE_CHANGED` with `{ targets: [{ target, id, current_price }] }`; the grid shows the new prices and the user saves again.
- A target whose new price equals its current price is `unchanged` (no history row). If nothing changes, nothing is written and `menu_version` is the current one.
- Switched-off targets may be priced (ready for when they are switched on).
- Each changed target: one `menu_price_history` row (old, new, actor, `SCREEN`); one `menu_audit` row `PRICES / PRICE_CHANGE` for the whole request (section 7). Locks: version row first (2.4), then the targets `FOR UPDATE` in id order.

### 5.7 Who may do what with each record (one table for QA)

| Action | Permission |
|---|---|
| read setup lists, items, deals, add-ons, price grid, selling menu | `menu.view` (departments also with `pos.setup`) |
| create / edit / switch on-off department, counter, table | `pos.setup` |
| create category; edit or switch any menu record; department of an item; links; deal parts | `menu.manage` |
| create anything carrying a price | `menu.manage` + `menu.price` |
| change any price; read price history | `menu.price` |
| menu import (POS-1b) | `data.import` (Owner only) |

### 5.8 Errors (new codes; the registry `docs/reference/ERROR-CODES.md` is generated from `new AppError(…)` in `backend/src`)

| Status | Code | When | Extra fields |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` (existing) | body / query shape, limits, unknown property, bad cursor, `sizes` and `price` both or neither, `department_id` on a deal, links / parts on the wrong kind | `issues` |
| 400 | `DEPARTMENT_REQUIRED` | an ITEM created without `department_id`, or PATCH sets it to `null` | — |
| 400 | `DEAL_PART_OPTIONS_INVALID` | FIXED without exactly 1 option, CHOICE with fewer than 2, an option twice | `parts: number[]` (indexes in the request) |
| 400 | `DEAL_OPTION_NOT_ITEM` | an option size belongs to a deal | `size_ids` |
| 403 | `FORBIDDEN` (existing) | permission missing (also `menu.price` on a create with a price) | — |
| 404 | `POS_DEPARTMENT_NOT_FOUND`, `POS_COUNTER_NOT_FOUND`, `POS_TABLE_NOT_FOUND`, `MENU_CATEGORY_NOT_FOUND`, `MENU_ITEM_NOT_FOUND`, `MENU_SIZE_NOT_FOUND`, `ADDON_GROUP_NOT_FOUND`, `ADDON_NOT_FOUND` | unknown id, another branch, a size / add-on not under the item / group of the path; in a body: a referenced id | `ids` when from a body |
| 404 | `PRICE_TARGET_NOT_FOUND` | `PUT /prices`: an unknown target | `targets: [{ target, id }]` |
| 409 | `DUPLICATE_DEPARTMENT_NAME`, `DUPLICATE_COUNTER_NAME`, `DUPLICATE_TABLE_NAME`, `DUPLICATE_MENU_CATEGORY_NAME`, `DUPLICATE_MENU_ITEM_NAME`, `DUPLICATE_MENU_ITEM_CODE`, `DUPLICATE_SIZE_NAME`, `DUPLICATE_ADDON_GROUP_NAME`, `DUPLICATE_ADDON_NAME` | name / code already used (also by a switched-off record: switch that one on instead) | `existing_id` |
| 409 | `DEPARTMENT_INACTIVE`, `MENU_CATEGORY_INACTIVE`, `ADDON_GROUP_INACTIVE`, `MENU_SIZE_INACTIVE` | a new reference to a switched-off record (3.11) | `ids` |
| 409 | `LAST_ACTIVE_SIZE` | switching off the last active size of an active item | — |
| 409 | `DEAL_SIZE_FIXED` | adding a size to a deal or switching a deal's size off | — |
| 409 | `PRICE_CHANGED` | `expected_price` differs from the current price | `targets: [{ target, id, current_price }]` |

### 5.9 What a save answers

Every write answers the saved record in its list / detail shape (above), so the screen replaces **only that row** (ADR-0021 D-01.1), plus `X-Menu-Version`. No write answer is a list.

---

## 6. Live: `MENU`

### 6.1 Writing (backend, Platform)

- **Type `MENU`**, one row per branch in `data_change`: `entity_type 'MENU'`, `entity_key 'MENU'`, `entity_id NULL`, `location_ids '{}'`, `view_permission 'menu.view'`, `live_version` = the menu version, `op 'UPSERT'`, `fields = { "menu_version": "<n>", "live_version": "<n>" }` (strict zod schema, nothing else).
- New Platform function in `src/platform/outbox/data-change-writer.ts`: `appendMenuChange(client, branchId, menuVersion)` — one named statement that (a) refuses unless `pos_menu_version.raised_tx = pg_current_xact_id()` for the branch (the version row is this transaction's lock; otherwise `DataChangeLockError`), (b) draws one seq from `data_change_cursor` (as `appendDataChanges`), (c) upserts the row, (d) `pg_notify('data_change', branch)`. Called once, at the end of every transaction that raised the version.
- **Imports (bulk mode, 9):** `appendMenuChange` sees `isBulkMode(client)` and calls `addBulkType(client, branchId, 'MENU')` instead; `appendBulkChanges` must map `MENU → 'menu.view'` (add `MENU` to `VIEW_PERMISSION`; without it the BULK row would carry `stock.view`).
- `src/platform/live/visibility.ts`: add `'MENU'` to `LIVE_TOPICS`, `TOPIC_PERMISSION.MENU = 'menu.view'`. `canSeeChange` is unchanged: same branch + `menu.view`; a Kitchen user never receives it (no locations → fails closed), which is intended (Kitchen has no menu screen).
- Stream message: `event: data`, `data: { "type": "MENU", "id": "MENU", "version": "59", "op": "UPSERT", "fields": { "menu_version": "59", "live_version": "59" } }`. Catch-up after reconnect gives the latest MENU once (one row per branch). An import gives `data_reset` with `types: ["MENU"]`.
- Counter and table changes send nothing (no screen needs them live in POS-1). No other new live type [technical: setup lists are edited by one or two people; the MENU signal covers what the selling screens need].
- Add `MENU` to the tables of `live-data-events-contract.md` (Platform contract) in the same change.

### 6.2 Why a versioned signal and not a row

The selling menu is one cached document; any change re-reads it (one conditional request, usually ~60 KB compressed, often a `304` when several changes collapse). A `data` message (not `data_reset`) is used so that it arrives at once (a `data_reset` waits for the end of the one-second window) and carries the version, so a screen that already holds that version does nothing.

### 6.3 Frontend reaction

- `src/lib/live.ts`: add `'MENU'` to `LIVE_TOPICS` (the one stream then asks for it; the server drops it for users without `menu.view`).
- **Selling-menu cache** `src/features/pos/menu-cache.ts` (used by the Preview tab now and by the POS screen in POS-2): holds `{ etag, version, menu }` for the session (dropped at sign-out, as `lib/master-data.ts`), reads with `apiClient.getConditional('/api/pos/menu', etag)`; shares one in-flight request. On a `MENU` event with `version` greater than the held version (compare as `BigInt`), or on `data_reset` containing `MENU`: re-read **once**, **debounced 250 ms** after the last such event (several changes in a burst → one request); a `304` keeps the copy. Target: a change on one device shows in an open Preview on another within 1 second.
- **Setup screens** keep `knownVersion` = the highest `X-Menu-Version` they received (lists and their own saves). A `MENU` event with `version ≤ knownVersion` is their own change (or older) → ignored. A newer one → reload the visible page of the open list (one request, current filters, first page; debounced 500 ms like `useLiveRows` resets). If a form or dialog is open, it is not changed: a bar "Changed by someone else — Reload" appears (the transfers pattern); Reload reads the one record again (`GET /items/:id`).

---

## 7. Audit and price history (same transaction as the change)

| Change | `menu_audit` row (entity_type / action) | `before_data` → `after_data` | `menu_price_history` |
|---|---|---|---|
| department / counter / table create, update | `DEPARTMENT` / `COUNTER` / `TABLE`, `CREATE` or `UPDATE` | null → row; row → row | — |
| category create, update | `CATEGORY` | as above | — |
| item / deal create | `ITEM`, `CREATE` | null → the full `MenuItem` answer (sizes with prices, links, parts) | one row per size: `old_price NULL` → price |
| item update (PATCH, links PUT, deal-parts PUT) | `ITEM`, `UPDATE` | the changed part before → after (header fields, or `addon_group_ids`, or `deal_parts`) | — |
| size create | `SIZE`, `CREATE` (entity = the size) | null → size | `NULL` → price |
| size update (name, order, on/off) | `SIZE`, `UPDATE` | size → size | — |
| add-on group create / update; add-on create / update | `ADDON_GROUP` / `ADDON` | as above | add-on create: `NULL` → price |
| `PUT /prices` | `PRICES`, `PRICE_CHANGE`, `entity_id NULL` | `[{ target, id, price: old }]` → `[{ target, id, price: new }]` (changed targets only) | one row per changed target |
| import commit (POS-1b) | `IMPORT`, `IMPORT`, `entity_id NULL`, `import_batch_id` set | null → `{ kind, file_name, file_sha256, rows_new, rows_skipped }`; plus each created record's normal `CREATE` row with `import_batch_id` | `source 'IMPORT'`, `import_batch_id` |

Common columns: `actor_id` (user id), `actor_role` (role at the time), `branch_id`, `menu_version` (the version raised; `NULL` only for counters and tables), `occurred_at` (database time). No API reads `menu_audit` in POS-1; price history is read by 5.6. Both tables refuse UPDATE / DELETE / TRUNCATE for every role, the schema owner included (2.2 part 11–12, tested).

---

## 8. Frontend

### 8.1 Files and routes (all lazy, `src/app/routes.ts` pattern)

Folder `src/features/pos/`: `types.ts` (5.2 verbatim), `api.ts`, `money.ts`, `menu-cache.ts`, `setup/…` (screens), `__tests__/…`. The POS selling screen of POS-2 will live beside it and reuse `types.ts`, `money.ts`, `menu-cache.ts`.

| Route | Screen | Chunk (`loaders` key) | Visible with |
|---|---|---|---|
| `/pos-setup` | redirect to the first tab the user may see | — | — |
| `/pos-setup/menu` | Menu: category panel + items list (`kind=ITEM`) | `posMenu` | `menu.view` |
| `/pos-setup/menu/new`, `/pos-setup/menu/:id` | Item form | `posItemForm` | `menu.view` (edit controls by permission) |
| `/pos-setup/deals`, `/pos-setup/deals/new`, `/pos-setup/deals/:id` | Deals list (`kind=DEAL`) and deal form | `posMenu` / `posItemForm` | `menu.view` |
| `/pos-setup/addons` | Add-on groups with their add-ons | `posAddons` | `menu.view` |
| `/pos-setup/prices` | Prices grid (tabs Items & deals / Add-ons) with history | `posPrices` | `menu.view`; editing and history with `menu.price` |
| `/pos-setup/departments`, `/pos-setup/counters`, `/pos-setup/tables` | three simple lists | `posPlaces` (one chunk) | departments: `menu.view` or `pos.setup`; counters, tables: `pos.setup` |
| `/pos-setup/preview` | Selling menu preview (read-only, as the POS will see it) | `posPreview` | `menu.view` |

Add each loader to `loaders`, `Screens` and `PRELOAD` (`/^\/pos-setup/` → `posMenu`); routes in `App.tsx`; breadcrumbs in `app/shell/breadcrumbs.ts` ("POS setup › Menu" …). A tab bar at the top of every `/pos-setup/*` screen shows only the tabs the user may see (order: Menu, Deals, Add-ons, Prices, Departments, Counters, Tables, Preview) and, for an Owner, a link "Import menu" to `/admin/import` (POS-1b).

**Navigation:** a new sidebar section **"POS"** after "Stock", one entry `{ to: '/pos-setup', label: 'POS setup', permissions: ['menu.view', 'pos.setup'], hiddenForKitchen: true }`, icon `SlidersHorizontalIcon` or one new inline SVG in `design-system/icons` (no dependency). POS-2 hides it for the Cashier role **[default, 12 O-5]**.

### 8.2 Screens

- **Menu** (`/pos-setup/menu`): left panel = categories (`GET /categories?limit=500`; add / rename / order / switch off in a small dialog, `menu.manage`); right = items list (`DataTable`, columns: name with Urdu under it, code, category, department, sizes "Medium 1 200 · Large 1 650" from `price_from`/`price_to` + `size_count`, add-on groups count, status badge: Active / Off / "Not on POS" with the `not_sellable_reason` as tooltip). Filters: category (from the panel), department, active, search (server, debounced 300 ms via `useDebouncedValue`), `LoadMore` paging. "New item" button (`menu.manage` + `menu.price`; otherwise disabled with the tooltip "Needs the price permission").
- **Item form** (page, like `features/items/ItemFormPage.tsx`): name, name (Urdu), code, category (select, active only + the current one), department (select, **required**, active only + current), sort order; **Sizes** table: on create a "Single price" switch (one price field → "Regular") or rows (name, Urdu, price); on edit each size row saves on its own (`PATCH` size, `PUT /prices` for its price when the user has `menu.price`; otherwise price read-only), "Add size" (`POST …/sizes`), switch off with a warning when `used_in_deals > 0` and refused locally for the last active size; **Add-on groups**: a chip picker of active groups, saved with `PUT …/addon-groups` on change. Active switch in the header. Create = one `POST`; navigate to `/pos-setup/menu/:id` with the answer (no refetch).
- **Deal form** (same component, `kind=DEAL`): name, Urdu, code, category, **price** (one), parts editor: each part = label, Urdu label, quantity, FIXED / CHOICE, options chosen with the option picker (`GET /prices?target=SIZE&item_kind=ITEM&active=true&search=`; shows "Item — Size (price)"); FIXED takes exactly one, CHOICE two or more (checked before sending; the server's `DEAL_PART_OPTIONS_INVALID` marks the part by index). Save parts = one `PUT …/deal-parts`. Options whose `offered` is false show "Not on POS" in amber; a deal with `sellable: false` shows a banner with the reason.
- **Add-ons** (`/pos-setup/addons`): list of groups, each expandable to its add-ons (name, Urdu, price, on/off); dialogs for group and add-on create / edit; switching off a group used by items (`item_count > 0`) asks first.
- **Prices** (`/pos-setup/prices`): one grid per tab; the price cell is an input (`inputMode="decimal"`) for `menu.price` holders; changed cells are marked; "Save changes (n)" sends **one** `PUT /prices` with `expected_price` = shown price; the answer's `rows` replace exactly those rows; `409 PRICE_CHANGED` puts the `current_price` into those cells, marks them "Changed by someone else", and keeps the user's other edits. A history icon per row opens a side panel (`GET /price-history?size_id=` / `addon_id=`; paged): date, old → new, by, source.
- **Departments / Counters / Tables**: one shared list component (name, order, active badge; department also "n items"); create / rename / order / switch on-off in a dialog (like `features/stock/locations/LocationFormDialog.tsx`). Switching off a department with `active_item_count > 0` asks: "n items (and deals that use them) will not be offered on the POS until you switch it on again" **[default, 12 O-2]**; the same for a category.
- **Preview**: renders `GET /api/pos/menu` through `menu-cache.ts`: departments strip, categories, items with sizes and prices, add-on groups, deals with parts and options — exactly what the POS will offer. It updates live (6.3) and shows "Menu version n". This is the screen used for acceptance 4 and 7 in the browser.

### 8.3 Urdu fields

Every `name_ur` / `label_ur` input: `dir="rtl"`, `lang="ur"`, a placeholder "اردو نام (اختیاری)"; Urdu text shown in lists in a `<span dir="rtl" lang="ur">` under the English name. Font: the system font stack plus `'Noto Nastaliq Urdu', 'Noto Naskh Arabic', 'Jameel Noori Nastaleeq'` when installed — **no font file or package is added**. An empty Urdu field is sent as `null`.

### 8.4 States and save rules

- Loading: `LoadingState` on first load only; a reload after a live event keeps the rows (no spinner over the table). Empty: `EmptyState` with the create action when allowed ("No departments yet — add Pizza, Biryani …"). Error: `ErrorState` with Retry; `403` → `NoAccessState`.
- **A save updates only its row:** every answer replaces (or inserts, via `upsertRow` from `lib/paging.ts`) its one row; the list is not reloaded; the screen's `knownVersion` takes the answer's `X-Menu-Version`.
- Buttons show a pending state at once; prices are never shown as saved before the server answers (ADR-0021 D-01.5: money waits for the server).
- Error messages per code in `src/features/pos/messages.ts` (plain English, the pattern of `features/stock/counts/messages.ts`); a `DUPLICATE_*` with `existing_id` offers "Open the existing one".
- Money display: `src/features/pos/money.ts` formats `"1250.00"` as `1,250` (and `1,250.50` when paisa) without floating-point arithmetic (string / `BigInt` paisa, as `features/stock/quantity.ts` does for quantities); input validation uses the 5.1 pattern.

### 8.5 Reused components

`design-system/components` (`Button`, `FormField`, `Input`, `Select`, `SearchField`, `Checkbox`, `Badge` / `ActiveStatusBadge`, `Modal`, `LoadingState` / `ErrorState` / `EmptyState` / `NoAccessState`, `LoadMore`, `PageIntro`, `Tooltip`, `useToast`), `design-system/data-table` (`DataTable`, `DataTableToolbar`, `ResultCount`), `lib/paging.ts` (`usePagedList`, `queryString`, `useDebouncedValue`, `upsertRow`, `appendNew`), `lib/live.ts` (`useLiveRows`, `subscribeLive`), `lib/api-client.ts` (`apiClient.getConditional` for the menu), `lib/auth-types.ts` (`can`, `canAny`). No new npm dependency.

---

## 9. Menu import — POS-1b (separable; built last; may be skipped if time is short)

**Status:** the owner's export file (PKQ-02) has not arrived. The flow below is fixed (ADR-0017 D-01, Owner only); **the column layout is a proposal, to be confirmed when the file arrives** (12 O-10). POS-1 is complete without POS-1b.

- **Where:** the existing import tool, not a new one: kinds `menu_categories`, `menu_items`, `menu_addons`, `menu_deals` are added to `src/data-import/domain/kinds.ts` (`IMPORT_KINDS`, columns, snapshot) and `evaluate.ts`; the existing routes `POST /api/admin/imports/preview` and `/commit`, the existing `import-contract.md` statuses, errors, limits (5 MB, 20 000 rows), checksum and `IMPORT_BUSY` / `IMPORT_PREVIEW_STALE` rules apply unchanged; permission `data.import` (Owner only). The rows are written through the POS-1 services (so every rule, audit and price-history row is the screen's), in one shared transaction (`runInSharedTransaction`, bulk mode): the menu version is raised once, the live signal is one `data_reset` for `MENU` (6.1). Order of files: `menu_categories` → `menu_items` → `menu_addons` → `menu_deals`. Departments are created on the screen first (5–10 rows; the export is unlikely to have them).
- **Migration** `backend/migrations/202612120020_pos_menu_import.sql` (separate, so POS-1b can be dropped without touching POS-1; checked together with 2.2):

```sql
-- Up Migration
-- POS-1b (docs/engineering/pos-1-contract.md section 9): menu import, ADR-0017
-- pattern (preview -> check -> import, Owner only). Additive: four more import
-- kinds in the append-only import log. No existing row changes.
ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check;
ALTER TABLE import_batch ADD CONSTRAINT import_batch_kind_check CHECK (kind IN (
  'units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants', 'opening_stock',
  'menu_categories', 'menu_items', 'menu_addons', 'menu_deals'));

-- Down Migration
-- Refuses once a menu file has been imported (the import log is history).
LOCK TABLE import_batch IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM import_batch WHERE kind LIKE 'menu\_%') THEN
    RAISE EXCEPTION 'Rollback of the menu import refused: menu imports are recorded in import_batch and are never deleted';
  END IF;
END $$;
ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check;
ALTER TABLE import_batch ADD CONSTRAINT import_batch_kind_check CHECK (kind IN (
  'units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants', 'opening_stock'));
```

- **Templates** `backend/import-templates/menu_*.csv` + README section (header row only). Proposed columns (names case-insensitive; `*` = required):

| Kind | One row per | Columns | Identity (ALREADY_EXISTS = skipped, never overwritten — prices are **not** updated by an import) |
|---|---|---|---|
| `menu_categories` | category | `name*`, `name_ur`, `sort_order` | name |
| `menu_items` | **size** of an item | `category*`, `item*`, `item_ur`, `code`, `department*`, `size`, `size_ur`, `price*`, `sort_order` | item name (all rows of one item must agree on category, code, department, Urdu name; an empty `size` is allowed only when the item has one row → "Regular") |
| `menu_addons` | add-on | `group*`, `group_ur`, `addon*`, `addon_ur`, `price*`, `items` (item names or codes separated by `\|` that offer this group; optional) | group name + add-on name |
| `menu_deals` | **option** of a deal part | `deal*`, `deal_ur`, `code`, `category*`, `price*`, `part*`, `part_ur`, `quantity` (default 1), `part_kind*` (`FIXED` / `CHOICE`), `option_item*`, `option_size` (empty = the item's only size) | deal name |

- Status rules per ADR-0017 (`NEW`, `ALREADY_EXISTS`, `DUPLICATE_IN_FILE`, `POSSIBLE_DUPLICATE`, `ERROR`); every row of an item / deal gets the same status; a reference (category, department, group, option item / size) must exist and be active, in the database or in an earlier file; `ERROR` reasons use the screen's error codes in plain words. Possible duplicates: names equal once case, spaces and punctuation are ignored.
- **Statistics after a bulk load:** the import commit (or the operator, after a bulk load or a restore) runs `ANALYZE` on the menu tables (`menu_category`, `menu_item`, `menu_item_size`, `menu_addon_group`, `menu_addon`, `menu_item_addon_group`, `menu_deal_part`, `menu_deal_part_option`, `pos_department`); until PostgreSQL has statistics the selling-menu statement (5.3.2) can be slow (QA Q-2, 2026-12-11).
- Frontend: the existing Data import screen (`features/data-import`) shows the four kinds in its kind picker under "POS menu" with their template downloads; nothing else changes there.
- Tests (POS-1b only): preview shows rows, errors and duplicates, nothing is written (acceptance 6); commit writes all or nothing, one `import_batch` row, one `IMPORT` audit row, price history with `source IMPORT`, version raised once, one `data_reset` `MENU` on an open stream; a second commit of the same file creates nothing.

---

## 10. Acceptance tests (plan POS-1, points 1–7) and speed

### 10.1 Already checked at the database level (this design, 2026-12-10)

On a throwaway PostgreSQL 16.15 database (all 24 migrations + 2.2 + 9; runtime role with `runtime-grants.sql` + 2.3): happy path as the runtime role (departments, categories, items with sizes, a deal with a FIXED and a CHOICE part, add-on group, link, price history, audit, counter, table, a price change); and these refusals: no version raise; size priced without history; price changed without history; history with the wrong old price; ITEM without department; DEAL with department; item without size; second deal size; deal size switched off; last active size switched off; FIXED part with two options; CHOICE part down to one; deal without parts; option = a deal's size; add-on group on a deal; part on an ITEM; item pointing to another branch's category; duplicate department name in other letter case; untrimmed name; negative price; `kind` change (grant, and as owner by the guard); runtime write of `updated_at`, `available`, history `changed_at`; DELETE / TRUNCATE of masters and DELETE / UPDATE / TRUNCATE of history and audit **as the schema owner**; menu version going down or deleted; item moved to an inactive department; option to an inactive size; size moved to another item (owner); bad code characters; `IMPORT` history without a batch. Switching off a department and an item used by a deal is allowed, and the selling-menu statement then hides the department's items and the deal (verified with the reference statement). Down: refused with data; on an empty database removes every POS object, the role rows and the MENU type; Up again works. These become the backend's integration tests (10.2 B-DB).

### 10.2 Backend tests (vitest; integration against `TEST_DATABASE_URL` in a per-run schema, as the existing `*-postgres.test.ts`)

| Plan point | Tests |
|---|---|
| 1 sizes | create ITEM with sizes Medium / Large → two sizes with their prices, two history rows (`old NULL`); create with `price` only → one size "Regular"; both or neither → 400; duplicate size name (other case) → 409 `DUPLICATE_SIZE_NAME`; last active size off → 409 `LAST_ACTIVE_SIZE`; add size to a deal → 409 `DEAL_SIZE_FIXED` |
| 2 price permission | a context with `menu.manage` but no `menu.price`: create with price, add size, add add-on, `PUT /prices` → 403 and the database unchanged (row counts, version, history, audit); with `menu.price`: `PUT /prices` saves, history row has actor, role, old, new, time; stale `expected_price` → 409 `PRICE_CHANGED`, nothing saved; equal price → `unchanged`, no history, no version raise; price history route needs `menu.price` |
| 3 department | ITEM without `department_id` → 400 `DEPARTMENT_REQUIRED`; PATCH `department_id: null` → 400; DEAL with `department_id` → 400 `VALIDATION_ERROR`; DEAL without → 201; inactive department → 409 `DEPARTMENT_INACTIVE` |
| 4 deal in the selling menu | deal with one FIXED part and one CHOICE part of three options → `GET /api/pos/menu` shows the deal once with one size (its price), the FIXED option and exactly the three options, no option price; FIXED with 2 / CHOICE with 1 → 400 `DEAL_PART_OPTIONS_INVALID`; option = deal size → 400 `DEAL_OPTION_NOT_ITEM`; `PUT deal-parts` keeps part ids, switches off removed parts and options |
| 5 switch off, never delete | for each of department, counter, table, category, item, size, add-on group, add-on: PATCH `active:false` works and `true` again works; no DELETE route exists (`DELETE` → 404 route); a switched-off category / department / group / size cannot be newly referenced (409 codes of 3.11); the selling menu leaves out switched-off records and everything that depends on them (5.3.1 table, one test per row); DB-level refusals of 10.1 |
| 6 import (POS-1b) | section 9 tests; skipped with POS-1b |
| 7 speed and live | see 10.4; plus: `GET /api/pos/menu` → 200 with `ETag`; same `If-None-Match` → 304 without body (and still 403 without `menu.view`); after any menu write → 200 with the next version; after a counter or table write → still 304; two requests at the same version → the second runs no menu query (spy on the repository); every write answers `X-Menu-Version`; an open stream with `X-Live-Topics: MENU` receives one `data` MENU with the new version within 1 s of COMMIT; a user without `menu.view` and a Kitchen user receive nothing; a write that changes nothing sends nothing |
| Audit | every route of 5.4–5.6 writes exactly the rows of section 7 in the same transaction (a forced failure after the audit insert leaves no audit row and no version raise) |
| Permissions | unit: catalog has the four codes with `requires`; Manager default includes them; Store Keeper / Kitchen do not; seed of 202612120010 equals the Manager additions; every route refuses without its code (table 5.7) |
| Branch | another branch's ids answer 404 on every `:id` route; lists never show another branch's rows |
| Paging | each list: `limit`, cursor round trip, no row twice / missing while rows are added; foreign cursor → 400; search with `%` and Urdu text |

### 10.3 Frontend tests (vitest + Testing Library, `fetch` stubbed)

- Nav: "POS setup" shown with `menu.view` or `pos.setup`, hidden otherwise and for Kitchen; tabs filtered by permission; Import link only with `data.import`.
- Item form: department required (no request sent without it); single-price switch sends `price`, sizes mode sends `sizes`; Urdu inputs have `dir="rtl"`; no price inputs without `menu.price`; last active size cannot be switched off; warning when `used_in_deals > 0`.
- Deal form: FIXED accepts one option, CHOICE needs two; one `PUT …/deal-parts`; server error `DEAL_PART_OPTIONS_INVALID` marks the right part.
- Prices grid: one `PUT` with `expected_price`; the answer replaces only those rows (no list request); `409 PRICE_CHANGED` shows the current prices and keeps other edits; history panel paged.
- Lists: a save replaces only its row (assert no second GET); `LoadMore` appends without duplicates; empty / loading / error / no-access states.
- Live: `dispatchLiveData({ type: 'MENU', version: knownVersion })` → no request; a newer version → exactly one list reload after the debounce; with a dialog open → the "Changed by someone else" bar instead.
- Menu cache / Preview: first read without `If-None-Match`, then with it; `304` keeps the copy; three MENU events within 250 ms → one request; a `data_reset` with `MENU` → one request; renders deals with parts and options and no option price; sign-out drops the copy.

### 10.4 Speed (ADR-0021 D-03; QA states the data volume)

Data: section 2.5 volume at least **400 items + deals, 1 000 sizes, 40 categories, 10 departments, 20 groups × 6 add-ons, 40 deals × 3 parts** (a `backend/scripts/perf/` loader may reuse the reference generator in 5.3.2's measurement; `_test` database only).

| Check | Target |
|---|---|
| `GET /api/pos/menu`, first answer after a change (built), localhost HTTP | p95 < 200 ms (database part measured here: p95 17.8 ms) |
| `GET /api/pos/menu`, unchanged version (`304`) and in-memory body (`200`) | p95 < 200 ms (expected a few ms) |
| every setup list, first page of 100 | p95 < 200 ms; paged, server search |
| every setup save (incl. `PUT /prices` with 50 changes) | p95 < 200 ms; save → row shown < 300 ms |
| MENU change → open Preview on another browser updated | < 1 s, with exactly one `GET /api/pos/menu` |
| `/pos-setup/*` chunk sizes | each screen its own chunk; no new vendor code |

---

## 11. Parallel build split

Both agents work from this file only; a change to a shape here needs the Master.

**Backend agent (branch `feat/pos-1-backend`)**

1. Migration `202612120010_pos_menu_setup.sql` = 2.2 verbatim; grants 2.3 appended to `scripts/runtime-grants.sql`.
2. Permissions (section 4) in `src/identity/domain/permissions.ts` + unit tests.
3. Module `src/pos/`: `domain/` (zod schemas of 5.1–5.6, money parsing, `MENU` live-field schema, sellability rules), `application/` (menu service, setup service, repository interfaces), `persistence/` (pg repositories, `menu-version.ts` with 2.4, `selling-menu-sql.ts` with 5.3.2, `menu-audit.ts`, `price-history.ts`, unique-violation → `DUPLICATE_*` mapping), `api/` (`register-pos.ts`, routes of 5.3–5.6), registered in `src/app.ts`. Transactions through `withTransaction` / `readerFor` of `src/inventory/persistence/transaction.ts`, paging through `src/inventory/domain/paging.ts` and `src/inventory/api/paging-reply.ts` (technical helpers, imported, not copied; 12 O-11).
4. Platform: `appendMenuChange`, `VIEW_PERMISSION.MENU`, `LIVE_TOPICS` / `TOPIC_PERMISSION` (6.1); `live-data-events-contract.md` MENU rows.
5. Tests of 10.2; speed run of 10.4; `npm run db:reference`; `npm run typecheck`, `lint`, `test`.
6. POS-1b last (section 9), in its own commits, or left out and reported.

**Frontend agent (branch `feat/pos-1-frontend`)**

1. `src/features/pos/types.ts` (5.2 verbatim, plus `SellingMenu` of 5.3), `api.ts` (one function per route of 5.3–5.6), `messages.ts`, `money.ts`, `menu-cache.ts`.
2. Screens, routes, nav, breadcrumbs of section 8; `lib/live.ts` gets `'MENU'`.
3. Tests of 10.3; `npm run typecheck`, `lint`, `test`, `build`.

**Stub until the backend is merged (no new dependency, no MSW — the frontend does not use it):** tests stub `fetch` with the existing helper `src/features/catalog-settings/__tests__/fetch-routes.ts` (`stubApi({ 'GET /api/pos/menu/items': … })`, `json`, `apiError`), and a small in-memory fake `src/features/pos/__tests__/pos-fake-api.ts` built on it (departments, categories, items with sizes, a deal, add-ons; `ETag` / `304` for `/api/pos/menu`; `X-Menu-Version` on answers) with typed fixtures `src/features/pos/__tests__/fixtures.ts` that satisfy `types.ts` (the type checker keeps them true to the contract). Live events in tests: `dispatchLiveData` / `dispatchLiveReset` from `lib/live.ts`. Nothing fake is shipped in the app bundle; a manual check in the browser waits for the backend branch (the Master merges the backend first, or QA runs both branches together).

**Merge order:** backend (migration, API, live) → frontend; POS-1b may follow as a third merge. QA and Security / Review per AGENTS.md on each.

---

## 12. Open points for the Master (each with a recommended default; none blocks the build)

| # | Point | Recommended default (used in this contract) |
|---|---|---|
| O-1 | `docs/architecture/MODULE-BOUNDARIES.md` is still an unfilled framework; PKQ-01 (POS module boundary, C.0.1) was part of the approved plan. | The Master records the POS boundary (C.0.1 POS row; POS-1 touches no Inventory table) in MODULE-BOUNDARIES.md before merging POS-1 (docs only). |
| O-2 | Switching off a category or department: hide its items (and dependent deals) from the POS, or refuse while active items exist? | Hide, with a confirmation showing the counts (3.12, 8.2); reversible by switching on. |
| O-3 | May a user with `menu.manage` but without `menu.price` create unpriced items? | No: creating anything with a price needs both codes (DB has no "unpriced" state). Both starting roles have both. |
| O-4 | Who may read price history (who changed which price)? | `menu.price` holders only (the Cashier of POS-2 will hold `menu.view`). |
| O-5 | "POS setup" in the sidebar for a `menu.view`-only user (future Cashier). | Shown read-only now; POS-2 hides it for the Cashier role. |
| O-6 | Add-on rules (one add-on once or several times per line; min / max per group). | Not stored in POS-1; POS-2: each add-on at most once per line, no group limits, until the export or the owner says otherwise. |
| O-7 | Per-size add-on prices (plan: only if the export shows them). | Not built; an additive table later if needed. |
| O-8 | Tables and counters are not in the selling menu answer. | POS-2 decides how the order screen reads them (recommend one "POS start" read with active tables and the user's counter). |
| O-9 | Item `code` format (≤ 20 letters, digits, `. _ / -`, unique per branch, optional). | Keep; confirm against the export file. |
| O-10 | Import column layout (section 9). | As proposed; confirmed or remapped when the owner's file (PKQ-02) arrives. Prices are never overwritten by an import. |
| O-11 | POS imports `withTransaction`, `readerFor` and the paging helpers from `src/inventory/` (technical, not business logic). | Import them in POS-1; move them to `src/platform/` in a later refactor slice approved by the Master (no refactor inside POS-1). |
| O-12 | **Later recipe and stock link (owner decision 2026-12-10, context from the Master).** | Nothing added now. The ids that a later additive migration attaches to are stable uuids that are never deleted or reused: `menu_item_size.id` (a recipe per size; a deal needs none of its own — each part's option is an ITEM size with its own recipe), `menu_addon.id` (a recipe per add-on, e.g. extra cheese) and `pos_department.id` (its Inventory stock location: a nullable `stock_location_id` column or a one-row-per-department link table, set by an Owner / Manager; the stock movement itself is written by Inventory through an approved contract when a ticket is marked Ready in POS-6). POS-2's order lines must keep `menu_item_size_id`, the add-on ids and the department id of each line, so that a recipe can be applied to them later. |
| O-13 | `available` ("not available today") exists but cannot be switched in POS-1. | POS-2 adds `PATCH …/availability` (`menu.availability`), its UPDATE grant, and raises the menu version. |
| O-14 | No optimistic check on PATCH of names / settings (last save wins); prices do have one (`expected_price`). | Keep: setup is edited by one or two people; the live bar (6.3) shows changes by someone else. |
| O-15 | Urdu names on departments, counters and tables. | Not now (staff-facing); additive later if the department screens need them. |
| O-16 | A `menu_audit` read screen. | Not in POS-1 (like the inventory audits); price history covers R-16. |

---

## 13. Build notes (backend, branch `feat/pos-1-backend`, 2026-12-10)

The backend follows sections 2–7 and 10.2 / 10.4 with the Master's decision "every default of O-1 … O-16 accepted". Migration 2.2, grants 2.3 and the version statement 2.4 are used byte for byte. Choices the contract left open, or where the build had to pick the safe reading, so Frontend, QA and Review see them in one place:

1. **Selling-menu statement (5.3.2):** run unchanged, wrapped as `SELECT menu_version, menu::text FROM (<statement without its closing ';'>) m` in the `READ ONLY` transaction, so the large `menu` object comes back as text and the body is assembled without a JSON parse / stringify (`"menu_version"` first). Same result, same snapshot.
2. **ETag:** `W/"pos-menu-1-<branch_id>-<version>"` with the branch id URI-encoded (identical for ordinary ids such as `branch-main`; an id with a quote could otherwise not be a header value). A version newer than the one looked up first (a write between the lookup and the build) gives the ETag of the body actually sent. Requests that looked up the same version share one build; a build started for an older version is never shared, so no answer is older than the version its request saw (the re-read after a `MENU` event always gets at least that version).
3. **Default `sort_order` of sizes and add-ons:** in `POST …/items` (`sizes`) and `POST …/addon-groups` (`addons`) the default is the position in the list (0, 1, 2 …), so the given order is kept ("Medium" before "Large"); a size or add-on added later without `sort_order` goes last (highest + 1, at most 9999). Every other record keeps the default 0 of 5.1. [technical]
4. **Switching an item on that has no active size** (possible only after the item was switched off and then all its sizes): `409 LAST_ACTIVE_SIZE` ("switch a size on first") instead of the deferred trigger's 500. No new code. [technical]
5. **Duplicates inside one request body** (size names in `sizes`, add-on names in `addons`, `addon_group_ids`, part ids in `parts`, target + id in `changes`): `400 VALIDATION_ERROR` with `issues` (there is no existing record for a `DUPLICATE_*` `existing_id`). An option size twice in one part is `400 DEAL_PART_OPTIONS_INVALID` as 5.8 says.
6. **Kind-dependent body rules** (`department_id` on a deal's PATCH, `PUT …/addon-groups` on a deal, `PUT …/deal-parts` on an item, a kept part with another `kind`, a part id that is not an active part of this deal): `400 VALIDATION_ERROR` with `issues` naming the field, after the record is read (404 first).
7. **`GET /prices`:** `item_kind` / `category_id` with `target=ADDON` → `400 VALIDATION_ERROR`; a cursor of the other target → 400. `active=false` = "row or parent switched off" (the complement of `active=true`).
8. **`GET /price-history`:** an unknown or other-branch `size_id` / `addon_id` / `item_id` → `404 MENU_SIZE_NOT_FOUND` / `ADDON_NOT_FOUND` / `MENU_ITEM_NOT_FOUND`. The list answers `X-Menu-Version` like every `/api/pos/menu/**` answer (also `GET /items/:id`).
9. **`price_from` / `price_to`** of an item without any active size (only a switched-off item can be so): over all its sizes, so the row never has an empty price.
10. **"A request that changes nothing"** (2.4): the write transaction raises the version first (the lock order must hold for every writer), finds nothing to change and is rolled back, so nothing is raised or written and the answer carries the current version.
11. **Counter / table name race:** a create or rename that loses a race on the unique index answers `409 DUPLICATE_COUNTER_NAME` / `DUPLICATE_TABLE_NAME` with the winner's `existing_id` (menu tables cannot race: their writes are ordered by the version row).
12. **Speed (10.4), measured 2026-12-10** by `tests/integration/pos-menu-speed-postgres.test.ts` over real localhost HTTP (`app.listen` + `fetch`, `Accept-Encoding: br, gzip`), runtime role, volume 400 items + deals (360 + 40), 1 000 sizes, 40 categories, 10 departments, 20 groups × 6 add-ons, 40 deals × 3 parts: `GET /api/pos/menu` built after a change p50 36–43 ms / p95 61–71 ms; from memory p95 17–24 ms (mostly brotli of the 379 KB body, about 50 KB compressed); `304` p95 3 ms; lists (first page of 100) p95 ≤ 12 ms; `PUT /prices` with 50 changes p95 19 ms; item PATCH p95 17 ms, item create with 2 sizes p95 16 ms. Extra cost of a menu write: department PATCH p50 7.6 ms against the same counter PATCH (no version, no live change) p50 5.0 ms; in the database the version raise and `appendMenuChange` take about 0.1 ms each (p95 ≤ 0.4 ms).
13. **POS-1b (section 9) is not built on this branch.** The core is complete and green; the import was left out as section 9 allows, because its column layout is still a proposal until the owner's export file arrives (PKQ-02, O-10) and it changes the shared import module (`src/data-import`) and its screen. Nothing in POS-1 depends on it: `menu_price_history.source` / `import_batch_id`, the `IMPORT` audit type and the bulk path of `appendMenuChange` (one `data_reset` for MENU) are in place for it.
14. **Frontend test copy of the catalog** (`frontend/src/test/permissions.ts`, section 4 step 3) is the Frontend agent's file and is not changed on this branch.

No flaw in the contract was found that needed a different rule.

## 14. Build notes (frontend, branch `feat/pos-1-frontend`, 2026-12-10)

Written by the Frontend agent on `feat/pos-1-frontend` (2026-12-10) while building section 8 against this contract only (backend not merged). Each is the safest reading of a point the contract leaves open; none changes a shape of sections 5–6.

1. **Folder:** `src/features/pos/` as section 8.1 names it (`types.ts`, `api.ts`, `money.ts`, `messages.ts`, `menu-cache.ts`, `setup/…`, `__tests__/…`). Chunks: `posMenu` (`setup/MenuPages.tsx`, also the `/pos-setup` redirect), `posItemForm`, `posAddons`, `posPrices`, `posPlaces`, `posPreview`; nothing in the shell imports `features/pos` statically.
2. **`X-Menu-Version` on writes:** `lib/api-client.ts` gets one additive method, `apiClient.writeWithHeaders(method, path, body)`, so a save can read the header (the existing `post` / `patch` / `put` return the body only). `GET /items/:id` is assumed to send the header too (5.1: every `/api/pos/menu/**` answer).
3. **Known version and the debounce:** a setup screen re-checks `knownVersion` when the 500 ms timer fires, not only when the event arrives, so a save whose answer comes after its own `MENU` event does not reload the list. A `data_reset` with `MENU` always reloads (it carries no version).
4. **What a newer `MENU` event reloads:** Menu screen — the items list and the category panel (one request each, both are visible lists); Deals, Add-ons, Prices, Departments — their one list; filter option lists (departments in the Menu filter, categories in the Deals filter) are not reloaded. Counters and tables ignore `MENU`. The item / deal form shows the "Changed by someone else — Reload" bar; Reload reads the one record (`GET /items/:id`) and resets the form sections.
5. **Selling-menu cache:** subscribes to `MENU` only while a screen shows the menu (Preview now); with nobody showing it, the next read revalidates with the ETag anyway. A burst of events gives one request 250 ms after the last; a read already on its way is awaited first, then the version is compared again.
6. **Size price on the item form:** saved with `PUT /prices` (one change, `expected_price` = the price shown); the answer's `changed[].new_price` is put into the size locally (no `GET`). A size row whose name / order and price both changed sends `PATCH …/sizes/:sizeId` then `PUT /prices` (two requests, not atomic: if the price is refused the name change stays saved and the row says why). `409 PRICE_CHANGED` puts `current_price` into the field with the plain message. The deal price uses the same path.
7. **Prices grid:** unsaved cells are kept per `target:id` across tab, filter and live reloads and are all sent in the one `PUT`; a draft keeps the price shown when editing began as `expected_price`, so a price changed meanwhile gives `409 PRICE_CHANGED` instead of a silent overwrite. On 409 the named cells get `current_price` and "Changed by someone else — this is the price now"; the other edits stay.
8. **Confirmations before switching off:** a department with `active_item_count > 0` (text of 8.2); a category always (with the count, or "no active items"); an add-on group with `item_count > 0`; a size with `used_in_deals > 0`. Counters, tables, add-ons, items and deals switch off without a dialog (the contract asks for none). The last active size of an active item cannot be switched off (button disabled with the reason; no request).
9. **Add-on groups** are created from the screen without add-ons (needs only `menu.manage`); add-ons are added one by one (`menu.manage` + `menu.price`; the button is disabled with "Needs the price permission" otherwise). An add-on's price is shown read-only in its edit dialog and changed on the Prices tab (5.6 PATCH has no price).
10. **"Open the existing one"** (`DUPLICATE_*` with `existing_id`): item / deal → a link to `/pos-setup/menu/:existing_id` (the page moves to `/pos-setup/deals/:id` when the record is a deal); department, counter, table, add-on group → the list is filtered to that name with "On and off" (there is no `GET` by id for them); category → selected in the panel. A duplicate add-on or size name shows the message only.
11. **A saved deal part keeps its kind:** the Kind select is disabled for a part with an `id` ("Fixed after saving"); to change it the user removes the part and adds a new one (5.5). FIXED holds one option: picking another replaces it. Parts can be moved up / down (display order = list order).
12. **Option picker:** `GET /prices?target=SIZE&item_kind=ITEM&active=true&search=…&limit=20`, searched after 300 ms, shows "Item — Size (price)"; the results close as soon as an option is picked.
13. **Lists:** page size 100 (departments, counters, tables, add-on groups, prices) and 50 (items, deals); reference lists (categories in the panel and selects, departments, add-on groups for the chips) are read with `limit=500` (section 2.5 sizes fit one page). Selects offer active records plus the record's current one, marked "(off)".
14. **Navigation:** the sidebar entry uses a new inline SVG `UtensilsIcon` (lucide "utensils", vendored like the others) so it is not confused with Catalog Settings' sliders icon. `/pos-setup` breadcrumb is "POS › POS setup"; tabs are "POS setup › Menu" etc.
15. **"Import menu" link** in the tab bar is shown with `data.import` (10.3) and opens the existing `/admin/import`. **POS-1b frontend not built:** adding the four menu kinds to the Data import screen needs their template files in `frontend/public/import-templates/`, which the existing templates test requires to be byte-identical copies of `backend/import-templates/menu_*.csv` — those exist only on the backend branch. It is a small follow-up once the backend's POS-1b is merged.
16. **Test fixtures** use the contract's example values with the ids' "…" dropped (`de1`, `b0de`, …): a URL path cannot carry it.

### Review fixes 2026-12-11 (branch `feat/pos-1`, after independent QA and Security / Review: PASS WITH NOTES)

1. **S-1** A forged cursor with a NUL character in a text part answered 500 on every POS list: each text part of the ordered, item, size and add-on keysets is now checked (`cursorText`) → `400 VALIDATION_ERROR` "cursor is not valid; use the X-Next-Cursor value of the previous page" (5.1). Test: NUL cursor on every list → 400.
2. **S-2** Names and labels also refuse C1 controls, bidi embeddings / overrides / isolates, `﻿`, `​`, and need one visible character; ZWNJ / ZWJ / LRM / RLM stay allowed (5.1). Tests: Urdu with ZWNJ / ZWJ / LRM / RLM accepted; RLO, LRE, isolates, BOM, C1, ZWSP and invisible-only names refused on every name / label field, nothing written.
3. **S-3** `GET /prices` sends `last_changed_at` / `last_changed_by_name` as `null` unless the caller holds `menu.price` (O-4; `PriceRow` in 5.2). The Prices grid shows its "Last changed" column only with `menu.price`. The `menu_audit` / `menu_price_history` `actor_role` checks stay as they are (POS-2 widens them).
4. **Menu cache:** a read on its way is kept with its session epoch and never reused after sign-out / sign-in (6.3).
5. **Q-1** Category panel: a long (Urdu) name truncates; Edit / Off stay in the row (checked in Chrome at 1366 and 1920 px).
6. **Q-2** `ANALYZE` after a bulk import or a restore: section 9 and `BACKUP-RESTORE.md` step 7. No code change in POS-1.
7. **Q-3** "Save parts" is disabled while the parts equal the saved ones. **Q-4** The item / deal edit page opens at its top. **Q-5** Preview shows Urdu size names (and add-on names and part labels) under the English ones (8.3). **Q-6** Size rows keep fixed columns, so the "In n deals" badge no longer shifts a row.
8. **Q-7** (first focus in the shared `Modal`) is not changed in POS-1: app-wide, left for a separate slice.
