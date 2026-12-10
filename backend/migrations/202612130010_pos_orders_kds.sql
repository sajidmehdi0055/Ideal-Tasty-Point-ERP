-- Up Migration
-- POS-2 (docs/engineering/pos-2-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- C.0, POS-2, approved by the owner 2026-12-10; ADR-0023 with the owner's
-- update of 2026-12-11; security design review 2026-12-11): roles CASHIER and
-- STATION, the STATION_SCREEN session class, the business day, orders, order
-- lines with their add-ons, department tickets, retry identities, audits, the
-- live types POS_ORDER and KDS_TICKET (department scope). No stock effect and
-- no link to Inventory (POS-6 adds the stock effect of Ready).
-- Additive: new tables, columns, functions and triggers; existing CHECKs are
-- widened (role and actor_role lists, session class, revoke reasons, security
-- log events, data_change types); identity_guard_session is re-created with
-- every existing rule unchanged plus the STATION_SCREEN rules. No existing row
-- changes.

-- 1. Roles CASHIER and STATION wherever a role value is checked.
ALTER TABLE app_user DROP CONSTRAINT app_user_role_check;
ALTER TABLE app_user ADD CONSTRAINT app_user_role_check
  CHECK (role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'STATION'));
ALTER TABLE role_permission DROP CONSTRAINT role_permission_role_check;
ALTER TABLE role_permission ADD CONSTRAINT role_permission_role_check
  CHECK (role IN ('MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'STATION'));
-- ADR-0023 D-01: a STATION role row can only hold kds.* codes.
ALTER TABLE role_permission ADD CONSTRAINT role_permission_station_kds_only
  CHECK (role <> 'STATION' OR permission_code LIKE 'kds.%');
-- The security log: both new roles act (a STATION user logs in, is refused, presses Ready).
ALTER TABLE identity_audit DROP CONSTRAINT identity_audit_actor_role_check;
ALTER TABLE identity_audit ADD CONSTRAINT identity_audit_actor_role_check
  CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'STATION'));
ALTER TABLE identity_audit DROP CONSTRAINT identity_audit_event_type_check;
ALTER TABLE identity_audit ADD CONSTRAINT identity_audit_event_type_check CHECK (event_type IN (
  'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'LOGOUT', 'REFRESH_REUSE_DETECTED', 'PASSWORD_CHANGED', 'PASSWORD_RESET',
  'USER_CREATED', 'USER_UPDATED', 'SESSIONS_REVOKED', 'REFRESH_GRACE_USED', 'PERMISSIONS_CHANGED',
  'APPROVAL_PHONE_STARTED', 'APPROVAL_PHONE_ENDED', 'SESSION_REVOKED', 'STATION_ACCESS_REFUSED'));
-- Every other audit: a Cashier may act wherever an Owner has granted him the
-- permission (ADR-0015). A STATION user holds only kds.* codes and writes none
-- of these, so they are not widened for STATION.
DO $$
DECLARE
  audit_table text;
BEGIN
  FOREACH audit_table IN ARRAY ARRAY[
    'inventory_audit', 'uom_audit', 'brand_audit', 'pack_variant_audit', 'supplier_audit', 'purchase_record_audit',
    'stock_location_audit', 'stock_movement_audit', 'goods_receipt_audit', 'purchase_order_audit', 'stock_transfer_audit',
    'stock_count_audit', 'stock_requisition_audit', 'notification_action', 'import_batch', 'menu_price_history', 'menu_audit'
  ] LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', audit_table, audit_table || '_actor_role_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (actor_role IN (''OWNER'', ''MANAGER'', ''STORE_KEEPER'', ''KITCHEN'', ''CASHIER''))',
      audit_table, audit_table || '_actor_role_check');
  END LOOP;
END $$;

-- 2. User <-> department link (ADR-0023 D-01; the Kitchen-link pattern of
-- ADR-0019 D-02): exactly the STATION users have one, in their own branch.
ALTER TABLE app_user ADD COLUMN pos_department_id uuid;
ALTER TABLE app_user ADD CONSTRAINT app_user_pos_department_same_branch
  FOREIGN KEY (pos_department_id, branch_id) REFERENCES pos_department (id, branch_id) ON DELETE RESTRICT;
ALTER TABLE app_user ADD CONSTRAINT app_user_station_link_check
  CHECK ((role = 'STATION') = (pos_department_id IS NOT NULL));
CREATE INDEX app_user_pos_department_idx ON app_user (pos_department_id) WHERE pos_department_id IS NOT NULL;

-- An active STATION user is linked to an active department (checked when the
-- link is set and when a STATION user is (re)activated). The API answers
-- 409 STATION_DEPARTMENT_INVALID first; this is the backstop.
CREATE FUNCTION identity_validate_station_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.pos_department_id IS NOT NULL AND NEW.active
     AND NOT EXISTS (SELECT 1 FROM pos_department d WHERE d.id = NEW.pos_department_id AND d.active) THEN
    RAISE EXCEPTION 'An active STATION user must be linked to an active department';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER app_user_station_link BEFORE INSERT OR UPDATE OF role, pos_department_id, active ON app_user
FOR EACH ROW EXECUTE FUNCTION identity_validate_station_link();

-- A department an active STATION user is linked to cannot be switched off
-- (API: 409 DEPARTMENT_HAS_STATION_USERS), like a kitchen location with Kitchen users.
CREATE FUNCTION pos_block_department_off_with_station_users() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_user WHERE pos_department_id = NEW.id AND active) THEN
    RAISE EXCEPTION 'A department with active STATION users cannot be switched off';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_department_station_users BEFORE UPDATE ON pos_department
FOR EACH ROW WHEN (OLD.active AND NOT NEW.active)
EXECUTE FUNCTION pos_block_department_off_with_station_users();

-- A STATION user never holds a non-kds.* per-user override (ADR-0023 D-01).
-- The role is read FOR SHARE: the foreign key's KEY SHARE lock does not
-- conflict with a role UPDATE, so without it a role -> STATION update and
-- this insert could both commit (security review MINOR 2). With it, the one
-- that comes second waits and then sees the other's result (this trigger,
-- or the deferred identity_check_station_change at the role change's COMMIT).
CREATE FUNCTION identity_station_override_kds_only() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE user_role text;
BEGIN
  IF NEW.permission_code NOT LIKE 'kds.%' THEN
    SELECT role INTO user_role FROM app_user WHERE id = NEW.user_id FOR SHARE;
    IF user_role = 'STATION' THEN
      RAISE EXCEPTION 'A STATION user can only have kds.* permissions';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_permission_override_station BEFORE INSERT OR UPDATE ON user_permission_override
FOR EACH ROW EXECUTE FUNCTION identity_station_override_kds_only();

-- Checked at COMMIT (the service clears overrides and ends sessions in the
-- same transaction, in any order): a user who is STATION holds no non-kds.*
-- override; a change of role to or from STATION, or of the department link,
-- leaves no open session of that user (ADR-0023 D-02 point 4).
CREATE FUNCTION identity_check_station_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role = 'STATION' AND EXISTS (
    SELECT 1 FROM user_permission_override WHERE user_id = NEW.id AND permission_code NOT LIKE 'kds.%') THEN
    RAISE EXCEPTION 'A STATION user can only have kds.* permissions';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.role = 'STATION' OR NEW.role = 'STATION')
     AND (NEW.role IS DISTINCT FROM OLD.role OR NEW.pos_department_id IS DISTINCT FROM OLD.pos_department_id)
     AND EXISTS (SELECT 1 FROM user_session s WHERE s.user_id = NEW.id AND s.revoked_at IS NULL
                 AND s.absolute_expires_at > clock_timestamp()) THEN
    RAISE EXCEPTION 'Changing the role to or from STATION, or the department of a STATION user, must end every open session of that user';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER app_user_station_change AFTER INSERT OR UPDATE OF role, pos_department_id ON app_user
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION identity_check_station_change();

