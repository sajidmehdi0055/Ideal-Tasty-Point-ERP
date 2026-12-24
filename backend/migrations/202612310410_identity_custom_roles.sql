-- Up Migration
-- Mahir parity slice 7.1 (docs/engineering/mahir-7.1-custom-roles-contract.md 2):
-- custom roles. A custom role is a name, a note, one of five built-in roles
-- as its base and its own permission list. app_user.role keeps the base;
-- app_user.custom_role_id (null for everyone now) chooses whose list applies.
-- Additive: three tables, one nullable column with its keys and triggers, one
-- function, and inventory_sale_actor_role reading the list through it. No
-- existing row is changed, so nobody's rights change.
-- No branch_id on the three tables: company-wide configuration like
-- role_permission (named exception under ADR-0026 D-01, recorded in ADR-0015).

-- 1. Custom roles. Never deleted, only switched off.
CREATE TABLE custom_role (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60),
  description text CHECK (char_length(description) <= 300),
  base_role text NOT NULL CHECK (base_role IN ('MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  -- The target of app_user's composite key: custom role and kind of login never disagree.
  CONSTRAINT custom_role_id_base_unique UNIQUE (id, base_role)
);
-- Switched-off roles keep their name.
CREATE UNIQUE INDEX custom_role_name_unique ON custom_role (lower(name));

CREATE FUNCTION identity_guard_custom_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.base_role IS DISTINCT FROM OLD.base_role
    OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'The id, base and creation of a custom role are immutable';
  END IF;
  -- API: 409 ROLE_IN_USE. Assigning locks the role row FOR SHARE, so an uncommitted assignment is waited for.
  IF OLD.active AND NOT NEW.active AND EXISTS (SELECT 1 FROM app_user WHERE custom_role_id = NEW.id AND active) THEN
    RAISE EXCEPTION 'A custom role that active users have cannot be switched off';
  END IF;
  RETURN NEW;
END $$;

-- 2. The list of each custom role; rows are replaced like role_permission,
-- always with a PERMISSIONS_CHANGED row in identity_audit.
CREATE TABLE custom_role_permission (
  custom_role_id uuid NOT NULL REFERENCES custom_role(id) ON DELETE RESTRICT,
  permission_code text NOT NULL CHECK (permission_code ~ '^[a-z_]+(\.[a-z_]+)+$'),
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  granted_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  PRIMARY KEY (custom_role_id, permission_code)
);

-- 3. "Last changed" of the built-in roles: max(granted_at) misses removals
-- and the runtime role may not read identity_audit. No row = never changed.
CREATE TABLE role_permission_change (
  role text PRIMARY KEY CHECK (role IN ('MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION')),
  changed_at timestamptz NOT NULL,
  changed_by uuid REFERENCES app_user(id) ON DELETE RESTRICT
);

CREATE TRIGGER custom_role_no_delete BEFORE DELETE ON custom_role
FOR EACH ROW EXECUTE FUNCTION identity_reject_mutation();
CREATE TRIGGER custom_role_no_truncate BEFORE TRUNCATE ON custom_role
FOR EACH STATEMENT EXECUTE FUNCTION identity_reject_mutation();
CREATE TRIGGER custom_role_permission_no_truncate BEFORE TRUNCATE ON custom_role_permission
FOR EACH STATEMENT EXECUTE FUNCTION identity_reject_mutation();
CREATE TRIGGER role_permission_change_no_truncate BEFORE TRUNCATE ON role_permission_change
FOR EACH STATEMENT EXECUTE FUNCTION identity_reject_mutation();

-- 4. The only definition of "which list applies": the custom role's when the
-- user has one, else the built-in role's; never both together. (plpgsql: its
-- plan is kept for the connection; it runs on every request.)
CREATE FUNCTION identity_role_codes(p_role text, p_custom_role_id uuid) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_custom_role_id IS NOT NULL THEN
    RETURN (SELECT coalesce(array_agg(permission_code ORDER BY permission_code), '{}')
            FROM custom_role_permission WHERE custom_role_id = p_custom_role_id);
  END IF;
  RETURN (SELECT coalesce(array_agg(permission_code ORDER BY permission_code), '{}') FROM role_permission WHERE role = p_role);
END $$;

-- 5. The user's custom role. The composite key makes any writer that changes
-- app_user.role alone fail instead of mixing two kinds of login.
ALTER TABLE app_user ADD COLUMN custom_role_id uuid;
ALTER TABLE app_user ADD CONSTRAINT app_user_custom_role_fkey
  FOREIGN KEY (custom_role_id, role) REFERENCES custom_role (id, base_role) ON DELETE RESTRICT;
CREATE INDEX app_user_custom_role_idx ON app_user (custom_role_id) WHERE custom_role_id IS NOT NULL;

