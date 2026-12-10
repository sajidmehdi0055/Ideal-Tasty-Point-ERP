-- Up Migration
-- Phase P1b, phone push (ADR-0020 D-03; design
-- docs/engineering/phase-p1-notifications-design.md rev 3, 3.2, 4.4, 11.1).
-- Numbered after 202612110020_identity_approval_phone_session.
-- Additive only: three new tables with their guards, four nullable columns on
-- notification_action. Nothing here is ever deleted.

-- 1. Push subscriptions: one row per browser (device). The endpoint CHECK is
-- the database backstop of the API allow-list (3.2): https, a host name of
-- [a-z0-9.-] only, so no user name ('@'), no port (':') and no IPv6 literal.
CREATE TABLE push_subscription (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL REFERENCES user_session(id) ON DELETE RESTRICT,
  endpoint text NOT NULL CHECK (endpoint ~ '^https://[a-z0-9.-]+/' AND length(endpoint) <= 1024),
  p256dh text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth_secret text NOT NULL CHECK (auth_secret ~ '^[A-Za-z0-9_-]{22}$'),
  device_label text CHECK (device_label IS NULL OR (length(btrim(device_label)) > 0 AND length(device_label) <= 80)),
  user_agent text CHECK (user_agent IS NULL OR length(user_agent) <= 200),
  lock_screen_ack_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_success_at timestamptz,
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  disabled_at timestamptz,
  disabled_reason text CHECK (disabled_reason IN
    ('USER_TURNED_OFF', 'LOGGED_OUT', 'REPLACED', 'GONE', 'USER_DEACTIVATED', 'SESSIONS_REVOKED', 'PASSWORD_RESET', 'TOO_MANY_FAILURES')),
  CHECK ((disabled_at IS NULL) = (disabled_reason IS NULL))
);
CREATE UNIQUE INDEX push_subscription_active_endpoint ON push_subscription (endpoint) WHERE disabled_at IS NULL;
CREATE INDEX push_subscription_user_idx ON push_subscription (user_id) WHERE disabled_at IS NULL;
CREATE INDEX push_subscription_session_idx ON push_subscription (session_id) WHERE disabled_at IS NULL;

CREATE FUNCTION platform_guard_push_subscription_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.endpoint IS DISTINCT FROM OLD.endpoint
    OR NEW.p256dh IS DISTINCT FROM OLD.p256dh OR NEW.auth_secret IS DISTINCT FROM OLD.auth_secret
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A push subscription keeps its user, endpoint and keys';
  END IF;
  IF OLD.disabled_at IS NOT NULL THEN
    RAISE EXCEPTION 'A disabled push subscription is final';
  END IF;
  IF NEW.failure_count < 0 THEN
    RAISE EXCEPTION 'failure_count cannot be negative';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER push_subscription_guard BEFORE UPDATE ON push_subscription
FOR EACH ROW EXECUTE FUNCTION platform_guard_push_subscription_update();
CREATE TRIGGER push_subscription_no_delete BEFORE DELETE ON push_subscription
FOR EACH ROW EXECUTE FUNCTION platform_reject_history_mutation();
CREATE TRIGGER push_subscription_no_truncate BEFORE TRUNCATE ON push_subscription
FOR EACH STATEMENT EXECUTE FUNCTION platform_reject_history_mutation();