-- 3. Session class STATION_SCREEN (ADR-0023 D-02 as updated 2026-12-11): set
-- only at login, only for a STATION user, and every session of a STATION user
-- has it. NO idle expiry and NO maximum: idle_expires_at and
-- absolute_expires_at are 'infinity' from the insert on and never change.
-- The session ends only by revocation (own logout, Owner "End session",
-- password change / reset, deactivation, lock, role or department change, a
-- new login of the same STATION user, refresh-token reuse). At most ONE open
-- STATION_SCREEN session per user: a new login revokes the old one first
-- (REPLACED_BY_LOGIN). Two new revoke reasons: STATION_CHANGED (role /
-- department link changed) and REPLACED_BY_LOGIN.
ALTER TABLE user_session DROP CONSTRAINT user_session_session_class_check;
ALTER TABLE user_session ADD CONSTRAINT user_session_session_class_check
  CHECK (session_class IN ('STANDARD', 'APPROVAL_PHONE', 'STATION_SCREEN'));
ALTER TABLE user_session DROP CONSTRAINT user_session_revoked_reason_check;
ALTER TABLE user_session ADD CONSTRAINT user_session_revoked_reason_check CHECK (revoked_reason IN (
  'LOGOUT', 'REFRESH_REUSE', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'USER_DEACTIVATED', 'REVOKED_BY_OWNER', 'ACCOUNT_LOCKED',
  'STATION_CHANGED', 'REPLACED_BY_LOGIN'));
-- One open screen session per STATION user (security review MINOR 5): with no
-- expiry, "open" is exactly "not revoked". Also the lookup of the login's
-- replacement step.
CREATE UNIQUE INDEX user_session_station_one_open ON user_session (user_id)
  WHERE session_class = 'STATION_SCREEN' AND revoked_at IS NULL;

CREATE FUNCTION identity_guard_session_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE user_role text;
BEGIN
  -- The role is read under a share lock, so a concurrent role change waits
  -- (the login itself holds the user row FOR UPDATE already).
  SELECT role INTO user_role FROM app_user WHERE id = NEW.user_id FOR SHARE;
  IF (user_role = 'STATION') IS DISTINCT FROM (NEW.session_class = 'STATION_SCREEN') THEN
    RAISE EXCEPTION 'A STATION user''s session is always STATION_SCREEN, and only a STATION user''s session is';
  END IF;
  IF NEW.session_class = 'APPROVAL_PHONE' THEN
    RAISE EXCEPTION 'A session becomes an approval phone only after login';
  END IF;
  IF NEW.created_at > clock_timestamp() + interval '5 minutes' OR NEW.last_used_at > clock_timestamp() + interval '5 minutes' THEN
    RAISE EXCEPTION 'A session cannot start in the future';
  END IF;
  IF NEW.session_class = 'STATION_SCREEN'
     AND (NEW.absolute_expires_at <> 'infinity'::timestamptz OR NEW.idle_expires_at <> 'infinity'::timestamptz) THEN
    RAISE EXCEPTION 'A department screen session has no idle or absolute expiry (both infinity)';
  END IF;
  IF NEW.session_class <> 'STATION_SCREEN' AND NEW.absolute_expires_at = 'infinity'::timestamptz THEN
    RAISE EXCEPTION 'Only a department screen session has no absolute expiry';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_session_guard_insert BEFORE INSERT ON user_session
FOR EACH ROW EXECUTE FUNCTION identity_guard_session_insert();

-- The ADR-0014 / P1b guard with every existing rule unchanged; added: the
-- STATION_SCREEN class can never be entered or left by an update, and its
-- idle and absolute expiry stay 'infinity' (only revocation ends it).
CREATE OR REPLACE FUNCTION identity_guard_session() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entering boolean := OLD.session_class = 'STANDARD' AND NEW.session_class = 'APPROVAL_PHONE';
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Session identity, owner and lifetime are immutable';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
    OR NEW.revoked_reason IS DISTINCT FROM OLD.revoked_reason
    OR NEW.refresh_token_hash IS DISTINCT FROM OLD.refresh_token_hash
    OR NEW.session_class IS DISTINCT FROM OLD.session_class
    OR NEW.absolute_expires_at IS DISTINCT FROM OLD.absolute_expires_at) THEN
    RAISE EXCEPTION 'A revoked session cannot be revived or rotated';
  END IF;
  IF (OLD.session_class = 'STATION_SCREEN') <> (NEW.session_class = 'STATION_SCREEN') THEN
    RAISE EXCEPTION 'The STATION_SCREEN class is set at login only and never changes';
  END IF;
  IF NEW.session_class IS DISTINCT FROM OLD.session_class AND NEW.class_changed_at IS NOT DISTINCT FROM OLD.class_changed_at THEN
    RAISE EXCEPTION 'A session class change records class_changed_at';
  END IF;
  IF NEW.class_changed_at IS DISTINCT FROM OLD.class_changed_at AND NEW.session_class IS NOT DISTINCT FROM OLD.session_class THEN
    RAISE EXCEPTION 'class_changed_at changes only with the session class';
  END IF;
  IF NEW.absolute_expires_at > OLD.absolute_expires_at THEN
    IF NOT entering THEN
      RAISE EXCEPTION 'A session''s absolute lifetime may only go down, except when it becomes an approval phone';
    END IF;
  END IF;
  IF NEW.session_class = 'APPROVAL_PHONE' THEN
    IF NEW.absolute_expires_at > NEW.created_at + interval '7 days' THEN
      RAISE EXCEPTION 'An approval-phone session lasts at most 7 days from login';
    END IF;
    IF NEW.idle_expires_at > NEW.last_used_at + interval '12 hours' THEN
      RAISE EXCEPTION 'An approval-phone session expires at most 12 hours after its last use';
    END IF;
  END IF;
  IF NEW.session_class = 'STATION_SCREEN'
     AND (NEW.absolute_expires_at <> 'infinity'::timestamptz OR NEW.idle_expires_at <> 'infinity'::timestamptz) THEN
    RAISE EXCEPTION 'A department screen session keeps no idle or absolute expiry (both infinity)';
  END IF;
  IF entering AND NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.user_id AND u.role IN ('OWNER', 'MANAGER')) THEN
    RAISE EXCEPTION 'Only an Owner or Manager session can become an approval phone';
  END IF;
  RETURN NEW;
END;
$$;

-- 4. POS settings (one row per branch; late colour after n minutes, R-26).
CREATE TABLE pos_setting (
  branch_id text PRIMARY KEY CHECK (length(btrim(branch_id)) > 0),
  late_after_minutes smallint NOT NULL DEFAULT 15 CHECK (late_after_minutes BETWEEN 1 AND 240),
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION pos_stamp_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'A POS setting row belongs to one branch';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_setting_stamp BEFORE UPDATE ON pos_setting FOR EACH ROW EXECUTE FUNCTION pos_stamp_updated_at();
CREATE TRIGGER pos_setting_no_delete BEFORE DELETE ON pos_setting FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_setting_no_truncate BEFORE TRUNCATE ON pos_setting FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 5. Business day (R-35, R-36): one OPEN day per branch; the daily token counter.
CREATE TABLE pos_business_day (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  business_date date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  last_token integer NOT NULL DEFAULT 0 CHECK (last_token BETWEEN 0 AND 99999),
  opened_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  closed_at timestamptz,
  CONSTRAINT pos_business_day_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_business_day_closed CHECK ((status = 'CLOSED') = (closed_by IS NOT NULL) AND (closed_by IS NULL) = (closed_at IS NULL))
);
CREATE UNIQUE INDEX pos_business_day_one_open ON pos_business_day (branch_id) WHERE status = 'OPEN';
CREATE INDEX pos_business_day_list_idx ON pos_business_day (branch_id, opened_at DESC, id DESC);

CREATE FUNCTION pos_guard_business_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.last_token <> 0 THEN
      RAISE EXCEPTION 'A business day starts OPEN with no token used';
    END IF;
    NEW.opened_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.business_date IS DISTINCT FROM OLD.business_date OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'A business day keeps its branch, date and opening';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'A closed business day cannot change';
  END IF;
  IF NEW.status = 'CLOSED' THEN
    IF NEW.last_token <> OLD.last_token THEN
      RAISE EXCEPTION 'Closing a day does not use a token';
    END IF;
    IF EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND kitchen_status <> 'DONE') THEN
      RAISE EXCEPTION 'A business day with orders that are not Done cannot be closed';
    END IF;
    NEW.closed_at := clock_timestamp();
  ELSIF NEW.last_token NOT IN (OLD.last_token, OLD.last_token + 1) THEN
    RAISE EXCEPTION 'The token counter grows by one per order';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_business_day_guard BEFORE INSERT OR UPDATE ON pos_business_day
