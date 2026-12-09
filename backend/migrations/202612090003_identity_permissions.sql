-- Up Migration
-- Identity slice 1B (ADR-0015): Owner-editable permission matrix.
-- Additive: two new tables, one more security-log event type, and the
-- Inventory audit tables' actor_role check widened so a Store Keeper who is
-- granted an action can be recorded as its actor. No row is changed or removed.

-- 1. Role permissions. OWNER is never stored (Owners always have every code).
-- Rows are replaced by the API in one transaction together with a
-- PERMISSIONS_CHANGED row in identity_audit holding the added/removed codes.
CREATE TABLE role_permission (
  role text NOT NULL CHECK (role IN ('MANAGER', 'STORE_KEEPER')),
  permission_code text NOT NULL CHECK (permission_code ~ '^[a-z_]+\.[a-z_]+$'),
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  granted_by uuid REFERENCES app_user(id) ON DELETE RESTRICT,
  PRIMARY KEY (role, permission_code)
);

-- Starting values keep today's behaviour (ADR-0015): Manager has every
-- grantable code, Store Keeper none. granted_by is null for this seed.
-- This list must equal GRANTABLE_CODES in src/identity/domain/permissions.ts
-- (checked by a unit test).
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'item.view'), ('MANAGER', 'item.create'), ('MANAGER', 'item.edit'),
  ('MANAGER', 'uom.view'), ('MANAGER', 'uom.manage'),
  ('MANAGER', 'brand.view'), ('MANAGER', 'brand.manage'),
  ('MANAGER', 'pack_variant.view'), ('MANAGER', 'pack_variant.manage'),
  ('MANAGER', 'supplier.view'), ('MANAGER', 'supplier.manage'),
  ('MANAGER', 'purchase.view'), ('MANAGER', 'purchase.record'),
  ('MANAGER', 'po.view'), ('MANAGER', 'po.manage'),
  ('MANAGER', 'receipt.view'), ('MANAGER', 'receipt.create'),
  ('MANAGER', 'location.view'), ('MANAGER', 'location.manage'),
  ('MANAGER', 'stock.view'), ('MANAGER', 'stock.opening'), ('MANAGER', 'stock.adjust'),
  ('MANAGER', 'transfer.view'), ('MANAGER', 'transfer.send'), ('MANAGER', 'transfer.receive'), ('MANAGER', 'transfer.cancel');

-- 2. Per-user overrides (Allow / Block) on top of the role, never for Owners
-- (enforced by the API). Replaced like role_permission, with an audit row.
CREATE TABLE user_permission_override (
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  permission_code text NOT NULL CHECK (permission_code ~ '^[a-z_]+\.[a-z_]+$'),
  effect text NOT NULL CHECK (effect IN ('GRANT', 'DENY')),
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  set_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  PRIMARY KEY (user_id, permission_code)
);

-- Single rows may be replaced (audited); wiping a whole table is never allowed.
CREATE TRIGGER role_permission_no_truncate BEFORE TRUNCATE ON role_permission
FOR EACH STATEMENT EXECUTE FUNCTION identity_reject_mutation();
CREATE TRIGGER user_permission_override_no_truncate BEFORE TRUNCATE ON user_permission_override
FOR EACH STATEMENT EXECUTE FUNCTION identity_reject_mutation();

-- 3. Security log: new event type PERMISSIONS_CHANGED.
ALTER TABLE identity_audit DROP CONSTRAINT identity_audit_event_type_check;
ALTER TABLE identity_audit ADD CONSTRAINT identity_audit_event_type_check CHECK (event_type IN (
  'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'LOGOUT', 'REFRESH_REUSE_DETECTED',
  'PASSWORD_CHANGED', 'PASSWORD_RESET', 'USER_CREATED', 'USER_UPDATED', 'SESSIONS_REVOKED', 'REFRESH_GRACE_USED',
  'PERMISSIONS_CHANGED'));

-- 4. Inventory audit tables: any staff role that holds the permission may act.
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

-- Down Migration
DO $$ BEGIN
  RAISE EXCEPTION 'Destructive Identity rollback is prohibited: preserve permissions and the security log (ADR-0015)';
END $$;