-- 2. One delivery per notification version and device.
CREATE TABLE push_delivery (
  id uuid PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES notification(id) ON DELETE RESTRICT,
  subscription_id uuid NOT NULL REFERENCES push_subscription(id) ON DELETE RESTRICT,
  change_seq bigint NOT NULL CHECK (change_seq > 0),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'SKIPPED', 'FAILED', 'GONE')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  not_before timestamptz NOT NULL,
  next_attempt_at timestamptz NOT NULL,
  lease_until timestamptz,
  http_status integer CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (notification_id, subscription_id, change_seq)
);
CREATE INDEX push_delivery_due_idx ON push_delivery (next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX push_delivery_notification_idx ON push_delivery (notification_id) WHERE status = 'PENDING';

CREATE FUNCTION platform_guard_push_delivery_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.notification_id IS DISTINCT FROM OLD.notification_id
    OR NEW.subscription_id IS DISTINCT FROM OLD.subscription_id OR NEW.change_seq IS DISTINCT FROM OLD.change_seq
    OR NEW.not_before IS DISTINCT FROM OLD.not_before OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A push delivery keeps its notification, device and version';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'A finished push delivery is final';
  END IF;
  IF NEW.attempts < OLD.attempts THEN
    RAISE EXCEPTION 'attempts only grows';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER push_delivery_guard BEFORE UPDATE ON push_delivery
FOR EACH ROW EXECUTE FUNCTION platform_guard_push_delivery_update();
CREATE TRIGGER push_delivery_no_delete BEFORE DELETE ON push_delivery
FOR EACH ROW EXECUTE FUNCTION platform_reject_history_mutation();
CREATE TRIGGER push_delivery_no_truncate BEFORE TRUNCATE ON push_delivery
FOR EACH STATEMENT EXECUTE FUNCTION platform_reject_history_mutation();

-- 3. Lock-screen action tokens (4.4): only the SHA-256 of the token is kept;
-- bound to one user, session, device, notification version and the exact
-- decision; at most one usable token per delivery.
CREATE TABLE notification_action_token (
  id uuid PRIMARY KEY,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  notification_id uuid NOT NULL REFERENCES notification(id) ON DELETE RESTRICT,
  change_seq bigint NOT NULL CHECK (change_seq > 0),
  push_delivery_id uuid NOT NULL REFERENCES push_delivery(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL REFERENCES user_session(id) ON DELETE RESTRICT,
  subscription_id uuid NOT NULL REFERENCES push_subscription(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action = 'APPROVE'),
  entity_type text NOT NULL CHECK (entity_type = 'REQUISITION'),
  entity_id uuid NOT NULL,
  decision jsonb NOT NULL CHECK (jsonb_typeof(decision) = 'array' AND jsonb_array_length(decision) BETWEEN 1 AND 10),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  outcome text CHECK (outcome IN ('APPLIED', 'ALREADY_DONE', 'REFUSED', 'EXPIRED', 'REVOKED')),
  http_status integer CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 60),
  CHECK (expires_at > created_at),
  CHECK ((used_at IS NULL) = (outcome IS NULL))
);
CREATE UNIQUE INDEX notification_action_token_live ON notification_action_token (push_delivery_id) WHERE used_at IS NULL;

CREATE FUNCTION platform_guard_action_token_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['used_at', 'outcome', 'http_status', 'error_code'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['used_at', 'outcome', 'http_status', 'error_code']) THEN
    RAISE EXCEPTION 'An action token keeps its binding; only its use is recorded';
  END IF;
  IF OLD.used_at IS NOT NULL THEN
    RAISE EXCEPTION 'An action token is used once';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER notification_action_token_guard BEFORE UPDATE ON notification_action_token
FOR EACH ROW EXECUTE FUNCTION platform_guard_action_token_update();
CREATE TRIGGER notification_action_token_no_delete BEFORE DELETE ON notification_action_token
FOR EACH ROW EXECUTE FUNCTION platform_reject_history_mutation();
CREATE TRIGGER notification_action_token_no_truncate BEFORE TRUNCATE ON notification_action_token
FOR EACH STATEMENT EXECUTE FUNCTION platform_reject_history_mutation();

-- 4. "From notification, with the device" (owner NQ-5): the device of a lock-screen action.
ALTER TABLE notification_action
  ADD COLUMN subscription_id uuid REFERENCES push_subscription(id) ON DELETE RESTRICT,
  ADD COLUMN session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  ADD COLUMN device_label text CHECK (device_label IS NULL OR length(device_label) <= 80),
  ADD COLUMN user_agent text CHECK (user_agent IS NULL OR length(user_agent) <= 200);

-- The demand detail names where a decision came from ("from phone notification (<device>)", 4.4 "Audit").
-- decision_ids: the exact stock_requisition_decision rows an APPLIED lock-screen action wrote (same transaction).
ALTER TABLE notification_action ADD COLUMN decision_ids uuid[];
CREATE INDEX notification_action_decision_ids_idx ON notification_action USING gin (decision_ids) WHERE decision_ids IS NOT NULL;

-- Down Migration
-- Refuses (and changes nothing) while any subscription, delivery or token
-- exists, or any notification action has a device. Otherwise drops them.
LOCK TABLE push_subscription, push_delivery, notification_action_token, notification_action IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM push_subscription) OR EXISTS (SELECT 1 FROM push_delivery)
     OR EXISTS (SELECT 1 FROM notification_action_token)
     OR EXISTS (SELECT 1 FROM notification_action WHERE subscription_id IS NOT NULL OR session_id IS NOT NULL
                OR device_label IS NOT NULL OR user_agent IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of phone push refused: push subscriptions, deliveries or lock-screen actions exist';
  END IF;
END $$;
DROP INDEX notification_action_decision_ids_idx;
ALTER TABLE notification_action DROP COLUMN decision_ids;
ALTER TABLE notification_action DROP COLUMN user_agent, DROP COLUMN device_label, DROP COLUMN session_id, DROP COLUMN subscription_id;
DROP TABLE notification_action_token;
DROP FUNCTION platform_guard_action_token_update();
DROP TABLE push_delivery;
DROP FUNCTION platform_guard_push_delivery_update();
DROP TABLE push_subscription;
DROP FUNCTION platform_guard_push_subscription_update();