FOR EACH ROW EXECUTE FUNCTION pos_guard_business_day();
CREATE TRIGGER pos_business_day_no_delete BEFORE DELETE ON pos_business_day FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_business_day_no_truncate BEFORE TRUNCATE ON pos_business_day FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 6. Order numbers: one counter per branch, never restarts, no gap (each
-- value is used by exactly one order, checked at COMMIT).
CREATE TABLE pos_order_counter (
  branch_id text PRIMARY KEY CHECK (length(btrim(branch_id)) > 0),
  last_order_number bigint NOT NULL CHECK (last_order_number > 0)
);
CREATE FUNCTION pos_guard_order_counter() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.last_order_number <> 1 THEN
    RAISE EXCEPTION 'Order numbers start at 1';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.last_order_number <> OLD.last_order_number + 1) THEN
    RAISE EXCEPTION 'The order number grows by one per order';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_counter_guard BEFORE INSERT OR UPDATE ON pos_order_counter
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_counter();
CREATE TRIGGER pos_order_counter_no_delete BEFORE DELETE ON pos_order_counter FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_counter_no_truncate BEFORE TRUNCATE ON pos_order_counter FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 7. Orders. Guarded: the header changes only by adding a batch, the kitchen
-- status machine (IN_KITCHEN <-> READY -> DONE, DONE final) and live_version
-- bumps; nothing is deleted. Customer data: DINE_IN needs a table and no
-- customer; DELIVERY needs name, phone and address; TAKEAWAY may have name
-- and phone. TAKEAWAY and DELIVERY get the day's token (POS-17).
CREATE TABLE pos_order (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_number bigint NOT NULL CHECK (order_number > 0),
  business_day_id uuid NOT NULL,
  token_no integer CHECK (token_no BETWEEN 1 AND 99999),
  order_type text NOT NULL CHECK (order_type IN ('DINE_IN', 'TAKEAWAY', 'DELIVERY')),
  pos_table_id uuid,
  customer_name text CHECK (customer_name IS NULL OR (char_length(customer_name) BETWEEN 1 AND 60 AND customer_name = btrim(customer_name))),
  customer_phone text CHECK (customer_phone IS NULL OR customer_phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  delivery_address text CHECK (delivery_address IS NULL OR (char_length(delivery_address) BETWEEN 1 AND 300 AND delivery_address = btrim(delivery_address))),
  pos_counter_id uuid NOT NULL,
  taken_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  items_total numeric(14,2) NOT NULL CHECK (items_total >= 0),
  last_batch_no smallint NOT NULL DEFAULT 1 CHECK (last_batch_no BETWEEN 1 AND 99),
  last_batch_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  kitchen_status text NOT NULL DEFAULT 'IN_KITCHEN' CHECK (kitchen_status IN ('IN_KITCHEN', 'READY', 'DONE')),
  ready_at timestamptz,
  done_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  done_at timestamptz,
  live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_order_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_order_number_unique UNIQUE (branch_id, order_number),
  CONSTRAINT pos_order_day FOREIGN KEY (business_day_id, branch_id) REFERENCES pos_business_day (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_table FOREIGN KEY (pos_table_id, branch_id) REFERENCES pos_table (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_counter FOREIGN KEY (pos_counter_id, branch_id) REFERENCES pos_counter (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_type_fields CHECK (CASE order_type
    WHEN 'DINE_IN'  THEN pos_table_id IS NOT NULL AND customer_name IS NULL AND customer_phone IS NULL AND delivery_address IS NULL
    WHEN 'TAKEAWAY' THEN pos_table_id IS NULL AND delivery_address IS NULL
    ELSE pos_table_id IS NULL AND customer_name IS NOT NULL AND customer_phone IS NOT NULL AND delivery_address IS NOT NULL END),
  CONSTRAINT pos_order_token_by_type CHECK ((order_type IN ('TAKEAWAY', 'DELIVERY')) = (token_no IS NOT NULL)),
  CONSTRAINT pos_order_ready_at CHECK ((kitchen_status = 'IN_KITCHEN') = (ready_at IS NULL)),
  CONSTRAINT pos_order_done CHECK ((kitchen_status = 'DONE') = (done_at IS NOT NULL) AND (done_at IS NULL) = (done_by IS NULL))
);
CREATE UNIQUE INDEX pos_order_day_token_unique ON pos_order (business_day_id, token_no) WHERE token_no IS NOT NULL;
CREATE INDEX pos_order_board_idx ON pos_order (business_day_id, kitchen_status, created_at, id);
CREATE INDEX pos_order_done_idx ON pos_order (business_day_id, done_at DESC, id DESC) WHERE kitchen_status = 'DONE';
CREATE INDEX pos_order_open_idx ON pos_order (branch_id, created_at, id) WHERE kitchen_status <> 'DONE';

-- 8. Department tickets: one per (order, department, batch) (R-21, R-23, R-37).
-- Guarded: status NEW <-> READY (the lines decide, checked at COMMIT), bumps.
CREATE TABLE kds_ticket (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  department_id uuid NOT NULL,
  batch_no smallint NOT NULL CHECK (batch_no BETWEEN 1 AND 99),
  status text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW', 'READY')),
  ready_at timestamptz,
  ready_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT kds_ticket_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT kds_ticket_line_key UNIQUE (id, order_id, department_id, batch_no),
  CONSTRAINT kds_ticket_one_per_batch UNIQUE (order_id, department_id, batch_no),
  CONSTRAINT kds_ticket_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT kds_ticket_department FOREIGN KEY (department_id, branch_id) REFERENCES pos_department (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT kds_ticket_ready CHECK ((status = 'READY') = (ready_at IS NOT NULL) AND (ready_at IS NULL) = (ready_by IS NULL))
);
CREATE INDEX kds_ticket_board_idx ON kds_ticket (department_id, created_at, id) WHERE status = 'NEW';
CREATE INDEX kds_ticket_ready_idx ON kds_ticket (department_id, ready_at DESC, id DESC) WHERE status = 'READY';
CREATE INDEX kds_ticket_open_branch_idx ON kds_ticket (branch_id, created_at, id) WHERE status = 'NEW';

-- 9. Order lines: what was sold, as sold (POS-6 needs item, size, add-on and
-- department ids and quantities). ITEM: a menu item size on its department's
-- ticket. DEAL: the deal itself (price, no ticket). DEAL_PART: one chosen
-- part of a DEAL line (price 0, its own add-ons), on its item's department's
-- ticket (R-23). Guarded: only the kitchen status of ticket lines changes.
CREATE TABLE pos_order_line (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  order_id uuid NOT NULL,
  batch_no smallint NOT NULL CHECK (batch_no BETWEEN 1 AND 99),
  line_no smallint NOT NULL CHECK (line_no BETWEEN 1 AND 9999),
  line_kind text NOT NULL CHECK (line_kind IN ('ITEM', 'DEAL', 'DEAL_PART')),
  parent_line_id uuid,
  parent_kind text NOT NULL DEFAULT 'DEAL' CHECK (parent_kind = 'DEAL'),
  menu_item_id uuid NOT NULL,
  menu_item_size_id uuid NOT NULL,
  deal_part_id uuid,
  department_id uuid,
  ticket_id uuid,
  item_name text NOT NULL CHECK (char_length(item_name) BETWEEN 1 AND 120),
  item_name_ur text CHECK (item_name_ur IS NULL OR char_length(item_name_ur) BETWEEN 1 AND 120),
  size_name text NOT NULL CHECK (char_length(size_name) BETWEEN 1 AND 40),
  size_name_ur text CHECK (size_name_ur IS NULL OR char_length(size_name_ur) BETWEEN 1 AND 40),
  part_label text CHECK (part_label IS NULL OR char_length(part_label) BETWEEN 1 AND 80),
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  unit_price numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  addons_unit_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (addons_unit_total >= 0),
  line_total numeric(14,2) NOT NULL CHECK (line_total >= 0),
  instruction text CHECK (instruction IS NULL OR (char_length(instruction) BETWEEN 1 AND 140 AND instruction = btrim(instruction))),
  status text CHECK (status IN ('NEW', 'READY', 'CANCELLED')),
  ready_seq integer NOT NULL DEFAULT 0 CHECK (ready_seq >= 0),
  ready_at timestamptz,
  ready_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_order_line_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_order_line_parent_key UNIQUE (id, order_id, line_kind),
  CONSTRAINT pos_order_line_no_unique UNIQUE (order_id, line_no),
  CONSTRAINT pos_order_line_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_line_parent FOREIGN KEY (parent_line_id, order_id, parent_kind)
    REFERENCES pos_order_line (id, order_id, line_kind) ON DELETE RESTRICT,
  CONSTRAINT pos_order_line_item FOREIGN KEY (menu_item_id, branch_id) REFERENCES menu_item (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_line_size FOREIGN KEY (menu_item_size_id, branch_id) REFERENCES menu_item_size (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_line_deal_part FOREIGN KEY (deal_part_id, branch_id) REFERENCES menu_deal_part (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_line_department FOREIGN KEY (department_id, branch_id) REFERENCES pos_department (id, branch_id) ON DELETE RESTRICT,
  -- The ticket of a line is of the same order, department and batch.
  CONSTRAINT pos_order_line_ticket FOREIGN KEY (ticket_id, order_id, department_id, batch_no)
    REFERENCES kds_ticket (id, order_id, department_id, batch_no) ON DELETE RESTRICT,
  CONSTRAINT pos_order_line_by_kind CHECK (CASE line_kind
    WHEN 'DEAL' THEN parent_line_id IS NULL AND deal_part_id IS NULL AND department_id IS NULL AND ticket_id IS NULL
                     AND status IS NULL AND addons_unit_total = 0 AND instruction IS NULL AND part_label IS NULL
    WHEN 'ITEM' THEN parent_line_id IS NULL AND deal_part_id IS NULL AND department_id IS NOT NULL AND ticket_id IS NOT NULL
                     AND status IS NOT NULL AND part_label IS NULL
    ELSE parent_line_id IS NOT NULL AND deal_part_id IS NOT NULL AND department_id IS NOT NULL AND ticket_id IS NOT NULL
         AND status IS NOT NULL AND unit_price = 0 AND part_label IS NOT NULL END),
  CONSTRAINT pos_order_line_total CHECK (line_total = (unit_price + addons_unit_total) * quantity),
  CONSTRAINT pos_order_line_ready CHECK ((status = 'READY') = (ready_at IS NOT NULL) AND (ready_at IS NULL) = (ready_by IS NULL))
);
CREATE INDEX pos_order_line_order_idx ON pos_order_line (order_id, line_no);
CREATE INDEX pos_order_line_ticket_idx ON pos_order_line (ticket_id, line_no) WHERE ticket_id IS NOT NULL;
CREATE INDEX pos_order_line_parent_idx ON pos_order_line (parent_line_id) WHERE parent_line_id IS NOT NULL;
CREATE INDEX pos_order_line_size_idx ON pos_order_line (menu_item_size_id);

-- 10. Add-ons of a line, as sold: each add-on at most once per line (POS-1 O-6).
-- Insert-only.
CREATE TABLE pos_order_line_addon (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  line_id uuid NOT NULL,
  addon_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  name_ur text CHECK (name_ur IS NULL OR char_length(name_ur) BETWEEN 1 AND 80),
  unit_price numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  sort_order smallint NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 99),
  CONSTRAINT pos_order_line_addon_line FOREIGN KEY (line_id, branch_id) REFERENCES pos_order_line (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_line_addon_addon FOREIGN KEY (addon_id, branch_id) REFERENCES menu_addon (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_line_addon_once UNIQUE (line_id, addon_id)
);
CREATE INDEX pos_order_line_addon_addon_idx ON pos_order_line_addon (addon_id);

-- 11. Guards.
-- Orders: inserted IN_KITCHEN into an OPEN day; then only a new batch, the
-- kitchen status machine and live_version bumps (a bump changes nothing else).
CREATE FUNCTION pos_guard_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kitchen_status <> 'IN_KITCHEN' OR NEW.last_batch_no <> 1 OR NEW.live_version <> 0 THEN
      RAISE EXCEPTION 'An order starts IN_KITCHEN with its first batch';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pos_business_day WHERE id = NEW.business_day_id AND status = 'OPEN') THEN
      RAISE EXCEPTION 'An order needs an OPEN business day';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.order_number IS DISTINCT FROM OLD.order_number OR NEW.business_day_id IS DISTINCT FROM OLD.business_day_id
     OR NEW.token_no IS DISTINCT FROM OLD.token_no OR NEW.order_type IS DISTINCT FROM OLD.order_type
     OR NEW.pos_table_id IS DISTINCT FROM OLD.pos_table_id OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
     OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone OR NEW.delivery_address IS DISTINCT FROM OLD.delivery_address
     OR NEW.pos_counter_id IS DISTINCT FROM OLD.pos_counter_id OR NEW.taken_by IS DISTINCT FROM OLD.taken_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'An order keeps its number, day, token, type, table, customer, counter and taker';
  END IF;
  IF OLD.kitchen_status = 'DONE' THEN
    RAISE EXCEPTION 'A Done order cannot change';
  END IF;
  IF NEW.last_batch_no = OLD.last_batch_no + 1 THEN
    IF NEW.items_total < OLD.items_total THEN
      RAISE EXCEPTION 'Adding a batch never lowers the order total';
    END IF;
    NEW.last_batch_tx := pg_current_xact_id();
  ELSIF NEW.last_batch_no <> OLD.last_batch_no OR NEW.items_total <> OLD.items_total
        OR NEW.last_batch_tx IS DISTINCT FROM OLD.last_batch_tx THEN
    RAISE EXCEPTION 'The order total changes only with a new batch, and batches are numbered one by one';
  END IF;
  IF NEW.kitchen_status <> OLD.kitchen_status AND NOT (
       (OLD.kitchen_status = 'IN_KITCHEN' AND NEW.kitchen_status IN ('READY', 'DONE'))
    OR (OLD.kitchen_status = 'READY' AND NEW.kitchen_status IN ('IN_KITCHEN', 'DONE'))) THEN
    RAISE EXCEPTION 'Order kitchen status % cannot become %', OLD.kitchen_status, NEW.kitchen_status;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_guard BEFORE INSERT OR UPDATE ON pos_order FOR EACH ROW EXECUTE FUNCTION pos_guard_order();

-- Tickets and lines are written only in the transaction that made their batch
-- (order create or "add items"), and only for the order's newest batch.
CREATE FUNCTION pos_check_batch_open(p_order_id uuid, p_batch_no smallint) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.id = p_order_id AND o.last_batch_no = p_batch_no
                 AND o.last_batch_tx = pg_current_xact_id() AND o.kitchen_status <> 'DONE') THEN
    RAISE EXCEPTION 'Tickets and lines are written only with their order''s newest batch, in the same transaction';
  END IF;
END $$;

-- A department screen marks Ready only in its own department (security
-- review MINOR 3; the API answers 404 first): when ready_by is set to a
-- STATION user, that user's department is the row's department.
CREATE FUNCTION pos_check_station_department(p_new_ready_by uuid, p_old_ready_by uuid, p_department_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_new_ready_by IS NOT NULL AND p_new_ready_by IS DISTINCT FROM p_old_ready_by AND EXISTS (
       SELECT 1 FROM app_user u WHERE u.id = p_new_ready_by AND u.role = 'STATION'
         AND u.pos_department_id IS DISTINCT FROM p_department_id) THEN
    RAISE EXCEPTION 'A department screen marks Ready only in its own department';
  END IF;
END $$;

CREATE FUNCTION pos_guard_ticket() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'NEW' OR NEW.live_version <> 0 THEN
      RAISE EXCEPTION 'A ticket starts NEW';
    END IF;
    PERFORM pos_check_batch_open(NEW.order_id, NEW.batch_no);
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.department_id IS DISTINCT FROM OLD.department_id OR NEW.batch_no IS DISTINCT FROM OLD.batch_no
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A ticket keeps its order, department and batch';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_order WHERE id = NEW.order_id AND kitchen_status = 'DONE') THEN
    RAISE EXCEPTION 'A ticket of a Done order cannot change';
  END IF;
  PERFORM pos_check_station_department(NEW.ready_by, OLD.ready_by, NEW.department_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER kds_ticket_guard BEFORE INSERT OR UPDATE ON kds_ticket FOR EACH ROW EXECUTE FUNCTION pos_guard_ticket();

-- Lines: on insert, the menu backstop (the server takes prices from the menu,
-- never from the request): item, size and department as offered now, the
-- line's price = the size's price (a deal part: 0), a deal part is an active
-- option of an active part of its parent's deal. Afterwards only the kitchen
-- status of a ticket line changes: NEW -> READY (ready_seq + 1, stamped) and
-- READY -> NEW (take back). CANCELLED belongs to POS-5.
CREATE FUNCTION pos_guard_order_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item record;
  size_price numeric(14,2);
  parent record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pos_check_batch_open(NEW.order_id, NEW.batch_no);
    IF NEW.ready_seq <> 0 OR NEW.ready_at IS NOT NULL OR NEW.status IS DISTINCT FROM (CASE WHEN NEW.line_kind = 'DEAL' THEN NULL ELSE 'NEW' END) THEN
      RAISE EXCEPTION 'A ticket line starts NEW (a deal line has no kitchen status)';
    END IF;
    SELECT i.kind, i.active, i.available, i.department_id, d.active AS department_active
      INTO item FROM menu_item i LEFT JOIN pos_department d ON d.id = i.department_id WHERE i.id = NEW.menu_item_id;
    IF NOT item.active OR NOT item.available OR (item.kind = 'ITEM' AND NOT item.department_active) THEN
      RAISE EXCEPTION 'A line needs an active, available menu item of an active department';
    END IF;
    IF item.kind <> (CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END) THEN
      RAISE EXCEPTION 'A % line needs a menu item of kind %', NEW.line_kind, CASE WHEN NEW.line_kind = 'DEAL' THEN 'DEAL' ELSE 'ITEM' END;
    END IF;
    SELECT price INTO size_price FROM menu_item_size WHERE id = NEW.menu_item_size_id AND menu_item_id = NEW.menu_item_id AND active;
    IF size_price IS NULL THEN
      RAISE EXCEPTION 'A line needs an active size of its menu item';
    END IF;
    IF NEW.line_kind <> 'DEAL' AND NEW.department_id IS DISTINCT FROM item.department_id THEN
      RAISE EXCEPTION 'A line goes to its menu item''s department';
    END IF;
    IF NEW.line_kind <> 'DEAL_PART' AND NEW.unit_price <> size_price THEN
      RAISE EXCEPTION 'A line is sold at its size''s menu price';
    END IF;
    IF NEW.line_kind = 'DEAL_PART' THEN
      SELECT p.menu_item_id, p.batch_no INTO parent FROM pos_order_line p WHERE p.id = NEW.parent_line_id;
      IF parent.batch_no IS DISTINCT FROM NEW.batch_no OR NOT EXISTS (
        SELECT 1 FROM menu_deal_part dp JOIN menu_deal_part_option o ON o.deal_part_id = dp.id AND o.active
        WHERE dp.id = NEW.deal_part_id AND dp.active AND dp.deal_item_id = parent.menu_item_id
          AND o.menu_item_size_id = NEW.menu_item_size_id) THEN
        RAISE EXCEPTION 'A deal part line is an active option of an active part of its deal, in the deal line''s batch';
      END IF;
    END IF;
    NEW.created_at := clock_timestamp();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'ready_seq', 'ready_at', 'ready_by', 'updated_at']) THEN
    RAISE EXCEPTION 'An order line keeps what was sold; only its kitchen status changes';
  END IF;
  IF OLD.line_kind = 'DEAL' THEN
    RAISE EXCEPTION 'A deal line has no kitchen status';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_order WHERE id = NEW.order_id AND kitchen_status = 'DONE') THEN
    RAISE EXCEPTION 'A line of a Done order cannot change';
  END IF;
  IF OLD.status = 'NEW' AND NEW.status = 'READY' THEN
    IF NEW.ready_seq <> OLD.ready_seq + 1 THEN
      RAISE EXCEPTION 'Each Ready raises ready_seq by one';
    END IF;
  ELSIF OLD.status = 'READY' AND NEW.status = 'NEW' THEN
    IF NEW.ready_seq <> OLD.ready_seq THEN
      RAISE EXCEPTION 'Taking a Ready back keeps ready_seq';
    END IF;
  ELSE
    RAISE EXCEPTION 'An order line cannot go from % to %', OLD.status, NEW.status;
  END IF;
  PERFORM pos_check_station_department(NEW.ready_by, OLD.ready_by, NEW.department_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_line_guard BEFORE INSERT OR UPDATE ON pos_order_line FOR EACH ROW EXECUTE FUNCTION pos_guard_order_line();

-- Add-ons: at the menu price, only add-ons the line's item offers now, never on a deal line.
CREATE FUNCTION pos_guard_order_line_addon() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  line record;
BEGIN
  SELECT l.order_id, l.batch_no, l.line_kind, l.menu_item_id INTO line FROM pos_order_line l WHERE l.id = NEW.line_id;
  PERFORM pos_check_batch_open(line.order_id, line.batch_no);
  IF line.line_kind = 'DEAL' THEN
    RAISE EXCEPTION 'Add-ons go on the deal''s parts, not on the deal line';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM menu_addon a
    JOIN menu_addon_group g ON g.id = a.addon_group_id AND g.active
    JOIN menu_item_addon_group l ON l.addon_group_id = g.id AND l.active AND l.menu_item_id = line.menu_item_id
    WHERE a.id = NEW.addon_id AND a.active AND a.price = NEW.unit_price) THEN
    RAISE EXCEPTION 'An add-on is one the item offers now, at its menu price';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_line_addon_guard BEFORE INSERT ON pos_order_line_addon
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_line_addon();
CREATE TRIGGER pos_order_line_addon_immutable BEFORE UPDATE OR DELETE ON pos_order_line_addon
FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();

-- 12. Checked at COMMIT (deferred), so a whole order, batch, Ready or Done can
-- be written in any order inside one transaction:
--   order: total = sum of line totals; each line's add-on total = its add-ons;
--          each deal line has parts, all of them, in the right quantities;
--          the batch number = the newest line's;
--          IN_KITCHEN <=> some ticket is NEW; at least one ticket;
--   ticket: at least one line; READY <=> none of its lines is NEW;
--   counters: every token and order number drawn is used by an order.
CREATE FUNCTION pos_check_order_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o record;
  lines_total numeric(14,2);
  max_batch smallint;
BEGIN
  SELECT * INTO o FROM pos_order WHERE id = NEW.id;
  SELECT COALESCE(sum(line_total), 0), max(batch_no) INTO lines_total, max_batch FROM pos_order_line WHERE order_id = o.id;
  IF lines_total <> o.items_total THEN
    RAISE EXCEPTION 'Order % total % differs from its lines (%)', o.order_number, o.items_total, lines_total;
  END IF;
  IF max_batch IS DISTINCT FROM o.last_batch_no THEN
    RAISE EXCEPTION 'Order % batch % has no lines', o.order_number, o.last_batch_no;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pos_order_line l
    WHERE l.order_id = o.id AND l.batch_no = o.last_batch_no
      AND l.addons_unit_total <> COALESCE((SELECT sum(a.unit_price) FROM pos_order_line_addon a WHERE a.line_id = l.id), 0)) THEN
    RAISE EXCEPTION 'Order % has a line whose add-on total differs from its add-ons', o.order_number;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pos_order_line d WHERE d.order_id = o.id AND d.line_kind = 'DEAL' AND d.batch_no = o.last_batch_no
      AND NOT EXISTS (SELECT 1 FROM pos_order_line p WHERE p.parent_line_id = d.id)) THEN
    RAISE EXCEPTION 'Order % has a deal line without parts', o.order_number;
  END IF;
  -- Deal completeness (security review MINOR 9; POS-6 deducts stock per part
  -- line): in the transaction that wrote the batch, every active part of each
  -- deal of the batch has part lines whose quantities add up to
  -- part.quantity x deal quantity (an inactive or foreign part is already
  -- refused at insert). Only then: the menu may change later, and an old
  -- order's Ready / Done must not depend on today's menu.
  IF o.last_batch_tx = pg_current_xact_id() AND EXISTS (
    SELECT 1 FROM pos_order_line d
    JOIN menu_deal_part dp ON dp.deal_item_id = d.menu_item_id AND dp.active
    WHERE d.order_id = o.id AND d.line_kind = 'DEAL' AND d.batch_no = o.last_batch_no
      AND COALESCE((SELECT sum(p.quantity) FROM pos_order_line p WHERE p.parent_line_id = d.id AND p.deal_part_id = dp.id), 0)
          <> dp.quantity::integer * d.quantity) THEN
    RAISE EXCEPTION 'Order % has a deal whose parts are missing or of the wrong quantity', o.order_number;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM kds_ticket WHERE order_id = o.id AND batch_no = o.last_batch_no) THEN
    RAISE EXCEPTION 'Order % batch % has no ticket', o.order_number, o.last_batch_no;
  END IF;
  IF (o.kitchen_status = 'IN_KITCHEN') <> EXISTS (SELECT 1 FROM kds_ticket WHERE order_id = o.id AND status = 'NEW') THEN
    RAISE EXCEPTION 'Order % is % but its tickets say otherwise', o.order_number, o.kitchen_status;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_order_state AFTER INSERT OR UPDATE ON pos_order
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_order_state();

CREATE FUNCTION pos_check_ticket_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t record;
  ticket uuid;
BEGIN
  IF TG_TABLE_NAME = 'kds_ticket' THEN
    ticket := NEW.id;
  ELSE
    ticket := NEW.ticket_id;
  END IF;
  SELECT * INTO t FROM kds_ticket WHERE id = ticket;
  IF NOT EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id) THEN
    RAISE EXCEPTION 'A ticket needs at least one line';
  END IF;
  IF (t.status = 'NEW') <> EXISTS (SELECT 1 FROM pos_order_line WHERE ticket_id = t.id AND status = 'NEW') THEN
    RAISE EXCEPTION 'Ticket % is % but its lines say otherwise', t.id, t.status;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER kds_ticket_state AFTER INSERT OR UPDATE ON kds_ticket
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_ticket_state();
CREATE CONSTRAINT TRIGGER pos_order_line_ticket_state AFTER UPDATE OF status ON pos_order_line
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_ticket_state();

CREATE FUNCTION pos_check_counter_used() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'pos_order_counter' THEN
    IF NOT EXISTS (SELECT 1 FROM pos_order WHERE branch_id = NEW.branch_id AND order_number = NEW.last_order_number) THEN
      RAISE EXCEPTION 'Order number % was drawn but no order has it', NEW.last_order_number;
    END IF;
  ELSIF NEW.last_token > 0 AND NOT EXISTS (SELECT 1 FROM pos_order WHERE business_day_id = NEW.id AND token_no = NEW.last_token) THEN
    RAISE EXCEPTION 'Token % was drawn but no order has it', NEW.last_token;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER pos_order_counter_used AFTER INSERT OR UPDATE ON pos_order_counter
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_counter_used();
CREATE CONSTRAINT TRIGGER pos_business_day_token_used AFTER UPDATE OF last_token ON pos_business_day
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos_check_counter_used();

CREATE TRIGGER pos_order_no_delete BEFORE DELETE ON pos_order FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_no_truncate BEFORE TRUNCATE ON pos_order FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER kds_ticket_no_delete BEFORE DELETE ON kds_ticket FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER kds_ticket_no_truncate BEFORE TRUNCATE ON kds_ticket FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_line_no_delete BEFORE DELETE ON pos_order_line FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_line_no_truncate BEFORE TRUNCATE ON pos_order_line FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_line_addon_no_truncate BEFORE TRUNCATE ON pos_order_line_addon FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 13. Retry identities (C.0.5): one per (branch, user, Idempotency-Key);
-- a retry gets the first answer, the same key with another body is 409.
CREATE TABLE pos_order_request (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (kind IN ('CREATE', 'ADD_LINES')),
  order_id uuid NOT NULL,
  batch_no smallint NOT NULL CHECK (batch_no BETWEEN 1 AND 99),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, actor_id, request_key),
  CONSTRAINT pos_order_request_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_order_request_batch UNIQUE (order_id, batch_no),
  CONSTRAINT pos_order_request_kind CHECK ((kind = 'CREATE') = (batch_no = 1))
);
CREATE TRIGGER pos_order_request_immutable BEFORE UPDATE OR DELETE ON pos_order_request
FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_order_request_no_truncate BEFORE TRUNCATE ON pos_order_request
FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 14. Audits (append-only, same transaction as the change). Every action is
-- stamped with the user, the role and the session (ADR-0023 D-01: for a
-- STATION user that is the screen).
CREATE TABLE pos_order_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entity_type text NOT NULL CHECK (entity_type IN ('ORDER', 'DAY', 'SETTING')),
  entity_id uuid,
  action text NOT NULL CHECK (action IN ('CREATE', 'ADD_LINES', 'DONE', 'DAY_START', 'DAY_CLOSE', 'UPDATE')),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER')),
  session_id uuid REFERENCES user_session (id) ON DELETE RESTRICT,
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_order_audit_entity CHECK ((entity_type = 'SETTING') = (entity_id IS NULL)),
  CONSTRAINT pos_order_audit_action CHECK (CASE entity_type
    WHEN 'ORDER' THEN action IN ('CREATE', 'ADD_LINES', 'DONE')
    WHEN 'DAY' THEN action IN ('DAY_START', 'DAY_CLOSE')
    ELSE action = 'UPDATE' END)
);
CREATE INDEX pos_order_audit_entity_idx ON pos_order_audit (entity_id, occurred_at) WHERE entity_id IS NOT NULL;
CREATE INDEX pos_order_audit_branch_idx ON pos_order_audit (branch_id, occurred_at);

