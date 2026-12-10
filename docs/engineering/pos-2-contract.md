# POS-2 contract: orders, department tickets, department screens, Ready (no payment)

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend-POS, Frontend-KDS). Nothing here is built yet.
Date: 2026-12-10. Author: Architect / DB agent for the Master. Branch `feat/pos-2` (POS-1 code of `feat/pos-1` 056abb5 + main f118ead).
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) v0.2 (approved by the owner on 2026-12-10: Part A.3–A.6, B.3 / B.4 rules R-21 … R-39, C.0, the POS-2 section; R-85 / R-88 and the POS-6 outline for what the order lines must keep; names and columns may change, rules may not); [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md) (STATION role, STATION_SCREEN session class: POS-2 implements it); ADR-0005; ADR-0014 (+ its approval-phone update, the pattern for a new session class); ADR-0015 (matrix); ADR-0019 D-02 (Kitchen link pattern); ADR-0021 (speed); ADR-0022 (LAN, plain HTTP); [pos-1-contract.md](pos-1-contract.md) incl. build notes 13 / 14 and the POS-1 code in `backend/src/pos`, `frontend/src/features/pos`; [live-data-events-contract.md](live-data-events-contract.md); [notifications-p1a-contract.md](notifications-p1a-contract.md); [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) (POS-15 … POS-27, POS-51 … POS-54).

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 15. Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Roles and permissions · 5 STATION login and the STATION_SCREEN session · 6 API · 7 Business day, order numbers, tokens · 8 Order lines, deals, ticket split, what POS-6 gets · 9 Live data · 10 Audit · 11 Frontend · 12 Ready, take back, cancellation, payment later · 13 Acceptance tests and speed · 14 Parallel build split · 15 Open points.

---

## 1. Scope

