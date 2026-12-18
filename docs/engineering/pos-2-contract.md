# POS-2 contract: orders, department tickets, department screens, Ready (no payment)

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend-POS, Frontend-KDS). Nothing here is built yet.
Date: 2026-12-10, **revised 2026-12-11** (owner decisions of 2026-12-11 and the independent Security design review, "PASS WITH NOTES": section 0). Author: Architect / DB agent for the Master. Branch `feat/pos-2` (POS-1 code of `feat/pos-1` 056abb5 + main f118ead).
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) v0.2 (approved by the owner on 2026-12-10: Part A.3–A.6, B.3 / B.4 rules R-21 … R-39, C.0, the POS-2 section; R-85 / R-88 and the POS-6 outline for what the order lines must keep; names and columns may change, rules may not); [ADR-0023](../decisions/ADR-0023-department-screen-login-and-session.md) (STATION role, STATION_SCREEN session class: POS-2 implements it, **as updated by the owner on 2026-12-11**, section 0.1); ADR-0005; ADR-0014 (+ its approval-phone update, the pattern for a new session class); ADR-0015 (matrix); ADR-0019 D-02 (Kitchen link pattern); ADR-0021 (speed); ADR-0022 (LAN, plain HTTP); [pos-1-contract.md](pos-1-contract.md) incl. build notes 13 / 14 and the POS-1 code in `backend/src/pos`, `frontend/src/features/pos`; [live-data-events-contract.md](live-data-events-contract.md); [notifications-p1a-contract.md](notifications-p1a-contract.md); [pos-waiter-kitchen-module.md](../requirements/pos-waiter-kitchen-module.md) (POS-15 … POS-27, POS-51 … POS-54).

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 15. Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 0 Revision 2026-12-11 · 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Roles and permissions · 5 STATION login and the STATION_SCREEN session · 6 API · 7 Business day, order numbers, tokens · 8 Order lines, deals, ticket split, what POS-6 gets · 9 Live data · 10 Audit · 11 Frontend · 12 Ready, take back, cancellation, payment later · 13 Acceptance tests and speed · 14 Parallel build split · 15 Open points · 16 Build notes (backend) · 17 / 18 Build notes (frontend) · 19 Integration notes · 20 Review fixes 2026-12-11.

---

## 0. Revision 2026-12-11

### 0.1 Owner decisions 2026-12-11 (they replace the open points O-1, O-2, O-4, O-5, O-6 of the first version)

| Point | Owner's decision | Where in this contract |
|---|---|---|
| Department screen session (old O-1 / O-4, ADR-0023 D-02) | Kitchen screens log out **only themselves**: "Log out khod kren khobakhod na ho"; and confirmed they **stay logged in through day close**. So `STATION_SCREEN` has **no idle expiry, no 16-hour maximum, no revoke at day close**; `AUTH_STATION_MAX_HOURS` and the `DAY_CLOSED` revoke are gone. It ends on: own logout (2-second press), Owner "End session", password reset / change, deactivation, role or department change, refresh-token reuse (as for every login), and a new login of the same STATION user (which replaces its other screen session, security review MINOR 5) | 2.2 part 3, 5 |
| O-2 who closes the day | Owner, Manager **and Cashier** (`pos.day.manage` in the Cashier starting set). Day close still needs every order Done. Screens are not signed out, so the "sign-out button" risk of the first version is gone; the close stays audited. Remaining risk: a close in the middle of service restarts tokens at 1, so two customers of one day can hold the same token number (the order number stays unique) | 2.2 part 16, 4.1, 4.2, 7.1 |
| O-5 kitchen ticket | The ticket shows the **token number and the order type** (Delivery / Takeaway / Dine-in with the table). **No customer name, phone or address** on department screens or in `KDS_TICKET`. *Changed 2026-12-18 by PKQ-107 (Mahir 2.1): the customer name and the order taker's name are now shown; phone and address still never.* | 3.20, 6.2, 9.1 |
| O-6 hand-over without Ready | **CONFIRMED as designed.** Owner picked "Cashier confirm kar ke de sake", description: "Woh cheezen tab 'Tayyar' maani jayengi; record mein cashier ka naam. Stock bhi tab kam hoga." | 3.13, 12.2 |
| Payment (PKQ-05; POS-3, awareness only) | One **"Pay & Send"** button (payment and send to kitchen together) **and** send first, pay later | 12.4 |
| Forgotten item | A forgotten item on a **paid** takeaway becomes a **new order** (POS-3). In POS-2, adding items to an unpaid order stays as designed (6.6) | 6.6, 12.4 |

**ADR-0023 update 2026-12-11.** ADR-0023 D-02 points 1 (day close) and 3 (16-hour maximum) no longer apply, and the `AUTH_STATION_MAX_HOURS` setting is withdrawn; D-02 point 4 is extended by "a new login of the same STATION user ends its other screen session". The ADR itself is being updated in parallel on another branch; until that is merged, **this contract is the binding design** for POS-2 and the ADR-0023 text on 16 hours and day close is superseded. D-03's accepted risk grows (no maximum at all): the defences are 5.2's one-screen-per-login replacement, refresh-token reuse detection, the Owner's "End session" and the narrow reach of the role (one department's tickets).

### 0.2 Security design review (PASS WITH NOTES) — every note applied

| Note | Change |
|---|---|
| M-1 route guard broke first-login password change | 4.4 rewritten: ungated `resolveSession`, `onRequest`, non-STATION callers pass at once, must-change rules for STATION |
| MINOR 1 session insert guard | refuses `created_at` / `last_used_at` > 5 minutes in the future; a STATION_SCREEN session must have `idle_expires_at = absolute_expires_at = 'infinity'`, and only it may (2.2 part 3) |
| MINOR 2 override race | `identity_station_override_kds_only` reads the role `FOR SHARE` (race verified on PostgreSQL 16: before, both committed; now the second fails) |
| MINOR 3 Ready in another department | `pos_check_station_department` in the line and ticket guards; `kds_ticket_audit_station` CHECK and `pos_check_ticket_audit` trigger |
| MINOR 4 live-data scope | FK `data_change (department_id, branch_id)` → `pos_department`; view-permission CHECKs for KDS_TICKET / POS_ORDER; the KDS_TICKET row must match its ticket's department (trigger); `appendPosChanges` reads the department from `kds_ticket` in SQL (9.3) |
| MINOR 5 one screen per login | a STATION login revokes the user's other open screen session (`REPLACED_BY_LOGIN`) in its transaction; class from the locked current role; unique index; `verifyAccess` / refresh reject a class / role mismatch (5.2) |
| MINOR 6 log flooding | one `STATION_ACCESS_REFUSED` row per (session, route) per minute with a count; KDS write routes 10 per second per session → 429 (4.4) |
| MINOR 7 stream | a STATION stream has no notification summary and no notification pump: KDS_TICKET only (9.2) |
| MINOR 8 topics | POS_ORDER asked only on `/pos`, KDS_TICKET only on `/kds` and the STATION app (9.5); `live-data-events-contract.md` must be amended for POS_ORDER `items_total` (9.5) |
| MINOR 9 deal completeness | deferred check in `pos_check_order_state` (2.2 part 12; 3.4) |
| MINOR 11 retention | new open point O-25 for the owner (15) |

---

## 1. Scope