CREATE TABLE kds_ticket_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  ticket_id uuid NOT NULL,
  order_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('READY', 'RECALL', 'HANDOVER_READY')),
  line_ids uuid[] NOT NULL CHECK (cardinality(line_ids) BETWEEN 1 AND 1000),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'STATION')),
  session_id uuid REFERENCES user_session (id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT kds_ticket_audit_ticket FOREIGN KEY (ticket_id, branch_id) REFERENCES kds_ticket (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT kds_ticket_audit_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT,
  -- A screen's action names its session (the screen) and is never a hand-over
  -- (security review MINOR 3; a STATION user holds no pos.order.done).
  CONSTRAINT kds_ticket_audit_station CHECK (actor_role <> 'STATION' OR (session_id IS NOT NULL AND action <> 'HANDOVER_READY'))
);
CREATE INDEX kds_ticket_audit_ticket_idx ON kds_ticket_audit (ticket_id, occurred_at);
CREATE INDEX kds_ticket_audit_branch_idx ON kds_ticket_audit (branch_id, occurred_at);

-- A STATION row: the actor is that STATION user now, of the ticket's department,
-- and the ticket belongs to the named order. Any row with a session names a
-- session of its own actor (security re-review 2026-12-11: a STATION audit
-- row must not name another user's session, i.e. another screen).
CREATE FUNCTION pos_check_ticket_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM kds_ticket t WHERE t.id = NEW.ticket_id AND t.order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'A ticket audit row names the ticket''s own order';
  END IF;
  IF NEW.session_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM user_session s WHERE s.id = NEW.session_id AND s.user_id = NEW.actor_id) THEN
    RAISE EXCEPTION 'A ticket audit row names a session of its own actor';
  END IF;
  IF NEW.actor_role = 'STATION' AND NOT EXISTS (
       SELECT 1 FROM app_user u JOIN kds_ticket t ON t.id = NEW.ticket_id
       WHERE u.id = NEW.actor_id AND u.role = 'STATION' AND u.pos_department_id = t.department_id) THEN
    RAISE EXCEPTION 'A department screen acts only on its own department''s tickets';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER kds_ticket_audit_check BEFORE INSERT ON kds_ticket_audit
FOR EACH ROW EXECUTE FUNCTION pos_check_ticket_audit();

CREATE FUNCTION pos_stamp_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.occurred_at := clock_timestamp();
  RETURN NEW;
END $$;
DO $$
DECLARE
  audit_table text;
BEGIN
  FOREACH audit_table IN ARRAY ARRAY['pos_order_audit', 'kds_ticket_audit'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION pos_stamp_audit()', audit_table || '_stamp', audit_table);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation()',
      audit_table || '_immutable', audit_table);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation()',
      audit_table || '_no_truncate', audit_table);
  END LOOP;
