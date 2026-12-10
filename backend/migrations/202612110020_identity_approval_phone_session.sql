-- Up Migration
-- Phase P1b, approval-phone sessions (ADR-0014 update 2026-12-09, Q-044 /
-- NQ-8; design docs/engineering/phase-p1-notifications-design.md rev 3, 4.5,
-- 11.1). Numbered after the live data head 202612110010 (the design's
-- 202612100030 would run before already-applied migrations, which
-- node-pg-migrate refuses on an upgraded database).
--
-- user_session gains a server-side class. The ADR-0014 guard is widened
-- only for that class and keeps every other property:
--  * id, user and created_at stay immutable; a revoked session stays frozen;
--  * absolute_expires_at may only go DOWN (the fallback), except in the one
--    UPDATE that enters APPROVAL_PHONE, and then never beyond login + 7 days;
--  * while APPROVAL_PHONE, idle expiry is at most last use + 12 hours;
--  * only an Owner or Manager (app_user.role now) may enter the class.
-- identity_audit gains APPROVAL_PHONE_STARTED, APPROVAL_PHONE_ENDED and
-- SESSION_REVOKED (CHECK widened only).

ALTER TABLE user_session
  ADD COLUMN session_class text NOT NULL DEFAULT 'STANDARD' CHECK (session_class IN ('STANDARD', 'APPROVAL_PHONE')),
  ADD COLUMN class_changed_at timestamptz;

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

ALTER TABLE identity_audit DROP CONSTRAINT identity_audit_event_type_check;
ALTER TABLE identity_audit ADD CONSTRAINT identity_audit_event_type_check CHECK (event_type IN (
  'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'LOGOUT', 'REFRESH_REUSE_DETECTED', 'PASSWORD_CHANGED', 'PASSWORD_RESET',
  'USER_CREATED', 'USER_UPDATED', 'SESSIONS_REVOKED', 'REFRESH_GRACE_USED', 'PERMISSIONS_CHANGED',
  'APPROVAL_PHONE_STARTED', 'APPROVAL_PHONE_ENDED', 'SESSION_REVOKED'));

-- Down Migration
-- Refuses (and changes nothing) while any session is or ever was an approval
-- phone, or any audit row uses a new event type. Otherwise restores the
-- ADR-0014 guard and constraint and drops the columns.
LOCK TABLE user_session, identity_audit IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM user_session WHERE session_class <> 'STANDARD' OR class_changed_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM identity_audit WHERE event_type IN ('APPROVAL_PHONE_STARTED', 'APPROVAL_PHONE_ENDED', 'SESSION_REVOKED')) THEN
    RAISE EXCEPTION 'Rollback of approval-phone sessions refused: approval-phone sessions or their audit rows exist';
  END IF;
END $$;
ALTER TABLE identity_audit DROP CONSTRAINT identity_audit_event_type_check;
ALTER TABLE identity_audit ADD CONSTRAINT identity_audit_event_type_check CHECK (event_type IN (
  'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'LOGOUT', 'REFRESH_REUSE_DETECTED', 'PASSWORD_CHANGED', 'PASSWORD_RESET',
  'USER_CREATED', 'USER_UPDATED', 'SESSIONS_REVOKED', 'REFRESH_GRACE_USED', 'PERMISSIONS_CHANGED'));
CREATE OR REPLACE FUNCTION identity_guard_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.absolute_expires_at IS DISTINCT FROM OLD.absolute_expires_at THEN
    RAISE EXCEPTION 'Session identity, owner and lifetime are immutable';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
    OR NEW.revoked_reason IS DISTINCT FROM OLD.revoked_reason
    OR NEW.refresh_token_hash IS DISTINCT FROM OLD.refresh_token_hash) THEN
    RAISE EXCEPTION 'A revoked session cannot be revived or rotated';
  END IF;
  RETURN NEW;
END;
$$;
ALTER TABLE user_session DROP COLUMN class_changed_at, DROP COLUMN session_class;
