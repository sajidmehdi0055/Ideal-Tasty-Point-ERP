-- Up Migration
-- Mahir parity slice 5.2, recipe tools (groups, recipe import); docs/engineering/mahir-5.2-recipe-tools-contract.md 2.
-- 1. Recipe groups: a branch list (the item_category pattern of 4.1), switched off, never deleted.
CREATE TABLE recipe_group (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name) AND name !~ '[[:cntrl:]]'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recipe_group_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX recipe_group_name_unique ON recipe_group (branch_id, lower(name));
CREATE INDEX recipe_group_list_idx ON recipe_group (branch_id, lower(name), id);
CREATE FUNCTION inventory_guard_recipe_group_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Recipe group identity, branch and creation time are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recipe_group_identity_immutable BEFORE UPDATE ON recipe_group
FOR EACH ROW EXECUTE FUNCTION inventory_guard_recipe_group_update();
CREATE TRIGGER recipe_group_no_delete BEFORE DELETE ON recipe_group
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER recipe_group_no_truncate BEFORE TRUNCATE ON recipe_group
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE TABLE recipe_group_audit (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id text NOT NULL CHECK (length(btrim(actor_id)) > 0),
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'PURCHASER')),
  action text NOT NULL CHECK (action IN ('CREATE', 'UPDATE')),
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recipe_group_audit_group FOREIGN KEY (group_id, branch_id) REFERENCES recipe_group (id, branch_id) ON DELETE RESTRICT,
  CHECK ((action = 'CREATE' AND before_data IS NULL) OR (action = 'UPDATE' AND before_data IS NOT NULL))
);
CREATE INDEX recipe_group_audit_group_idx ON recipe_group_audit (group_id, occurred_at);
CREATE TRIGGER recipe_group_audit_immutable BEFORE UPDATE OR DELETE ON recipe_group_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER recipe_group_audit_no_truncate BEFORE TRUNCATE ON recipe_group_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 2. A recipe head's group: insert-only; the newest row (highest id) is the current group, NULL = none.
-- Every row is also the history (who, role from the user row, when, which group).
CREATE TABLE menu_recipe_group_assignment (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  recipe_id uuid NOT NULL,
  group_id uuid,
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_recipe_group_assignment_recipe FOREIGN KEY (recipe_id, branch_id) REFERENCES menu_recipe (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_group_assignment_group FOREIGN KEY (group_id, branch_id) REFERENCES recipe_group (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX menu_recipe_group_assignment_current_idx ON menu_recipe_group_assignment (recipe_id, id DESC);
CREATE INDEX menu_recipe_group_assignment_group_idx ON menu_recipe_group_assignment (group_id) WHERE group_id IS NOT NULL;

-- The actor is an active user of the branch (role stamped from the user row, review M-1); a group
-- is set only while it is on; setting the group the recipe already has is refused (no empty history rows).
CREATE FUNCTION inventory_validate_recipe_group_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_group uuid; found boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('recipe_group_assignment:' || NEW.recipe_id, 0));
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  IF NEW.group_id IS NOT NULL AND NOT (SELECT active FROM recipe_group WHERE id = NEW.group_id FOR SHARE) THEN
    RAISE EXCEPTION 'RECIPE_GROUP_INACTIVE: a switched-off recipe group cannot be given to a recipe';
  END IF;
  SELECT true, group_id INTO found, current_group FROM menu_recipe_group_assignment
   WHERE recipe_id = NEW.recipe_id ORDER BY id DESC LIMIT 1;
  IF NEW.group_id IS NOT DISTINCT FROM current_group AND (found OR NEW.group_id IS NULL) THEN
    RAISE EXCEPTION 'RECIPE_GROUP_UNCHANGED: the recipe already has this group';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_group_assignment_validate BEFORE INSERT ON menu_recipe_group_assignment
FOR EACH ROW EXECUTE FUNCTION inventory_validate_recipe_group_assignment();
CREATE TRIGGER menu_recipe_group_assignment_immutable BEFORE UPDATE OR DELETE ON menu_recipe_group_assignment
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_group_assignment_no_truncate BEFORE TRUNCATE ON menu_recipe_group_assignment
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 3. Import log: two new kinds (widened only after checking the current text).
DO $$ BEGIN
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
      WHERE c.conrelid = 'import_batch'::regclass AND c.conname = 'import_batch_kind_check')
     IS DISTINCT FROM 'CHECK ((kind = ANY (ARRAY[''units''::text, ''brands''::text, ''suppliers''::text, ''locations''::text, ''items''::text, ''pack_variants''::text, ''opening_stock''::text])))' THEN
    RAISE EXCEPTION 'import_batch_kind_check is not the expected definition: merge by hand';
  END IF;
END $$;
ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check,
  ADD CONSTRAINT import_batch_kind_check CHECK (kind IN ('units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants',
    'opening_stock', 'menu_recipes', 'batch_recipes'));

-- Down Migration
LOCK TABLE recipe_group, recipe_group_audit, menu_recipe_group_assignment, import_batch IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM recipe_group) OR EXISTS (SELECT 1 FROM menu_recipe_group_assignment)
     OR EXISTS (SELECT 1 FROM import_batch WHERE kind IN ('menu_recipes', 'batch_recipes')) THEN
    RAISE EXCEPTION 'Rollback of slice 5.2 refused: recipe groups or recipe imports exist and are never deleted';
  END IF;
END $$;
ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check,
  ADD CONSTRAINT import_batch_kind_check CHECK (kind IN ('units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants', 'opening_stock'));
DROP TABLE menu_recipe_group_assignment;
DROP FUNCTION inventory_validate_recipe_group_assignment();
DROP TABLE recipe_group_audit;
DROP TABLE recipe_group;
DROP FUNCTION inventory_guard_recipe_group_update();