END $$;

-- 15. Live data: POS_ORDER (board row) and KDS_TICKET (ticket card, scoped to
-- one department; fails closed). A ticket card may be up to 16 KB; every
-- other row keeps the 1 KB limit.
ALTER TABLE data_change ADD COLUMN department_id uuid;
ALTER TABLE data_change DROP CONSTRAINT data_change_entity_type_check;
ALTER TABLE data_change ADD CONSTRAINT data_change_entity_type_check
  CHECK (entity_type IN ('TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'BULK', 'MENU', 'POS_ORDER', 'KDS_TICKET'));
ALTER TABLE data_change DROP CONSTRAINT data_change_fields_check;
ALTER TABLE data_change ADD CONSTRAINT data_change_fields_check CHECK (jsonb_typeof(fields) = 'object'
  AND octet_length(fields::text) <= CASE WHEN entity_type = 'KDS_TICKET' THEN 16384 ELSE 1024 END);
ALTER TABLE data_change ADD CONSTRAINT data_change_department_scope
  CHECK ((entity_type = 'KDS_TICKET') = (department_id IS NOT NULL));
-- Security review MINOR 4: the department is a real department of the row's
-- branch, and each POS type carries its own view permission.
ALTER TABLE data_change ADD CONSTRAINT data_change_department
  FOREIGN KEY (department_id, branch_id) REFERENCES pos_department (id, branch_id) ON DELETE RESTRICT;
ALTER TABLE data_change ADD CONSTRAINT data_change_kds_ticket_permission
  CHECK (entity_type <> 'KDS_TICKET' OR view_permission = 'kds.ticket.view');
ALTER TABLE data_change ADD CONSTRAINT data_change_pos_order_permission
  CHECK (entity_type <> 'POS_ORDER' OR view_permission = 'pos.order.view');
-- The guard keeps branch, type and key fixed; the department of a key never
-- changes either; a KDS_TICKET row is the ticket of its key, and its
-- department is that ticket's (the writer reads it from kds_ticket in SQL;
-- this is the backstop).
CREATE FUNCTION platform_guard_data_change_department() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.department_id IS DISTINCT FROM OLD.department_id THEN
    RAISE EXCEPTION 'A data change keeps its department';
  END IF;
  IF NEW.entity_type = 'KDS_TICKET' AND NOT EXISTS (
       SELECT 1 FROM kds_ticket t WHERE t.id = NEW.entity_id AND t.id::text = NEW.entity_key
         AND t.branch_id = NEW.branch_id AND t.department_id = NEW.department_id) THEN
    RAISE EXCEPTION 'A KDS_TICKET data change is scoped to its ticket''s department';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER data_change_department_fixed BEFORE INSERT OR UPDATE ON data_change
FOR EACH ROW EXECUTE FUNCTION platform_guard_data_change_department();

-- 16. Permissions (contract section 4). Manager starts with every new code
-- (ADR-0015); Cashier with menu.view, the order codes and pos.day.manage
-- (owner O-2, 2026-12-11); Station with the two kds.* codes; Store Keeper and
-- Kitchen with none. ON CONFLICT: an Owner's earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'pos.order.view'), ('MANAGER', 'pos.order.create'), ('MANAGER', 'pos.order.done'),
  ('MANAGER', 'kds.ticket.view'), ('MANAGER', 'kds.ticket.ready'), ('MANAGER', 'menu.availability'), ('MANAGER', 'pos.day.manage'),
  ('CASHIER', 'menu.view'), ('CASHIER', 'pos.order.view'), ('CASHIER', 'pos.order.create'), ('CASHIER', 'pos.order.done'),
  ('CASHIER', 'pos.day.manage'),
  ('STATION', 'kds.ticket.view'), ('STATION', 'kds.ticket.ready')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any POS-2 record exists: a business day,
-- order, setting or counter row, a CASHIER or STATION user, a security-log or
-- audit row written by one, a STATION_SCREEN session or a session ended by a
-- POS-2 reason, a refused-access log row, a POS_ORDER / KDS_TICKET data
-- change, or a per-user override of a POS-2 code. Otherwise it removes the
-- POS-2 objects and seeds and restores every previous check and guard exactly.
LOCK TABLE app_user, user_session, identity_audit, role_permission, user_permission_override, data_change,
  pos_setting, pos_business_day, pos_order_counter, pos_order IN SHARE MODE;
DO $$
DECLARE
  audit_table text;
  found boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM pos_business_day) OR EXISTS (SELECT 1 FROM pos_order) OR EXISTS (SELECT 1 FROM pos_setting)
     OR EXISTS (SELECT 1 FROM pos_order_counter) THEN
    RAISE EXCEPTION 'Rollback of POS-2 refused: business days, orders or POS settings exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM app_user WHERE role IN ('CASHIER', 'STATION') OR pos_department_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of POS-2 refused: Cashier or Station users exist; users are never deleted (ADR-0014)';
  END IF;
  IF EXISTS (SELECT 1 FROM identity_audit WHERE actor_role IN ('CASHIER', 'STATION') OR event_type = 'STATION_ACCESS_REFUSED')
     OR EXISTS (SELECT 1 FROM user_session WHERE session_class = 'STATION_SCREEN' OR revoked_reason IN ('STATION_CHANGED', 'REPLACED_BY_LOGIN')) THEN
    RAISE EXCEPTION 'Rollback of POS-2 refused: the security log or the sessions have POS-2 rows';
  END IF;
  FOREACH audit_table IN ARRAY ARRAY[
    'inventory_audit', 'uom_audit', 'brand_audit', 'pack_variant_audit', 'supplier_audit', 'purchase_record_audit',
    'stock_location_audit', 'stock_movement_audit', 'goods_receipt_audit', 'purchase_order_audit', 'stock_transfer_audit',
    'stock_count_audit', 'stock_requisition_audit', 'notification_action', 'import_batch', 'menu_price_history', 'menu_audit'
  ] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE actor_role = ''CASHIER'')', audit_table) INTO found;
    IF found THEN
      RAISE EXCEPTION 'Rollback of POS-2 refused: % has rows written by a Cashier', audit_table;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM data_change WHERE entity_type IN ('POS_ORDER', 'KDS_TICKET') OR department_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of POS-2 refused: POS order or ticket data changes exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN
       ('pos.order.view', 'pos.order.create', 'pos.order.done', 'kds.ticket.view', 'kds.ticket.ready', 'menu.availability', 'pos.day.manage')) THEN
    RAISE EXCEPTION 'Rollback of POS-2 refused: per-user overrides of POS-2 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE role IN ('CASHIER', 'STATION') OR permission_code IN
  ('pos.order.view', 'pos.order.create', 'pos.order.done', 'kds.ticket.view', 'kds.ticket.ready', 'menu.availability', 'pos.day.manage');