-- An active user needs an active role (API: 409 ROLE_INACTIVE); an inactive
-- user may keep a switched-off one. Same pattern as app_user_kitchen_link.
CREATE FUNCTION identity_validate_custom_role() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE role_active boolean;
BEGIN
  IF NEW.custom_role_id IS NOT NULL AND NEW.active THEN
    SELECT active INTO role_active FROM custom_role WHERE id = NEW.custom_role_id FOR SHARE;
    IF NOT role_active THEN
      RAISE EXCEPTION 'An active user cannot have a switched-off custom role';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER app_user_custom_role BEFORE INSERT OR UPDATE OF custom_role_id, active ON app_user
FOR EACH ROW EXECUTE FUNCTION identity_validate_custom_role();
CREATE TRIGGER custom_role_guard BEFORE UPDATE ON custom_role
FOR EACH ROW EXECUTE FUNCTION identity_guard_custom_role();

-- 6. The sale actor check (202612210010, rule 8) computes effective rights
-- itself: the role's list now comes from identity_role_codes. Nothing else
-- in it changes.
CREATE OR REPLACE FUNCTION inventory_sale_actor_role(p_user_id uuid, p_branch_id text, p_cause text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE u record; codes text[]; role_codes text[];
BEGIN
  codes := CASE p_cause
    WHEN 'READY' THEN ARRAY['kds.ticket.ready', 'kds.ticket.view']
    WHEN 'SPARE' THEN ARRAY['kds.ticket.ready', 'kds.ticket.view']
    WHEN 'TAKE_BACK' THEN ARRAY['kds.ticket.ready', 'kds.ticket.view']
    WHEN 'HANDOVER' THEN ARRAY['pos.order.done', 'pos.order.view'] END;
  IF codes IS NULL THEN
    RAISE EXCEPTION 'SALE_ACTOR_INVALID: unknown cause %', p_cause;
  END IF;
  SELECT role, branch_id, active, custom_role_id INTO u FROM app_user WHERE id = p_user_id FOR SHARE;
  IF u.role IS NULL OR NOT u.active OR u.branch_id <> p_branch_id THEN
    RAISE EXCEPTION 'SALE_ACTOR_INVALID: user % is not an active user of branch %', p_user_id, p_branch_id;
  END IF;
  IF u.role = 'OWNER' THEN
    RETURN u.role;
  END IF;
  role_codes := identity_role_codes(u.role, u.custom_role_id);
  IF EXISTS (
    SELECT 1 FROM unnest(codes) AS c(code)
    WHERE (u.role = 'STATION' AND c.code NOT LIKE 'kds.%')
       OR EXISTS (SELECT 1 FROM user_permission_override o WHERE o.user_id = p_user_id AND o.permission_code = c.code AND o.effect = 'DENY')
       OR NOT (c.code = ANY (role_codes)
               OR EXISTS (SELECT 1 FROM user_permission_override o WHERE o.user_id = p_user_id AND o.permission_code = c.code AND o.effect = 'GRANT'))) THEN
    RAISE EXCEPTION 'SALE_ACTOR_INVALID: user % may not do % (%)', p_user_id, p_cause, array_to_string(codes, ', ');
  END IF;
  RETURN u.role;
END $$;

-- 7. Last change of each built-in role, from the security log.
INSERT INTO role_permission_change (role, changed_at, changed_by)
SELECT DISTINCT ON (details->>'role') details->>'role', occurred_at, actor_user_id
FROM identity_audit
WHERE event_type = 'PERMISSIONS_CHANGED' AND details->>'scope' = 'ROLE'
  AND details->>'role' IN ('MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION')
ORDER BY details->>'role', occurred_at DESC;

-- Down Migration
-- Refuses (and changes nothing) while a custom role exists: roles are never
-- deleted and a user on one would silently fall back to the base list.
-- Otherwise restores the previous sale actor check exactly and drops the
-- additions. The history in identity_audit is kept.
LOCK TABLE custom_role IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM custom_role) THEN
    RAISE EXCEPTION 'Rollback of custom roles refused: custom roles exist; they are never deleted (ADR-0015)';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION inventory_sale_actor_role(p_user_id uuid, p_branch_id text, p_cause text) RETURNS text LANGUAGE plpgsql AS $$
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

DROP TRIGGER app_user_custom_role ON app_user;
DROP FUNCTION identity_validate_custom_role();
DROP INDEX app_user_custom_role_idx;
ALTER TABLE app_user DROP CONSTRAINT app_user_custom_role_fkey;
ALTER TABLE app_user DROP COLUMN custom_role_id;
DROP FUNCTION identity_role_codes(text, uuid);
DROP TABLE role_permission_change;
DROP TABLE custom_role_permission;
DROP TABLE custom_role;
DROP FUNCTION identity_guard_custom_role();
