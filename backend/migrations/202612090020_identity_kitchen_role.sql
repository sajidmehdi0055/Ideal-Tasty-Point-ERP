-- Up Migration
-- ADR-0019 D-02 (slice S1, docs/engineering/phase4-kitchen-demand-count-design.md 1.3):
-- the Kitchen role and the link of a Kitchen user to one KITCHEN location.
-- Also the ADR-0018 addition `transfer.receive_excess` (Master, security review
-- 2026-12-09): receiving more than was sent needs its own permission.
-- Additive: role checks widened to allow one more value, one new nullable
-- column with its check, index and triggers, a location-deactivation guard
-- and permission seeds. No existing row is changed.

-- 1. KITCHEN wherever a role value is checked.
ALTER TABLE app_user DROP CONSTRAINT app_user_role_check;
ALTER TABLE app_user ADD CONSTRAINT app_user_role_check
  CHECK (role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN'));
ALTER TABLE identity_audit DROP CONSTRAINT identity_audit_actor_role_check;
ALTER TABLE identity_audit ADD CONSTRAINT identity_audit_actor_role_check
  CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN'));
-- OWNER is still never stored (Owners always have every code).
ALTER TABLE role_permission DROP CONSTRAINT role_permission_role_check;
ALTER TABLE role_permission ADD CONSTRAINT role_permission_role_check
  CHECK (role IN ('MANAGER', 'STORE_KEEPER', 'KITCHEN'));

DO $$
DECLARE
  audit_table text;
BEGIN
  FOREACH audit_table IN ARRAY ARRAY[
    'inventory_audit', 'uom_audit', 'brand_audit', 'pack_variant_audit', 'supplier_audit', 'purchase_record_audit',
    'stock_location_audit', 'stock_movement_audit', 'goods_receipt_audit', 'purchase_order_audit', 'stock_transfer_audit'
  ] LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', audit_table, audit_table || '_actor_role_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (actor_role IN (''OWNER'', ''MANAGER'', ''STORE_KEEPER'', ''KITCHEN''))',
      audit_table, audit_table || '_actor_role_check');
  END LOOP;
END $$;

-- 2. User <-> kitchen link: exactly the Kitchen users have one.
ALTER TABLE app_user ADD COLUMN kitchen_location_id uuid
  CONSTRAINT app_user_kitchen_location_id_fkey REFERENCES stock_location(id) ON DELETE RESTRICT;
ALTER TABLE app_user ADD CONSTRAINT app_user_kitchen_link_check
  CHECK ((role = 'KITCHEN') = (kitchen_location_id IS NOT NULL));
CREATE INDEX app_user_kitchen_location_idx ON app_user (kitchen_location_id) WHERE kitchen_location_id IS NOT NULL;

-- The linked location is a KITCHEN of the user's branch; while the user is
-- active it must also be active (checked when the link is set and when a
-- Kitchen user is reactivated). The API checks the same first and answers
-- 409 KITCHEN_LOCATION_INVALID / LOCATION_INACTIVE; this is the backstop.
CREATE FUNCTION identity_validate_kitchen_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE loc record;
BEGIN
  IF NEW.kitchen_location_id IS NOT NULL THEN
    SELECT location_type, branch_id, active INTO loc FROM stock_location WHERE id = NEW.kitchen_location_id;
    IF loc.location_type IS DISTINCT FROM 'KITCHEN' OR loc.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'A Kitchen user must be linked to a KITCHEN location of the same branch';
    END IF;
    IF NEW.active AND NOT loc.active THEN
      RAISE EXCEPTION 'An active Kitchen user cannot be linked to an inactive kitchen location';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER app_user_kitchen_link BEFORE INSERT OR UPDATE OF role, branch_id, kitchen_location_id, active ON app_user
FOR EACH ROW EXECUTE FUNCTION identity_validate_kitchen_link();

-- 3. A KITCHEN location an active Kitchen user is linked to cannot be
-- deactivated (API: 409 LOCATION_HAS_KITCHEN_USERS), like ADR-0011 D-07.
CREATE FUNCTION inventory_block_deactivation_with_kitchen_users() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_user WHERE kitchen_location_id = NEW.id AND active) THEN
    RAISE EXCEPTION 'A kitchen location with active Kitchen users cannot be deactivated';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_location_kitchen_users BEFORE UPDATE ON stock_location
FOR EACH ROW WHEN (OLD.active AND NOT NEW.active)
EXECUTE FUNCTION inventory_block_deactivation_with_kitchen_users();