DROP TRIGGER data_change_department_fixed ON data_change;
DROP FUNCTION platform_guard_data_change_department();
ALTER TABLE data_change DROP CONSTRAINT data_change_pos_order_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_kds_ticket_permission;
ALTER TABLE data_change DROP CONSTRAINT data_change_department;
ALTER TABLE data_change DROP CONSTRAINT data_change_department_scope;
ALTER TABLE data_change DROP CONSTRAINT data_change_fields_check;
ALTER TABLE data_change ADD CONSTRAINT data_change_fields_check
  CHECK (jsonb_typeof(fields) = 'object' AND octet_length(fields::text) <= 1024);
ALTER TABLE data_change DROP CONSTRAINT data_change_entity_type_check;
ALTER TABLE data_change ADD CONSTRAINT data_change_entity_type_check
  CHECK (entity_type IN ('TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'BULK', 'MENU'));
ALTER TABLE data_change DROP COLUMN department_id;

DROP TABLE kds_ticket_audit;
DROP TABLE pos_order_audit;
DROP TABLE pos_order_request;
DROP TABLE pos_order_line_addon;
DROP TABLE pos_order_line;
DROP TABLE kds_ticket;
DROP TABLE pos_order;
DROP TABLE pos_order_counter;
DROP TABLE pos_business_day;
DROP TABLE pos_setting;
DROP FUNCTION pos_check_ticket_audit();
DROP FUNCTION pos_stamp_audit();
DROP FUNCTION pos_check_counter_used();
DROP FUNCTION pos_check_ticket_state();
DROP FUNCTION pos_check_order_state();
DROP FUNCTION pos_guard_order_line_addon();
DROP FUNCTION pos_guard_order_line();
DROP FUNCTION pos_guard_ticket();
DROP FUNCTION pos_check_station_department(uuid, uuid, uuid);
DROP FUNCTION pos_check_batch_open(uuid, smallint);
DROP FUNCTION pos_guard_order();
DROP FUNCTION pos_guard_order_counter();
DROP FUNCTION pos_guard_business_day();
DROP FUNCTION pos_stamp_updated_at();

CREATE OR REPLACE FUNCTION identity_guard_session() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entering boolean := OLD.session_class = 'STANDARD' AND NEW.session_class = 'APPROVAL_PHONE';
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Session identity, owner and lifetime are immutable';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
    OR NEW.revoked_reason IS DISTINCT FROM OLD.revoked_reason
    OR NEW.refresh_token_hash IS DISTINCT FROM OLD.refresh_token_hash
    OR NEW.session_class IS DISTINCT FROM OLD.session_class
    OR NEW.absolute_expires_at IS DISTINCT FROM OLD.absolute_expires_at) THEN
    RAISE EXCEPTION 'A revoked session cannot be revived or rotated';
  END IF;
  IF NEW.session_class IS DISTINCT FROM OLD.session_class AND NEW.class_changed_at IS NOT DISTINCT FROM OLD.class_changed_at THEN
    RAISE EXCEPTION 'A session class change records class_changed_at';
  END IF;
  IF NEW.class_changed_at IS DISTINCT FROM OLD.class_changed_at AND NEW.session_class IS NOT DISTINCT FROM OLD.session_class THEN
    RAISE EXCEPTION 'class_changed_at changes only with the session class';
  END IF;
  IF NEW.absolute_expires_at > OLD.absolute_expires_at THEN
    IF NOT entering THEN
      RAISE EXCEPTION 'A session''s absolute lifetime may only go down, except when it becomes an approval phone';
    END IF;
  END IF;
  IF NEW.session_class = 'APPROVAL_PHONE' THEN
    IF NEW.absolute_expires_at > NEW.created_at + interval '7 days' THEN
      RAISE EXCEPTION 'An approval-phone session lasts at most 7 days from login';
    END IF;
    IF NEW.idle_expires_at > NEW.last_used_at + interval '12 hours' THEN
      RAISE EXCEPTION 'An approval-phone session expires at most 12 hours after its last use';
    END IF;
  END IF;
  IF entering AND NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.user_id AND u.role IN ('OWNER', 'MANAGER')) THEN
    RAISE EXCEPTION 'Only an Owner or Manager session can become an approval phone';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER user_session_guard_insert ON user_session;
