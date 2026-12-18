-- Up Migration
-- Mahir parity slice 3.1, variants list and category colour / order
-- (docs/engineering/mahir-3.1-variants-categories-contract.md D-1 … D-7, 3;
-- owner OK PKQ-109). All additive or widening; no existing row is rewritten.
-- 1. menu_variant: the Variants list (name + optional Urdu name + optional
--    letter), a MENU record (raises the menu version, like categories);
--    switched off, never deleted. Branch column (ADR-0026).
-- 2. menu_item_size.variant_id: the variant a size was made from (same branch;
--    must be active when set or changed). The size keeps its own name.
--    No existing size is linked here: no variant exists yet (D-4).
-- 3. menu_category.color: one of 10 fixed colour keys, or NULL (D-6).
-- 4. menu_audit takes VARIANT rows (with menu version) and the two one-row
--    bulk writes SIZE_LINK ("link sizes by name", D-4) and CATEGORY_ORDER
--    (drag order, D-7); both have no single entity id, like PRICES.

-- 1. The Variants list.
CREATE TABLE menu_variant (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  name_ur text CHECK (name_ur IS NULL OR (char_length(name_ur) BETWEEN 1 AND 40 AND name_ur = btrim(name_ur))),
  letter text CHECK (letter IS NULL OR letter ~ '^[A-Za-z0-9]{1,3}$'),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_variant_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX menu_variant_branch_name_key_unique ON menu_variant (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_variant_branch_letter_unique ON menu_variant (branch_id, lower(letter)) WHERE letter IS NOT NULL;
CREATE INDEX menu_variant_list_idx ON menu_variant (branch_id, sort_order, lower(name), id);
CREATE TRIGGER menu_variant_guard_update BEFORE UPDATE ON menu_variant FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER menu_variant_no_delete BEFORE DELETE ON menu_variant FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER menu_variant_no_truncate BEFORE TRUNCATE ON menu_variant FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE CONSTRAINT TRIGGER menu_variant_menu_version AFTER INSERT OR UPDATE ON menu_variant DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION pos_check_menu_version_raised();

-- 2. A size's variant (same branch; MATCH SIMPLE: no check while variant_id is NULL).
ALTER TABLE menu_item_size
  ADD COLUMN variant_id uuid,
  ADD CONSTRAINT menu_item_size_variant_same_branch FOREIGN KEY (variant_id, branch_id)
    REFERENCES menu_variant (id, branch_id) ON DELETE RESTRICT;
CREATE INDEX menu_item_size_variant_idx ON menu_item_size (variant_id) WHERE variant_id IS NOT NULL;

-- The active-reference check (202612120010 section 9) also covers a size's variant, when set or changed.
CREATE OR REPLACE FUNCTION pos_check_active_references() RETURNS trigger LANGUAGE plpgsql AS $$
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
  ELSIF TG_TABLE_NAME = 'menu_item_size' THEN
    IF NEW.variant_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.variant_id IS DISTINCT FROM OLD.variant_id)
       AND NOT EXISTS (SELECT 1 FROM menu_variant WHERE id = NEW.variant_id AND active) THEN
      RAISE EXCEPTION 'A size can only be linked to an active variant';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_item_size_active_refs BEFORE INSERT OR UPDATE OF variant_id ON menu_item_size
FOR EACH ROW EXECUTE FUNCTION pos_check_active_references();

-- 3. Category colour: one of 10 fixed keys (the frontend maps each to a theme colour), or NULL (today's look).
ALTER TABLE menu_category
  ADD COLUMN color text,
  ADD CONSTRAINT menu_category_color_key CHECK (color IS NULL OR color IN ('red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo',
    'purple', 'pink', 'grey'));

-- 4. The setup audit takes variants (with menu version) and the two bulk menu writes (no entity id, with menu version).
ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_entity_type_check,
  ADD CONSTRAINT menu_audit_entity_type_check CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'READY_NOTE', 'CATEGORY',
    'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT', 'VARIANT', 'SIZE_LINK', 'CATEGORY_ORDER')),
  DROP CONSTRAINT menu_audit_entity,
  ADD CONSTRAINT menu_audit_entity CHECK ((entity_type IN ('PRICES', 'IMPORT', 'SIZE_LINK', 'CATEGORY_ORDER')) = (entity_id IS NULL)),
  DROP CONSTRAINT menu_audit_action,
  ADD CONSTRAINT menu_audit_action CHECK (
    (entity_type = 'PRICES') = (action = 'PRICE_CHANGE') AND (entity_type = 'IMPORT') = (action = 'IMPORT')
    AND (entity_type NOT IN ('SIZE_LINK', 'CATEGORY_ORDER') OR action = 'UPDATE'));

-- Down Migration
-- Refuses (and changes nothing) once any slice 3.1 data exists: a variant, a
-- size linked to a variant, a category colour, or a VARIANT / SIZE_LINK /
-- CATEGORY_ORDER audit row (audit is never deleted, so the narrower checks
-- could not come back). Otherwise it removes the 3.1 objects and restores the
-- menu_audit checks exactly as in 202612260010 Up and
-- pos_check_active_references() exactly as in 202612120010 Up.
LOCK TABLE menu_variant, menu_item_size, menu_category, menu_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_variant)
     OR EXISTS (SELECT 1 FROM menu_item_size WHERE variant_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM menu_category WHERE color IS NOT NULL)
     OR EXISTS (SELECT 1 FROM menu_audit WHERE entity_type IN ('VARIANT', 'SIZE_LINK', 'CATEGORY_ORDER')) THEN
    RAISE EXCEPTION 'Rollback of slice 3.1 refused: variants, sizes linked to a variant, category colours or their audit rows exist';
  END IF;
END $$;

ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_action,
  ADD CONSTRAINT menu_audit_action CHECK (
    (entity_type = 'PRICES') = (action = 'PRICE_CHANGE') AND (entity_type = 'IMPORT') = (action = 'IMPORT')),
  DROP CONSTRAINT menu_audit_entity,
  ADD CONSTRAINT menu_audit_entity CHECK ((entity_type IN ('PRICES', 'IMPORT')) = (entity_id IS NULL)),
  DROP CONSTRAINT menu_audit_entity_type_check,
  ADD CONSTRAINT menu_audit_entity_type_check CHECK (entity_type IN ('DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'READY_NOTE', 'CATEGORY',
    'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'PRICES', 'IMPORT'));

ALTER TABLE menu_category
  DROP CONSTRAINT menu_category_color_key,
  DROP COLUMN color;

DROP TRIGGER menu_item_size_active_refs ON menu_item_size;
CREATE OR REPLACE FUNCTION pos_check_active_references() RETURNS trigger LANGUAGE plpgsql AS $$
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

DROP INDEX menu_item_size_variant_idx;
ALTER TABLE menu_item_size
  DROP CONSTRAINT menu_item_size_variant_same_branch,
  DROP COLUMN variant_id;

DROP TABLE menu_variant;