-- 4. Starting permissions (ADR-0019 D-02): Kitchen views items and locations,
-- views and receives transfers (its own kitchen only, enforced by the API).
-- The demand and count codes are seeded by S2 / S3 (OQ-5).
-- transfer.receive_excess (ADR-0018 addition): Manager, and Store Keeper only
-- where the Store Keeper already may receive (a role row is never seeded
-- without what it requires, or the next matrix save would fail).
INSERT INTO role_permission (role, permission_code) VALUES
  ('KITCHEN', 'item.view'), ('KITCHEN', 'location.view'), ('KITCHEN', 'transfer.view'), ('KITCHEN', 'transfer.receive'),
  ('MANAGER', 'transfer.receive_excess')
ON CONFLICT (role, permission_code) DO NOTHING;
INSERT INTO role_permission (role, permission_code)
SELECT 'STORE_KEEPER', 'transfer.receive_excess'
WHERE EXISTS (SELECT 1 FROM role_permission WHERE role = 'STORE_KEEPER' AND permission_code = 'transfer.receive')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) while Kitchen data exists: a Kitchen user, an
-- audit row written by a Kitchen user, or a per-user override of
-- transfer.receive_excess. Otherwise it removes the seeded rows, the link and
-- its triggers, and restores the previous role checks exactly. The
-- PERMISSIONS_CHANGED history in identity_audit is kept.
LOCK TABLE app_user IN SHARE MODE;
DO $$
DECLARE
  audit_table text;
  found boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM app_user WHERE role = 'KITCHEN' OR kitchen_location_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of the Kitchen role refused: Kitchen users exist; users are never deleted (ADR-0014)';
  END IF;
  IF EXISTS (SELECT 1 FROM identity_audit WHERE actor_role = 'KITCHEN') THEN
    RAISE EXCEPTION 'Rollback of the Kitchen role refused: the security log has rows written by a Kitchen user';
  END IF;
  FOREACH audit_table IN ARRAY ARRAY[
    'inventory_audit', 'uom_audit', 'brand_audit', 'pack_variant_audit', 'supplier_audit', 'purchase_record_audit',
    'stock_location_audit', 'stock_movement_audit', 'goods_receipt_audit', 'purchase_order_audit', 'stock_transfer_audit'
  ] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE actor_role = ''KITCHEN'')', audit_table) INTO found;
    IF found THEN
      RAISE EXCEPTION 'Rollback of the Kitchen role refused: % has rows written by a Kitchen user', audit_table;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code = 'transfer.receive_excess') THEN
    RAISE EXCEPTION 'Rollback of the Kitchen role refused: per-user overrides of transfer.receive_excess exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE role = 'KITCHEN' OR permission_code = 'transfer.receive_excess';

DROP TRIGGER stock_location_kitchen_users ON stock_location;
DROP FUNCTION inventory_block_deactivation_with_kitchen_users();
DROP TRIGGER app_user_kitchen_link ON app_user;
DROP FUNCTION identity_validate_kitchen_link();
DROP INDEX app_user_kitchen_location_idx;
ALTER TABLE app_user DROP CONSTRAINT app_user_kitchen_link_check;
ALTER TABLE app_user DROP COLUMN kitchen_location_id;

DO $$
DECLARE
  audit_table text;
BEGIN
  FOREACH audit_table IN ARRAY ARRAY[
    'inventory_audit', 'uom_audit', 'brand_audit', 'pack_variant_audit', 'supplier_audit', 'purchase_record_audit',
    'stock_location_audit', 'stock_movement_audit', 'goods_receipt_audit', 'purchase_order_audit', 'stock_transfer_audit'
  ] LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', audit_table, audit_table || '_actor_role_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (actor_role IN (''OWNER'', ''MANAGER'', ''STORE_KEEPER''))',
      audit_table, audit_table || '_actor_role_check');
  END LOOP;
END $$;
ALTER TABLE role_permission DROP CONSTRAINT role_permission_role_check;
ALTER TABLE role_permission ADD CONSTRAINT role_permission_role_check CHECK (role IN ('MANAGER', 'STORE_KEEPER'));
ALTER TABLE identity_audit DROP CONSTRAINT identity_audit_actor_role_check;
ALTER TABLE identity_audit ADD CONSTRAINT identity_audit_actor_role_check
  CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER'));
ALTER TABLE app_user DROP CONSTRAINT app_user_role_check;
ALTER TABLE app_user ADD CONSTRAINT app_user_role_check CHECK (role IN ('OWNER', 'MANAGER', 'STORE_KEEPER'));