DROP FUNCTION identity_guard_session_insert();
DROP INDEX user_session_station_one_open;
ALTER TABLE user_session DROP CONSTRAINT user_session_revoked_reason_check;
ALTER TABLE user_session ADD CONSTRAINT user_session_revoked_reason_check CHECK (revoked_reason IN (
  'LOGOUT', 'REFRESH_REUSE', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'USER_DEACTIVATED', 'REVOKED_BY_OWNER', 'ACCOUNT_LOCKED'));
ALTER TABLE user_session DROP CONSTRAINT user_session_session_class_check;
ALTER TABLE user_session ADD CONSTRAINT user_session_session_class_check CHECK (session_class IN ('STANDARD', 'APPROVAL_PHONE'));

DROP TRIGGER app_user_station_change ON app_user;
DROP FUNCTION identity_check_station_change();
DROP TRIGGER user_permission_override_station ON user_permission_override;
DROP FUNCTION identity_station_override_kds_only();
DROP TRIGGER pos_department_station_users ON pos_department;
DROP FUNCTION pos_block_department_off_with_station_users();
DROP TRIGGER app_user_station_link ON app_user;
DROP FUNCTION identity_validate_station_link();
DROP INDEX app_user_pos_department_idx;
ALTER TABLE app_user DROP CONSTRAINT app_user_station_link_check;
ALTER TABLE app_user DROP CONSTRAINT app_user_pos_department_same_branch;
ALTER TABLE app_user DROP COLUMN pos_department_id;