**In scope (plan POS-2):** roles `CASHIER` and `STATION` (ADR-0023); the `STATION_SCREEN` session class; the POS business day (start, and a plain close in POS-2 — section 7.1); the POS selling screen (order type, table or customer, items with size, add-ons, instruction, deals with choices, Send) with the cart in the browser; order number (never restarts) and daily token; adding items to a sent order (a new batch → new tickets with only the new lines, R-37); one ticket per department per batch (deal parts go to their item's department, R-23); department screens (own department only, Ready per line or ticket, take back, late colour, sound, connection state, catch-up; signed in until they sign out themselves, 5); the order board on every POS ("In kitchen" / "Ready" / "Done", "n of m ready", live, with a sound on Ready, R-38); "Done" at hand-over (R-39); "not available today" (`menu.availability`, POS-1 O-13); the department slip printed from the POS as the fallback (R-27); an "All departments" view for Manager / Owner; the department picker on the user form.

**Out of scope:** payment, bill, receipt, token slip printing, shift (POS-3; section 12.4 says how POS-3 plugs in, whatever PKQ-05 says); discounts, cancelling sent lines and the "Seen" acknowledgement (POS-5; section 12.3); day close checks of shifts / payments / approvals and the day report (POS-5); riders (POS-4); Waiter app; halls and table map, table occupancy; customer display; kitchen printers; **any stock effect** (POS-6 adds the stock effect of Ready, R-85; section 8.5 lists what POS-2 keeps for it); any read or write of an Inventory table.

**Module:** POS (`backend/src/pos/`; frontend `src/features/pos/` and `src/features/kitchen-screen/`, plan C.0.1). Identity changes (roles, session class, user form, route guard) are in `backend/src/identity/` and `src/auth/`, authorised by ADR-0023. Platform changes (live types, department scope) in `backend/src/platform/` and `src/notifications/application/stream-hub.ts`. Nothing from Inventory is read or written.

---

## 2. Database

### 2.1 Tables (summary)

| Table | Purpose | Key rules |
|---|---|---|
| `app_user` (changed) | roles `CASHIER`, `STATION`; `pos_department_id` | set **iff** role `STATION`; same branch (composite FK); an active STATION user needs an active department; a change of role to / from STATION or of the department must end every open session of the user in the same transaction (deferred) |
| `user_session` (changed) | class `STATION_SCREEN`; revoke reasons `STATION_CHANGED`, `REPLACED_BY_LOGIN` | set at INSERT only, only and always for a STATION user; never entered or left by UPDATE; idle and absolute expiry `'infinity'` (only revocation ends it); at most one open per user; no session starts > 5 min in the future |
| `role_permission` / `user_permission_override` (changed) | STATION rows / overrides | only `kds.*` codes for STATION (check / trigger) |
| `pos_setting` | one row per branch: `late_after_minutes` (default 15, R-26) | never deleted |
| `pos_business_day` | `business_date`, `status` OPEN / CLOSED, `last_token`, opened / closed by and at | one OPEN per branch (partial unique index); CLOSED is final; the token grows by exactly 1 per drawn token, and each drawn token is used by an order (deferred); closing refused while any order of the day is not DONE |
| `pos_order_counter` | one row per branch: `last_order_number` | starts at 1, grows by exactly 1; each number is used by an order (deferred) — no gap, never restarts |
| `pos_order` | order header: number, day, token, type, table / customer, counter, taker, `items_total`, `last_batch_no`, `kitchen_status` IN_KITCHEN / READY / DONE, `live_version` | guarded: fixed columns; the total changes only with a new batch and never goes down; status machine; DONE final; bump-only `live_version`; never deleted |
| `kds_ticket` | one per (order, department, batch) | starts NEW; NEW ↔ READY, decided by its lines (deferred); written only in the transaction of its batch; frozen when the order is DONE |
| `pos_order_line` | ITEM / DEAL / DEAL_PART lines, as sold (names, prices, ids, department, ticket) | the menu backstop at insert (active, available, price = menu price, department = item's, deal part = active option); every active part of a deal present with Σ quantity = part quantity × deal quantity (deferred, in the batch's transaction); afterwards only the kitchen status changes (NEW → READY with `ready_seq + 1`, READY → NEW); a STATION `ready_by` is of the line's department; CANCELLED is POS-5 |
| `pos_order_line_addon` | add-ons of a line, as sold | insert-only; price = menu price; only add-ons the item offers; once per line |
| `pos_order_request` | `Idempotency-Key` per (branch, user, key) → order and batch | insert-only |
| `pos_order_audit` | ORDER CREATE / ADD_LINES / DONE, DAY DAY_START / DAY_CLOSE, SETTING UPDATE | append-only; actor, role, session |
| `kds_ticket_audit` | READY / RECALL / HANDOVER_READY with the line ids | append-only; actor, role (STATION allowed), session — "every Ready stamped with the screen"; a STATION row has a session, is never HANDOVER_READY and is of the actor's own department; the ticket is of the named order |
| `data_change` (changed) | types `POS_ORDER`, `KDS_TICKET`; column `department_id` | KDS_TICKET ⇔ department set; FK to `pos_department` of the same branch; the KDS_TICKET row's department = its ticket's; view permission `kds.ticket.view` / `pos.order.view`; KDS_TICKET fields ≤ 16 KB, all others still ≤ 1 KB; a key's department never changes |

All ids are `uuid` made by the service; child rows reach their parent through composite foreign keys with `branch_id`; no row of any POS-2 table is ever deleted (triggers refuse DELETE / TRUNCATE for every role, the schema owner included). Money `numeric(14,2)`.

### 2.2 Migration `backend/migrations/202612130010_pos_orders_kds.sql` (copy exactly)

**Re-checked 2026-12-11** after the revision (PostgreSQL 16, throwaway `pos2arch_*` databases built from all 25 repo migrations + this file, `runtime-grants.sql` + 2.3 granted to a non-owner runtime role, all dropped afterwards): Up applies; the revised happy path runs as the runtime role (screen logins with `'infinity'` expiry, touch and rotation keeping it, a second login of the same screen replacing the first with `REPLACED_BY_LOGIN`, Ready / take-back audited with the screen's session, a deal part's quantity changed in the menu after Send without blocking that order's Ready and Done, a Cashier closing the day with both screen sessions still open, next day tokens from 1); **113 refusal cases** behave as commented (the 88 of the first check, the session ones adapted to the new rules, plus 27 new: session expiry / future start / second open screen session / `DAY_CLOSED` gone, Ready and ticket audit in another department, screen audit without session or as hand-over or by a non-STATION user or naming another order, data-change permission / department / unknown ticket / other-branch department (FK alone), a department change by the runtime role (no grant any more), incomplete or wrong-quantity deals at COMMIT, in a new order and in an added batch) and 3 positive controls are accepted (a screen's audit row of its own department, a KDS_TICKET change of its ticket's department, a 2 × deal split 3 Pepsi + 1 7up); the override race of MINOR 2 was run with two concurrent sessions in both orders (role change first / override first): the second transaction now fails, while the first version's trigger let both commit; Down on a database without POS-2 data restores a schema identical to the one before Up (`pg_dump -s -x`, ignoring pg_dump's random `\restrict` token), Down with data refuses, Up applies again; a 10-line create on 3 departments (pgbench, 400 runs, alternating with the first version on the same machine) was not slower than the first version. First check, 2026-12-10, of the first version:  (`pos2arch_*`, dropped afterwards) built from **all 25 repo migrations** (incl. POS-1's `202612120010`) plus this file, with `scripts/runtime-grants.sql` + 2.3 granted to a non-owner runtime role: Up applies; the happy path of section 13.1 runs as the runtime role; **88 refusal cases** behave as commented (13.1); five parallel writers × 20 orders gave tokens 1 … 101 and order numbers 1 … 103 with no gap and no duplicate; Down refuses with data and, on a database without POS-2 data, restores a schema **identical** to the one before Up (`pg_dump -s -x` diff empty); Up applies again after Down. Each migration runs in its own transaction (node-pg-migrate default; Down's `LOCK TABLE` needs it).

```sql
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
-- and the ticket belongs to the named order.
CREATE FUNCTION pos_check_ticket_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM kds_ticket t WHERE t.id = NEW.ticket_id AND t.order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'A ticket audit row names the ticket''s own order';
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
```

Notes for the backend agent:

- The trigger messages are a backstop. The service checks every rule first and answers the error codes of 6.13; a trigger message reaching a client is a bug (500), except a lost race on a unique index, which the repository maps by constraint name (`pos_business_day_one_open` → `409 DAY_ALREADY_OPEN`).
- `created_at`, `updated_at`, `opened_at`, `closed_at`, `last_batch_tx`, `occurred_at` are stamped by triggers; the API has no grant on them, nor on `ready_seq` at insert, `live_version` at insert, or `session_class` at update of a STATION session (guard).
- `'infinity'` timestamps (STATION_SCREEN sessions): node-postgres parses them as the **number** `Infinity`, and `row_to_json` gives the string `"infinity"`; both must be revived by one helper (5.2 "Reading sessions") — never call `.getTime()` on a raw session time.
- `pos_check_station_department`, `pos_check_ticket_audit` and `platform_guard_data_change_department` read `app_user` / `kds_ticket` by primary key: one index lookup per written row.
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
-- Live data: data_change.department_id is covered by the existing table-level
-- INSERT; it is never updated (the writer's upsert does not set it on conflict,
-- and the guard refuses a change), so it gets no UPDATE grant.
```

Without these grants every POS-2 write fails with a permission error. The session class is written at login only: `user_session` keeps the existing column grants (P1b) and gains only `INSERT (session_class)`; a STATION_SCREEN session's `'infinity'` expiries are written at INSERT and the statements of 5.2 leave them unchanged. `data_change` already has a table-level `INSERT` grant (it covers the new column); `outbox_entity_seq` USAGE (for `live_version`) is already granted (P1a).

### 2.4 Write order and locks (one rule per action; no deadlock between them)

Lock order everywhere: **business day row → order counter row → order row → its tickets (by id)**. Menu reads take no lock [technical]: the service validates the cart against the menu it read, and the insert triggers check the prices and availability again at insert time; a menu change committed in between (a few milliseconds) fails the transaction, which the service answers as `409 MENU_CHANGED` / `ITEM_NOT_AVAILABLE` (6.5).

| Action | Transaction steps (in this order) |
|---|---|
| **Create order** (6.5) | (1) idempotency: `pg_advisory_xact_lock(hashtextextended('pos-order:'‖branch‖':'‖user‖':'‖key, 0))`, read `pos_order_request`; replay or `409 IDEMPOTENCY_CONFLICT`; (2) read the referenced menu rows in **one** statement and validate the whole cart (no lock yet); (3) lock the day: TAKEAWAY / DELIVERY `UPDATE pos_business_day SET last_token = last_token + 1 WHERE branch_id = $1 AND status = 'OPEN' RETURNING id, last_token`; DINE_IN `SELECT id FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN' FOR UPDATE`; no row → `409 NO_OPEN_DAY`; (4) `INSERT INTO pos_order_counter AS c (branch_id, last_order_number) VALUES ($1, 1) ON CONFLICT (branch_id) DO UPDATE SET last_order_number = c.last_order_number + 1 RETURNING last_order_number`; (5) insert `pos_order` (IN_KITCHEN, `items_total` = server total); (6) insert its tickets (one per department, batch 1); (7) insert lines in `line_no` order (a DEAL line before its parts) — one multi-row `INSERT … SELECT FROM unnest(…)`; (8) add-ons (one multi-row insert); (9) `pos_order_request` (CREATE, batch 1); (10) `pos_order_audit` ORDER / CREATE; (11) live: `appendPosChanges` (9.3) with the POS_ORDER row and every KDS_TICKET card |
| **Add items** (6.6) | (1) idempotency as above; (2) read the order (branch check, `404`), validate the cart; (3) `SELECT … FROM pos_order WHERE id = $1 FOR UPDATE`; DONE → `409 ORDER_DONE`; (4) `UPDATE pos_order SET last_batch_no = last_batch_no + 1, items_total = items_total + $batch_total, kitchen_status = 'IN_KITCHEN', ready_at = NULL`; (5)–(8) tickets, lines, add-ons of the new batch (`line_no` continues after the order's highest); (9) `pos_order_request` (ADD_LINES, new batch); (10) audit ORDER / ADD_LINES; (11) live: POS_ORDER + the new tickets |
| **Ready / take back** (6.11) | (1) read the ticket (branch + department scope, `404`); (2) lock the order `FOR UPDATE`, then the ticket `FOR UPDATE`; DONE → `409 ORDER_DONE`; (3) update the chosen lines (Ready: `status='READY', ready_seq = ready_seq + 1, ready_at, ready_by`; take back: `status='NEW', ready_at = NULL, ready_by = NULL`); (4) the ticket's status if it changes; (5) the order's `kitchen_status` / `ready_at` if it changes; (6) `kds_ticket_audit`; (7) live: KDS_TICKET + POS_ORDER. Nothing to change → no write, no event, `200` with the current card |
| **Done** (6.7) | (1) lock the order; already DONE → `200` unchanged; (2) lock its tickets by id; not all READY and no `confirm_not_ready` → `409 ORDER_NOT_READY`; (3) open lines → READY (`ready_by` = the caller), their tickets → READY, one `kds_ticket_audit` HANDOVER_READY per such ticket; (4) `UPDATE pos_order SET kitchen_status='DONE', ready_at = COALESCE(ready_at, now), done_by, done_at`; (5) audit ORDER / DONE; (6) live: POS_ORDER + every ticket of the order (`order_done: true`) |
| **Day start** (6.4) | `INSERT INTO pos_setting … ON CONFLICT DO NOTHING`; insert `pos_business_day` (unique index → `409 DAY_ALREADY_OPEN`); audit DAY / DAY_START |
| **Day close** (6.4) | lock the day `FOR UPDATE`; not OPEN → `409 DAY_NOT_OPEN`; any order of the day not DONE → `409 DAY_HAS_OPEN_ORDERS`; `UPDATE … SET status = 'CLOSED', closed_by`; audit DAY / DAY_CLOSE. **No session is touched** (owner 2026-12-11: screens stay signed in through day close) |
| **Availability** (6.9) | POS-1 rule: raise the menu version first (pos-1 2.4), `UPDATE menu_item SET available`, `menu_audit` ITEM / UPDATE, `appendMenuChange` |

### 2.5 Indexes and expected sizes

Expected [technical estimate, used for the speed checks]: ≤ 1 500 orders per day, ≤ 3 tickets and ≤ 15 lines per order on average, ≤ 500 open tickets in a branch at the busiest moment (≤ 200 per department), ≤ 50 departments, ≤ 30 users. Indexes in the migration: department boards (`kds_ticket_board_idx` partial on NEW, `kds_ticket_ready_idx` partial on READY), all-departments board (`kds_ticket_open_branch_idx`), POS board (`pos_order_board_idx`, `pos_order_done_idx`, `pos_order_open_idx`), lines by order / ticket / parent / size (POS-6 reads by size), add-ons by add-on, audits by entity and branch time, one open day per branch, token unique per day, order number unique per branch, at most one open screen session per STATION user (`user_session_station_one_open`, also the lookup of the login replacement, 5.2). `user_session_refresh_history` grows by about 96 rows per day per department screen (one refresh per 15-minute access token, all day, with no expiry) and is never pruned: about 35 000 small rows per screen per year, which is fine at this size [technical, security re-review 2026-12-11].

---

## 3. Rules and where each is enforced

| # | Rule | Source | API (service, clean error) | Database backstop |
|---|---|---|---|---|
| 3.1 | Order types DINE_IN / TAKEAWAY / DELIVERY; dine-in needs a table and has no customer; delivery needs name, phone, address; takeaway may have name and phone (a phone order is takeaway or delivery) | R-32, R-34, A.3.3 | `400 VALIDATION_ERROR` | `pos_order_type_fields` |
| 3.2 | The server takes every price from the menu; the request carries only what the screen showed (`expected_*`), to detect a change | plan POS-2, R-16 | `409 MENU_CHANGED` | line / add-on insert trigger: price = current menu price |
| 3.3 | Only active, available items of an active department, active sizes and offered add-ons can be sold | R-29, POS-1 5.3.1 | `409 ITEM_NOT_AVAILABLE` | line / add-on insert trigger |
| 3.4 | A deal has one price; its parts are exactly the deal's parts; a CHOICE is one of the part's options; every active part is present and its quantity is respected (Σ part-line quantity = part quantity × deal quantity); a paid add-on on a deal part adds its own price | R-13, R-17 | `409 DEAL_CHOICE_INVALID` | deal-part insert trigger (active option of an active part of this deal); deferred `pos_check_order_state` (completeness and quantities, in the batch's own transaction — POS-6 stock depends on it); `pos_order_line_by_kind` (part price 0) |
| 3.5 | Each line goes to its item's department; each deal part to its own item's department; one ticket per (order, department, batch) | R-21, R-23 | service split (8.3) | FK `pos_order_line_ticket`, unique `kds_ticket_one_per_batch`, trigger (department = item's) |
| 3.6 | Upper Kitchen receives no tickets | R-22 | it is not a POS department; only departments with lines get tickets | — |
| 3.7 | Items added to a sent order go out as a new ticket with only the new items; earlier tickets do not change | R-37 | 6.6 | `pos_check_batch_open` (lines / tickets only with the newest batch, same transaction) |
| 3.8 | Removing a line before Send is free (browser); after Send nothing is removed in POS-2 (cancellation needs approval, POS-5) | R-37, R-70 | no route | line guard (only kitchen status changes; CANCELLED refused) |
| 3.9 | Order total = sum of its lines; a line total = (price + add-ons) × quantity; it never goes down in POS-2 | C.0.2 | server computes | `pos_order_line_total`, deferred `pos_check_order_state`, order guard |
| 3.10 | Ready per line or per ticket; the ticket is Ready when all its lines are; the order is Ready when all its tickets are | A.4.3, A.5.2 | 6.11 | deferred `pos_check_ticket_state`, `pos_check_order_state` |
| 3.11 | A Ready can be taken back while the order is not Done | A.4.3 (assumed) | `409 ORDER_DONE` | line / ticket guards |
| 3.12 | Every Ready, take-back and hand-over is stamped with the user (for a STATION: the screen), the role and the session; a screen acts only in its own department and never hands over | R-24, ADR-0023 D-01 | 10 | `kds_ticket_audit` NOT NULL actor, role; `kds_ticket_audit_station` (STATION ⇒ session, not HANDOVER_READY); `pos_check_ticket_audit`; `pos_check_station_department` on lines and tickets; `ready_by` set iff READY |
| 3.13 | "Done" with tickets not Ready asks for a confirmation and then closes them (marked Ready by the cashier; from POS-6 their stock goes down then) | R-39; owner CONFIRMED 2026-12-11 (O-6) | `409 ORDER_NOT_READY` / `confirm_not_ready` | — |
| 3.14 | A Done order never changes in POS-2 | [DEFAULT] | `409 ORDER_DONE` | order / ticket / line guards |
| 3.15 | Order number per branch, never restarts, no gap; takeaway and delivery get the day's token from 1, no gap, no duplicate | R-35, POS-17 | 7 | counter guards + deferred "drawn = used", unique indexes |
| 3.16 | One OPEN business day per branch; orders only in the OPEN day; closing refused while an order is not Done | R-36 | `409 NO_OPEN_DAY`, `DAY_ALREADY_OPEN`, `DAY_HAS_OPEN_ORDERS` | partial unique index, order insert trigger, day guard |
| 3.17 | Retried saves happen once (create and add items) | C.0.5 | `Idempotency-Key` required | `pos_order_request` primary key |
| 3.18 | Nothing is deleted; corrections are new linked rows (POS-5) | R-06 | no DELETE route | triggers |
| 3.19 | A STATION user sees and marks only its department's tickets; another department's ticket answers 404; every non-`kds.*` code is refused whatever the matrix says; every other route answers 403 and is logged (at most once per session, route and minute) | R-24, ADR-0023 D-01 | 4.4, 5 | `role_permission_station_kds_only`, override trigger (`FOR SHARE`), 3.12's backstops, `data_change` department scope (9) |
| 3.20 | A department ticket shows the token and the order type (Delivery / Takeaway / Dine-in with the table); no price, no customer name, phone or address, no stock on a department screen or in `KDS_TICKET` | ADR-0023 D-01; owner O-5, 2026-12-11 | KDS shapes have no such field (contract test 13.2) | — |
| 3.21 | No stock effect in POS-2 | R-81 (what stays), plan POS-2 | — | no column or key to Inventory |

---

## 4. Roles and permissions

### 4.1 Roles

| Role | Login | Link | Starting permissions | Start page |
|---|---|---|---|---|
| `CASHIER` (R-33) | own login per person (ADR-0005), standard session (30 min idle / 12 h) | — | `menu.view`, `pos.order.view`, `pos.order.create`, `pos.order.done`, `pos.day.manage` (owner O-2, 2026-12-11) | `/pos` |
| `STATION` (ADR-0023) | one login per department **screen**; `STATION_SCREEN` session without expiry, one open session per login (5) | `app_user.pos_department_id` (exactly this role) | `kds.ticket.view`, `kds.ticket.ready`; **never** a non-`kds.*` code | the department screen (its own app, 11.4) |

Both widen `app_user_role_check`, `role_permission_role_check` and `identity_audit_actor_role_check`; `CASHIER` also every other `actor_role` check (a Cashier may act wherever an Owner grants him a code — the ADR-0015 matrix allows any grantable code for any editable role), `STATION` only `identity_audit` and `kds_ticket_audit` (it writes nothing else). Both are added to `EDITABLE_ROLES`.

### 4.2 Permission codes

| Code | Group | Label (catalog text) | Requires | Owner-only | Starting roles |
|---|---|---|---|---|---|
| `pos.order.view` | POS orders | See the order board and orders, with prices; the POS start data (counters, tables) | — | No | Owner, Manager, Cashier |
| `pos.order.create` | POS orders | Take orders and add items to a sent order | `menu.view`, `pos.order.view` | No | Owner, Manager, Cashier |
| `pos.order.done` | POS orders | Mark an order Done at hand-over (also closes tickets not marked Ready, after a confirmation) | `pos.order.view` | No | Owner, Manager, Cashier |
| `pos.day.manage` | POS orders | Start and close the business day | `pos.order.view` | No | Owner, Manager, Cashier |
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

### 4.4 STATION route guard (deny by default; rewritten after security review M-1)

**Why rewritten.** The first version resolved the caller through the remembered *gated* provider, which throws `403 PASSWORD_CHANGE_REQUIRED` for every user with `must_change_password` — so every role's first-login password change would have broken. The guard now uses Identity's **ungated** resolver and does nothing at all for a caller who is not STATION.

**Where.** `backend/src/identity/api/station-guard.ts` exports `registerStationGuard(app, resolve, log)`; `buildApp` (`src/app.ts`) calls it **before any route is registered**, as one root **`onRequest`** hook (before body parsing: a refused request's body is never read or parsed). `resolve` is `RegisteredIdentity.resolveSession` — the memoised, **ungated** `auth.resolveAccess` of `register-identity.ts` (one `WeakMap` per request), now exported on `RegisteredIdentity`; the route's own provider later reuses the same promise, so a request still reads its session once. Apps built with an injected test `authProvider` and no identity install the guard with a test resolver of the same shape.

**Algorithm (per request):**

1. No `Authorization` header → return (the route answers as today; the stream and the lock-screen action authenticate their own way).
2. `GET /api/notifications/stream` → return **without resolving** (resolving would touch the session; the hub enforces the STATION rules itself, 9.2).
3. `session = await resolve(request)`; `null` (bad / expired token, revoked session) → return (the route answers 401). **`resolve` never throws**; if it rejects anyway (database down) the guard returns and the route fails as it would without the guard.
4. `session.user.role !== 'STATION'` → **return at once** (no other check, no log, no throw — must-change users of every other role keep today's behaviour: `/api/auth/me` and `change-password` work, the gated provider answers `403 PASSWORD_CHANGE_REQUIRED` elsewhere).
5. STATION: `route = request.routeOptions.url`; **undefined (no matching route, 404 handler) → refused** like any other route. `key = METHOD + ' ' + route` (the pattern, never the raw URL or query string).
6. `POST /api/auth/login`, `/api/auth/refresh`, `/api/auth/logout` → return (exempt; they need no access, and logout must always work).
7. `must_change_password` is true: `GET /api/auth/me` and `POST /api/auth/change-password` → return; **any other route → `403 PASSWORD_CHANGE_REQUIRED`** and the refusal is logged (step 9, reason `MUST_CHANGE_PASSWORD`).
8. Otherwise: `key` in the allowed list below → return; `POST /api/auth/change-password` → `403 STATION_NOT_ALLOWED` (only at the must-change step, ADR-0023 D-01); anything else → `403 STATION_NOT_ALLOWED`; both logged (reason `ROUTE_NOT_ALLOWED`).
9. **Log** (`identity_audit` `STATION_ACCESS_REFUSED`, actor = the STATION user, role STATION, `details { method, route, session_id, reason, refused_count }`; never the query string, body or token): **at most one row per (session, method, route) per minute** (security review MINOR 6). An in-process map keyed `session_id + key` holds `{ windowStart, suppressed }`: the first refusal of a window writes a row with `refused_count: 1 + suppressed` (the refusals swallowed since the previous row) and starts a 60-second window; refusals inside the window only increment `suppressed`. Entries older than 10 minutes are dropped on each write; the map is capped at 10 000 entries (oldest dropped first) so a flood cannot grow memory. The row is written outside any business transaction (`repository.appendAudit` on the pool); a failure to write it is logged and does not change the 403.

| Allowed for STATION (not must-change) | Note |
|---|---|
| `POST /api/auth/login`, `/api/auth/refresh`, `/api/auth/logout` | exempt (step 6) |
| `GET /api/auth/me` | |
| `GET /api/notifications/stream` | not resolved by the guard; the hub offers only `KDS_TICKET` of its department, no notifications (9.2) |
| `GET /api/kds/board`, `GET /api/kds/tickets/:id` | `department_id` absent or equal to its own; another → `403 STATION_NOT_ALLOWED` + log |
| `POST /api/kds/tickets/:id/ready`, `POST /api/kds/tickets/:id/recall` | another department's ticket → `404 KDS_TICKET_NOT_FOUND` (same answer as an unknown id; the service writes `STATION_ACCESS_REFUSED` with reason `OTHER_DEPARTMENT` when the ticket exists, through the same once-per-minute limiter) |

**Write limit on the KDS routes** (MINOR 6): `POST /api/kds/tickets/:id/ready` and `/recall` are limited **per session** (every role, not only STATION) to **10 requests per second** (in-process sliding window per session id, same pruning and cap as the log map); the 11th within a second → `429 KDS_RATE_LIMITED` with `Retry-After: 1`, no write, no audit. A cook's taps (one per line, a few per second at most) never reach it [technical].

`POST /api/auth/session/approval-phone` stays refused for STATION (step 8) and by its own rule (Owner / Manager only). New routes added later are refused for STATION unless added to this list.

**Tests (unit, `tests/unit/station-guard.test.ts`, with Fastify `inject`):** every registered route (listed from `app.printRoutes` / an `onRoute` collector) answered for a STATION context: allowed list passes, every other route `403 STATION_NOT_ALLOWED`, an unknown URL `403`; **a must-change Cashier and a must-change STATION can call `GET /api/auth/me` and `POST /api/auth/change-password`** (the regression of M-1), and a must-change STATION gets `403 PASSWORD_CHANGE_REQUIRED` on `GET /api/kds/board` (logged); a non-STATION caller is never logged and the guard reads its session once (the route's provider reuses it: one `findSessionWithUser` call per request); 70 refused calls of one route by one session within a minute write **one** row, the next minute's first refusal writes a row with `refused_count` = the swallowed ones + 1; a refused request's body is not parsed (an invalid JSON body still gets `403`, not `400`); 11 Ready calls in one second → the 11th `429`.

---

## 5. STATION login and the `STATION_SCREEN` session (ADR-0023 D-02, owner update 2026-12-11)

### 5.1 No setting, two constants

There is **no** `AUTH_STATION_MAX_HOURS` (withdrawn, 0.1); nothing is added to `identity/config.ts` or `.env.example`. `identity/domain/session-class.ts`: `SessionClass` gains `'STATION_SCREEN'`; new constants `SESSION_NEVER = new Date(8_640_000_000_000_000)` (the largest JS date: the in-memory value of a `'infinity'` expiry) and `STATION_REFRESH_COOKIE_MAX_AGE_SECONDS = 34_560_000` (400 days, the longest cookie life current browsers keep) [technical].

### 5.2 Enforcement points

The session ends **only by revocation**; no time ends it (database: `idle_expires_at = absolute_expires_at = 'infinity'`, set at insert, kept by the update guard).

| Point | Rule (code in `identity/application/auth-service.ts` unless named) |
|---|---|
| **Login** (MINOR 5) | Inside the existing login transaction, **after** `tx.lockUser(user.id)` (`FOR UPDATE`), the class is chosen from the **locked current row** (`current.role`), never from the user read before the transaction. `current.role === 'STATION'`: (1) `tx.revokeOpenStationSessions(current.id, now)` — `UPDATE user_session SET revoked_at = $2, revoked_reason = 'REPLACED_BY_LOGIN' WHERE user_id = $1 AND session_class = 'STATION_SCREEN' AND revoked_at IS NULL RETURNING id`, then per id `NOTIFY identity_changed 'session:<id>'` (the repository's `identityChanged`, delivered at COMMIT: the old screen's stream gets `revoked` within 1 s and it shows the login page) and `devices.disableForSessions` as for any revoke; one `identity_audit` `SESSIONS_REVOKED` row `{ reason: 'REPLACED_BY_LOGIN', session_ids, new_session_id }` when any was ended; (2) **then** `tx.insertSession({ …, session_class: 'STATION_SCREEN', idle_expires_at: SESSION_NEVER, absolute_expires_at: SESSION_NEVER })` (the unique index `user_session_station_one_open` refuses the reverse order). Every other role: unchanged (`STANDARD`, `insertSession` writes no class). The client never chooses the class. `NewSession` gains `session_class?: 'STATION_SCREEN'`. A STATION user with `must_change_password` still gets the class; the guard (4.4) limits it to `/me` and change-password |
| **Writing times** | `persistence/session-time.ts`: `toDbTime(d)` = `'infinity'` when `d.getTime() === SESSION_NEVER.getTime()`, else `d`; used for the session's idle / absolute parameters of `insertSession`. The rotation and touch statements never write a STATION_SCREEN expiry: `rotateRefreshToken` and `touchSession` become `… idle_expires_at = CASE WHEN session_class = 'STATION_SCREEN' THEN idle_expires_at ELSE $n END …` (so a JS value can never replace `'infinity'`; the update guard refuses it anyway) |
| **Reading times** | `fromDbTime(v)`: the number `Infinity` (node-postgres parses `infinity` so), the string `'infinity'` (`row_to_json` in `findSessionWithUser`) → `SESSION_NEVER`; anything else → `new Date(v)`. Used by `reviveSession` and every query returning session rows (`lockSession`, `lockSessionByRefreshHash`, `listActiveSessions`). Without it `new Date('infinity')` is an Invalid Date and `Infinity.getTime()` throws. `now >= SESSION_NEVER` is always false, so every existing expiry comparison stays as it is |
| **Refresh** (rotation, unlimited renewal) | After loading `user` and the locked session: **class / role mismatch** (`(user.role === 'STATION') !== (session.session_class === 'STATION_SCREEN')`) → `null` (`401 SESSION_EXPIRED`; unreachable while the database rules hold). Otherwise unchanged: rotation on every refresh with the history row, 30-second grace, reuse detection (a rotated-away token older than the grace revokes the whole session, `REFRESH_REUSE`), password-change rule. `idleExpiry(now, absolute, 'STATION_SCREEN')` returns `SESSION_NEVER` (not written, see above). So the refresh token of a screen **never expires**: each refresh issues a new one, without limit, while the session is not revoked. `issue()`: `refreshMaxAgeSeconds = STATION_REFRESH_COOKIE_MAX_AGE_SECONDS` when the session's absolute expiry is `SESSION_NEVER` (else as today, absolute − now), so the cookie is re-set to 400 days at every login, refresh and password change; a screen switched off for the night refreshes in the morning without a login |
| **Each request** (`verifyAccess`, `resolveSessionById`, `recheckSession`) | the same class / role mismatch check → `null` (401; the stream closes). No time ends a STATION_SCREEN session; the per-minute touch writes `last_used_at` only (for the Owner's session list) |
| **Stream** | opening the stream never touches the session (today's rule); the access token still lives 15 min: the stream closes with `reauth`, the screen refreshes and reconnects with `Last-Event-ID` (no gap). `recheckSession` reads `pos_department_id` fresh. A STATION stream is KDS_TICKET only (9.2) |
| **Own logout** | `POST /api/auth/logout` behind the 2-second press on the department name (11.4) → `LOGOUT` |
| **Change password** | allowed only while `must_change_password = true` (first login after create or Owner reset): the guard (4.4) and, as a second check, `changePassword` itself (`403 STATION_NOT_ALLOWED` for a STATION without must-change). The change revokes the user's other sessions (`PASSWORD_CHANGED`) and keeps this one, as today. Only an Owner resets the password (`users.manage`; `PASSWORD_RESET` revokes all) |
| **Owner "End session"** | the existing `POST /api/users/:id/sessions/:sessionId/revoke` and "Revoke all sessions" (`REVOKED_BY_OWNER`); the session list shows the class "Department screen" and "Until signed out" (5.4) |
| **Role or department change** | `PATCH /api/users/:id` changing role to or from `STATION`, or `pos_department_id`: in the same transaction every open session of the user is revoked with `STATION_CHANGED` (and `NOTIFY identity_changed 'user:<id>'`); DB backstop: deferred `identity_check_station_change` |
| **Deactivate, reset, lock** | unchanged: deactivation and Owner reset revoke all (`USER_DEACTIVATED`, `PASSWORD_RESET`); a lock reached by wrong *current* passwords at change-password revokes all (`ACCOUNT_LOCKED`), a lock from wrong *login* passwords only stops new logins (as for every role) |
| **Day close** | **no effect** on any session (owner 2026-12-11) |
| **Maximum** | **none**. The database refuses a STATION_SCREEN session whose idle or absolute expiry is not `'infinity'` (insert and update guards), any other class with an `'infinity'` absolute expiry, any session starting more than 5 minutes in the future, and a second open screen session of one user |

**Why the replacement matters (security review MINOR 5).** With no maximum, a STATION password read off the plain-HTTP LAN (ADR-0022) or seen over a cook's shoulder would otherwise give a login that never ends. With one open screen session per login, the attacker's login signs the real screen out at once (visible: the screen shows the login page with "This login was used on another device. If that was not you, tell the Owner."), the staff's next login signs the attacker out, and the Owner resets the password; `LOGIN_SUCCEEDED` (IP, user agent) and `SESSIONS_REVOKED REPLACED_BY_LOGIN` show what happened. A stolen *refresh cookie* is caught by reuse detection the same way (both copies are revoked at the next refresh of the other). Remaining accepted risk (ADR-0023 D-03, now without a time limit): an attacker on the LAN who is never noticed keeps a screen's reach — one department's tickets and Ready.

### 5.3 AuthContext

`AuthContext` gains `sessionId?: string` (every resolved request; audits store it) and `posDepartmentId?: string | null` (read from the database with role and branch on every request, never from the JWT; null for other roles). `contextSchema` (strict) gains both. `resolveAccess`, `resolveSessionById`, `recheckSession` fill them.

### 5.4 Users API (changed)

- `createUserSchema` / `patchUserSchema`: `pos_department_id: uuid | null` — required for `STATION` (`400 STATION_DEPARTMENT_REQUIRED`), refused for other roles (`400 VALIDATION_ERROR`); unknown, other-branch or switched-off department → `409 STATION_DEPARTMENT_INVALID`. Changing the role away from STATION in a PATCH sets the link to null (the request may omit it).
- `UserBasics` (`/api/auth/me`, users list) gains `pos_department: { id, name } | null`.
- `GET /api/users/:id/sessions` (P1b): `idle_expires_at` and `absolute_expires_at` become `string | null`; **null = no end** (a STATION_SCREEN session; the screen shows "Until signed out"). Other classes unchanged.
- `ROLES` gains `CASHIER`, `STATION`. The role labels on screens: "Cashier", "Department screen".
- POS-1 `PATCH /api/pos/departments/:id` with `active: false` while active STATION users are linked → `409 DEPARTMENT_HAS_STATION_USERS` with `user_ids` (DB backstop trigger).

### 5.5 Day close in POS-2

POS-2 builds a **plain day close** (`POST /api/pos/days/:id/close`, `pos.day.manage`: Owner, Manager and — owner O-2, 2026-12-11 — Cashier), because tokens restart at 1 each day (acceptance 8). It is refused while any order of the day is not Done; no payment, shift or approval checks (POS-5 adds them to the same route, plus the report). There is **no automatic close at a fixed hour** (open orders cannot be handled safely by a timer). **It ends no session**: department screens stay signed in through day close (owner 2026-12-11). Remaining risk: a close in the middle of service restarts tokens at 1, so two customers of one day can hold the same token number (order numbers stay unique; the audit names who closed).

### 5.6 Identity repository additions (login replacement)

`IdentityTransaction` gains

```ts
/** In the login transaction, after lockUser: ends the user's open STATION_SCREEN sessions with REPLACED_BY_LOGIN,
 *  disables their push devices (none in practice), NOTIFY identity_changed 'session:<id>' for each (at COMMIT).
 *  Returns the ended session ids. */
revokeOpenStationSessions(userId: string, now: Date): Promise<string[]>;
```

`RevokeReason` gains `'STATION_CHANGED' | 'REPLACED_BY_LOGIN'` (the `DEVICE_REASON` map gets both). POS does **not** call Identity for sessions any more (the first version's `endStationScreenSessions` port is gone): POS-2 depends on Identity only through `AuthContext`.

### 5.7 Security log (`identity_audit`)

New event `STATION_ACCESS_REFUSED` (4.4; at most one row per session, route and minute, with `refused_count`). Login replacement: `SESSIONS_REVOKED` with `reason: 'REPLACED_BY_LOGIN'`. Role / department change: `USER_UPDATED` with `sessions_revoked` (as today). Login, refresh, logout of a STATION user: the existing events with `actor_role 'STATION'`.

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

/** Department screen: the KDS_TICKET live fields (strict). Token, order type and table (owner O-5, 2026-12-11);
 *  no price, no customer name, phone or address. */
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
| `POST /api/pos/days/:id/close` | `pos.day.manage` | `{}` | 200 `BusinessDay` | `404 POS_BUSINESS_DAY_NOT_FOUND`; `409 DAY_NOT_OPEN`; `409 DAY_HAS_OPEN_ORDERS` (`count`, `orders: PosOrderRow[]` ≤ 50) |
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

**Server steps:** validate shape (400) → order-type fields (400) → counter / table active and of the branch (`409 COUNTER_INACTIVE` / `TABLE_INACTIVE`; unknown → `404 POS_COUNTER_NOT_FOUND` / `POS_TABLE_NOT_FOUND`) → read the referenced menu rows in one statement → every size / deal / part / add-on still offered (`409 ITEM_NOT_AVAILABLE`) → deal structure (`409 DEAL_CHOICE_INVALID`) → compute every line total and the order total from the menu → compare with `expected_line_total` / `expected_total` (any difference → `409 MENU_CHANGED`, nothing saved) → the transaction of 2.4. A trigger refusal "sold at its size's menu price" / "at its menu price" (a price changed between the read and the insert), or the COMMIT-time "deal whose parts are missing or of the wrong quantity" (a deal part changed meanwhile; the service already checked the cart), is mapped to `409 MENU_CHANGED` [technical]. `menu_version` is informational: an unrelated menu change does not refuse an order whose lines and prices are unchanged.

**Success:** `201 PosOrder` built from the inserted rows (no re-read), header `X-Menu-Version` (the version read in step "read the menu").

**Errors with details:**

| Code | Details |
|---|---|
| `409 ITEM_NOT_AVAILABLE` | `menu_version`, `lines: [{ line_index, part_index?, menu_item_id, size_id?, addon_id?, reason: 'INACTIVE' \| 'NOT_AVAILABLE' \| 'DEPARTMENT_INACTIVE' \| 'SIZE_INACTIVE' \| 'ADDON_NOT_OFFERED' \| 'DEAL_PART_UNAVAILABLE' }]` |
| `409 DEAL_CHOICE_INVALID` | `lines: [{ line_index, part_id?, reason: 'UNKNOWN_PART' \| 'NOT_AN_OPTION' \| 'MISSING_PART' \| 'QUANTITY_MISMATCH' }]` |
| `409 MENU_CHANGED` | `menu_version` (current), `expected_total`, `total`, `lines: [{ line_index, expected_line_total, line_total }]` (only those that differ) |
| `409 NO_OPEN_DAY` | — |

### 6.6 `POST /api/pos/orders/:id/lines` — add items (`Idempotency-Key`)

Permission `pos.order.create`. Body `{ menu_version, expected_batch_total: Money, lines: CartLine[] }` (same line rules). The order must not be DONE (`409 ORDER_DONE`); its customer / table / type do not change. Creates batch `last_batch_no + 1`, one new ticket per department of the new lines, and sets the order back to IN_KITCHEN when it was READY. Earlier tickets and lines are not touched (R-37). `201 PosOrder` (whole order) + `X-Menu-Version`. (POS-3, owner 2026-12-11: a forgotten item on a **paid** takeaway becomes a **new order**; POS-3 refuses this route for a paid order. In POS-2 nothing is paid, so adding to any order that is not Done works as designed.) Errors as 6.5 (`MENU_CHANGED` compares `expected_batch_total`), `404 POS_ORDER_NOT_FOUND`, `409 ORDER_DONE`, `409 BATCH_LIMIT` (99 batches).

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
- Ready and recall: at most 10 per second per session → `429 KDS_RATE_LIMITED` (4.4).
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
| start / close the day; list days | `pos.day.manage` (Owner, Manager, Cashier by default) |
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
| 403 | `STATION_NOT_ALLOWED` | 4.4 (logged); also `change-password` by a STATION without must-change |
| 403 | existing `PASSWORD_CHANGE_REQUIRED` | 4.4 step 7: a must-change STATION on any route but `/me` and change-password (logged) |
| 429 | `KDS_RATE_LIMITED` | more than 10 Ready / recall per second in one session (`Retry-After: 1`) |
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

- An Owner, Manager or Cashier (`pos.day.manage`; Cashier by the owner's O-2 decision, 2026-12-11) presses **Start day** on the POS screen (or the day list). One OPEN day per branch. Orders can be taken only while a day is OPEN (`409 NO_OPEN_DAY`).
- **Close day** (POS-2, 5.5): refused while any order of the day is not Done (the screen lists them; the cashier presses Done, with the R-39 confirmation where needed). Closing signs **no** screen out (owner 2026-12-11) and is audited (DAY / DAY_CLOSE with the actor). POS-5 adds its own checks and the report to the same route. Remaining risk: a close in the middle of service restarts tokens at 1 (two customers of one day may hold the same token; the order number stays unique).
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
- **A STATION stream is KDS_TICKET only** (security review MINOR 7), in `notifications/application/stream-hub.ts`: for `context.role === 'STATION'` the hub does **not** read the notification summary (`repository.summary`), never runs the notification pump (`pump`: on open, on `notifyUser`, on the poll timer, after a re-check), and sends `hello` with `last_seq: 0, unread_count: 0, action_count: 0` plus `data_seq` / `topics`; its v2 event ids carry notification seq `0`, and a `Last-Event-ID` with another notification seq is not a reason for a notification `reset` (data resume works as for any v2 id). A STATION stream whose accepted topics are empty (no `kds.ticket.view`, or no `X-Live-Topics: KDS_TICKET`) is refused at open with `403 STATION_NOT_ALLOWED` (logged as 4.4 step 9), and a re-check that empties them closes it with `revoked`. Mark the stream at open (`notifications: false`) rather than testing the role at each call, so a role change (which revokes the session anyway, 5.2) cannot switch it half-way.
- Identity changes: a STATION's role or department change revokes its sessions (5.2) → `revoked` on its stream; `recheckSession` re-reads `posDepartmentId`.

### 9.3 Writing (`src/platform/outbox/data-change-writer.ts`)

New function `appendPosChanges(client, branchId, { orders: PosOrderRow[], tickets: KdsTicket[] })`, called once at the end of every transaction of 2.4 that changes an order or a ticket (create, add items, Ready, take back, Done). ONE named statement, the pattern of `appendDataChanges`: refuses records the transaction has not locked or inserted (`LockedRecordType` gains `POS_ORDER`, `KDS_TICKET`; repositories mark them), bumps `live_version` (`nextval('outbox_entity_seq')`, `FOR UPDATE NOWAIT` backstop), draws the seqs from `data_change_cursor`, upserts the rows (KDS_TICKET with `location_ids '{}'` and `department_id` **taken in SQL from `kds_ticket`** — the ticket bump CTE returns `h.id, h.live_version, h.department_id` and the row's department comes from it, never from a JS argument (security review MINOR 4; the `data_change` trigger refuses a mismatch); `ON CONFLICT … DO UPDATE` does not set `department_id`), `pg_notify('data_change', branch)`; returns the new versions, which the answer carries. Rows are built from the save's own data (no list query); a test compares them with 6.3 / 6.11's statements for every route.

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
- Data events never touch the session (live contract).
- **Topics are asked only where they are shown** (security review MINOR 8). `frontend/src/lib/live.ts`: `LIVE_TOPICS` (the type list) gains `POS_ORDER`, `KDS_TICKET`, but the **global** stream of `NotificationsProvider` keeps asking only the existing base list (`BASE_LIVE_TOPICS` = TRANSFER, REQUISITION, COUNT, STOCK_POSITION, MENU). Pages add theirs with `useExtraLiveTopics([...])` (new, in `NotificationsProvider`): `/pos` adds `POS_ORDER`, `/kds` adds `KDS_TICKET`; when the set of extra topics changes, the provider reconnects its one stream with the new `X-Live-Topics` and the last v2 id (no gap; the page reads its board after the new `hello`, as above), and drops the extra topic again when the page unmounts. The STATION app opens its own single stream with `topics: ['KDS_TICKET']` (no `NotificationsProvider`, 11.1). So an ERP screen elsewhere never receives order or ticket rows, and one tab keeps one stream.
- **`live-data-events-contract.md` must be amended** (the backend agent edits that file in the same change): the two rows of 9.1, the department scope (`department_id`, FK, the STATION rule of 9.2, the KDS_TICKET-only STATION stream), the 16 KB exception, the per-page topics above — and an explicit exception to its rule "No quantities, balances, prices or reasons outside STOCK_POSITION": **POS_ORDER carries `items_total`** (the order total the POS board shows), sent only to holders of `pos.order.view`; KDS_TICKET carries no money.

---

## 10. Audit (same transaction as the change)

| Change | Row | Content |
|---|---|---|
| order create | `pos_order_audit` ORDER / CREATE | `after_data`: `{ order_number, token_no, order_type, table, counter, items_total, lines: [{ line_no, kind, size_id, quantity, unit_price, addon_ids }] }` (no phone / address in the audit body) |
| add items | ORDER / ADD_LINES | `before_data { items_total, last_batch_no }` → `after_data { items_total, last_batch_no, lines: […new] }` |
| done | ORDER / DONE | `before_data { kitchen_status }` → `{ kitchen_status: 'DONE', forced_ticket_ids }` |
| day start / close | DAY / DAY_START, DAY_CLOSE | the day row (actor, role, session: who closed) |
| setting | SETTING / UPDATE | old → new `late_after_minutes` |
| Ready, take back, hand-over Ready | `kds_ticket_audit` READY / RECALL / HANDOVER_READY | ticket, order, `line_ids`, actor, role, session |
| availability | `menu_audit` ITEM / UPDATE (POS-1 table) | `{ available }` → `{ available }` |
| refused STATION request (at most one row per session, route and minute); screen session replaced by a new login | `identity_audit` `STATION_ACCESS_REFUSED`; `SESSIONS_REVOKED` (`REPLACED_BY_LOGIN`) | 4.4, 5.2 |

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
- `App.tsx` `AuthGate`: role `STATION` (and no `must_change_password`) → `<StationApp/>` at every URL — no `AppShell`, no `NotificationsProvider` (no bell, no notification list requests), no `usePushSync` (no push routes): it calls only the routes of 4.4. A STATION with `must_change_password` sees only the existing change-password page (it calls `/api/auth/me` and `change-password`, both allowed by 4.4 step 7), then `StationApp`.
- Shared files: `src/features/pos/types.ts` gets 6.2's POS shapes; `src/features/kitchen-screen/types.ts` gets `KdsTicket`, `KdsTicketLine`, `KdsBoard`; `src/lib/live.ts` `LIVE_TOPICS` += `POS_ORDER`, `KDS_TICKET` and the new `BASE_LIVE_TOPICS` (the global stream's list, unchanged), `NotificationsProvider` `useExtraLiveTopics` (9.5); `src/lib/auth-types.ts` `Role` += `CASHIER`, `STATION`, `UserBasics.pos_department`.

### 11.2 POS selling screen (`/pos`)

- **First load:** `GET /api/pos/start` + the menu cache (`readSellingMenu()`, POS-1 `menu-cache.ts`; usually `304`). The counter is chosen once per device (dialog listing `counters`; kept in `localStorage` `pos.counter_id`; a switched-off counter asks again) [DEFAULT until POS-3's shift].
- **Layout (touch first, keyboard works):** left: categories (from the menu); centre: item tiles (name, Urdu name, "from" price; search box filters the cached menu locally); right: the **cart** and the order type. Tiles ≥ 64 px high.
- **Cart = browser only, no request** while building. Tap an item with one size and no add-on groups → added (quantity 1; tapping again adds 1). Otherwise a sheet: size buttons, add-on chips (each once; price shown), instruction field (≤ 140, plain text), quantity stepper, "Add". Deals: a sheet with each part — FIXED shown, CHOICE as option buttons with per-option steppers until Σ = part quantity × deal quantity; optional add-ons and instruction per part entry. Cart lines show name, size, add-ons, instruction, quantity stepper, line total; remove with ✕ (R-37: free before Send). Totals computed with `money.ts` (string / BigInt paisa, never floats).
- **Order type:** tabs Takeaway (default; optional name and phone) · Dine-in (table grid from `tables`, required) · Delivery (name, phone, address required). Validation before Send.
- **Send:** one `POST /api/pos/orders` with `Idempotency-Key` (11.7). Button shows pending at once; on `201`: the cart clears, a toast "Token 23 · #1043 sent" (dine-in: "Table T4 · #1043"), the order appears in "In kitchen" from the answer (no list reload). `409 MENU_CHANGED`: read the menu again, recompute, mark changed lines ("Price changed: 1,200 → 1,250"), keep the cart, new key, cashier sends again. `409 ITEM_NOT_AVAILABLE`: mark those lines red "Not available today", Send disabled until removed. `409 NO_OPEN_DAY`: re-read start, show "Day not started".
- **Menu changes while the screen is open:** the cache re-reads on `MENU` (≤ 1 s). Cart lines whose size / add-on / deal option is no longer in the menu turn red ("Not available") and block Send; prices in the cart are recomputed and changed lines are marked (the cashier sees it before Send).
- **Availability panel** (`menu.availability`): a button "Not available today" opens a list: the menu's items with a switch (switching off calls 6.9) and a "Hidden today" tab from `GET /api/pos/menu/items?available=false&active=true` to switch back.
- **Add items to a sent order:** from the order detail "Add items" → the cart switches to "Adding to #1043" (type / table / customer fixed); Send calls 6.6.
- **Start / close day** (`pos.day.manage`, Cashier included): shown in the POS header menu and on `/pos/days`; close lists blocking orders from `409 DAY_HAS_OPEN_ORDERS` with a Done button each; the close dialog says "Close the day? Tokens start again at 1." (department screens stay signed in).

### 11.3 Order board (on the POS screen)

- Tabs **In kitchen** (n) · **Ready** (n) · **Done** (paged, newest first, `GET /api/pos/orders?state=DONE`). Initial In kitchen / Ready from `start.board`. Rows: token or table (large), type badge, customer name, "1 of 3 ready" chips, minutes since sent (from `server_time` offset), total.
- Live: `useLiveRows('POS_ORDER')` — a newer row replaces / moves between tabs; a new row of the open day is inserted at its place; READY arrival → sound + highlight for 10 s. `data_reset` → one `GET /api/pos/start` (debounced 500 ms).
- **Order detail** (drawer, `GET /api/pos/orders/:id`, refetched 300 ms after a newer POS_ORDER event while open): lines by batch with ticket status per department, totals, Add items, **Done** (if not all Ready: confirmation "Pizza is not marked Ready. Hand over anyway?" → `confirm_not_ready: true`), **Print kitchen slip** per ticket — the department slip fallback (R-27): `window.print()` with a slip layout (80 mm; token / table, department, lines with size, add-ons, instruction; **no prices**), no server call [DEFAULT: POS-3 adds silent kiosk printing].

### 11.4 Department screen (STATION app and `/kds`)

- **First load:** open the stream — StationApp: its own `startNotificationStream` with `topics: ['KDS_TICKET']`; `/kds`: `useExtraLiveTopics(['KDS_TICKET'])` on the one app stream (9.5) — then `GET /api/kds/board` (one request); afterwards only events. A STATION sees its department name in the header; `/kds` shows department chips (All · Pizza · …) and the department name on each card.
- **Cards** (oldest first, wrapping grid, large): header with **Token 23** / **Table T4** / **Delivery 17** (very large), order number small, "Added items" badge when `batch_no > 1`, a timer "12 min" (updated every 15 s from `sent_at` and the server-time offset); **late colour** (header red) when minutes ≥ `late_after_minutes`. Lines: quantity × name — Urdu name large when present, English below — size (hidden when it is "Regular"), deal name and part label ("Deal 1 · Drink"), add-ons "+ Extra cheese", instruction in a yellow box. **No prices** (the types have none).
- **Ready:** tap a line → that line Ready (tick, greyed); big **READY** button at the bottom of the card → whole ticket. Optimistic: the card changes at once (pending style), reverts with a message if the server refuses [technical: not money, ADR-0021 D-01.5 allows it]. A ticket that becomes Ready leaves the grid and goes to the **Ready strip** (last 10, newest first) with **Undo** (take back, 6.11 recall) on each, until its order is Done (`order_done`).
- **Touch targets** ≥ 56 px, high contrast, font ≥ 20 px for lines, 40 px for token / table; `dir="rtl" lang="ur"` on Urdu text; the POS-1 Urdu font stack (no font file).
- **Sound:** a short beep generated with the Web Audio API (no audio file) for each new ticket burst. Browsers allow sound only after a tap: after login a full-screen "Tap to start" overlay switches sound on (and requests full screen); a speaker icon shows sound on / off.
- **Connection state:** header dot **Live** (green) / **Reconnecting…** (amber); after 10 s without a connection a full-width red bar "NOT CONNECTED — new orders will not appear. Check the network." On reconnect: catch-up by `Last-Event-ID`; `data_reset` → read the board again; when the stream closes with `reauth` the app refreshes the token and reconnects (no visible break).
- **Never sleep:** the Screen Wake Lock API works only on HTTPS / localhost, not on the restaurant's plain-HTTP network (ADR-0022), so the device itself must be set never to sleep and never to lock (owner's setup, plan D.3 / D.5). The app requests a wake lock only where the browser offers it.
- **Sign out** on the STATION app is behind a 2-second press on the department name (so a cook does not sign out by accident). This is the only way the screen ends its own session (owner 2026-12-11: "Log out khod kren khobakhod na ho"); there is no timer and no sign-out at day close. When the session is ended from elsewhere (stream `revoked`, or a refresh answering 401), the app shows the login page with the message "Signed out: this login was used on another device or ended by the Owner. If that was not you, tell the Owner." [DEFAULT wording].
- Cancelled lines: a line with `status: 'CANCELLED'` (from POS-5) is drawn struck through; POS-2 never sends one and shows no "Seen" button (12.3).

### 11.5 Users and matrix screens

- User form: role options add "Cashier" and "Department screen"; for "Department screen" a required **Department** select (`GET /api/pos/departments?active=true&limit=500`, an Owner has the code) and the hint "One login per screen. It stays signed in until the screen signs out or an Owner ends it. Signing in with it on another device signs the first screen out." Changing a department screen's role or department warns "Its screen will be signed out."
- Users list: department name for department screens; the sessions panel shows the class "Department screen" and "Until signed out" (end times `null`, 5.4).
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

`Done` with tickets not Ready asks for confirmation and then marks their open lines Ready by the cashier (HANDOVER_READY), then Done. A Done order is final in POS-2. **Owner CONFIRMED 2026-12-11** (picked "Cashier confirm kar ke de sake": "Woh cheezen tab 'Tayyar' maani jayengi; record mein cashier ka naam. Stock bhi tab kam hoga."): those lines count as Ready at hand-over, the record names the cashier, and from POS-6 their stock goes down then.

### 12.3 Cancellation and "Seen" (POS-5)

POS-2 builds **no** cancellation: nothing sent can be removed (R-37, R-70); the database refuses `CANCELLED` (line guard). What POS-2 prepares: `LineStatus` includes `CANCELLED`; the department screen draws such a line struck through; POS-5 adds the approval flow, the `CANCELLED` transition (replacing `pos_guard_order_line`), `POST /api/kds/tickets/:id/ack-cancel` and the "Seen" button, and day-close checks. Until then a wrong order is handed over / marked Done.

### 12.4 Payment later (PKQ-05; owner 2026-12-11: both ways) — how POS-3 plugs in

Owner 2026-12-11 (awareness for POS-3): he wants **one "Pay & Send" button** (payment and send to the kitchen together) **and** "send first, pay later". Orders exist without payment; `kitchen_status` is independent of money. POS-3 adds `pos_bill` / `pos_payment` linked to `pos_order.id`.

**POS-2 builds order creation so POS-3 can wrap it with a payment in one transaction:** the service exposes the transaction body as `createOrderInTransaction(tx, input, context): Promise<CreatedOrder>` (and `addLinesInTransaction` likewise) — steps (2)–(10) of 2.4 on a transaction it is given, returning the created rows and the live rows to send, **without** committing and **without** calling `appendPosChanges`. The route handler of 6.5 is a thin unit of work: idempotency lock (step 1) → `createOrderInTransaction` → `appendPosChanges` (last, it draws the live seqs) → COMMIT. POS-3's "Pay & Send" route uses the same unit of work with its payment writes between `createOrderInTransaction` and `appendPosChanges`, under the same `Idempotency-Key` (the request hash covers the payment too), so the kitchen gets nothing unless the payment is saved, and a refused payment leaves no order. "Send first, pay later" is the POS-2 flow plus a later payment request. Nothing in POS-2's tables or shapes has to change for either; the POS_ORDER row gains a bill status in POS-3 (re-measure 9.4). A forgotten item on a **paid** takeaway becomes a **new order** (POS-3, owner 2026-12-11; 6.6).

---

## 13. Acceptance tests and speed

### 13.1 Already checked at the database level

**2026-12-11 (revised design):** see 2.2 — revised happy path, 113 refusals (27 new), 3 positive controls, the MINOR 2 race in both orders, Down / Up. These become integration tests too, with the first version's list below adjusted: screen sessions have `'infinity'` expiry instead of 16 h, day close ends no session, every STATION `kds_ticket_audit` row carries its session.

**2026-12-10 (first version)** — on throwaway PostgreSQL 16.15 databases (all 25 migrations + 2.2; runtime role with `runtime-grants.sql` + 2.3), **as the runtime role**: day start; a takeaway order with 2 × Pizza (add-on, instruction), a deal (FIXED pizza + CHOICE Pepsi / 7up on two departments) and a juice → 3 tickets, total 4 450; Ready of one whole ticket (order stays In kitchen), one line of another (ticket stays NEW), the rest → order READY; take back → ticket NEW, order IN_KITCHEN; add items (batch 2, new Cold drinks ticket only); add items to a READY order (back to IN_KITCHEN in the same update); hand-over Done with an open line (marked Ready by the cashier); KDS_TICKET / POS_ORDER data changes; a STATION_SCREEN session (16 h) and a cashier session; touch / rotate / shorten / revoke of a STATION_SCREEN session; day close ending the station sessions; next day: token 1 again, order numbers 2, 3 (delivery, dine-in without token); a department change of a STATION user after its sessions were ended. **88 refusals:** STATION without department, other roles with one, other-branch department; department switched off with station users; STATION role row / override with a non-`kds.*` code; user turned STATION with such an override (at COMMIT); STATION session of class STANDARD, cashier session STATION_SCREEN, > 16 h, approval phone at insert, revoked session changed, absolute extended, class left; role / department change with an open session (both directions); second open day; day inserted CLOSED (grant); close with open orders; closed day reopened; token +2; token drawn but unused; order number drawn unused / +2; day deleted (owner); order in a closed day; dine-in without table; delivery without address; takeaway without token; duplicate token in a day; duplicate order number; bad phone; order without lines; total ≠ lines; line price ≠ menu; line total arithmetic; line on another department's ticket; department ≠ item's; size of another item; unavailable item; line starting READY; deal part not an option; deal line without parts; deal line with a department; add-on not offered; add-on total ≠ add-ons; add-on at a wrong price; line or ticket added later outside its batch transaction; batch raised with a lower total / without lines / skipping; total changed without a batch; customer changed (owner: guard; runtime: grant); counter changed (grant); a `live_version` bump carrying another change; bump going down; order READY / DONE while a ticket is NEW; Done order / its line / its ticket changed; ticket READY with a NEW line; all lines READY but ticket left NEW (at COMMIT); Ready without `ready_seq + 1`; Ready without stamp; line → CANCELLED; line quantity / price changed (owner); DELETE / TRUNCATE / UPDATE of lines, orders, tickets, add-ons, requests, audits **as the schema owner**; duplicate / malformed idempotency key; empty `line_ids`; audit rows with role STATION where not allowed (order audit, menu audit); KDS_TICKET without department, POS_ORDER with one; POS_ORDER > 1 KB; KDS_TICKET > 16 KB; a key's department changed. **Concurrency:** 5 parallel writers × 20 takeaway orders → tokens 1 … 101 and order numbers 1 … 103, no gap, no duplicate. **Down:** refused with data; on a database without POS-2 data it restores the exact previous schema; Up again works. These become the backend's integration tests (B-DB).

### 13.2 Backend tests (vitest; integration against `TEST_DATABASE_URL` in a per-run schema, as the existing `*-postgres.test.ts`)

| Plan point | Tests |
|---|---|
| 1 department split | order with lines of two departments → one ticket each; a stream of a STATION of department A receives only A's KDS_TICKET within 1 s of COMMIT; department B's STATION, a Kitchen user, a Cashier (no `kds.*`) receive no KDS_TICKET; the all-departments Manager stream receives both |
| 2 line content | size, add-ons, instruction appear exactly on the card; a contract test over every KDS answer and event: no key named `*price*`, `*total*`, `customer_phone`, `delivery_address`, `customer_name` |
| 3 deal | parts on their departments' tickets; one deal price on the order; FIXED / CHOICE rules: missing part, unknown part, not an option, wrong sums → `409 DEAL_CHOICE_INVALID`, nothing saved; split choice 3 + 1 accepted; add-on on a part adds its price |
| 4 add items | new batch = new tickets with only the new lines; earlier tickets and their `live_version` unchanged; READY order → IN_KITCHEN; DONE order → `409 ORDER_DONE` |
| 5 Ready | per line / per ticket; ticket and order status follow; take back; POS_ORDER `tickets_ready` changes; open POS stream receives READY within 1 s; Done order → `409`; double Ready → `200`, no event |
| 6 STATION | the guard tests of 4.4 (every route; must-change Cashier and must-change STATION reach `/me` and change-password; must-change STATION elsewhere `403 PASSWORD_CHANGE_REQUIRED`; one log row per session, route and minute with `refused_count`; body not parsed; `429` on the 11th Ready in a second); other department's ticket → `404` (+ log when it exists); board with another `department_id` → `403`; `effectivePermissions('STATION', …)` drops non-`kds.*`; matrix PUT / override with a non-`kds.*` code → `400 STATION_KDS_ONLY`; change-password allowed only while must-change (also refused by `changePassword` itself); login gives `STATION_SCREEN` with idle = absolute = `'infinity'` in the database, `SESSION_NEVER` in memory and a 400-day refresh cookie; **no logout by time** (clock seam: 31 minutes, 17 hours and 400 days later the access still refreshes and works); refresh rotates without limit, reuse detection still revokes; a second login of the same STATION user revokes the first session (`REPLACED_BY_LOGIN`, `SESSIONS_REVOKED` row, the first stream gets `revoked` within 1 s, its refresh answers 401) while two different STATION users stay signed in together; a class / role mismatch (forced in a test database with the guard disabled) is refused by `verifyAccess`, refresh and `recheckSession`; the sessions list shows `null` end times; Owner revoke ends it and closes its stream; role / department change ends it; **day close ends nothing** (stream stays open, next request works); the STATION stream gets no notification summary and no notification events (a notification for the user is not sent), `hello` with zeros, and is refused without `KDS_TICKET` |
| 7 retry and tokens | same key twice → one order, second answer `Idempotent-Replay: true`; same key other body → `409`; five concurrent creates (`Promise.all` on five pool clients) → tokens and numbers contiguous; delivery gets a token, dine-in none |
| 8 day | start → tokens from 1; second start → `409 DAY_ALREADY_OPEN`; close with an open order → `409 DAY_HAS_OPEN_ORDERS` (list); a **Cashier** starts and closes (default role seed) → next day's first token 1, order number continues; no day → `409 NO_OPEN_DAY` |
| 9 availability | PATCH → `MENU` event ≤ 1 s, item gone from `GET /api/pos/menu`; an order with it → `409 ITEM_NOT_AVAILABLE`; back on → sellable; `GET /api/pos/menu/items?available=false` |
| 10 price kept | price changed after Send → order and its lines unchanged; a cart with the old price → `409 MENU_CHANGED` with the line and the new total |
| Done (R-39) | all Ready → DONE; not Ready → `409 ORDER_NOT_READY`; with confirm → lines Ready by the cashier, HANDOVER_READY audit, DONE, every ticket's KDS_TICKET with `order_done` |
| Audit | every route writes exactly the rows of section 10 in its transaction (a forced failure after the audit leaves nothing) |
| Live rows | for every route the event row equals the read API's row (6.3 / 6.8 / 6.11 statements); KDS_TICKET > 16 000 bytes → `lines_omitted`; POS_ORDER worst case ≤ 1 024 bytes; the KDS_TICKET row's `department_id` equals its ticket's even when the JS caller passes another (it is not taken from JS) |
| Deal completeness | a cart whose deal misses a part or has wrong part sums → `409 DEAL_CHOICE_INVALID` from the service; the same rows forced past the service fail at COMMIT (backstop), never saved; a deal part's quantity changed in the menu between the service's read and the COMMIT → `409 MENU_CHANGED` (mapped like the price refusals of 6.5) |
| Unit of work (12.4) | `createOrderInTransaction` + a fake extra write in the same transaction that fails → no order, no token or number used, no live event |
| Branch | other branch's ids → 404 on every `:id` route |

### 13.3 Frontend tests — POS (vitest + Testing Library, `fetch` stubbed)

Cart building makes **no request** (assert fetch not called) for items, sizes, add-ons, deals; deal sheet enforces FIXED / CHOICE sums; Send sends one `POST` with `Idempotency-Key` and `expected_*`; network error → Retry reuses the key and body; cart change → new key; `409 MENU_CHANGED` re-reads the menu once and marks lines; `409 ITEM_NOT_AVAILABLE` marks lines and blocks Send; MENU event making a cart item unavailable blocks Send; order-type validation (dine-in table, delivery fields); board: POS_ORDER event moves a row to Ready with one sound call (audio stubbed), not on initial load; `data_reset` → one start request; Done with not-ready confirmation sends `confirm_not_ready`; slip print renders no price; Cashier nav: Counter visible, POS setup hidden, Start / Close day visible (default `pos.day.manage`); close dialog does not mention screens being signed out; availability panel calls 6.9; the global stream's `X-Live-Topics` has neither `POS_ORDER` nor `KDS_TICKET`, opening `/pos` reconnects it with `POS_ORDER` (and leaving `/pos` drops it again).

### 13.4 Frontend tests — KDS

STATION role renders `StationApp` (no AppShell, no notifications or push requests: assert the only requests are `/api/auth/*`, the stream and `/api/kds/*`); stream opened with `X-Live-Topics: KDS_TICKET` before the board request; an event older than the board row is ignored; a new NEW ticket → card appears with one sound; READY tap → optimistic, reverted on error; Undo calls recall; `order_done` removes the card from the Ready strip; `lines_omitted` → one `GET /api/kds/tickets/:id`; late colour at `late_after_minutes` (fake timers); "NOT CONNECTED" bar after 10 s down and gone on reconnect; `data_reset` → one board request; Urdu lines have `dir="rtl"`; no price text and no customer name, phone or address anywhere (snapshot of a card; token, order type and table shown); no sign-out without the 2-second press, and none by any timer (fake timers, 24 h); stream `revoked` or a 401 refresh → login page with the "Signed out: this login was used on another device …" message; `/kds` asks `KDS_TICKET` on the app stream only while it is open.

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
2. Identity: roles, `pos_department_id` in create / patch / `UserBasics`, `ROLES`, `EDITABLE_ROLES`, permission catalog (4.2), effective-permission filter, matrix / override `STATION_KDS_ONLY`, session class at login (from the locked role, replacement of the old screen session), refresh / touch / reading and writing `'infinity'` times, class / role mismatch checks, 400-day cookie (5.1, 5.2, 5.6), change-password rule (also in `changePassword`), role / department change revokes, `AuthContext.sessionId` / `posDepartmentId`, sessions list `null` end times, `station-guard.ts` (4.4: ungated resolver exported on `RegisteredIdentity`, `onRequest`, rate-limited refusal log, KDS write limit), POS-1 department deactivation check. No `AUTH_STATION_MAX_HOURS`, no day-close session code.
3. POS: `src/pos/` order and KDS services, repositories, schemas, the menu-read statement, routes of 6.3 – 6.11 (registered in `register-pos.ts` or a new `register-pos-orders.ts`), `available` filter on the POS-1 items list.
4. Platform: `appendPosChanges` (department from `kds_ticket` in SQL), `LockedRecordType`, `LIVE_TOPICS`, `TOPIC_PERMISSION`, `canSeeChange`, `acceptedTopics`, `LiveChange.department_id`, `PgLiveDataSource`; the STATION stream without notifications in `stream-hub.ts` (9.2); `live-data-events-contract.md` amendments of 9.5 (incl. the POS_ORDER `items_total` exception).
   POS: order creation as `createOrderInTransaction` / `addLinesInTransaction` plus a thin unit of work (12.4).
5. Tests of 13.2; speed run; `npm run db:reference`; `typecheck`, `lint`, `test`. `.env.example`.

**Frontend-POS (branch `feat/pos-2-frontend-pos`)** — owns every shared frontend file

1. `src/features/pos/types.ts` (6.2 POS shapes), `api.ts`, `messages.ts`, `order/…` (POS screen, board, detail, availability, days), routes / nav / breadcrumbs, `lib/live.ts` (`POS_ORDER`, `KDS_TICKET`, `BASE_LIVE_TOPICS`), `NotificationsProvider` `useExtraLiveTopics` (9.5), `lib/auth-types.ts` (roles, `pos_department`), Users form + list, Roles & permissions columns, `frontend/src/test/permissions.ts`.
2. Tests of 13.3; `typecheck`, `lint`, `test`, `build`.

**Frontend-KDS (branch `feat/pos-2-frontend-kds`)**

1. `src/features/kitchen-screen/` (types, api, messages, `StationApp`, `KdsPage`, card, sound, connection bar), the `AuthGate` STATION branch in `App.tsx` (one small block; the `/kds` route line is added by Frontend-POS with the nav).
2. Tests of 13.4; `typecheck`, `lint`, `test`, `build`.

**Stubs until the backend is merged:** tests stub `fetch` with `src/features/catalog-settings/__tests__/fetch-routes.ts` and typed fixtures that satisfy the types (no MSW, nothing fake in the bundle); live events with `dispatchLiveData` / `dispatchLiveReset`.

**Merge order:** backend → Frontend-POS → Frontend-KDS. QA and Security / Review per AGENTS.md on each; the Security / Review **design** check of the STATION role guard and the session class (ADR-0023 D-03) was done on 2026-12-11 (PASS WITH NOTES; every note applied, 0.2); Security / Review checks the **built** guard and session code against 4.4 and 5.2 before POS-2 is merged. Running the migration on `erp_local` or the restaurant server needs the owner's approval.

---

## 15. Open points (each with the default used in this contract)

Items marked **Owner** need the owner (or the Master on his behalf); the rest are technical or follow an approved rule. Answered on 2026-12-11 and removed: O-1 and O-4 (screen sessions and day close: screens sign out only themselves, 0.1), O-2 (Cashier closes the day too), O-5 (token and order type on the ticket, no customer data), O-6 (hand-over without Ready confirmed), O-20 (sign-out behind the 2-second press: kept, Master), O-22 (refusal log flooding: one row per session, route and minute, 4.4).

| # | Point | Default used | Who |
|---|---|---|---|
| O-3 | Tokens for delivery | Takeaway **and delivery** get the daily token (POS-17 "phone orders"); dine-in uses the table | **Owner** |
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
| O-21 | Several business days with one date | Allowed (a mistaken close is followed by a new day) | Master |
| O-23 | `MODULE-BOUNDARIES.md` | POS-2 depends on Identity only through `AuthContext` (no session port any more, 5.6) and on Platform (live data); record it with the POS row | Master |
| O-24 | Instruction text | Free text ≤ 140 characters per line, no preset chips | Master |
| O-25 | **How long customer name, phone and delivery address are kept** (security review MINOR 11). Today nothing is ever deleted (R-06), so every delivery customer's phone and address stay in `pos_order` for ever, visible to `pos.order.view` holders (they are not in KDS data, audits or live KDS rows; POS_ORDER rows carry only the name) | Kept for ever (no deletion built in POS-2). Options for the owner: keep for ever; or blank phone and address after N months by an audited job (the order, its number, lines and totals stay) | **Owner** |
| O-26 | ADR-0023 / ADR-0014 / ADR-0005 text for the 2026-12-11 update (no maximum, no day-close revoke, one screen session per login) | Updated on a parallel branch; must be merged with or before POS-2 (0.1) | Master |

---

## 16. Build notes (backend)

Backend build of section 14 on branch `feat/pos-2-be` (the "Backend" branch of 14), 2026-12-11. Everything below is either a change the Security re-review asked for or a routine technical choice where this contract left one open; no business rule was added or changed.

### 16.1 Change to 2.2 asked by the Security re-review (2026-12-11)

- **`pos_check_ticket_audit`**: the migration file `202612130010_pos_orders_kds.sql` is 2.2 verbatim **plus** one check: a `kds_ticket_audit` row with a `session_id` must name a session of its own actor (`AND EXISTS (SELECT 1 FROM user_session s WHERE s.id = NEW.session_id AND s.user_id = NEW.actor_id)`, message "A ticket audit row names a session of its own actor"), so a STATION audit row cannot name another user's session (another screen). It applies to every row that names a session (the service always names the caller's own). The SQL block in 2.2 is left as reviewed; the file in `backend/migrations/` is the binding text. Down drops the function as before. Re-checked: Up applies on a fresh database; Down on a database without POS-2 data restores a schema identical to the one before Up (`pg_dump -s -x` diff empty); Up applies again; Down refuses with data (integration test `pos-orders-db-postgres.test.ts`).
- 2.5 gained the note on `user_session_refresh_history` (about 96 rows per day per screen, never pruned; fine).

### 16.2 Technical choices where the contract left one open

| Point | Choice |
|---|---|
| Times in answers and events | One format, made by the database: ISO 8601 UTC with microseconds (`to_char(... AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`), so an answer built from a save's RETURNING values equals the read API's byte for byte. Browsers parse it as a date. |
| Building answers and live rows | Create (6.5) builds the `PosOrder`, the POS_ORDER row and every new card from the inserted rows (no re-read). Add items, Ready / take back and Done read, inside their own transaction after the writes, the order by id (`readOrder` / `readOrderRow`) and the affected cards by ticket id: primary-key reads of the save's own state, never a list query. The test "live rows equal the read API rows" checks every route. |
| Unknown ids in a cart | An unknown or other-branch size / deal id answers `404 MENU_ITEM_NOT_FOUND` with `lines: [{ line_index }]`; a deal's size on an ITEM line, or an item on a DEAL line, `400 VALIDATION_ERROR`. An unknown deal part or a size that is not an option is `409 DEAL_CHOICE_INVALID` (`UNKNOWN_PART` / `NOT_AN_OPTION`) as in 6.5. |
| Availability order of checks | As 6.5: unknown ids, then everything offered (`ITEM_NOT_AVAILABLE`, incl. a deal part none of whose options is offered: `DEAL_PART_UNAVAILABLE`), then the deal structure, then the prices. A switched-off category is not checked when selling (3.3 does not list it; the selling menu already hides such items). |
| Menu race at insert / COMMIT | The trigger refusals of 6.5 are mapped to `409 MENU_CHANGED` (price, deal completeness) or `409 ITEM_NOT_AVAILABLE` (availability) with `menu_version` (current) and `lines: []` (the trigger does not say which line). |
| Audit bodies | ORDER / CREATE `table` and `counter` are `{ id, name }` (table `null` for takeaway / delivery). A line add-on's `sort_order` is its position in the request's `addon_ids`. |
| `PATCH /api/pos/settings` with the current value | `200`, nothing written, no audit row. |
| `GET /api/kds/board` | `day` = the OPEN day, else the newest day. For a non-STATION caller an unknown or other-branch `department_id` answers `404 POS_DEPARTMENT_NOT_FOUND`. A STATION gets its own department (and a department list of one) whether or not it sends `department_id`; another one is `403 STATION_NOT_ALLOWED`, logged with reason `OTHER_DEPARTMENT`. |
| `GET /api/pos/orders` | Default day: the OPEN day, else the newest day. `search`: digits match the order number or the token; any text matches the customer name or the table name (case-insensitive). Cursor `(created_at | done_at as PostgreSQL text, id)`. `GET /api/pos/days` cursor `(opened_at, id)`. |
| Station guard refusal log | Unmatched routes are logged with route `(no route)`. A refused STATION stream (no KDS_TICKET) is logged as route `/api/notifications/stream`, reason `ROUTE_NOT_ALLOWED` (only the three reasons of 4.4 are used). The log row carries the IP like other security-log rows, never the query string, body or token. |
| KDS write limit | In the KDS service, after the permission check (a caller without `kds.ticket.ready` keeps its `403`), per session id; `429 KDS_RATE_LIMITED` with `Retry-After: 1`. Both in-process windows (refusal log, write limit) live in `src/http/session-rate-limit.ts` with the 10-minute pruning and the 10 000-key cap of 4.4. |
| Apps built with an injected test provider | `buildApp` memoises the provider per request and installs the same guard with a resolver of the same shape; its refusal log writes nothing (no identity repository). Production always uses the identity resolver. |
| Role / department change | The PATCH that changes the role to or from STATION, or a STATION's department, revokes with `STATION_CHANGED` in its transaction; `USER_UPDATED.details.sessions_revoked` counts these too. The matrix error text `ROLE_NOT_EDITABLE` now names the Cashier and Department screen columns. |
| `.env.example` | Unchanged: no new setting (no `AUTH_STATION_MAX_HOURS`, 5.1). |
| `docs/architecture/MODULE-BOUNDARIES.md` | Not edited (O-23 is the Master's). POS-2 depends on Identity only through `AuthContext` plus one port wired by `app.ts` (`StationRefusalPort`: write a rate-limited `STATION_ACCESS_REFUSED` row for an OTHER_DEPARTMENT refusal). |

### 16.3 Where it is

- Migration `backend/migrations/202612130010_pos_orders_kds.sql`; grants appended to `backend/scripts/runtime-grants.sql` (2.3 verbatim).
- Identity: `domain/user.ts` (roles, `pos_department_id`), `domain/permissions.ts` (catalog 4.2, STATION filter), `domain/session-class.ts` (`SESSION_NEVER`, 400-day cookie), `domain/user-rules.ts` (department link), `persistence/session-time.ts` (`'infinity'` in and out), `persistence/pg-identity-repository.ts`, `application/auth-service.ts` (login replacement, refresh, mismatch checks, change-password rule), `application/user-service.ts`, `application/permission-service.ts` (`STATION_KDS_ONLY`), `api/station-guard.ts`, `api/register-identity.ts` (ungated resolver exported, guard installed before any route); `src/auth/context.ts` (`sessionId`, `posDepartmentId`).
- Platform: `live/visibility.ts`, `live/pg-live-source.ts`, `outbox/data-change-writer.ts` (`appendPosChanges`), `outbox/record-locks.ts`; `notifications/application/stream-hub.ts` (STATION stream).
- POS: `domain/order-types.ts`, `order-schemas.ts`, `order-live.ts`, `cart.ts`; `application/order-repository.ts`, `order-service.ts`; `persistence/order-sql.ts`, `order-menu-read.ts`, `order-write.ts` (`createOrderInTransaction`, `addLinesInTransaction`), `pg-pos-order-repository.ts`; `api/register-pos-orders.ts`; POS-1 files touched additively: `persistence/setup-store.ts` (`DEPARTMENT_HAS_STATION_USERS`), `persistence/item-store.ts` and `domain/schemas.ts` (`available` filter).
- Tests: `tests/unit/station-guard.test.ts`, `tests/unit/pos-station-live.test.ts`, `tests/integration/pos-orders-postgres.test.ts`, `pos-station-postgres.test.ts`, `pos-orders-db-postgres.test.ts`, `pos-orders-speed-postgres.test.ts`, harness `tests/integration/helpers/pos2-harness.ts`.

### 16.4 Speed measured (13.5), real HTTP on localhost

PostgreSQL 16.15 and the API on one machine, Node 24.22.3, `fetch` against the listening server (JSON, gzip as a browser asks); `tests/integration/pos-orders-speed-postgres.test.ts`, run three times. Data: 400 items + 20 deals, 1 500 orders in the day (1 300 Done), 200+ open tickets of one department and 600+ open in the branch (each open order: a 3-line Pizza ticket with Urdu names, add-ons and instructions, a drink and a juice ticket).

| Check | p50 / p95 of run 1; p95 of runs 2 and 3 | Target |
|---|---|---|
| send order → KDS_TICKET event on a department screen's stream (20 sends) | 20.9 / 35.0 ms; 22.1, 28.6 ms | < 1 s |
| `POST /api/pos/orders`, 10 lines on 3 departments (50 sends) | 21.8 / 36.9 ms; 21.9, 28.6 ms | < 200 ms p95 |
| `GET /api/kds/board` as a STATION, 200+ open tickets (372 KB JSON before compression; 30 reads) | 54.5 / 87.5 ms; 69.5, 61.0 ms | < 200 ms p95 |
| `GET /api/kds/board` all departments, 500 of 600+ open (20 reads) | 58.5 / 68.4 ms; 41.6, 34.7 ms | — |
| `POST /api/kds/tickets/:id/ready`, 3-line ticket (40 taps) | 18.2 / 31.8 ms; 17.1, 18.6 ms | < 300 ms |
| `GET /api/pos/start` with 200+ open orders (30 reads) | 16.2 / 29.3 ms; 12.3, 10.7 ms | < 200 ms p95 |

### 16.5 Checks run (2026-12-11, Node 24.22.3, PostgreSQL 16.15)

- Full backend suite: 66 files, 1 470 tests passed (0 failed, 0 skipped). The new POS-2 files (73 tests: 2 unit files, 4 integration files) passed three times in a row; no flaky test was seen.
- `npm run typecheck`, `npm run lint`, `npm run db:reference -- --check` (against a freshly migrated `_test` database): clean.
- Not verified here: the frontend (other branches), a LAN / two-browser measurement and the 30-second cut test of 9.5 (QA, 13.5).

## 17. Build notes (frontend-POS, branch `feat/pos-2-fe-pos`, 2026-12-11)

Written by the Frontend-POS agent while building its part of section 14 against this contract only (backend not merged; `fetch` stubbed with `fetch-routes.ts` and typed fixtures, live events with `dispatchLiveData` / `dispatchLiveReset`). Each point is the safest reading of something the contract leaves open; none changes a shape of section 6.

1. **Branch:** the Master named it `feat/pos-2-fe-pos` (section 14 says `feat/pos-2-frontend-pos`).
2. **Chunk `posOrder`:** `src/features/pos/order/index.ts` re-exports `PosPage` (`/pos`) and `DaysPage` (`/pos/days`) so both are one lazy chunk, as 11.1 asks; the file names of 11.1 are kept. Nothing in the shell imports `features/pos` or `features/kitchen-screen` statically (test).
3. **`/kds` and the placeholder:** `routes.ts` has `kds: () => import('../features/kitchen-screen/KdsPage')` and `App.tsx` the `/kds` route line, with the "Kitchen screens" nav entry. On this branch `features/kitchen-screen/KdsPage.tsx` is a **placeholder** (marked "replaced by Frontend-KDS") so the build stays green; at the merge the Frontend-KDS file replaces it whole (an add/add conflict on that one file: take the KDS version). `features/kitchen-screen/types.ts` is not created here (section 14 gives that folder to Frontend-KDS). The KDS branch may point the `kds` loader at an index if `StationApp` shares the chunk; the route line stays.
4. **`useExtraLiveTopics(topics, onHello?)`** (exported from `features/notifications/NotificationsProvider.tsx`, for `/pos` and `/kds`): ref-counted per topic; the stream asks `BASE_LIVE_TOPICS` then the extra topics sorted; `StreamController.setTopics` aborts the open connection and reconnects at once with the new `X-Live-Topics` and the last event id (no back-off, no "offline"); while paused it only remembers them. `onHello({ fresh, topics })` runs at each `hello` whose accepted topics include all asked ones; `fresh` = no `Last-Event-ID` was sent (nothing caught up): the page reads its data again. A reconnect made only to change topics does not re-read the notification list (notifications resume from the same id). Outside a provider (tests, the STATION app with its own stream) the hook does nothing. A page mounted before the stream starts is already in the first connect's topics.
5. **POS first read vs the stream (9.5):** the Counter reads `GET /api/pos/start` at once (fast first paint) and again on a `fresh` hello carrying `POS_ORDER`. Warm (the app stream already had a hello): 2 requests (start + menu, usually `304`). Opening `/pos` cold (the app's first connect is replaced before its hello): one more start read. Safer than waiting for the stream before the first read (a down stream would block the screen).
6. **Layout:** one screen with two views — "New order" (categories · tiles · cart) and "Orders · n in kitchen · m ready" (the board) — rather than both side by side; the Orders tab turns green for 10 s when an order becomes Ready (with the sound), so the cashier sees it while selling. Board tabs In kitchen (n) · Ready (n) · Done. `/pos` always shows the sidebar as the rail (the pinned preference is kept for other screens; pinning has no effect on `/pos`) and uses the full width.
7. **Sound (R-38):** a two-tone Web Audio beep (no file), one per burst of READY arrivals within 1 s, only for a row the board knew as IN_KITCHEN arriving READY from a live event — never on the initial load, a re-read or a save's own answer.
8. **Cart:** an ITEM with one size and no add-on groups is added by a tap (the same line + 1); otherwise the item sheet. Tapping a cart line opens its sheet again to change it. Deal sheet: per part, one entry per chosen option, carrying that option's add-ons and instruction for its whole quantity; FIXED parts and CHOICE parts with a single offered option follow the deal quantity; a split choice must be completed again after the number of deals changes. "One pizza with extra cheese and one without" inside one deal needs two deal lines (8.2 allows several entries of one option; the sheet does not offer it). The cart stepper of a deal works only when every part has one choice ("Tap the deal to change it" otherwise). At most 50 lines (Send blocked beyond).
9. **Idempotency key (11.7):** a key is reused only while the cart is unchanged **and** the body is byte-identical; any change of lines, order type or customer fields drops the key (new key at the next Send) and drops an offered Retry (its sessionStorage entry too). Network error, 5xx or a 20-second soft timeout → "Retry sending" with the same key and body (the timed-out request is not aborted; a late answer is ignored — the live POS_ORDER row brings the order). Any 4xx clears the key. sessionStorage `pos.pending_send` holds `{ key, kind, orderId, label, body }` from Send to the answer; after a reload a banner offers "Send again" (same key and body) or "Discard"; the cart itself is not restored.
10. **Price changes:** each cart entry remembers the prices it was added at; any difference with the current menu (after `409 MENU_CHANGED`'s one menu re-read, or after a MENU event before Send) shows "Price changed: 1,200 → 1,250" on the line and the new total; the next Send carries the new `expected_*`. The 409's per-line details are not shown separately (the re-read menu gives the same numbers).
11. **Lines not available:** `409 ITEM_NOT_AVAILABLE` / `DEAL_CHOICE_INVALID` mark the cart entries at `line_index` ("Not available today" / "This deal changed on the menu") until removed or changed; the menu is re-read once. Independently, an entry whose size, add-on or deal option is no longer in the selling menu, or whose deal parts no longer add up, is red; both block Send.
12. **Order-type fields:** validated in the browser before Send (phone pattern of 6.1, name ≤ 60, address ≤ 300, no control characters); Takeaway sends name / phone only when typed; Dine-in sends only `pos_table_id`; Delivery requires all three. Shown name / address inputs allow a little over the limit so the message can explain.
13. **Counter per device (O-15):** a dialog is forced while the stored `pos.counter_id` is missing or not in `start.counters`; `COUNTER_INACTIVE` / `POS_COUNTER_NOT_FOUND` forget it and ask again. A viewer without `pos.order.create` sees the board only and needs no counter.
14. **Board rows:** the start answer is the truth for In kitchen / Ready (a remembered newer row wins over an older answer); Done rows already shown are kept; a live row of another business day is not added. Done is read on demand (50 per page, `day_id` of the open day; without an open day the server's newest day). Minutes since sent from the `server_time` offset, refreshed every 30 s. No late colour on the POS board (11.3 does not ask for it).
15. **Hand-over (12.2):** "Done" always sends `{}` first; only a `409 ORDER_NOT_READY` shows "Pizza is not marked Ready. Hand over Token 21 · #1041 anyway?" with its tickets and "Those items will count as Ready now, recorded in your name. Woh cheezen tab 'Tayyar' maani jayengi.", then `{ confirm_not_ready: true }`. Ready rows have a quick "Done"; the detail has "Done (hand over)" for any order not Done.
16. **Kitchen slip (R-27):** only the ticket's own lines (ITEM / DEAL_PART with that `ticket_id`), quantity × name (+ Urdu), size unless "Regular", deal name · part label, "+ add-on", instruction boxed; token / table, order number, type, department, "Added items" for batch > 1, sent time. No prices — and, applying 3.20 to the paper slip too, no customer name, phone or address. Rendered through a portal with print CSS (80 mm) and removed after `afterprint`.
17. **"Not available today":** "On the menu" lists the selling menu's items and deals (an item unsellable for another reason is not there); "Hidden today" reads `GET /api/pos/menu/items?available=false&active=true&limit=500`. After a switch the menu cache is asked once (besides the MENU event).
18. **Business day:** the header shows "Day 13 Dec", plus "Day started on 13 Dec — close it when service ends" whenever `business_date` is not today's Asia/Karachi date; with no day "Day not started" with Start day (`pos.day.manage`) and Check again. `409 DAY_ALREADY_OPEN` on Start is taken as success. The close dialog says only "Close the day? Tokens start again at 1." and the order count (nothing about screens); `409 DAY_HAS_OPEN_ORDERS` lists the orders with Done each (the hand-over confirmation where needed); Close stays pressable (the server checks again).
19. **Navigation:** POS section = Counter (`pos.order.view`), Kitchen screens (`kds.ticket.view`, never for STATION), Business days (`pos.day.manage`), POS setup (hidden for the CASHIER role whatever its codes — new `NavItem.hiddenForRoles`). All four are hidden for the KITCHEN role (O-17). A Cashier lands on `/pos`; Owners still on `/items`.
20. **Users:** the Department select reads `GET /api/pos/departments?active=true&limit=500` through `users/api.ts` (so the Users chunk does not pull `pos/api`); a switched-off current department is shown "(off)". `pos_department_id` is sent on create for STATION, and on edit when it changed or with a role change to STATION; a role change away omits it (5.4). Warnings: a Department screen whose role or department changes — "Its screen will be signed out."; another role changed to Department screen — "This user will be signed out everywhere." The per-user Permissions dialog of a Department screen offers only `kds.*` rows (4.3 point 3; the server refuses the rest anyway).
21. **Matrix:** non-`kds.*` cells of the Department screen column are disabled with the hint as `title` / `aria-description` and in a note above the table; the group tick box of that column covers `kds.*` codes only (none for other groups); the "Receive more than was sent" pre-tick never applies to it. Older servers without `roles.CASHIER` / `roles.STATION` show empty columns.
22. **Shared test helpers:** `src/test/permissions.ts` has the POS-2 catalog and `CASHIER_CODES` / `STATION_CODES`; `src/test/auth.tsx` `fakeUser` knows both roles (STATION with `pos_department` Pizza `d1`). The KDS branch should use these, not a second copy (a merge conflict there: keep one).
23. **Not verified here:** anything against the real backend (not merged); printing on a real 80 mm printer; the beep in a real browser (jsdom has no Web Audio; the sound function is replaced in tests); Playwright screenshots use a stubbed API.

## 18. Build notes (frontend-KDS, branch `feat/pos-2-fe-kds`)

Written by the Frontend-KDS agent while building the Frontend-KDS part of section 14 against this contract only (backend and Frontend-POS not merged; `fetch` stubbed with `fetch-routes.ts` and typed fixtures, live events with `dispatchLiveData` / `dispatchLiveReset`). Each point is the safest reading of something the contract leaves open; none changes a shape of section 6.

1. **Files:** `src/features/kitchen-screen/` — `types.ts` (6.2 / 6.11 KDS shapes), `api.ts`, `messages.ts`, `board-store.ts` (state outside React), `use-kds-board.ts`, `clock.ts`, `sound.ts`, `TicketCard.tsx` (card + Ready strip item), `KdsBoardView.tsx`, `ConnectionBar.tsx`, `StationApp.tsx`, `KdsPage.tsx`, `index.ts` (the chunk entry), `station-gate.tsx` (the small eager part used by `App.tsx`), `shared-duplicates.ts`. `App.tsx`: one block in `AuthGate` (below).
2. **Local duplicates of shared definitions (Master dedupes at merge),** all marked "duplicate of shared definition added by Frontend-POS; Master dedupes at merge": in `shared-duplicates.ts` — `KDS_TICKET_TOPIC` (`lib/live.ts` `LIVE_TOPICS`), `STATION_ROLE` / `isStationUser` / `StationUser` (`lib/auth-types.ts` `Role` += `STATION`, `UserBasics.pos_department`), and a stand-in `useExtraLiveTopics` (the `NotificationsProvider` hook of 9.5; on this branch it only keeps a reference-counted set, so `/kds` gets **no** KDS_TICKET events until the provider's hook replaces it); in `TicketCard.tsx` — `URDU_FONT_STACK` (copy of `features/pos/setup/shared.tsx`, kept local so the `kds` chunk does not pull POS setup code; this one may stay).
3. **One chunk:** `App.tsx` loads `StationApp` from `features/kitchen-screen/index.ts`; the `/kds` route that Frontend-POS adds with the nav should load `KdsPage` from the same entry (`kds: () => import('../features/kitchen-screen')`, `KdsPage: screen('kds', 'KdsPage')`), so both are one `kds` chunk.
4. **`AuthGate`:** signed out → `StationAwareLoginPage` (the normal Login screen, plus the signed-out state of point 6); `must_change_password` → the existing change-password page (unchanged order); role `STATION` → `<StationScreen/>` (lazy `StationApp`) at every URL, before `SignedInApp` — so no `AppShell`, `NotificationsProvider` or `usePushSync`. Test: every request of the STATION app is `/api/auth/*`, the stream or `/api/kds/*`.
5. **Stream and first read (STATION):** the app opens its own `startNotificationStream` with `topics: ['KDS_TICKET']` and reads the board after the stream's first (fresh) `hello`; if no `hello` comes within 3 s (server unreachable) it reads the board anyway, so the screen is never blank. A resumed connection (with `Last-Event-ID`) reads nothing (catch-up events); `data_reset` → one board read (debounced 500 ms). The board read of a STATION sends **no** `department_id` (6.11: the server scopes it); the screen also lists only tickets of its own `pos_department.id` as a second check (when `/me` carries it). `/kds` reads its board on mount and at every chip change (one request; a chip is a new store).
6. **Signed out from elsewhere:** the stream's `revoked` carries no reason, so the screen cannot tell a new login of the same screen user (`REPLACED_BY_LOGIN`) from the Owner's End session, a password reset or a role / department change. Every such end shows one state: a red bar "This screen was signed in somewhere else" above the Login screen with the 11.4 [DEFAULT] text "Signed out: this login was used on another device or ended by the Owner. If that was not you, tell the Owner." To show it also after a reload (the start-up refresh fails), the browser keeps a flag `kds.station_screen` in `localStorage` while a STATION is signed in; only the screen's own 2-second sign-out, or a login of another role on that browser, clears it. How the end is found: stream `revoked` → `GET /api/auth/me` (401 → refresh 401 → the app's existing "session ended" path); any 401 that a refresh cannot fix → the same path.
7. **Never signed out by time:** no idle timer anywhere in the STATION app; the stream refreshes the token itself on `reauth` (`hadActivity` is always true for a screen), so the 15-minute token never pauses it. When a refresh fails: 401 → point 6; a network error → try again every 5 s (the screen stays signed in, "Reconnecting…"). Test: 24 hours of fake time, no logout request, screen still shown.
8. **Ready / take back:** optimistic (a whole-ticket Ready moves the card to the Ready strip at once in a pending style; a line tap ticks the line). A tap on a line that is already Ready takes **that line** back (`recall` with its `line_ids`) — the only way to correct one mistaken line before the ticket is Ready; a line whose own action is still on its way ignores taps, so a double tap never sends Ready and then take-back. `Undo` in the Ready strip takes back the whole ticket (`recall` without `line_ids`). Refusals revert the card with a message (8 s, large, closable): `409 ORDER_DONE` also reads the ticket again (its `order_done` takes it off the screen); `404 KDS_TICKET_NOT_FOUND` removes it; network error → "not saved, tap again".
9. **`429 KDS_RATE_LIMITED`:** one automatic retry after 1 s (`Retry-After: 1`), keeping the pending style; a second 429 reverts with "Too many taps at once. Wait a second, then tap again."
10. **Sound:** a Web Audio beep (two short notes, no file) for a ticket of the screen's own department never shown before with status `NEW`, at most one per 2-second burst; none for the first board; a board re-read after `data_reset` that finds unseen open tickets also beeps once. Sound is off until "Tap to start" (STATION) or the Sound toggle (`/kds`, off by default; no overlay inside the ERP).
11. **"Tap to start"** overlay also asks for full screen (ignored where refused). Wake lock is requested only where the browser offers it (secure context); otherwise the overlay shows the never-sleep note "Set this device never to sleep and never to lock: on the restaurant network the screen cannot keep itself awake." (O-19).
12. **`lines_omitted`:** the card keeps the lines it had (a new ticket shows "Loading the items…") until one `GET /api/kds/tickets/:id` brings them; at most one read per ticket at a time (an event during the read gives one more read).
13. **Ready strip:** the board's `recent_ready` (≤ 20) plus live Ready tickets, newest Ready first; the strip shows 10 and the count of all; a ticket leaves on `order_done`. A Ready ticket whose order is not Done stays until the board re-read no longer lists it.
14. **Card:** title "Token 23" (takeaway), "Delivery 17" (delivery, its token), "Table T4" (dine-in), the type word (Takeaway / Delivery / Dine-in), "#1043" small, "Added items" when `batch_no > 1`, the department name only on `/kds` "All"; timer "n min" on the server clock (every 15 s; a card re-renders only when its minute changes); late = header red when minutes ≥ `late_after_minutes`. Lines: "2 ×", Urdu name large (`dir="rtl" lang="ur"`, POS-1 font stack; the Urdu size after it) with English name and size below, size unless "Regular" (any case), "Deal 1 · Drink", "+ add-on", instruction in a yellow box, CANCELLED struck through and not tappable. No price or customer field exists in the types; a test checks the rendered text.
15. **Speed:** every card subscribes to its own ticket (`useSyncExternalStore`); an event re-renders the one card it changed, a new ticket adds a card without re-rendering the others (tested with a render counter). Chunk sizes in the branch report.
16. **No business day open:** an info line "No business day is open. Tickets appear once the counter starts the day." (the board answers `day: null`). `truncated` → a warning line.
17. **Not verified on this branch:** a real backend (routes, `KDS_TICKET` events, `revoked` on `REPLACED_BY_LOGIN`), `/api/auth/me` with `pos_department` (without it the header shows the display name and no client-side department filter applies), the provider's `useExtraLiveTopics` (point 2), sound / full screen / wake lock on a real tablet.

## 19. Integration notes (branch `feat/pos-2`, 2026-12-11)

Written by the Integration agent after joining `feat/pos-2-be`, `feat/pos-2-fe-pos`, `feat/pos-2-fe-kds` and main f2ea0d7. Each point is a fix made at the join or the one reading chosen where the contract left a choice; no shape of section 6 and no business rule changed.

1. **KDS duplicates removed (18.2).** `features/kitchen-screen/shared-duplicates.ts` is deleted. `/kds` asks `KDS_TICKET` through the real `useExtraLiveTopics` of `NotificationsProvider` (with the stand-in, `/kds` got no KDS_TICKET events); a fresh `hello` carrying KDS_TICKET reads the board again, a resumed one relies on the catch-up (9.5). The topic is the `LIVE_TOPICS` value `'KDS_TICKET'` (`KDS_TICKET_TOPIC` in `use-kds-board.ts`, typed `LiveType`); the STATION check uses `Role` / `CurrentUser.pos_department` of `lib/auth-types.ts` (`isStationUser` in `station-gate.tsx`). StationApp keeps its own `startNotificationStream({ topics: ['KDS_TICKET'] })`. `URDU_FONT_STACK` stays local in `TicketCard.tsx`.
2. **One `kds` chunk (17.3, 18.3).** `routes.ts`: `kds: () => import('../features/kitchen-screen')`, `KdsPage: screen('kds', 'KdsPage')`; the Frontend-POS placeholder is gone. The only static shell import of a POS / KDS feature is the small eager `kitchen-screen/station-gate` in `App.tsx` (18.4); the navigation test allows exactly that line.
3. **Test helpers.** One copy each of `src/test/auth.tsx` (`fakeUser` for CASHIER and STATION, department Pizza `d1`) and `src/test/permissions.ts` (POS-2 catalog, `CASHIER_CODES`, `STATION_CODES`). The KDS fixtures' `stationUser()` is `fakeUser('STATION')`, and their Pizza department is `d1`.
4. **End-to-end shape check.** The real API (migrated test database, runtime role with `runtime-grants.sql`) was driven through every route the POS, KDS and Users frontends call; each answer, error body detail and live event was written as a typed literal against the frontend's own types (`PosStart`, `PosOrder`, `PosOrderRow`, `BusinessDay`, `KdsBoard`, `KdsTicket`, `MenuItemRow`, `SellingMenu`, `CurrentUser`, `LoginResult`, `UserSummary`, `UserSessionView`, `Hello`, `LiveEvent`, `ItemNotAvailableLine`, `DealChoiceInvalidLine`, `MenuChangedLine`, `NotReadyTicket`) and type-checked (excess and missing properties, null handling): **no mismatch**. Also confirmed on the real server: `X-Menu-Version` on create, add items and availability; `Idempotent-Replay: true` on a replay, `409 IDEMPOTENCY_CONFLICT`, `400 IDEMPOTENCY_KEY_REQUIRED`; `X-Next-Cursor` on the order list; `/api/auth/me` carries `pos_department` (`{ id, name }` for STATION, `null` otherwise); a STATION stream's `hello` has zero notification counts and `topics: ['KDS_TICKET']`; a 50-line Pizza ticket (31 KB card) arrives as `lines: null, lines_omitted: true` and `GET /api/kds/tickets/:id` returns its lines; the first screen's stream gets `revoked` (data `{}`) about 0.1 s after a second login of the same STATION user, and its `/api/auth/me` answers 401; day close ends no screen session; the sessions list shows `STATION_SCREEN` with `null` end times. Every POS-2 error code of 6.13 is handled by the frontends except `DEPARTMENT_HAS_STATION_USERS`, whose server message is shown as is on the POS setup screen (it is already staff wording).
5. **Stale "No business day" line (fixed in the frontend).** KDS_TICKET rows carry no day, so a department screen that read its board before the counter started the day kept "No business day is open" above live tickets. Chosen reading: when a new ticket arrives while the board's `day` is not OPEN, the screen reads its board once (debounced like `data_reset`). A day **close** is still not live on department screens (as O-16 for the POS): the line returns at the next board read.
6. **POS-1 re-check follow-ups.** (a) Names (`nameText`: names, size names, deal part labels, add-on names) lose ZWNJ / ZWJ / LRM / RLM (and white space) at the start and end; uniqueness ignores those four marks anywhere: the services compare with `pos_name_key(name)` and the new additive migration `202612130020_pos_name_key.sql` adds the immutable function `pos_name_key(text)` (= `lower` without U+200C … U+200F) and eight unique indexes on it (departments, counters, tables, categories, items / deals, sizes per item, add-on groups, add-ons per group), mapped to the same `409 DUPLICATE_*` answers. The POS-1 `lower(name)` indexes stay. The migration refuses, naming the tables, if existing names already collide. Urdu texts (`urduText`) keep edge marks (a leading RLM is valid Urdu text; Urdu names are not unique). (b) Refused in every name and counted as not visible: U+2028, U+2029, U+2060 … U+2064 and the Hangul fillers U+115F, U+1160, U+3164, U+FFA0. (c) Both speed test files allow 90 s per test; the p95 assertions are unchanged. (d) The refused-character message is "Name has a hidden or special character. Please retype it."
7. **Smoke (Python Playwright, built app served by the API).** Owner created with `npm run user:create-owner` (throwaway password, not stored in the repo); Cashier and Department screen (Pizza) created on the Users page; first logins change their passwords; POS as Cashier and the department screen as STATION in two browser contexts; a pizza plus a deal sent → the card on the Pizza screen in well under 1 s; Ready → the POS board shows it ready; Done; day closed → the screen stays signed in and Live; a second login of the screen user → the first screen shows "This screen was signed in somewhere else". Timings are in the integration report.

## 20. Review fixes 2026-12-11

Independent Security and QA reviews of `feat/pos-2` 79d652d both gave PASS WITH NOTES. Every note below was fixed on `feat/pos-2` (Backend + Frontend fix agent); the Master's decisions are marked. No business rule was added; MINOR-6 aligns the documents with the build (DEFAULT, Master).

| Finding | Fix | Tests |
|---|---|---|
| **S-MINOR-1** look-alike names through other invisible characters | `backend/src/pos/domain/schemas.ts`: names and Urdu names refuse every control character, U+2028 / U+2029, the Braille blank U+2800 and every `Default_Ignorable_Code_Point` **except ZWNJ / ZWJ / LRM / RLM** (U+00AD, U+034F, U+061C, U+115F/1160, U+17B4/17B5, U+180B–180F, U+200B, U+202A–202E, U+2060–206F, U+3164, U+FE00–FE0F, U+FEFF, U+FFA0, U+FFF0–FFF8, U+1BCA0–1BCA3, U+1D173–1D17A, U+E0000–E0FFF; Node 24 supports `\p{Default_Ignorable_Code_Point}`, Unicode 17). "Visible" also excludes default-ignorables and U+2800. Names are stored in **NFC** (normalised before trimming). Key = `lower(NFC(name without default-ignorables))`, the same in `nameKey()` (explicit class, checked against `\p{…}`) and `pos_name_key()` (PostgreSQL 16 `normalize(…, 'NFC')` is IMMUTABLE; ranges written with `U&''` escapes, file ASCII only). Renames run the duplicate check whenever the text changes (before: only when the lower-case text changed). Probes: "Gri"+U+00AD/U+034F/U+061C/U+180E/U+206A/U+17B4+"ll", "Grill"+U+FE0F/U+E0041/U+2800, a name of only U+2800 → 400; "Cafe"+U+0301 → stored "Café", duplicate of "Café" → 409; Urdu with ZWNJ, diacritics, ، and ۔ accepted. | `tests/unit/pos-text-rules.test.ts`; `pos-menu-postgres.test.ts` (probes over HTTP); `pos-name-key-postgres.test.ts` (database key = API key over all 4 170 default-ignorable code points + NFC / Urdu samples) |
| **S-MINOR-2** order free text | `order-schemas.ts` `optionalText` (instruction, customer name, delivery address) refuses the same set; text with no visible character (only spaces / ZWNJ / RLM …) becomes `null`, so a delivery's required name or address answers 400. | `pos-text-rules.test.ts`; `pos-orders-postgres.test.ts` (four more 400 cases) |
| **S-MINOR-3** "Send again" banner not tied to the user | `pos.pending_send` carries `userId` and `branchId`; the Counter ignores and removes an entry of another user / branch (or without an owner). Sign-out removes it; a sign-in of a different user (or branch) removes it; the same user keeps it. The shell part is `frontend/src/lib/pending-send-owner.ts` (no POS chunk in the shell). | `PosCounter.test.tsx` (3 foreign entries, owner recorded), `lib/auth.test.tsx` (logout, other user, other branch, same user) |
| **N-1** `'infinity'` expiry in push action tokens | `push-sender.ts`: the session query excludes `STATION_SCREEN` and the end goes through `fromDbTime()`. | covered by the existing push integration tests (no STATION push path exists to test directly) |
| **M-1** Users: Edit of other users under Last login (pre-existing on main) | Actions column 560 px default / 480 px min (not resizable); its cell wraps the buttons (`flex-wrap`, no `overflow-hidden`), so they never slide under the previous cell. Real Chromium (Playwright) at 1366 × 768 and 1920 × 1080: `elementFromPoint` at the centre of "Edit Pizza Screen" is that button and a pointer click opens the dialog (before the fix: the Last login `td`, click timed out). One line at 1920; two lines at 1366. | `StationUser.test.tsx` (pointer click opens Edit; wrap classes; width) |
| **MINOR-1** Department hidden on Users at 1366 | The kitchen / department is on its own line under the role badge (`title` holds the full name); Role column min 130 px. Checked in Chromium at 1366 and 1920. | `StationUser.test.tsx` |
| **MINOR-2** "Sent" toasts cover Send at 1366 × 768 | `ToastProvider` gained `useToastPlacement('top')`; the Counter uses it: toasts at the top centre, only the newest success toast kept (errors all stay); other screens unchanged (bottom-right). Chromium at 1366 × 768 after three sends: one toast, top; the element at the centre and corners of "Send to kitchen" is the button. | `Toast.test.tsx` |
| **MINOR-3** slow reconnect (up to 30 s) | `stream.ts` `reconnectDelay`: a stream asking `POS_ORDER` or `KDS_TICKET` (the Counter and department screens, incl. the STATION app) waits 1, 2, 5, 5 … s, each shortened by up to 20 % at random; other streams keep 1, 2, 5, 10, 30 s. Chromium: API stopped 12 s, then started: department screen stream back after 3.7–3.8 s, Counter after 3.3–4.5 s. | `stream.test.ts` |
| **MINOR-4** Close-day dialog stale count | The dialog reads the day again on open (`GET /api/pos/days?limit=1`, the newest day is the open one; a failed read keeps the page's count). | `PosCounter.test.tsx`, `DaysPage.test.tsx` |
| **MINOR-5** name-key migration refusal | **Master's decision applied:** split into `202612130005_pos_name_key_function.sql` (only the function, never fails, before the orders migration) and `202612130020_pos_name_key_unique.sql` (the eight unique indexes; refuses, changing nothing, with one line per clash: table, what it is in POS setup, the names with hidden characters as `<U+XXXX>`, then "Open POS setup, rename one of them, then run the update again."). With 0005 applied and 0020 refused the program runs: lists, duplicate refusals (the services compare with `pos_name_key`) and renames work; after the rename 0020 applies. `backend/scripts/pre-update-check.sql` holds the same query (test: identical text) as read-only psql input (`\gset` / `\if`, skipped without POS tables); `deploy/local-server/update.ps1` runs it after the build and **before** the backup and the stop, and stops with the list and the same steps ("UPDATE NOT DONE", nothing changed). PowerShell is **not run** here (static check `check-powershell.mjs` only); the SQL was run with psql 16 on Linux. Any development database that applied the old `202612130020_pos_name_key` must be re-created (no real database has it, Master). | `pos-name-key-postgres.test.ts`; `item-postgres` / `uom-brand-pack-postgres` migration lists |
| **MINOR-6** documents disagree | **Master's decisions:** (a) dine-in shows the table and gets **no** token (owner: "Token number aor delivery/takeaway/tlab jis trha ka order ho woh dikhy die in dikhy"): plan R-35, R-112, PKQ-30 row, acceptance 2 and the `KDS_TICKET` row now match 7.3 and the build (DEFAULT, Master). (b) Hand-over: the department screen **removes** the card; the "handed over" record is in the audit (HANDOVER_READY, the cashier) and on the POS order: "Update" notes on plan R-39, acceptance 12, the `KDS_TICKET` row and ADR-0023 ("Update 2026-12-11 (review fixes)"); earlier text kept. | documentation only |

**Checks (Node 24.22.3, PostgreSQL 16.15):** see the fix agent's report for the counts of this commit; Playwright scripts and screenshots are outside the repository (`/mnt/user-data/outputs/pos2-fix/`).