**In scope (plan POS-2):** roles `CASHIER` and `STATION` (ADR-0023); the `STATION_SCREEN` session class; the POS business day (start, and a plain close in POS-2 — section 7.1); the POS selling screen (order type, table or customer, items with size, add-ons, instruction, deals with choices, Send) with the cart in the browser; order number (never restarts) and daily token; adding items to a sent order (a new batch → new tickets with only the new lines, R-37); one ticket per department per batch (deal parts go to their item's department, R-23); department screens (own department only, Ready per line or ticket, take back, late colour, sound, connection state, catch-up); the order board on every POS ("In kitchen" / "Ready" / "Done", "n of m ready", live, with a sound on Ready, R-38); "Done" at hand-over (R-39); "not available today" (`menu.availability`, POS-1 O-13); the department slip printed from the POS as the fallback (R-27); an "All departments" view for Manager / Owner; the department picker on the user form.

**Out of scope:** payment, bill, receipt, token slip printing, shift (POS-3; section 12.4 says how POS-3 plugs in, whatever PKQ-05 says); discounts, cancelling sent lines and the "Seen" acknowledgement (POS-5; section 12.3); day close checks of shifts / payments / approvals and the day report (POS-5); riders (POS-4); Waiter app; halls and table map, table occupancy; customer display; kitchen printers; **any stock effect** (POS-6 adds the stock effect of Ready, R-85; section 8.5 lists what POS-2 keeps for it); any read or write of an Inventory table.

**Module:** POS (`backend/src/pos/`; frontend `src/features/pos/` and `src/features/kitchen-screen/`, plan C.0.1). Identity changes (roles, session class, user form, route guard) are in `backend/src/identity/` and `src/auth/`, authorised by ADR-0023. Platform changes (live types, department scope) in `backend/src/platform/` and `src/notifications/application/stream-hub.ts`. Nothing from Inventory is read or written.

---

## 2. Database

### 2.1 Tables (summary)

| Table | Purpose | Key rules |
|---|---|---|
| `app_user` (changed) | roles `CASHIER`, `STATION`; `pos_department_id` | set **iff** role `STATION`; same branch (composite FK); an active STATION user needs an active department; a change of role to / from STATION or of the department must end every open session of the user in the same transaction (deferred) |
| `user_session` (changed) | class `STATION_SCREEN`; revoke reasons `DAY_CLOSED`, `STATION_CHANGED` | set at INSERT only, only and always for a STATION user; never entered or left by UPDATE; absolute ≤ login + 16 h |
| `role_permission` / `user_permission_override` (changed) | STATION rows / overrides | only `kds.*` codes for STATION (check / trigger) |
| `pos_setting` | one row per branch: `late_after_minutes` (default 15, R-26) | never deleted |
| `pos_business_day` | `business_date`, `status` OPEN / CLOSED, `last_token`, opened / closed by and at | one OPEN per branch (partial unique index); CLOSED is final; the token grows by exactly 1 per drawn token, and each drawn token is used by an order (deferred); closing refused while any order of the day is not DONE |
| `pos_order_counter` | one row per branch: `last_order_number` | starts at 1, grows by exactly 1; each number is used by an order (deferred) — no gap, never restarts |
| `pos_order` | order header: number, day, token, type, table / customer, counter, taker, `items_total`, `last_batch_no`, `kitchen_status` IN_KITCHEN / READY / DONE, `live_version` | guarded: fixed columns; the total changes only with a new batch and never goes down; status machine; DONE final; bump-only `live_version`; never deleted |
| `kds_ticket` | one per (order, department, batch) | starts NEW; NEW ↔ READY, decided by its lines (deferred); written only in the transaction of its batch; frozen when the order is DONE |
| `pos_order_line` | ITEM / DEAL / DEAL_PART lines, as sold (names, prices, ids, department, ticket) | the menu backstop at insert (active, available, price = menu price, department = item's, deal part = active option); afterwards only the kitchen status changes (NEW → READY with `ready_seq + 1`, READY → NEW); CANCELLED is POS-5 |
| `pos_order_line_addon` | add-ons of a line, as sold | insert-only; price = menu price; only add-ons the item offers; once per line |
| `pos_order_request` | `Idempotency-Key` per (branch, user, key) → order and batch | insert-only |
| `pos_order_audit` | ORDER CREATE / ADD_LINES / DONE, DAY DAY_START / DAY_CLOSE, SETTING UPDATE | append-only; actor, role, session |
| `kds_ticket_audit` | READY / RECALL / HANDOVER_READY with the line ids | append-only; actor, role (STATION allowed), session — "every Ready stamped with the screen" |
| `data_change` (changed) | types `POS_ORDER`, `KDS_TICKET`; column `department_id` | KDS_TICKET ⇔ department set; KDS_TICKET fields ≤ 16 KB, all others still ≤ 1 KB; a key's department never changes |

All ids are `uuid` made by the service; child rows reach their parent through composite foreign keys with `branch_id`; no row of any POS-2 table is ever deleted (triggers refuse DELETE / TRUNCATE for every role, the schema owner included). Money `numeric(14,2)`.

### 2.2 Migration `backend/migrations/202612130010_pos_orders_kds.sql` (copy exactly)

Checked on PostgreSQL 16.15 (2026-12-10) on throwaway databases (`pos2arch_*`, dropped afterwards) built from **all 25 repo migrations** (incl. POS-1's `202612120010`) plus this file, with `scripts/runtime-grants.sql` + 2.3 granted to a non-owner runtime role: Up applies; the happy path of section 13.1 runs as the runtime role; **88 refusal cases** behave as commented (13.1); five parallel writers × 20 orders gave tokens 1 … 101 and order numbers 1 … 103 with no gap and no duplicate; Down refuses with data and, on a database without POS-2 data, restores a schema **identical** to the one before Up (`pg_dump -s -x` diff empty); Up applies again after Down. Each migration runs in its own transaction (node-pg-migrate default; Down's `LOCK TABLE` needs it).

```sql
-- Up Migration
-- POS-2 (docs/engineering/pos-2-contract.md; plan docs/engineering/pos-kds-purchaser-plan.md
-- C.0, POS-2, approved by the owner 2026-12-10; ADR-0023): roles CASHIER and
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
CREATE FUNCTION identity_station_override_kds_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.permission_code NOT LIKE 'kds.%' AND EXISTS (SELECT 1 FROM app_user WHERE id = NEW.user_id AND role = 'STATION') THEN
    RAISE EXCEPTION 'A STATION user can only have kds.* permissions';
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

-- 3. Session class STATION_SCREEN (ADR-0023 D-02): set only at login, only for
-- a STATION user, and every session of a STATION user has it; no idle limit
-- (idle expiry = absolute expiry); at most 16 hours after login. Two new
-- revoke reasons: DAY_CLOSED (POS day close) and STATION_CHANGED (role /
-- department link changed).
ALTER TABLE user_session DROP CONSTRAINT user_session_session_class_check;
ALTER TABLE user_session ADD CONSTRAINT user_session_session_class_check
  CHECK (session_class IN ('STANDARD', 'APPROVAL_PHONE', 'STATION_SCREEN'));
ALTER TABLE user_session DROP CONSTRAINT user_session_revoked_reason_check;
ALTER TABLE user_session ADD CONSTRAINT user_session_revoked_reason_check CHECK (revoked_reason IN (
  'LOGOUT', 'REFRESH_REUSE', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'USER_DEACTIVATED', 'REVOKED_BY_OWNER', 'ACCOUNT_LOCKED',
  'DAY_CLOSED', 'STATION_CHANGED'));
CREATE INDEX user_session_station_open_idx ON user_session (user_id)
  WHERE session_class = 'STATION_SCREEN' AND revoked_at IS NULL;

CREATE FUNCTION identity_guard_session_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE user_role text;
BEGIN
  SELECT role INTO user_role FROM app_user WHERE id = NEW.user_id;
  IF (user_role = 'STATION') IS DISTINCT FROM (NEW.session_class = 'STATION_SCREEN') THEN
    RAISE EXCEPTION 'A STATION user''s session is always STATION_SCREEN, and only a STATION user''s session is';
  END IF;
  IF NEW.session_class = 'APPROVAL_PHONE' THEN
    RAISE EXCEPTION 'A session becomes an approval phone only after login';
  END IF;
  IF NEW.session_class = 'STATION_SCREEN' AND NEW.absolute_expires_at > NEW.created_at + interval '16 hours' THEN
    RAISE EXCEPTION 'A department screen session lasts at most 16 hours from login';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_session_guard_insert BEFORE INSERT ON user_session
FOR EACH ROW EXECUTE FUNCTION identity_guard_session_insert();

-- The ADR-0014 / P1b guard with every existing rule unchanged; added: the
-- STATION_SCREEN class can never be entered or left by an update, and its
-- absolute life stays within login + 16 hours.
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
  IF NEW.session_class = 'STATION_SCREEN' AND NEW.absolute_expires_at > NEW.created_at + interval '16 hours' THEN
    RAISE EXCEPTION 'A department screen session lasts at most 16 hours from login';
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
--          each deal line has parts; the batch number = the newest line's;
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
  CONSTRAINT kds_ticket_audit_order FOREIGN KEY (order_id, branch_id) REFERENCES pos_order (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX kds_ticket_audit_ticket_idx ON kds_ticket_audit (ticket_id, occurred_at);
CREATE INDEX kds_ticket_audit_branch_idx ON kds_ticket_audit (branch_id, occurred_at);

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
-- The guard keeps branch, type and key fixed; the department of a key never changes either.
CREATE FUNCTION platform_guard_data_change_department() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.department_id IS DISTINCT FROM OLD.department_id THEN
    RAISE EXCEPTION 'A data change keeps its department';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER data_change_department_fixed BEFORE UPDATE ON data_change
FOR EACH ROW EXECUTE FUNCTION platform_guard_data_change_department();

-- 16. Permissions (contract section 4). Manager starts with every new code
-- (ADR-0015); Cashier with menu.view and the order codes; Station with the two
-- kds.* codes; Store Keeper and Kitchen with none. ON CONFLICT: an Owner's
-- earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'pos.order.view'), ('MANAGER', 'pos.order.create'), ('MANAGER', 'pos.order.done'),
  ('MANAGER', 'kds.ticket.view'), ('MANAGER', 'kds.ticket.ready'), ('MANAGER', 'menu.availability'), ('MANAGER', 'pos.day.manage'),
  ('CASHIER', 'menu.view'), ('CASHIER', 'pos.order.view'), ('CASHIER', 'pos.order.create'), ('CASHIER', 'pos.order.done'),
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
     OR EXISTS (SELECT 1 FROM user_session WHERE session_class = 'STATION_SCREEN' OR revoked_reason IN ('DAY_CLOSED', 'STATION_CHANGED')) THEN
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
DROP FUNCTION pos_stamp_audit();
DROP FUNCTION pos_check_counter_used();
DROP FUNCTION pos_check_ticket_state();
DROP FUNCTION pos_check_order_state();
DROP FUNCTION pos_guard_order_line_addon();
DROP FUNCTION pos_guard_order_line();
DROP FUNCTION pos_guard_ticket();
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
DROP INDEX user_session_station_open_idx;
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
```

Notes for the backend agent:

- The trigger messages are a backstop. The service checks every rule first and answers the error codes of 6.13; a trigger message reaching a client is a bug (500), except a lost race on a unique index, which the repository maps by constraint name (`pos_business_day_one_open` → `409 DAY_ALREADY_OPEN`).
- `created_at`, `updated_at`, `opened_at`, `closed_at`, `last_batch_tx`, `occurred_at` are stamped by triggers; the API has no grant on them, nor on `ready_seq` at insert, `live_version` at insert, or `session_class` at update of a STATION session (guard).
- `pos_check_batch_open` is why the write order of 2.4 matters: tickets, lines and add-ons can only be inserted after their order row was inserted (create) or its `last_batch_no` raised (add items) **in the same transaction**.

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- POS-2 (migration 202612130010_pos_orders_kds, docs/engineering/pos-2-contract.md 2.3).
-- Identity: the department link of a STATION user; the session class is
-- written at login (INSERT) only, the guards keep it fixed afterwards.
GRANT INSERT (pos_department_id), UPDATE (pos_department_id) ON app_user TO :"runtime_role";
GRANT INSERT (session_class) ON user_session TO :"runtime_role";
-- "Not available today" (POS-1 O-13): menu.availability.
GRANT UPDATE (available) ON menu_item TO :"runtime_role";
-- POS-2 records: insert the columns the service sets; update only what the
-- guards allow to change. created_at / updated_at / opened_at / closed_at /
-- last_batch_tx / occurred_at are stamped by triggers (no grant). No DELETE
-- or TRUNCATE anywhere (also refused by triggers).
GRANT SELECT ON pos_setting, pos_business_day, pos_order_counter, pos_order, kds_ticket, pos_order_line,
  pos_order_line_addon, pos_order_request TO :"runtime_role";
GRANT INSERT (branch_id, late_after_minutes, updated_by), UPDATE (late_after_minutes, updated_by) ON pos_setting TO :"runtime_role";
GRANT INSERT (id, branch_id, business_date, opened_by), UPDATE (status, last_token, closed_by) ON pos_business_day TO :"runtime_role";
GRANT INSERT (branch_id, last_order_number), UPDATE (last_order_number) ON pos_order_counter TO :"runtime_role";
GRANT INSERT (id, branch_id, order_number, business_day_id, token_no, order_type, pos_table_id, customer_name, customer_phone,
  delivery_address, pos_counter_id, taken_by, items_total),
  UPDATE (items_total, last_batch_no, kitchen_status, ready_at, done_by, done_at, live_version) ON pos_order TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, department_id, batch_no),
  UPDATE (status, ready_at, ready_by, live_version) ON kds_ticket TO :"runtime_role";
GRANT INSERT (id, branch_id, order_id, batch_no, line_no, line_kind, parent_line_id, menu_item_id, menu_item_size_id, deal_part_id,
  department_id, ticket_id, item_name, item_name_ur, size_name, size_name_ur, part_label, quantity, unit_price, addons_unit_total,
  line_total, instruction, status),
  UPDATE (status, ready_seq, ready_at, ready_by) ON pos_order_line TO :"runtime_role";
GRANT INSERT (id, branch_id, line_id, addon_id, name, name_ur, unit_price, sort_order) ON pos_order_line_addon TO :"runtime_role";
GRANT INSERT (branch_id, actor_id, request_key, request_hash, kind, order_id, batch_no) ON pos_order_request TO :"runtime_role";
GRANT INSERT (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, session_id, before_data, after_data)
  ON pos_order_audit TO :"runtime_role";
GRANT INSERT (id, branch_id, ticket_id, order_id, action, line_ids, actor_id, actor_role, session_id)
  ON kds_ticket_audit TO :"runtime_role";
-- Live data: the department scope of a KDS_TICKET row.
GRANT UPDATE (department_id) ON data_change TO :"runtime_role";
```

Without these grants every POS-2 write fails with a permission error. `data_change` already has a table-level `INSERT` grant (it covers the new column); `outbox_entity_seq` USAGE (for `live_version`) is already granted (P1a).

### 2.4 Write order and locks (one rule per action; no deadlock between them)

Lock order everywhere: **business day row → order counter row → order row → its tickets (by id)**. Menu reads take no lock [technical]: the service validates the cart against the menu it read, and the insert triggers check the prices and availability again at insert time; a menu change committed in between (a few milliseconds) fails the transaction, which the service answers as `409 MENU_CHANGED` / `ITEM_NOT_AVAILABLE` (6.5).

| Action | Transaction steps (in this order) |
|---|---|
| **Create order** (6.5) | (1) idempotency: `pg_advisory_xact_lock(hashtextextended('pos-order:'‖branch‖':'‖user‖':'‖key, 0))`, read `pos_order_request`; replay or `409 IDEMPOTENCY_CONFLICT`; (2) read the referenced menu rows in **one** statement and validate the whole cart (no lock yet); (3) lock the day: TAKEAWAY / DELIVERY `UPDATE pos_business_day SET last_token = last_token + 1 WHERE branch_id = $1 AND status = 'OPEN' RETURNING id, last_token`; DINE_IN `SELECT id FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN' FOR UPDATE`; no row → `409 NO_OPEN_DAY`; (4) `INSERT INTO pos_order_counter AS c (branch_id, last_order_number) VALUES ($1, 1) ON CONFLICT (branch_id) DO UPDATE SET last_order_number = c.last_order_number + 1 RETURNING last_order_number`; (5) insert `pos_order` (IN_KITCHEN, `items_total` = server total); (6) insert its tickets (one per department, batch 1); (7) insert lines in `line_no` order (a DEAL line before its parts) — one multi-row `INSERT … SELECT FROM unnest(…)`; (8) add-ons (one multi-row insert); (9) `pos_order_request` (CREATE, batch 1); (10) `pos_order_audit` ORDER / CREATE; (11) live: `appendPosChanges` (9.3) with the POS_ORDER row and every KDS_TICKET card |
| **Add items** (6.6) | (1) idempotency as above; (2) read the order (branch check, `404`), validate the cart; (3) `SELECT … FROM pos_order WHERE id = $1 FOR UPDATE`; DONE → `409 ORDER_DONE`; (4) `UPDATE pos_order SET last_batch_no = last_batch_no + 1, items_total = items_total + $batch_total, kitchen_status = 'IN_KITCHEN', ready_at = NULL`; (5)–(8) tickets, lines, add-ons of the new batch (`line_no` continues after the order's highest); (9) `pos_order_request` (ADD_LINES, new batch); (10) audit ORDER / ADD_LINES; (11) live: POS_ORDER + the new tickets |
| **Ready / take back** (6.11) | (1) read the ticket (branch + department scope, `404`); (2) lock the order `FOR UPDATE`, then the ticket `FOR UPDATE`; DONE → `409 ORDER_DONE`; (3) update the chosen lines (Ready: `status='READY', ready_seq = ready_seq + 1, ready_at, ready_by`; take back: `status='NEW', ready_at = NULL, ready_by = NULL`); (4) the ticket's status if it changes; (5) the order's `kitchen_status` / `ready_at` if it changes; (6) `kds_ticket_audit`; (7) live: KDS_TICKET + POS_ORDER. Nothing to change → no write, no event, `200` with the current card |
| **Done** (6.7) | (1) lock the order; already DONE → `200` unchanged; (2) lock its tickets by id; not all READY and no `confirm_not_ready` → `409 ORDER_NOT_READY`; (3) open lines → READY (`ready_by` = the caller), their tickets → READY, one `kds_ticket_audit` HANDOVER_READY per such ticket; (4) `UPDATE pos_order SET kitchen_status='DONE', ready_at = COALESCE(ready_at, now), done_by, done_at`; (5) audit ORDER / DONE; (6) live: POS_ORDER + every ticket of the order (`order_done: true`) |
| **Day start** (6.4) | `INSERT INTO pos_setting … ON CONFLICT DO NOTHING`; insert `pos_business_day` (unique index → `409 DAY_ALREADY_OPEN`); audit DAY / DAY_START |
| **Day close** (6.4) | lock the day `FOR UPDATE`; not OPEN → `409 DAY_NOT_OPEN`; any order of the day not DONE → `409 DAY_HAS_OPEN_ORDERS`; `UPDATE … SET status = 'CLOSED', closed_by`; audit DAY / DAY_CLOSE; Identity's `endStationScreenSessions` (5.6) in the same transaction |
| **Availability** (6.9) | POS-1 rule: raise the menu version first (pos-1 2.4), `UPDATE menu_item SET available`, `menu_audit` ITEM / UPDATE, `appendMenuChange` |

### 2.5 Indexes and expected sizes

Expected [technical estimate, used for the speed checks]: ≤ 1 500 orders per day, ≤ 3 tickets and ≤ 15 lines per order on average, ≤ 500 open tickets in a branch at the busiest moment (≤ 200 per department), ≤ 50 departments, ≤ 30 users. Indexes in the migration: department boards (`kds_ticket_board_idx` partial on NEW, `kds_ticket_ready_idx` partial on READY), all-departments board (`kds_ticket_open_branch_idx`), POS board (`pos_order_board_idx`, `pos_order_done_idx`, `pos_order_open_idx`), lines by order / ticket / parent / size (POS-6 reads by size), add-ons by add-on, audits by entity and branch time, one open day per branch, token unique per day, order number unique per branch, the station-session lookup for day close.

---

## 3. Rules and where each is enforced

| # | Rule | Source | API (service, clean error) | Database backstop |
|---|---|---|---|---|
| 3.1 | Order types DINE_IN / TAKEAWAY / DELIVERY; dine-in needs a table and has no customer; delivery needs name, phone, address; takeaway may have name and phone (a phone order is takeaway or delivery) | R-32, R-34, A.3.3 | `400 VALIDATION_ERROR` | `pos_order_type_fields` |
| 3.2 | The server takes every price from the menu; the request carries only what the screen showed (`expected_*`), to detect a change | plan POS-2, R-16 | `409 MENU_CHANGED` | line / add-on insert trigger: price = current menu price |
| 3.3 | Only active, available items of an active department, active sizes and offered add-ons can be sold | R-29, POS-1 5.3.1 | `409 ITEM_NOT_AVAILABLE` | line / add-on insert trigger |
| 3.4 | A deal has one price; its parts are exactly the deal's parts; a CHOICE is one of the part's options; the part's quantity is respected; a paid add-on on a deal part adds its own price | R-13, R-17 | `409 DEAL_CHOICE_INVALID` | deal-part insert trigger; `pos_order_line_by_kind` (part price 0) |
| 3.5 | Each line goes to its item's department; each deal part to its own item's department; one ticket per (order, department, batch) | R-21, R-23 | service split (8.3) | FK `pos_order_line_ticket`, unique `kds_ticket_one_per_batch`, trigger (department = item's) |
| 3.6 | Upper Kitchen receives no tickets | R-22 | it is not a POS department; only departments with lines get tickets | — |
| 3.7 | Items added to a sent order go out as a new ticket with only the new items; earlier tickets do not change | R-37 | 6.6 | `pos_check_batch_open` (lines / tickets only with the newest batch, same transaction) |
| 3.8 | Removing a line before Send is free (browser); after Send nothing is removed in POS-2 (cancellation needs approval, POS-5) | R-37, R-70 | no route | line guard (only kitchen status changes; CANCELLED refused) |
| 3.9 | Order total = sum of its lines; a line total = (price + add-ons) × quantity; it never goes down in POS-2 | C.0.2 | server computes | `pos_order_line_total`, deferred `pos_check_order_state`, order guard |
| 3.10 | Ready per line or per ticket; the ticket is Ready when all its lines are; the order is Ready when all its tickets are | A.4.3, A.5.2 | 6.11 | deferred `pos_check_ticket_state`, `pos_check_order_state` |
| 3.11 | A Ready can be taken back while the order is not Done | A.4.3 (assumed) | `409 ORDER_DONE` | line / ticket guards |
| 3.12 | Every Ready, take-back and hand-over is stamped with the user (for a STATION: the screen), the role and the session | R-24, ADR-0023 D-01 | 10 | `kds_ticket_audit` NOT NULL actor, role; `ready_by` set iff READY |
| 3.13 | "Done" with tickets not Ready asks for a confirmation and then closes them (marked Ready by the cashier) | R-39 | `409 ORDER_NOT_READY` / `confirm_not_ready` | — |
| 3.14 | A Done order never changes in POS-2 | [DEFAULT] | `409 ORDER_DONE` | order / ticket / line guards |
| 3.15 | Order number per branch, never restarts, no gap; takeaway and delivery get the day's token from 1, no gap, no duplicate | R-35, POS-17 | 7 | counter guards + deferred "drawn = used", unique indexes |
| 3.16 | One OPEN business day per branch; orders only in the OPEN day; closing refused while an order is not Done | R-36 | `409 NO_OPEN_DAY`, `DAY_ALREADY_OPEN`, `DAY_HAS_OPEN_ORDERS` | partial unique index, order insert trigger, day guard |
| 3.17 | Retried saves happen once (create and add items) | C.0.5 | `Idempotency-Key` required | `pos_order_request` primary key |
| 3.18 | Nothing is deleted; corrections are new linked rows (POS-5) | R-06 | no DELETE route | triggers |
| 3.19 | A STATION user sees and marks only its department's tickets; another department's ticket answers 404; every non-`kds.*` code is refused whatever the matrix says; every other route answers 403 and is logged | R-24, ADR-0023 D-01 | 4.4, 5 | `role_permission_station_kds_only`, override trigger |
| 3.20 | No price, no customer phone / address, no stock on a department screen | ADR-0023 D-01 (DEFAULT) | KDS shapes have no such field | — |
| 3.21 | No stock effect in POS-2 | R-81 (what stays), plan POS-2 | — | no column or key to Inventory |

---

## 4. Roles and permissions

### 4.1 Roles

| Role | Login | Link | Starting permissions | Start page |
|---|---|---|---|---|
| `CASHIER` (R-33) | own login per person (ADR-0005), standard session (30 min idle / 12 h) | — | `menu.view`, `pos.order.view`, `pos.order.create`, `pos.order.done` | `/pos` |
| `STATION` (ADR-0023) | one login per department **screen** | `app_user.pos_department_id` (exactly this role) | `kds.ticket.view`, `kds.ticket.ready`; **never** a non-`kds.*` code | the department screen (its own app, 11.5) |

Both widen `app_user_role_check`, `role_permission_role_check` and `identity_audit_actor_role_check`; `CASHIER` also every other `actor_role` check (a Cashier may act wherever an Owner grants him a code — the ADR-0015 matrix allows any grantable code for any editable role), `STATION` only `identity_audit` and `kds_ticket_audit` (it writes nothing else). Both are added to `EDITABLE_ROLES`.

### 4.2 Permission codes

| Code | Group | Label (catalog text) | Requires | Owner-only | Starting roles |
|---|---|---|---|---|---|
| `pos.order.view` | POS orders | See the order board and orders, with prices; the POS start data (counters, tables) | — | No | Owner, Manager, Cashier |
| `pos.order.create` | POS orders | Take orders and add items to a sent order | `menu.view`, `pos.order.view` | No | Owner, Manager, Cashier |
| `pos.order.done` | POS orders | Mark an order Done at hand-over (also closes tickets not marked Ready, after a confirmation) | `pos.order.view` | No | Owner, Manager, Cashier |
| `pos.day.manage` | POS orders | Start and close the business day | `pos.order.view` | No | Owner, Manager |
| `menu.availability` | POS menu | Switch an item or deal "not available today" and back | `menu.view` | No | Owner, Manager |
| `kds.ticket.view` | Kitchen screens | See department tickets (a department screen: only its own department) | — | No | Owner, Manager, Station |
| `kds.ticket.ready` | Kitchen screens | Mark tickets or lines Ready and take a Ready back | `kds.ticket.view` | No | Owner, Manager, Station |

- `pos.order.done` is a code the plan did not list: R-05 ("every new action gets a permission code") — hand-over is an action of its own [DEFAULT]. Take-back uses `kds.ticket.ready` (the same person corrects his own tap) [DEFAULT].
- Manager starts with every new code (ADR-0015), so a Manager can use the "All departments" view and press Ready there (stamped with the Manager) [DEFAULT].
- Owners always hold every code; the Owners change starting values on the matrix.

**Where they are registered (same change):** `backend/src/identity/domain/permissions.ts` — `REQUIRES` rows above; `PERMISSION_CATALOG` entries (group "POS orders" after "POS setup", `menu.availability` in "POS menu" after `menu.price`, group "Kitchen screens" after "POS orders", all before "Administration"); `EDITABLE_ROLES = ['MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'STATION']`; `CASHIER_STARTING_CODES`, `STATION_STARTING_CODES` and `defaultRolePermissions` for both; `ROLES` in `identity/domain/user.ts`. Migration seed 2.2 part 16. Tests: `tests/unit/permissions.test.ts` (Manager seed of all migrations = `GRANTABLE_CODES`, incl. 202612130010; Cashier / Station seeds = their starting codes); `frontend/src/test/permissions.ts` (catalog copy). Regenerate `docs/reference/PERMISSIONS.md`, `ERROR-CODES.md`, `DATABASE.md` (`npm run db:reference` against a `_test` database at this head).

### 4.3 STATION: only `kds.*`, enforced four times

1. **Effective permissions:** `effectivePermissions('STATION', …)` keeps only codes starting with `kds.` (after overrides, before `closeUnderRequirements`).
2. **Matrix:** `PUT` of the STATION role with any non-`kds.*` code → `400 STATION_KDS_ONLY` (nothing saved); the matrix screen shows non-`kds.*` cells of the STATION column disabled with the hint "Department screens can only have Kitchen screen permissions".
3. **Per-user override** of a non-`kds.*` code for a STATION user (Allow or Block) → `400 STATION_KDS_ONLY`.
4. **Database:** `role_permission_station_kds_only`, trigger `user_permission_override_station`, deferred `identity_check_station_change` (a user becoming STATION with such an override fails at COMMIT; the role change clears overrides first, as today).

### 4.4 STATION route guard (deny by default)

One `preHandler` hook in `src/app.ts`, registered before every route, for every `/api/**` request that has an `Authorization` header, except `GET /api/notifications/stream` (the hub resolves the stream without touching the session) and the public auth routes. It resolves the caller through the remembered provider (`rememberContexts`, so the route's own call reuses it — no second database read). If the role is `STATION` and `<METHOD> <route pattern>` is not in this list → `403 STATION_NOT_ALLOWED` and one `identity_audit` row `STATION_ACCESS_REFUSED` (actor = the STATION user, role STATION, details `{ method, route, session_id }`, never the query string or body):

| Allowed for STATION | Note |
|---|---|
| `POST /api/auth/login`, `/api/auth/refresh`, `/api/auth/logout` | public auth routes |
| `GET /api/auth/me` | |
| `POST /api/auth/change-password` | **only while `must_change_password`** (ADR-0023 D-01); otherwise 403 + log |
| `GET /api/notifications/stream` | the hub offers only `KDS_TICKET` of its department (9.2) |
| `GET /api/kds/board`, `GET /api/kds/tickets/:id` | `department_id` absent or equal to its own; another → 403 + log |
| `POST /api/kds/tickets/:id/ready`, `POST /api/kds/tickets/:id/recall` | another department's ticket → `404 KDS_TICKET_NOT_FOUND` (same answer as an unknown id; the service writes `STATION_ACCESS_REFUSED` with reason `OTHER_DEPARTMENT` when the ticket exists) |

`POST /api/auth/session/approval-phone` stays refused by its own rule (Owner / Manager only). New routes added later are refused for STATION unless added to this list (a unit test lists every registered route and checks the guard's answer for a STATION context).

---

## 5. STATION login and the `STATION_SCREEN` session (ADR-0023 D-02)

### 5.1 Setting

`AUTH_STATION_MAX_HOURS`: integer 1 … 16, default 16 (zod `int(1, 16, 16)` in `identity/config.ts`; the database refuses more than 16 h). `IdentityConfig.stationMaxHours`. `.env.example` documents it.

### 5.2 Enforcement points

| Point | Rule (code in `identity/application/auth-service.ts` unless named) |
|---|---|
| **Login** | user role `STATION` → insert the session with `session_class = 'STATION_SCREEN'`, `absolute_expires_at = now + min(stationMaxHours, 16) h`, `idle_expires_at = absolute_expires_at` (no idle limit). Every other role: unchanged (`STANDARD`). The client never chooses the class. The refresh cookie's `Max-Age` = absolute − now (as today). A STATION user with `must_change_password` still gets the class; every route except the allowed ones answers `403 PASSWORD_CHANGE_REQUIRED` as today |
| **Refresh** | `idleExpiry(now, absolute, 'STATION_SCREEN')` returns `absolute`; rotation, 30 s grace, reuse detection unchanged. A refresh after the absolute expiry → `401 SESSION_EXPIRED` |
| **Each request (touch)** | `verifyAccess`: idle for STATION_SCREEN = absolute, so only absolute expiry and revocation end it; the per-minute touch writes `last_used_at` and `idle_expires_at = absolute` |
| **Stream** | opening the stream never touches the session (today's rule); the access token still lives 15 min: the stream closes with `reauth`, the screen refreshes and reconnects with `Last-Event-ID` (no gap). `recheckSession` reads `pos_department_id` fresh |
| **Change password** | allowed only while `must_change_password = true` (first login after create or Owner reset). Afterwards `403 STATION_NOT_ALLOWED` + security log. Only an Owner resets it (`users.manage`) |
| **Owner "End session"** | the existing `POST /api/users/:id/sessions/:sessionId/revoke` and "Revoke all sessions" (`REVOKED_BY_OWNER`); the session list shows the class `STATION_SCREEN` and its end time |
| **Role or department change** | `PATCH /api/users/:id` changing role to or from `STATION`, or `pos_department_id`: in the same transaction every open session of the user is revoked with `STATION_CHANGED` (and `NOTIFY identity_changed 'user:<id>'`); DB backstop: deferred `identity_check_station_change` |
| **Deactivate, reset, lock** | unchanged (`USER_DEACTIVATED`, `PASSWORD_RESET`, `ACCOUNT_LOCKED` revoke all) |
| **Day close** | 5.6 |
| **Hard maximum** | 16 h after login (setting may lower it): `absolute_expires_at`; DB: insert guard and update guard |

### 5.3 AuthContext

`AuthContext` gains `sessionId?: string` (every resolved request; audits store it) and `posDepartmentId?: string | null` (read from the database with role and branch on every request, never from the JWT; null for other roles). `contextSchema` (strict) gains both. `resolveAccess`, `resolveSessionById`, `recheckSession` fill them.

### 5.4 Users API (changed)

- `createUserSchema` / `patchUserSchema`: `pos_department_id: uuid | null` — required for `STATION` (`400 STATION_DEPARTMENT_REQUIRED`), refused for other roles (`400 VALIDATION_ERROR`); unknown, other-branch or switched-off department → `409 STATION_DEPARTMENT_INVALID`. Changing the role away from STATION in a PATCH sets the link to null (the request may omit it).
- `UserBasics` (`/api/auth/me`, users list) gains `pos_department: { id, name } | null`.
- `ROLES` gains `CASHIER`, `STATION`. The role labels on screens: "Cashier", "Department screen".
- POS-1 `PATCH /api/pos/departments/:id` with `active: false` while active STATION users are linked → `409 DEPARTMENT_HAS_STATION_USERS` with `user_ids` (DB backstop trigger).

### 5.5 What "day close" means in POS-2 [DEFAULT]

ADR-0023 D-02 point 1 ends every STATION_SCREEN session at day close, "built in POS-5; until then points 2 and 3 apply". POS-2 needs a day boundary anyway (acceptance 8: tokens restart at 1), so it builds a **plain day close**: `POST /api/pos/days/:id/close` (`pos.day.manage`), refused while any order of the day is not Done; no payment, shift or approval checks (POS-5 adds them to the same route, plus the report). Because it is a real day close, **POS-2 already ends the STATION_SCREEN sessions there** (point 1 applies from POS-2). There is **no automatic close at a fixed hour**: open orders could not be handled safely by a timer. Until a Manager closes the day, screens end at the 16-hour maximum or by an Owner's "End session".

Consequence the owner should know: after day close every department screen shows the login page; someone who knows its password (a Manager) logs it in again before service.

### 5.6 Identity contract used by POS (same transaction)

`backend/src/identity/persistence/station-sessions.ts` exports

```ts
/** Ends every open STATION_SCREEN session of the branch (DAY_CLOSED) on the caller's client, inside its transaction;
 *  one identity_audit SESSIONS_REVOKED row per user ({ reason: 'DAY_CLOSED', business_day_id, session_ids }),
 *  and pg_notify('identity_changed', 'session:<id>') per session (delivered at COMMIT). Returns the ended session ids. */
export async function endStationScreenSessions(client: PoolClient, input: {
  branchId: string; businessDayId: string; actor: { userId: string; role: string; branchId: string }; now: Date;
}): Promise<string[]>;
```

Statement: `UPDATE user_session s SET revoked_at = $now, revoked_reason = 'DAY_CLOSED' FROM app_user u WHERE u.id = s.user_id AND u.branch_id = $1 AND s.session_class = 'STATION_SCREEN' AND s.revoked_at IS NULL RETURNING s.id, s.user_id` (index `user_session_station_open_idx`). POS calls it through a port interface in `pos/application` (POS never writes an Identity table itself).

### 5.7 Security log (`identity_audit`)

New event `STATION_ACCESS_REFUSED` (4.4). Day close: `SESSIONS_REVOKED` with `reason: 'DAY_CLOSED'`. Role / department change: `USER_UPDATED` with `sessions_revoked` (as today). Login, refresh, logout of a STATION user: the existing events with `actor_role 'STATION'`.

---

## 6. API

### 6.1 Common rules

- POS-1 5.1 applies (JSON, `.strict()`, errors `{ error, message, …details }`, login → permission → read, other branch → 404, decimal-string money, text rules, paging with `limit` / `cursor` / `X-Next-Cursor` / `X-Result-Truncated`, compression).
- **`Idempotency-Key` is required** on `POST /api/pos/orders` and `POST /api/pos/orders/:id/lines` (`400 IDEMPOTENCY_KEY_REQUIRED`; format `^[A-Za-z0-9_-]{1,128}$` else `400 INVALID_IDEMPOTENCY_KEY`). Identity = (branch, user, key). `request_hash` = SHA-256 hex of the canonical JSON (keys sorted) of `{ route: 'CREATE' | 'ADD_LINES:<order id>', body }`. Same key + same hash → the stored order's **current** detail, `201`, header `Idempotent-Replay: true`, no write, no event. Same key + other hash → `409 IDEMPOTENCY_CONFLICT`. Nothing is stored when the request fails (a 4xx leaves the key unused). The browser makes one key per cart at the first Send and keeps it until success or until the cart changes (11.7).
- Text: `customer_name` 1 … 60, `delivery_address` 1 … 300, `instruction` 1 … 140 (trimmed; empty → null; no control characters); `customer_phone` `^[+]?[0-9][0-9 -]{5,18}[0-9]$` (stored as typed, trimmed).
- Times are ISO strings; every board answer carries `server_time` so screens can compute waiting minutes against the server clock.
- Read answers of orders and tickets carry `live_version` (decimal string); a screen drops any row not newer (live contract).

### 6.2 Shapes (TypeScript = the contract; the frontend copies them into `src/features/pos/types.ts` and `src/features/kitchen-screen/types.ts`)

```ts
type Money = string;                                        // "1250.00"
type OrderType = 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
type KitchenStatus = 'IN_KITCHEN' | 'READY' | 'DONE';
type LineStatus = 'NEW' | 'READY' | 'CANCELLED';             // CANCELLED only from POS-5
type TicketStatus = 'NEW' | 'READY';

interface BusinessDay {
  id: string; business_date: string;                       // "2026-12-13" (Asia/Karachi date at start)
  status: 'OPEN' | 'CLOSED'; last_token: number;
  opened_by_name: string; opened_at: string; closed_by_name: string | null; closed_at: string | null;
  order_count: number; open_order_count: number;            // open = not DONE
}

/** The POS board row = the POS_ORDER live fields (strict schema; nothing else). */
interface PosOrderRow {
  id: string; order_number: number; business_day_id: string; token_no: number | null; order_type: OrderType;
  table_name: string | null; customer_name: string | null; counter_name: string;
  kitchen_status: KitchenStatus; tickets_total: number; tickets_ready: number;   // "n of m ready"
  items_total: Money; created_at: string; ready_at: string | null; done_at: string | null;
  live_version: string;
}

interface OrderLineAddon { addon_id: string; name: string; name_ur: string | null; unit_price: Money }
interface OrderLine {
  id: string; batch_no: number; line_no: number; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; parent_line_id: string | null;
  menu_item_id: string; menu_item_size_id: string; deal_part_id: string | null;
  department_id: string | null; ticket_id: string | null;   // null for a DEAL line
  item_name: string; item_name_ur: string | null; size_name: string; size_name_ur: string | null; part_label: string | null;
  quantity: number; unit_price: Money; addons_unit_total: Money; line_total: Money; addons: OrderLineAddon[];
  instruction: string | null; status: LineStatus | null; ready_at: string | null; ready_by_name: string | null;
}
interface OrderTicket {
  id: string; department_id: string; department_name: string; batch_no: number; status: TicketStatus;
  created_at: string; ready_at: string | null; ready_by_name: string | null; live_version: string;
}
interface PosOrder extends PosOrderRow {
  pos_table_id: string | null; pos_counter_id: string; customer_phone: string | null; delivery_address: string | null;
  taken_by: string; taken_by_name: string; done_by_name: string | null; last_batch_no: number;
  lines: OrderLine[];                                        // line_no order; parts right after their deal
  tickets: OrderTicket[];                                    // batch, then department name
}

/** Department screen: the KDS_TICKET live fields (strict). No price, no phone, no address, no customer name. */
interface KdsTicketLine {
  id: string; kind: 'ITEM' | 'DEAL_PART';
  item_name: string; item_name_ur: string | null; size_name: string; size_name_ur: string | null; quantity: number;
  deal_name: string | null; deal_name_ur: string | null; part_label: string | null;   // DEAL_PART only
  addons: { name: string; name_ur: string | null }[];
  instruction: string | null; status: LineStatus;
}
interface KdsTicket {
  id: string; order_id: string; order_number: number; token_no: number | null; order_type: OrderType;
  table_name: string | null; department_id: string; department_name: string; batch_no: number;   // batch > 1 = "Added items"
  status: TicketStatus; order_done: boolean; sent_at: string; ready_at: string | null;
  lines: KdsTicketLine[] | null;                             // null only in a live event with lines_omitted (9.4)
  lines_omitted?: true;
  live_version: string;
}
```

### 6.3 `GET /api/pos/start` — one request opens the POS screen

Permission `pos.order.view`. Answer:

```ts
interface PosStart {
  server_time: string;
  day: BusinessDay | null;                                  // the OPEN day, or null
  counters: { id: string; name: string }[];                 // active, sort order
  tables: { id: string; name: string }[];                   // active, sort order
  late_after_minutes: number;
  board: { in_kitchen: PosOrderRow[]; ready: PosOrderRow[]; truncated: boolean };   // of the OPEN day, oldest first, ≤ 500 each
}
```

The selling menu comes from the POS-1 cache (`GET /api/pos/menu`, usually `304`); so a warm POS opens with these two requests. With no open day, `board` lists are empty.

### 6.4 Business day

| Method and path | Permission | Body | Success | Errors |
|---|---|---|---|---|
| `POST /api/pos/days/start` | `pos.day.manage` | `{}` | 201 `BusinessDay` | `409 DAY_ALREADY_OPEN` (`day`) |
| `POST /api/pos/days/:id/close` | `pos.day.manage` | `{}` | 200 `BusinessDay & { station_sessions_ended: number }` | `404 POS_BUSINESS_DAY_NOT_FOUND`; `409 DAY_NOT_OPEN`; `409 DAY_HAS_OPEN_ORDERS` (`count`, `orders: PosOrderRow[]` ≤ 50) |
| `GET /api/pos/days?limit&cursor` | `pos.day.manage` | — | 200 `BusinessDay[]` newest first | — |

`business_date` = today's date in `Asia/Karachi` at start (the `BUSINESS_TIME_ZONE` constant already used by Inventory) [technical]. Several days may carry the same date (a day closed by mistake is followed by a new day) [DEFAULT].

### 6.5 `POST /api/pos/orders` — create and send (`Idempotency-Key`)

Permission `pos.order.create`. One request creates the order, its lines, its tickets, the token and the order number.

```ts
interface CreateOrderBody {
  pos_counter_id: string;                                   // active counter (11.2: chosen per device)
  order_type: OrderType;
  pos_table_id?: string | null;                             // DINE_IN: required, active table; others: absent / null
  customer_name?: string | null;                            // DELIVERY: required; TAKEAWAY: optional; DINE_IN: absent
  customer_phone?: string | null;                           // DELIVERY: required; TAKEAWAY: optional; DINE_IN: absent
  delivery_address?: string | null;                         // DELIVERY: required; others: absent
  menu_version: string;                                     // the selling-menu version the cart was built from
  expected_total: Money;                                    // the total the screen showed
  lines: CartLine[];                                        // 1 … 50; produced order lines (deal parts included) ≤ 200
}
type CartLine = CartItemLine | CartDealLine;
interface CartItemLine {
  kind: 'ITEM'; size_id: string;                            // a sellable size of an ITEM (POS-1 5.3.1)
  quantity: number;                                         // 1 … 99
  addon_ids?: string[];                                     // 0 … 10, each once, offered by the item (active link, group, add-on)
  instruction?: string | null;
  expected_line_total: Money;                               // (size price + add-ons) × quantity, as shown
}
interface CartDealLine {
  kind: 'DEAL'; item_id: string;                            // a sellable DEAL
  quantity: number;                                         // 1 … 99 (deals)
  parts: DealPartChoice[];                                  // 1 … 40 entries, see 8.2
  expected_line_total: Money;                               // deal price × quantity + Σ part add-ons × part quantity
}
interface DealPartChoice {
  part_id: string;                                          // an active part of this deal
  size_id: string;                                          // FIXED: its one option; CHOICE: one of its offered options
  quantity: number;                                         // 1 … 999; per part: Σ = part.quantity × deal quantity
  addon_ids?: string[];                                     // 0 … 10, offered by the option's item (R-17)
  instruction?: string | null;
}
```

**Server steps:** validate shape (400) → order-type fields (400) → counter / table active and of the branch (`409 COUNTER_INACTIVE` / `TABLE_INACTIVE`; unknown → `404 POS_COUNTER_NOT_FOUND` / `POS_TABLE_NOT_FOUND`) → read the referenced menu rows in one statement → every size / deal / part / add-on still offered (`409 ITEM_NOT_AVAILABLE`) → deal structure (`409 DEAL_CHOICE_INVALID`) → compute every line total and the order total from the menu → compare with `expected_line_total` / `expected_total` (any difference → `409 MENU_CHANGED`, nothing saved) → the transaction of 2.4. A trigger refusal "sold at its size's menu price" / "at its menu price" (a price changed between the read and the insert) is mapped to `409 MENU_CHANGED` [technical]. `menu_version` is informational: an unrelated menu change does not refuse an order whose lines and prices are unchanged.

**Success:** `201 PosOrder` built from the inserted rows (no re-read), header `X-Menu-Version` (the version read in step "read the menu").

**Errors with details:**

| Code | Details |
|---|---|
| `409 ITEM_NOT_AVAILABLE` | `menu_version`, `lines: [{ line_index, part_index?, menu_item_id, size_id?, addon_id?, reason: 'INACTIVE' \| 'NOT_AVAILABLE' \| 'DEPARTMENT_INACTIVE' \| 'SIZE_INACTIVE' \| 'ADDON_NOT_OFFERED' \| 'DEAL_PART_UNAVAILABLE' }]` |
| `409 DEAL_CHOICE_INVALID` | `lines: [{ line_index, part_id?, reason: 'UNKNOWN_PART' \| 'NOT_AN_OPTION' \| 'MISSING_PART' \| 'QUANTITY_MISMATCH' }]` |
| `409 MENU_CHANGED` | `menu_version` (current), `expected_total`, `total`, `lines: [{ line_index, expected_line_total, line_total }]` (only those that differ) |
| `409 NO_OPEN_DAY` | — |

### 6.6 `POST /api/pos/orders/:id/lines` — add items (`Idempotency-Key`)

Permission `pos.order.create`. Body `{ menu_version, expected_batch_total: Money, lines: CartLine[] }` (same line rules). The order must not be DONE (`409 ORDER_DONE`); its customer / table / type do not change. Creates batch `last_batch_no + 1`, one new ticket per department of the new lines, and sets the order back to IN_KITCHEN when it was READY. Earlier tickets and lines are not touched (R-37). `201 PosOrder` (whole order) + `X-Menu-Version`. Errors as 6.5 (`MENU_CHANGED` compares `expected_batch_total`), `404 POS_ORDER_NOT_FOUND`, `409 ORDER_DONE`, `409 BATCH_LIMIT` (99 batches).

### 6.7 `POST /api/pos/orders/:id/done` — hand-over

Permission `pos.order.done`. Body `{ confirm_not_ready?: boolean }` (default false). All tickets READY → DONE. Some not READY and no confirmation → `409 ORDER_NOT_READY` with `tickets: [{ id, department_name, batch_no, lines_not_ready: number }]`; with `confirm_not_ready: true` the open lines are marked Ready by the caller (`HANDOVER_READY`, R-39), then DONE. Already DONE → `200` unchanged (idempotent). `200 PosOrder`.

### 6.8 Order board and detail

| Method and path | Permission | Query | Success |
|---|---|---|---|
| `GET /api/pos/orders` | `pos.order.view` | `state=IN_KITCHEN\|READY\|DONE` (required), `day_id` (default: the OPEN day, else the newest day), `search` (order number, token, customer name, table name), `limit`, `cursor`. Order: IN_KITCHEN / READY oldest first (`created_at`, `id`); DONE newest first (`done_at`, `id`) | 200 `PosOrderRow[]` |
| `GET /api/pos/orders/:id` | `pos.order.view` | — | 200 `PosOrder` |

### 6.9 `PATCH /api/pos/menu/items/:id/availability` — "not available today"

Permission `menu.availability`. Body `{ available: boolean }`. Works for ITEM and DEAL. Same value → `200`, nothing written. Otherwise the POS-1 write rules: raise the menu version, `menu_audit` ITEM / UPDATE (`before_data {available}` → `after_data {available}`), `appendMenuChange` → every POS re-reads the menu within 1 s. `200 MenuItemRow` (POS-1 shape) + `X-Menu-Version`. To switch an item back, the screen lists hidden items with the POS-1 route `GET /api/pos/menu/items?available=false` — **new query filter** `available=true|false` on that route (POS-1 file, additive; `menu.view`).

### 6.10 `PATCH /api/pos/settings`

Permission `pos.setup`. Body `{ late_after_minutes: 1 … 240 }`. Upserts `pos_setting`, audit SETTING / UPDATE. `200 { late_after_minutes }`. Read through `GET /api/pos/start` and `GET /api/kds/board`. Not live: screens take a new value at their next load [DEFAULT].

### 6.11 Department screens (KDS)

| Method and path | Permission | Body / query | Success |
|---|---|---|---|
| `GET /api/kds/board` | `kds.ticket.view` | `department_id` (STATION: absent or its own; others: optional, absent = all departments) | 200 `KdsBoard` |
| `GET /api/kds/tickets/:id` | `kds.ticket.view` | — | 200 `KdsTicket` (always with `lines`) |
| `POST /api/kds/tickets/:id/ready` | `kds.ticket.ready` | `{ line_ids?: uuid[] }` (1 … 200, each once, of this ticket; absent = every NEW line) | 200 `KdsTicket` |
| `POST /api/kds/tickets/:id/recall` | `kds.ticket.ready` | `{ line_ids?: uuid[] }` (absent = every READY line) | 200 `KdsTicket` |

```ts
interface KdsBoard {
  server_time: string; late_after_minutes: number;
  department: { id: string; name: string } | null;          // null = all departments
  departments: { id: string; name: string }[];              // active; a STATION gets only its own
  day: { id: string; business_date: string; status: 'OPEN' | 'CLOSED' } | null;
  open: KdsTicket[];                                        // status NEW, oldest first (created_at, id), ≤ 500
  recent_ready: KdsTicket[];                                // READY and order not Done, newest ready first, ≤ 20
  truncated: boolean;                                       // more than 500 open
}
```

- Scope: a STATION caller only ever reads or changes tickets with `department_id = posDepartmentId`; any other ticket answers `404 KDS_TICKET_NOT_FOUND` (4.4). Other callers: any department of the branch.
- `line_ids` not of this ticket → `400 VALIDATION_ERROR` (`issues`). Lines already in the wanted state are skipped; nothing left to change → `200` with the current card, no write, no event (a double tap or retry is harmless; no `Idempotency-Key` needed) [technical].
- Order DONE → `409 ORDER_DONE`.
- **Reference statement** of the card (the board uses it with `status = 'NEW'` / `'READY'`; the writer of 9.3 builds the same card from the save's own data, compared by a test):

```sql
SELECT jsonb_build_object(
  'id', t.id, 'order_id', o.id, 'order_number', o.order_number, 'token_no', o.token_no, 'order_type', o.order_type,
  'table_name', tb.name, 'department_id', t.department_id, 'department_name', d.name, 'batch_no', t.batch_no,
  'status', t.status, 'order_done', o.kitchen_status = 'DONE', 'sent_at', t.created_at, 'ready_at', t.ready_at,
  'lines', (SELECT jsonb_agg(jsonb_build_object(
      'id', l.id, 'kind', l.line_kind, 'item_name', l.item_name, 'item_name_ur', l.item_name_ur,
      'size_name', l.size_name, 'size_name_ur', l.size_name_ur, 'quantity', l.quantity,
      'deal_name', p.item_name, 'deal_name_ur', p.item_name_ur, 'part_label', l.part_label,
      'addons', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', a.name, 'name_ur', a.name_ur) ORDER BY a.sort_order, a.name)
                          FROM pos_order_line_addon a WHERE a.line_id = l.id), '[]'::jsonb),
      'instruction', l.instruction, 'status', l.status) ORDER BY l.line_no)
    FROM pos_order_line l LEFT JOIN pos_order_line p ON p.id = l.parent_line_id WHERE l.ticket_id = t.id),
  'live_version', t.live_version::text) AS card
FROM kds_ticket t
JOIN pos_order o ON o.id = t.order_id
JOIN pos_department d ON d.id = t.department_id
LEFT JOIN pos_table tb ON tb.id = o.pos_table_id
WHERE t.branch_id = $1 AND t.status = 'NEW' AND t.department_id = $2      -- all departments: drop the last condition
ORDER BY t.created_at, t.id
LIMIT 501;
```

Use two prepared statements (one department / all departments) rather than `($2 IS NULL OR …)` [technical]. Measured (13.5): 201 open tickets of one department, p50 12.8 ms / p95 15.1 ms in the database; ~1.48 KB per 3-line card.

### 6.12 Who may do what (one table for QA)

| Action | Permission |
|---|---|
| open the POS (start data, board, order detail) | `pos.order.view` |
| take an order; add items | `pos.order.create` |
| mark Done (also forcing tickets Ready) | `pos.order.done` |
| start / close the day; list days | `pos.day.manage` |
| "not available today" | `menu.availability` (list hidden items: `menu.view`) |
| late-minutes setting | `pos.setup` |
| department board, ticket | `kds.ticket.view` (STATION: own department) |
| Ready, take back | `kds.ticket.ready` (STATION: own department) |

### 6.13 Errors (new codes; `docs/reference/ERROR-CODES.md` is generated)

| Status | Code | When |
|---|---|---|
| 400 | `IDEMPOTENCY_KEY_REQUIRED`, `INVALID_IDEMPOTENCY_KEY` | 6.1 |
| 400 | `STATION_KDS_ONLY` | matrix / override with a non-`kds.*` code for STATION |
| 400 | `STATION_DEPARTMENT_REQUIRED` | STATION user without department |
| 403 | `STATION_NOT_ALLOWED` | 4.4 (logged) |
| 404 | `POS_ORDER_NOT_FOUND`, `KDS_TICKET_NOT_FOUND`, `POS_BUSINESS_DAY_NOT_FOUND`; existing `POS_COUNTER_NOT_FOUND`, `POS_TABLE_NOT_FOUND`, `MENU_ITEM_NOT_FOUND` | unknown, other branch, other department (STATION) |
| 409 | `IDEMPOTENCY_CONFLICT` | same key, other body |
| 409 | `NO_OPEN_DAY`, `DAY_ALREADY_OPEN`, `DAY_NOT_OPEN`, `DAY_HAS_OPEN_ORDERS` | 6.4, 6.5 |
| 409 | `ITEM_NOT_AVAILABLE`, `DEAL_CHOICE_INVALID`, `MENU_CHANGED` | 6.5 |
| 409 | `COUNTER_INACTIVE`, `TABLE_INACTIVE` | 6.5 |
| 409 | `ORDER_DONE`, `ORDER_NOT_READY`, `BATCH_LIMIT` | 6.6, 6.7, 6.11 |
| 409 | `STATION_DEPARTMENT_INVALID`, `DEPARTMENT_HAS_STATION_USERS` | 5.4 |

---

## 7. Business day, order numbers, tokens

### 7.1 Business day (R-36) [DEFAULT where marked]

- A Manager or Owner (`pos.day.manage`) presses **Start day** on the POS screen (or the day list). One OPEN day per branch. Orders can be taken only while a day is OPEN (`409 NO_OPEN_DAY`).
- **Close day** (POS-2, 5.5): refused while any order of the day is not Done (the screen lists them; the cashier presses Done, with the R-39 confirmation where needed). Closing ends every department screen session. POS-5 adds its own checks and the report to the same route.
- A day may pass midnight (R-36). The POS header shows the business date of the open day; when it is not today's date the header shows "Day started on 13 Dec — close it when service ends" [DEFAULT].
- Day start / close are not live events: a POS that shows "Day not started" has a "Check again" button, and every `409 NO_OPEN_DAY` re-reads `GET /api/pos/start` [DEFAULT].

### 7.2 Order number

`pos_order_counter` per branch: 1, 2, 3 … never restarts (R-35), no gap (each number drawn is used by the order in the same transaction, checked at COMMIT; a failed request rolls back its number). Shown as "#1043". Unique per branch; the later VPS sync (ADR-0022 D-02) keeps the node id on records — not needed for POS-2 on one server [technical].

### 7.3 Token

- TAKEAWAY and DELIVERY orders get the day's next token: `pos_business_day.last_token + 1`, from 1 every day, no gap, no duplicate (R-35; POS-17: "takeaway and phone orders"; DINE_IN is identified by its table) [DEFAULT for delivery].
- Five POS sending at once: the token update locks the day row, so creates of a branch are serialised for a few milliseconds (measured: a 10-line create holds the lock ~5 ms; ≥ 150 orders per second per branch).
- Display: kitchen and board show "Token 23" (takeaway, delivery) or "Table T4" (dine-in), plus the order number small.

---

## 8. Order lines, deals, ticket split, what POS-6 gets

### 8.1 One line per cart entry (snapshot "as sold")

| Line kind | From | `unit_price` | Ticket | Kept for POS-6 / reports |
|---|---|---|---|---|
| ITEM | a cart ITEM line | the size's price | its item's department, this batch | `menu_item_id`, `menu_item_size_id`, `department_id`, `quantity`, add-on rows (`addon_id`, price), `ready_seq` |
| DEAL | a cart DEAL line | the deal's one size price | none (`department_id` null) | `menu_item_id` (deal), `menu_item_size_id` (deal's size) — no recipe of its own (R-87) |
| DEAL_PART | each `parts[]` entry | 0 (R-17: a choice never changes the deal price) | the option item's department, this batch | as ITEM, plus `parent_line_id` (the DEAL line), `deal_part_id`, `part_label` |

Names (`item_name`, `item_name_ur`, `size_name`, `size_name_ur`, add-on `name`, `name_ur`) are copied at send time so tickets, receipts and reports show what was sold even after the menu changes; a price change after Send never changes the order (R-16, acceptance 10). `line_total = (unit_price + addons_unit_total) × quantity`; the order total is the sum (deal parts contribute only their add-ons).

### 8.2 Deal expansion (R-13, R-17, R-23)

For a cart DEAL line with quantity *q*:

- every **active part** of the deal must appear in `parts` (`MISSING_PART` otherwise); a `part_id` that is not an active part of this deal → `UNKNOWN_PART`;
- FIXED part (quantity *k*): entries with its one option; Σ quantity = *k × q*;
- CHOICE part (quantity *k*): one or more entries, each `size_id` an **offered** option of that part (`NOT_AN_OPTION`; an option whose item is unavailable is not offered — POS-1 5.3.1); Σ quantity = *k × q* (`QUANTITY_MISMATCH`). Example: 2 × "Deal 1" with "Drink ×2" → 4 drinks, e.g. 3 Pepsi + 1 7up [DEFAULT: a choice may be split across options];
- several entries may name the same option (e.g. one pizza with extra cheese and one without);
- each entry becomes one DEAL_PART line with its own add-ons (only add-on groups of the option's item, each once, ≤ 10) and instruction.

### 8.3 Ticket split

Within one batch, the lines (ITEM and DEAL_PART) are grouped by `department_id`; each group is one `kds_ticket` (order, department, batch). Example: 2 × Pizza Medium + 1 × Deal 1 (Medium pizza, Pepsi, 7up) + 1 × Mango juice → batch 1: **Pizza** ticket (Pizza Medium ×2 with Extra cheese, "No onion"; Deal 1 · Medium pizza ×1), **Cold drinks** ticket (Deal 1 · Drink: Pepsi ×1, 7up ×1), **Juice** ticket (Mango ×1); the board shows "0 of 3 ready". Adding a Pepsi later → batch 2: one new Cold drinks ticket with only the Pepsi ("Added items"), the board "2 of 4 ready" etc. A department with no lines in a batch gets no ticket; the Upper Kitchen is not a POS department and never gets one (R-22).

### 8.4 Order of lines and tickets

`line_no` runs 1, 2, 3 … over the whole order (batch 2 continues); a DEAL line comes right before its parts. Tickets list lines in `line_no` order.

### 8.5 What POS-6 will use (no change needed later)

POS-6 deducts at Ready per line (R-85, R-88): the key is **(order line id, `ready_seq`)** — `ready_seq` grows by exactly one at every NEW → READY (DB guard), and a take-back keeps it, so "deduct once per (line, ready_seq)" and "reverse the last open deduction of a line" are exact. The line carries the size, the add-on ids and the department (whose stock location POS-6 links). Hand-over Ready (R-39) is a Ready like any other (`kds_ticket_audit` HANDOVER_READY tells them apart). POS-6 decides whether Inventory's contract is called inside the Ready transaction (2.4 Ready step 3) or through the outbox.

---

## 9. Live data

### 9.1 Types

| Type | Row (`fields`, strict zod schema) | `entity_key` | Scope | View permission |
|---|---|---|---|---|
| `POS_ORDER` | `PosOrderRow` (6.2) | order id | branch | `pos.order.view` |
| `KDS_TICKET` | `KdsTicket` (6.2), no price / phone / address / customer name | ticket id | **department** (`data_change.department_id`) | `kds.ticket.view` |

`MENU` (POS-1) carries "not available today" changes. No stored notifications: tickets and "order ready" are live data plus a sound (plan C.0.4).

### 9.2 Who receives what (`src/platform/live/visibility.ts`)

- `LIVE_TOPICS` += `POS_ORDER`, `KDS_TICKET`; `TOPIC_PERMISSION.POS_ORDER = 'pos.order.view'`, `KDS_TICKET = 'kds.ticket.view'`.
- `LiveChange` gains `department_id: string | null`; `PgLiveDataSource.changesSince` selects `department_id`.
- `canSeeChange` — new first rule, failing closed:

```ts
if (context.role === 'STATION') {
  return change.type === 'KDS_TICKET' && !!context.posDepartmentId && change.department_id === context.posDepartmentId
      && change.branch_id === context.branchId && !!context.permissions?.has(change.view_permission);
}
```

  then the existing branch / permission / Kitchen rules. A Kitchen user (ADR-0019) never receives POS_ORDER or KDS_TICKET (no location → fails closed) [DEFAULT, 15 O-17]. A BULK row has no department, so a STATION never receives a `data_reset` from an import.
- `acceptedTopics` for STATION: only `KDS_TICKET` (any other asked topic is dropped).
- Identity changes: a STATION's role or department change revokes its sessions (5.2) → `revoked` on its stream; `recheckSession` re-reads `posDepartmentId`.

### 9.3 Writing (`src/platform/outbox/data-change-writer.ts`)

New function `appendPosChanges(client, branchId, { orders: PosOrderRow[], tickets: KdsTicket[] })`, called once at the end of every transaction of 2.4 that changes an order or a ticket (create, add items, Ready, take back, Done). ONE named statement, the pattern of `appendDataChanges`: refuses records the transaction has not locked or inserted (`LockedRecordType` gains `POS_ORDER`, `KDS_TICKET`; repositories mark them), bumps `live_version` (`nextval('outbox_entity_seq')`, `FOR UPDATE NOWAIT` backstop), draws the seqs from `data_change_cursor`, upserts the rows (KDS_TICKET with `department_id`, `location_ids '{}'`), `pg_notify('data_change', branch)`; returns the new versions, which the answer carries. Rows are built from the save's own data (no list query); a test compares them with 6.3 / 6.11's statements for every route.

| Action | POS_ORDER | KDS_TICKET |
|---|---|---|
| create | the order | each new ticket |
| add items | the order | each new ticket |
| Ready / take back | the order (n of m, status) | the ticket |
| Done | the order | **every** ticket of the order (`order_done: true`, so screens drop them from "Ready / take back") |

### 9.4 The 1 KB `fields` limit — measured and decided

- **POS_ORDER** stays under 1 KB: the worst case with every text at its maximum length in 3-byte characters measured **966 bytes** (2026-12-10). POS-3 / POS-4 must re-measure before adding bill or rider fields.
- **KDS_TICKET** does not fit: a 3-line Pizza ticket with Urdu names, one add-on and an instruction measured **1 477 bytes** (about 470 bytes per line). Decision: the migration raises the limit **for KDS_TICKET only to 16 KB** (≈ 30 typical lines), so a department screen opens with one request and then **only receives events** (plan acceptance 11) — no read per ticket. If a card would exceed 16 000 bytes (an unusual ticket with very long texts), the writer sends the card **without lines** (`lines: null, lines_omitted: true`) and the screen reads that one ticket (`GET /api/kds/tickets/:id`); the 1-second target holds either way. Memory: `LIVE_RING_SIZE` 2 000 × typical 2 KB ≈ 4 MB per branch and process (worst 32 MB) [technical].

### 9.5 Catch-up, reconnect, sound, "n of m"

- Screens open the stream **before** their first read and apply events with `live_version` (drop not newer), so nothing between the read and the stream is lost.
- After a cut, `Last-Event-ID` gives each changed ticket / order once at its latest version (`LIVE_CATCH_UP_LIMIT` 500); beyond it a `data_reset` makes the screen read its board again (one request). Plan acceptance 11: cut 30 s while orders are sent → no ticket missing.
- **Sound, department screen:** a KDS_TICKET with `status NEW` whose id the screen has not shown before → one sound (several in one burst → one sound) [technical]. Not for the initial board.
- **Sound, POS:** a POS_ORDER that the board knew as IN_KITCHEN arriving as READY → one sound and the row moves to "Ready" (R-38). Not on initial load.
- **"n of m ready"** = `tickets_ready` of `tickets_total` (tickets, not departments: an added batch adds a ticket) [DEFAULT].
- Data events never touch the session (live contract). Every app stream asks for all topics (`lib/live.ts`), so a Manager's open ERP also receives KDS_TICKET events; on the LAN this is a few KB per order [technical].
- `live-data-events-contract.md` gets the two rows of 9.1, the department scope and the 16 KB exception in the same change.

---

## 10. Audit (same transaction as the change)

| Change | Row | Content |
|---|---|---|
| order create | `pos_order_audit` ORDER / CREATE | `after_data`: `{ order_number, token_no, order_type, table, counter, items_total, lines: [{ line_no, kind, size_id, quantity, unit_price, addon_ids }] }` (no phone / address in the audit body) |
| add items | ORDER / ADD_LINES | `before_data { items_total, last_batch_no }` → `after_data { items_total, last_batch_no, lines: […new] }` |
| done | ORDER / DONE | `before_data { kitchen_status }` → `{ kitchen_status: 'DONE', forced_ticket_ids }` |
| day start / close | DAY / DAY_START, DAY_CLOSE | the day row; close adds `station_sessions_ended` |
| setting | SETTING / UPDATE | old → new `late_after_minutes` |
| Ready, take back, hand-over Ready | `kds_ticket_audit` READY / RECALL / HANDOVER_READY | ticket, order, `line_ids`, actor, role, session |
| availability | `menu_audit` ITEM / UPDATE (POS-1 table) | `{ available }` → `{ available }` |
| refused STATION request; day-close session end | `identity_audit` | 4.4, 5.6 |

Common: `actor_id`, `actor_role` (role at that time), `session_id`, database time. No API reads these audits in POS-2.

---

## 11. Frontend

### 11.1 Files and routes (all lazy, `src/app/routes.ts` pattern)

| Route / file | Screen | Chunk | Visible with |
|---|---|---|---|
| `/pos` — `src/features/pos/order/PosPage.tsx` | POS selling screen + order board | `posOrder` | `pos.order.view` (selling needs `pos.order.create`) |
| `/pos/days` — `src/features/pos/order/DaysPage.tsx` | business days list, start / close | `posOrder` | `pos.day.manage` |
| `/kds` — `src/features/kitchen-screen/KdsPage.tsx` | All departments view (department chips) | `kds` | `kds.ticket.view`, not STATION |
| STATION app — `src/features/kitchen-screen/StationApp.tsx` | the department screen, full screen, no AppShell | `kds` | role `STATION` |

- Navigation: section **"POS"**: "Counter" (`/pos`), "Kitchen screens" (`/kds`), "Business days" (`/pos/days`), "POS setup" (POS-1; hidden for the CASHIER role, POS-1 O-5). A Cashier lands on `/pos` (first allowed screen). `/pos` opens with the sidebar collapsed.
- `App.tsx` `AuthGate`: role `STATION` (and no `must_change_password`) → `<StationApp/>` at every URL — no `AppShell`, no `NotificationsProvider` (no bell, no notification list requests), no `usePushSync` (no push routes): it calls only the routes of 4.4.
- Shared files: `src/features/pos/types.ts` gets 6.2's POS shapes; `src/features/kitchen-screen/types.ts` gets `KdsTicket`, `KdsTicketLine`, `KdsBoard`; `src/lib/live.ts` `LIVE_TOPICS` += `POS_ORDER`, `KDS_TICKET`; `src/lib/auth-types.ts` `Role` += `CASHIER`, `STATION`, `UserBasics.pos_department`.

### 11.2 POS selling screen (`/pos`)

- **First load:** `GET /api/pos/start` + the menu cache (`readSellingMenu()`, POS-1 `menu-cache.ts`; usually `304`). The counter is chosen once per device (dialog listing `counters`; kept in `localStorage` `pos.counter_id`; a switched-off counter asks again) [DEFAULT until POS-3's shift].
- **Layout (touch first, keyboard works):** left: categories (from the menu); centre: item tiles (name, Urdu name, "from" price; search box filters the cached menu locally); right: the **cart** and the order type. Tiles ≥ 64 px high.
- **Cart = browser only, no request** while building. Tap an item with one size and no add-on groups → added (quantity 1; tapping again adds 1). Otherwise a sheet: size buttons, add-on chips (each once; price shown), instruction field (≤ 140, plain text), quantity stepper, "Add". Deals: a sheet with each part — FIXED shown, CHOICE as option buttons with per-option steppers until Σ = part quantity × deal quantity; optional add-ons and instruction per part entry. Cart lines show name, size, add-ons, instruction, quantity stepper, line total; remove with ✕ (R-37: free before Send). Totals computed with `money.ts` (string / BigInt paisa, never floats).
- **Order type:** tabs Takeaway (default; optional name and phone) · Dine-in (table grid from `tables`, required) · Delivery (name, phone, address required). Validation before Send.
- **Send:** one `POST /api/pos/orders` with `Idempotency-Key` (11.7). Button shows pending at once; on `201`: the cart clears, a toast "Token 23 · #1043 sent" (dine-in: "Table T4 · #1043"), the order appears in "In kitchen" from the answer (no list reload). `409 MENU_CHANGED`: read the menu again, recompute, mark changed lines ("Price changed: 1,200 → 1,250"), keep the cart, new key, cashier sends again. `409 ITEM_NOT_AVAILABLE`: mark those lines red "Not available today", Send disabled until removed. `409 NO_OPEN_DAY`: re-read start, show "Day not started".
- **Menu changes while the screen is open:** the cache re-reads on `MENU` (≤ 1 s). Cart lines whose size / add-on / deal option is no longer in the menu turn red ("Not available") and block Send; prices in the cart are recomputed and changed lines are marked (the cashier sees it before Send).
- **Availability panel** (`menu.availability`): a button "Not available today" opens a list: the menu's items with a switch (switching off calls 6.9) and a "Hidden today" tab from `GET /api/pos/menu/items?available=false&active=true` to switch back.
- **Add items to a sent order:** from the order detail "Add items" → the cart switches to "Adding to #1043" (type / table / customer fixed); Send calls 6.6.
- **Start / close day** (`pos.day.manage`): shown in the POS header menu and on `/pos/days`; close lists blocking orders from `409 DAY_HAS_OPEN_ORDERS` with a Done button each; the close dialog says "All department screens will be signed out".

### 11.3 Order board (on the POS screen)

- Tabs **In kitchen** (n) · **Ready** (n) · **Done** (paged, newest first, `GET /api/pos/orders?state=DONE`). Initial In kitchen / Ready from `start.board`. Rows: token or table (large), type badge, customer name, "1 of 3 ready" chips, minutes since sent (from `server_time` offset), total.
- Live: `useLiveRows('POS_ORDER')` — a newer row replaces / moves between tabs; a new row of the open day is inserted at its place; READY arrival → sound + highlight for 10 s. `data_reset` → one `GET /api/pos/start` (debounced 500 ms).
- **Order detail** (drawer, `GET /api/pos/orders/:id`, refetched 300 ms after a newer POS_ORDER event while open): lines by batch with ticket status per department, totals, Add items, **Done** (if not all Ready: confirmation "Pizza is not marked Ready. Hand over anyway?" → `confirm_not_ready: true`), **Print kitchen slip** per ticket — the department slip fallback (R-27): `window.print()` with a slip layout (80 mm; token / table, department, lines with size, add-ons, instruction; **no prices**), no server call [DEFAULT: POS-3 adds silent kiosk printing].

### 11.4 Department screen (STATION app and `/kds`)

- **First load:** open the stream (`startNotificationStream` with `topics: ['KDS_TICKET']`), then `GET /api/kds/board` (one request); afterwards only events. A STATION sees its department name in the header; `/kds` shows department chips (All · Pizza · …) and the department name on each card.
- **Cards** (oldest first, wrapping grid, large): header with **Token 23** / **Table T4** / **Delivery 17** (very large), order number small, "Added items" badge when `batch_no > 1`, a timer "12 min" (updated every 15 s from `sent_at` and the server-time offset); **late colour** (header red) when minutes ≥ `late_after_minutes`. Lines: quantity × name — Urdu name large when present, English below — size (hidden when it is "Regular"), deal name and part label ("Deal 1 · Drink"), add-ons "+ Extra cheese", instruction in a yellow box. **No prices** (the types have none).
- **Ready:** tap a line → that line Ready (tick, greyed); big **READY** button at the bottom of the card → whole ticket. Optimistic: the card changes at once (pending style), reverts with a message if the server refuses [technical: not money, ADR-0021 D-01.5 allows it]. A ticket that becomes Ready leaves the grid and goes to the **Ready strip** (last 10, newest first) with **Undo** (take back, 6.11 recall) on each, until its order is Done (`order_done`).
- **Touch targets** ≥ 56 px, high contrast, font ≥ 20 px for lines, 40 px for token / table; `dir="rtl" lang="ur"` on Urdu text; the POS-1 Urdu font stack (no font file).
- **Sound:** a short beep generated with the Web Audio API (no audio file) for each new ticket burst. Browsers allow sound only after a tap: after login a full-screen "Tap to start" overlay switches sound on (and requests full screen); a speaker icon shows sound on / off.
- **Connection state:** header dot **Live** (green) / **Reconnecting…** (amber); after 10 s without a connection a full-width red bar "NOT CONNECTED — new orders will not appear. Check the network." On reconnect: catch-up by `Last-Event-ID`; `data_reset` → read the board again; when the stream closes with `reauth` the app refreshes the token and reconnects (no visible break).
- **Never sleep:** the Screen Wake Lock API works only on HTTPS / localhost, not on the restaurant's plain-HTTP network (ADR-0022), so the device itself must be set never to sleep and never to lock (owner's setup, plan D.3 / D.5). The app requests a wake lock only where the browser offers it.
- **Sign out** on the STATION app is behind a 2-second press on the department name (so a cook does not sign out by accident) [DEFAULT].
- Cancelled lines: a line with `status: 'CANCELLED'` (from POS-5) is drawn struck through; POS-2 never sends one and shows no "Seen" button (12.3).

### 11.5 Users and matrix screens

- User form: role options add "Cashier" and "Department screen"; for "Department screen" a required **Department** select (`GET /api/pos/departments?active=true&limit=500`, an Owner has the code) and the hint "One login per screen. It stays signed in until day close, an Owner ends it, or 16 hours." Changing a department screen's role or department warns "Its screen will be signed out."
- Users list: department name for department screens; the sessions panel shows the class "Department screen" and its end time.
- Roles & permissions: two new columns (Cashier, Department screen); non-`kds.*` cells of the Department screen column disabled with the hint of 4.3.

### 11.6 States, errors, messages

`LoadingState` on first load only; live reloads keep rows; `ErrorState` with Retry; `403` → `NoAccessState`. Messages per code in `src/features/pos/messages.ts` (POS-1 file, extended) and `src/features/kitchen-screen/messages.ts`.

### 11.7 Idempotency key on the POS

`newIdempotencyKey()` from `src/features/stock/receiving/idempotency.ts` (works on plain HTTP). One key per cart, made at the first Send, kept while the cart is unchanged; a network error / timeout / 5xx → **Retry** sends the same body with the same key (the server answers the first result); any cart change or a 4xx answer → a new key at the next Send. The key and the body are kept in `sessionStorage` until success, so a reload during a send can retry safely [technical].

---

## 12. Ready, take back, cancellation, payment later

### 12.1 Ready and take back (A.4.3)

Per line or whole ticket (6.11); the ticket is Ready when all its lines are; the order is Ready when all its tickets are — every POS shows it within 1 s with a sound (R-38). Take back: allowed until the order is Done (no time limit) [DEFAULT]; the order returns to "In kitchen". Every action is in `kds_ticket_audit` with the screen (ADR-0023 "Har Tayyar par screen ka naam record").

### 12.2 Hand-over (R-39)

`Done` with tickets not Ready asks for confirmation and then marks their open lines Ready by the cashier (HANDOVER_READY), then Done. A Done order is final in POS-2.

### 12.3 Cancellation and "Seen" (POS-5)

POS-2 builds **no** cancellation: nothing sent can be removed (R-37, R-70); the database refuses `CANCELLED` (line guard). What POS-2 prepares: `LineStatus` includes `CANCELLED`; the department screen draws such a line struck through; POS-5 adds the approval flow, the `CANCELLED` transition (replacing `pos_guard_order_line`), `POST /api/kds/tickets/:id/ack-cancel` and the "Seen" button, and day-close checks. Until then a wrong order is handed over / marked Done.

### 12.4 Payment later (PKQ-05 open) — POS-3 fits either answer

Orders exist without payment; `kitchen_status` is independent of money. POS-3 adds `pos_bill` / `pos_payment` linked to `pos_order.id`. If the owner chooses "takeaway pays first" ("Pay & Send"), POS-3 lets `POST /api/pos/orders` take `payments` in the same request and transaction (the order and its tickets are still created in one step, so the kitchen gets nothing before the payment is saved); if he chooses "kitchen first", the POS-2 flow stays as is and payment is a later request. Nothing in POS-2's tables or shapes has to change for either answer; the POS_ORDER row gains a bill status in POS-3 (re-measure 9.4).

---

## 13. Acceptance tests and speed

### 13.1 Already checked at the database level (this design, 2026-12-10)

On throwaway PostgreSQL 16.15 databases (all 25 migrations + 2.2; runtime role with `runtime-grants.sql` + 2.3), **as the runtime role**: day start; a takeaway order with 2 × Pizza (add-on, instruction), a deal (FIXED pizza + CHOICE Pepsi / 7up on two departments) and a juice → 3 tickets, total 4 450; Ready of one whole ticket (order stays In kitchen), one line of another (ticket stays NEW), the rest → order READY; take back → ticket NEW, order IN_KITCHEN; add items (batch 2, new Cold drinks ticket only); add items to a READY order (back to IN_KITCHEN in the same update); hand-over Done with an open line (marked Ready by the cashier); KDS_TICKET / POS_ORDER data changes; a STATION_SCREEN session (16 h) and a cashier session; touch / rotate / shorten / revoke of a STATION_SCREEN session; day close ending the station sessions; next day: token 1 again, order numbers 2, 3 (delivery, dine-in without token); a department change of a STATION user after its sessions were ended. **88 refusals:** STATION without department, other roles with one, other-branch department; department switched off with station users; STATION role row / override with a non-`kds.*` code; user turned STATION with such an override (at COMMIT); STATION session of class STANDARD, cashier session STATION_SCREEN, > 16 h, approval phone at insert, revoked session changed, absolute extended, class left; role / department change with an open session (both directions); second open day; day inserted CLOSED (grant); close with open orders; closed day reopened; token +2; token drawn but unused; order number drawn unused / +2; day deleted (owner); order in a closed day; dine-in without table; delivery without address; takeaway without token; duplicate token in a day; duplicate order number; bad phone; order without lines; total ≠ lines; line price ≠ menu; line total arithmetic; line on another department's ticket; department ≠ item's; size of another item; unavailable item; line starting READY; deal part not an option; deal line without parts; deal line with a department; add-on not offered; add-on total ≠ add-ons; add-on at a wrong price; line or ticket added later outside its batch transaction; batch raised with a lower total / without lines / skipping; total changed without a batch; customer changed (owner: guard; runtime: grant); counter changed (grant); a `live_version` bump carrying another change; bump going down; order READY / DONE while a ticket is NEW; Done order / its line / its ticket changed; ticket READY with a NEW line; all lines READY but ticket left NEW (at COMMIT); Ready without `ready_seq + 1`; Ready without stamp; line → CANCELLED; line quantity / price changed (owner); DELETE / TRUNCATE / UPDATE of lines, orders, tickets, add-ons, requests, audits **as the schema owner**; duplicate / malformed idempotency key; empty `line_ids`; audit rows with role STATION where not allowed (order audit, menu audit); KDS_TICKET without department, POS_ORDER with one; POS_ORDER > 1 KB; KDS_TICKET > 16 KB; a key's department changed. **Concurrency:** 5 parallel writers × 20 takeaway orders → tokens 1 … 101 and order numbers 1 … 103, no gap, no duplicate. **Down:** refused with data; on a database without POS-2 data it restores the exact previous schema; Up again works. These become the backend's integration tests (B-DB).

### 13.2 Backend tests (vitest; integration against `TEST_DATABASE_URL` in a per-run schema, as the existing `*-postgres.test.ts`)

| Plan point | Tests |
|---|---|
| 1 department split | order with lines of two departments → one ticket each; a stream of a STATION of department A receives only A's KDS_TICKET within 1 s of COMMIT; department B's STATION, a Kitchen user, a Cashier (no `kds.*`) receive no KDS_TICKET; the all-departments Manager stream receives both |
| 2 line content | size, add-ons, instruction appear exactly on the card; a contract test over every KDS answer and event: no key named `*price*`, `*total*`, `customer_phone`, `delivery_address`, `customer_name` |
| 3 deal | parts on their departments' tickets; one deal price on the order; FIXED / CHOICE rules: missing part, unknown part, not an option, wrong sums → `409 DEAL_CHOICE_INVALID`, nothing saved; split choice 3 + 1 accepted; add-on on a part adds its price |
| 4 add items | new batch = new tickets with only the new lines; earlier tickets and their `live_version` unchanged; READY order → IN_KITCHEN; DONE order → `409 ORDER_DONE` |
| 5 Ready | per line / per ticket; ticket and order status follow; take back; POS_ORDER `tickets_ready` changes; open POS stream receives READY within 1 s; Done order → `409`; double Ready → `200`, no event |
| 6 STATION | every registered route answered for a STATION context: allowed list OK, all others `403 STATION_NOT_ALLOWED` + one `identity_audit` row; other department's ticket → `404` (+ log when it exists); board with another `department_id` → `403`; `effectivePermissions('STATION', …)` drops non-`kds.*`; matrix PUT / override with a non-`kds.*` code → `400 STATION_KDS_ONLY`; change-password allowed only while must-change; login gives `STATION_SCREEN` with absolute = 16 h (and the setting lower), idle = absolute; no idle logout after 31 min (clock seam); refused after 16 h; Owner revoke ends it and closes its stream; role / department change ends it; day close ends it (`DAY_CLOSED`, identity audit, stream `revoked`) |
| 7 retry and tokens | same key twice → one order, second answer `Idempotent-Replay: true`; same key other body → `409`; five concurrent creates (`Promise.all` on five pool clients) → tokens and numbers contiguous; delivery gets a token, dine-in none |
| 8 day | start → tokens from 1; second start → `409 DAY_ALREADY_OPEN`; close with an open order → `409 DAY_HAS_OPEN_ORDERS` (list); close → next day's first token 1, order number continues; no day → `409 NO_OPEN_DAY` |
| 9 availability | PATCH → `MENU` event ≤ 1 s, item gone from `GET /api/pos/menu`; an order with it → `409 ITEM_NOT_AVAILABLE`; back on → sellable; `GET /api/pos/menu/items?available=false` |
| 10 price kept | price changed after Send → order and its lines unchanged; a cart with the old price → `409 MENU_CHANGED` with the line and the new total |
| Done (R-39) | all Ready → DONE; not Ready → `409 ORDER_NOT_READY`; with confirm → lines Ready by the cashier, HANDOVER_READY audit, DONE, every ticket's KDS_TICKET with `order_done` |
| Audit | every route writes exactly the rows of section 10 in its transaction (a forced failure after the audit leaves nothing) |
| Live rows | for every route the event row equals the read API's row (6.3 / 6.8 / 6.11 statements); KDS_TICKET > 16 000 bytes → `lines_omitted`; POS_ORDER worst case ≤ 1 024 bytes |
| Branch | other branch's ids → 404 on every `:id` route |

### 13.3 Frontend tests — POS (vitest + Testing Library, `fetch` stubbed)

Cart building makes **no request** (assert fetch not called) for items, sizes, add-ons, deals; deal sheet enforces FIXED / CHOICE sums; Send sends one `POST` with `Idempotency-Key` and `expected_*`; network error → Retry reuses the key and body; cart change → new key; `409 MENU_CHANGED` re-reads the menu once and marks lines; `409 ITEM_NOT_AVAILABLE` marks lines and blocks Send; MENU event making a cart item unavailable blocks Send; order-type validation (dine-in table, delivery fields); board: POS_ORDER event moves a row to Ready with one sound call (audio stubbed), not on initial load; `data_reset` → one start request; Done with not-ready confirmation sends `confirm_not_ready`; slip print renders no price; Cashier nav: Counter visible, POS setup hidden; availability panel calls 6.9.

### 13.4 Frontend tests — KDS

STATION role renders `StationApp` (no AppShell, no notifications or push requests: assert the only requests are `/api/auth/*`, the stream and `/api/kds/*`); stream opened with `X-Live-Topics: KDS_TICKET` before the board request; an event older than the board row is ignored; a new NEW ticket → card appears with one sound; READY tap → optimistic, reverted on error; Undo calls recall; `order_done` removes the card from the Ready strip; `lines_omitted` → one `GET /api/kds/tickets/:id`; late colour at `late_after_minutes` (fake timers); "NOT CONNECTED" bar after 10 s down and gone on reconnect; `data_reset` → one board request; Urdu lines have `dir="rtl"`; no price text anywhere (snapshot of a card).

### 13.5 Speed (ADR-0021 D-03; QA states the data volume)

Database part measured here (2026-12-10, PostgreSQL 16.15, localhost, `pgbench`, 400 runs each):

| Check | Measured in the database | Target (end to end) |
|---|---|---|
| create a 10-line order on 3 departments, incl. all triggers and deferred checks, audit, request, bumps | p50 5.7 ms, p95 7.5 ms | Send answers < 200 ms p95 (HTTP, localhost) |
| Ready of a 4-line ticket incl. order status, audit, bumps | p50 3.6 ms, p95 5.1 ms | Ready shown < 300 ms after the tap; event on other screens < 1 s |
| department board with 201 open tickets (one department; 3 lines each with Urdu, add-on, instruction) | p50 12.8 ms, p95 15.1 ms; 297 KB JSON before compression | department screen opens with one request < 200 ms p95; ≤ 2 s warm |
| POS board, 501 open orders | p50 5.5 ms, p95 7.5 ms (≈ 450 bytes per row) | `GET /api/pos/start` < 200 ms p95 |

QA measures end to end with at least: 200 open tickets in one department (and 500 in the branch), 1 500 orders in the day, the POS-1 menu volume (400 items + deals); **send order → ticket on the department screen < 1 s** (two browsers, LAN or localhost, 20 sends, p95); POS first load warm < 2 s; the 30-second cut test of 9.5; adding to the cart makes no request.

---

## 14. Parallel build split

All agents work from this file only; a change to a shape here needs the Master. File ownership avoids two agents editing one file.

**Backend (branch `feat/pos-2-backend`)**

1. Migration `202612130010_pos_orders_kds.sql` = 2.2 verbatim; grants 2.3 appended to `scripts/runtime-grants.sql`.
2. Identity: roles, `pos_department_id` in create / patch / `UserBasics`, `ROLES`, `EDITABLE_ROLES`, permission catalog (4.2), effective-permission filter, matrix / override `STATION_KDS_ONLY`, session class at login / refresh / touch (5.2), `AUTH_STATION_MAX_HOURS`, change-password rule, role / department change revokes, `AuthContext.sessionId` / `posDepartmentId`, `station-sessions.ts` (5.6), the route guard hook (4.4) in `app.ts`, POS-1 department deactivation check.
3. POS: `src/pos/` order and KDS services, repositories, schemas, the menu-read statement, routes of 6.3 – 6.11 (registered in `register-pos.ts` or a new `register-pos-orders.ts`), `available` filter on the POS-1 items list.
4. Platform: `appendPosChanges`, `LockedRecordType`, `LIVE_TOPICS`, `TOPIC_PERMISSION`, `canSeeChange`, `acceptedTopics`, `LiveChange.department_id`, `PgLiveDataSource`; `live-data-events-contract.md` rows.
5. Tests of 13.2; speed run; `npm run db:reference`; `typecheck`, `lint`, `test`. `.env.example`.

**Frontend-POS (branch `feat/pos-2-frontend-pos`)** — owns every shared frontend file

1. `src/features/pos/types.ts` (6.2 POS shapes), `api.ts`, `messages.ts`, `order/…` (POS screen, board, detail, availability, days), routes / nav / breadcrumbs, `lib/live.ts` (`POS_ORDER`, `KDS_TICKET`), `lib/auth-types.ts` (roles, `pos_department`), Users form + list, Roles & permissions columns, `frontend/src/test/permissions.ts`.
2. Tests of 13.3; `typecheck`, `lint`, `test`, `build`.

**Frontend-KDS (branch `feat/pos-2-frontend-kds`)**

1. `src/features/kitchen-screen/` (types, api, messages, `StationApp`, `KdsPage`, card, sound, connection bar), the `AuthGate` STATION branch in `App.tsx` (one small block; the `/kds` route line is added by Frontend-POS with the nav).
2. Tests of 13.4; `typecheck`, `lint`, `test`, `build`.

**Stubs until the backend is merged:** tests stub `fetch` with `src/features/catalog-settings/__tests__/fetch-routes.ts` and typed fixtures that satisfy the types (no MSW, nothing fake in the bundle); live events with `dispatchLiveData` / `dispatchLiveReset`.

**Merge order:** backend → Frontend-POS → Frontend-KDS. QA and Security / Review per AGENTS.md on each; **the Security / Review design check of the STATION role guard and the session class (ADR-0023 D-03) is required before POS-2 is merged.** Running the migration on `erp_local` or the restaurant server needs the owner's approval.

---

## 15. Open points (each with the default used in this contract)

Items marked **Owner** are business choices the Master may want to show the owner; the rest are technical or follow an approved rule.

| # | Point | Default used | Who |
|---|---|---|---|
| O-1 | What "day close" is before POS-5 | A plain **Close day** in POS-2 (refused while an order is not Done) that ends every department-screen session; no timed auto-close (5.5, 7.1). POS-5 adds its checks and the report | **Owner** (confirms the ADR-0023 point 1 timing) |
| O-2 | Who starts and closes the day | `pos.day.manage`: Owner, Manager. If no Manager is present at opening, an Owner can give it to the Cashier role on the matrix | **Owner** |
| O-3 | Tokens for delivery | Takeaway **and delivery** get the daily token (POS-17 "phone orders"); dine-in uses the table | **Owner** |
| O-4 | Department screens after day close | Signed out (owner's PKQ-04 option text); a Manager logs each screen in before service | **Owner** (operational consequence) |
| O-5 | Customer name on department screens | Not shown (ADR-0023 excludes phone and address; name also left out — the kitchen uses token / table) | Owner may want it |
| O-6 | Hand-over of an order not marked Ready (R-39) | After confirmation its open lines count as Ready by the cashier — and from POS-6 that is when their stock goes down | **Owner** |
| O-7 | Take back time limit | Until the order is Done | Master |
| O-8 | Splitting a deal choice across options (3 Pepsi + 1 7up in 2 deals) | Allowed | Master |
| O-9 | Editing customer name / phone / address or table after Send | Not possible in POS-2 (fixed by the guard); a later slice may add an audited edit | **Owner** |
| O-10 | Several open dine-in orders on one table | Allowed; no table occupancy until the Waiter app | Master |
| O-11 | "n of m ready" counts tickets (an added batch adds one) | As stated | Master |
| O-12 | Late minutes: one setting per branch (15), changed with `pos.setup`, not live | As stated | Master |
| O-13 | `pos.order.done` as a new code; take-back under `kds.ticket.ready` | As stated (R-05) | Master |
| O-14 | Manager has `kds.ticket.ready` (can press Ready on the All departments view) | Yes, by ADR-0015's Manager rule; stamped with the Manager | Master |
| O-15 | Counter chosen per device until POS-3 shifts | `localStorage` on each POS PC | Master |
| O-16 | Day start / close not live on other POS screens | "Check again" button; `NO_OPEN_DAY` re-reads | Master |
| O-17 | Kitchen role (ADR-0019) given `kds.*` / `pos.*` codes | API works, but its live events fail closed (no location); use a Department screen or Manager login | Master |
| O-18 | KDS_TICKET 16 KB exception; `lines_omitted` fallback; POS_ORDER 966 bytes worst case | As stated (9.4); POS-3 re-measures | Master |
| O-19 | Wake lock impossible on plain HTTP | Devices set never to sleep (owner's setup checklist, plan D.3) | Owner arranges |
| O-20 | Sign-out on a department screen | Behind a 2-second press | Master |
| O-21 | Several business days with one date | Allowed (a mistaken close is followed by a new day) | Master |
| O-22 | Refused STATION requests are logged one row per request | As stated; a bug that repeats a call would fill the log — the frontend must call only 4.4's routes (test 13.4) | Security review |
| O-23 | `MODULE-BOUNDARIES.md` | POS-2 adds no new module dependency beyond Identity (station sessions port) and Platform; record it with the POS row | Master |
| O-24 | Instruction text | Free text ≤ 140 characters per line, no preset chips | Master |