DO $$
DECLARE
  audit_table text;
BEGIN
  FOREACH audit_table IN ARRAY ARRAY[
    'inventory_audit', 'uom_audit', 'brand_audit', 'pack_variant_audit', 'supplier_audit', 'purchase_record_audit',
    'stock_location_audit', 'stock_movement_audit', 'goods_receipt_audit', 'purchase_order_audit', 'stock_transfer_audit',
    'stock_count_audit', 'stock_requisition_audit', 'notification_action', 'import_batch', 'menu_price_history', 'menu_audit'
  ] LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', audit_table, audit_table || '_actor_role_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (actor_role IN (''OWNER'', ''MANAGER'', ''STORE_KEEPER'', ''KITCHEN''))',
      audit_table, audit_table || '_actor_role_check');
  END LOOP;
END $$;
ALTER TABLE identity_audit DROP CONSTRAINT identity_audit_event_type_check;
ALTER TABLE identity_audit ADD CONSTRAINT identity_audit_event_type_check CHECK (event_type IN (
  'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'LOGOUT', 'REFRESH_REUSE_DETECTED', 'PASSWORD_CHANGED', 'PASSWORD_RESET',
  'USER_CREATED', 'USER_UPDATED', 'SESSIONS_REVOKED', 'REFRESH_GRACE_USED', 'PERMISSIONS_CHANGED',
  'APPROVAL_PHONE_STARTED', 'APPROVAL_PHONE_ENDED', 'SESSION_REVOKED'));
ALTER TABLE identity_audit DROP CONSTRAINT identity_audit_actor_role_check;
ALTER TABLE identity_audit ADD CONSTRAINT identity_audit_actor_role_check
  CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN'));
ALTER TABLE role_permission DROP CONSTRAINT role_permission_station_kds_only;
ALTER TABLE role_permission DROP CONSTRAINT role_permission_role_check;
ALTER TABLE role_permission ADD CONSTRAINT role_permission_role_check CHECK (role IN ('MANAGER', 'STORE_KEEPER', 'KITCHEN'));
ALTER TABLE app_user DROP CONSTRAINT app_user_role_check;
ALTER TABLE app_user ADD CONSTRAINT app_user_role_check CHECK (role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN'));
