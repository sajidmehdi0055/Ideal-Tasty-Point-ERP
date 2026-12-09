-- Up Migration
-- Phase P1a, live notifications (ADR-0020 D-03; design
-- docs/engineering/phase-p1-notifications-design.md revision 3, 2.2, 2.5,
-- 2.6, 11.1): the transactional outbox, the per-user change counter, the
-- notifications themselves and the append-only log of actions taken from a
-- notification. Numbered after 202612090050_inventory_kitchen_demand (main).
-- Additive only: new sequence, tables, indexes, functions and triggers; no
-- existing row or object is changed. Nothing here is ever deleted (2.7).

-- 1. The rule shared by every table below: history is never deleted or
-- truncated (same body as inventory_reject_history_mutation()).
CREATE FUNCTION platform_reject_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Notification and outbox records are never deleted';
END;
$$;

-- 2. Per-record order of events (2.6). Drawn by the writer while the
-- record's own lock is held, so two events of one record are numbered in
-- commit order. Global; only the order within one record matters.
CREATE SEQUENCE outbox_entity_seq AS bigint START WITH 1 NO CYCLE;

-- 3. The outbox: one row per business event, written in the business
-- transaction (commits or rolls back with it).
CREATE TABLE outbox_event (
  id uuid PRIMARY KEY,
  event_type text NOT NULL CHECK (event_type ~ '^[a-z_]+\.[a-z_]+$'),
  home_node text NOT NULL CHECK (length(home_node) BETWEEN 1 AND 40),
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entity_type text NOT NULL CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION')),
  entity_id uuid NOT NULL,
  location_id uuid REFERENCES stock_location(id) ON DELETE RESTRICT,
  facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object' AND octet_length(facts::text) <= 4096),
  dedupe_key text NOT NULL UNIQUE CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  actor_id text,
  entity_seq bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  processed_at timestamptz,
  resolved_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 200)
);
CREATE INDEX outbox_event_due_idx ON outbox_event (next_attempt_at) WHERE processed_at IS NULL;
-- The worker's claim order (ORDER BY created_at, entity_seq ... LIMIT 1): with a
-- 20 000-event backlog the claim takes about 0.07 ms instead of 8 ms (QA note).
CREATE INDEX outbox_event_pending_order_idx ON outbox_event (created_at, entity_seq) WHERE processed_at IS NULL;
CREATE INDEX outbox_event_entity_idx ON outbox_event (entity_type, entity_id, event_type, entity_seq) WHERE resolved_at IS NULL;

-- Backstop 1 (2.2): the business fact is fixed; only the processing state
-- changes, and processed_at / resolved_at are set once.
CREATE FUNCTION platform_guard_outbox_event_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.event_type IS DISTINCT FROM OLD.event_type
     OR NEW.home_node IS DISTINCT FROM OLD.home_node OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.entity_type IS DISTINCT FROM OLD.entity_type OR NEW.entity_id IS DISTINCT FROM OLD.entity_id
     OR NEW.location_id IS DISTINCT FROM OLD.location_id OR NEW.facts IS DISTINCT FROM OLD.facts
     OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
     OR NEW.entity_seq IS DISTINCT FROM OLD.entity_seq OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'An outbox event is fixed; only its processing state may change';
  END IF;
  IF OLD.processed_at IS NOT NULL AND NEW.processed_at IS DISTINCT FROM OLD.processed_at THEN
    RAISE EXCEPTION 'processed_at of an outbox event is set once';
  END IF;
  IF OLD.resolved_at IS NOT NULL AND NEW.resolved_at IS DISTINCT FROM OLD.resolved_at THEN
    RAISE EXCEPTION 'resolved_at of an outbox event is set once';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER outbox_event_guard_update BEFORE UPDATE ON outbox_event
FOR EACH ROW EXECUTE FUNCTION platform_guard_outbox_event_update();
CREATE TRIGGER outbox_event_no_delete BEFORE DELETE ON outbox_event
FOR EACH ROW EXECUTE FUNCTION platform_reject_history_mutation();
CREATE TRIGGER outbox_event_no_truncate BEFORE TRUNCATE ON outbox_event
FOR EACH STATEMENT EXECUTE FUNCTION platform_reject_history_mutation();

-- 4. Per-user change counter (3.1): a gap-free, commit-ordered number for
-- every change of a user's notifications (row lock held until commit).
CREATE TABLE notification_user_cursor (
  user_id uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE RESTRICT,
  last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0)
);
-- Backstop 4: last_seq only grows.
CREATE FUNCTION platform_guard_notification_cursor_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'A notification cursor belongs to one user';
  END IF;
  IF NEW.last_seq < OLD.last_seq THEN
    RAISE EXCEPTION 'A notification cursor only grows';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER notification_user_cursor_guard_update BEFORE UPDATE ON notification_user_cursor
FOR EACH ROW EXECUTE FUNCTION platform_guard_notification_cursor_update();
CREATE TRIGGER notification_user_cursor_no_delete BEFORE DELETE ON notification_user_cursor
FOR EACH ROW EXECUTE FUNCTION platform_reject_history_mutation();
CREATE TRIGGER notification_user_cursor_no_truncate BEFORE TRUNCATE ON notification_user_cursor
FOR EACH STATEMENT EXECUTE FUNCTION platform_reject_history_mutation();

-- 5. One row per recipient per event, collapsed (2.5). Texts, payload and
-- resolution hold only what every eligible recipient may always see (2.3).
CREATE TABLE notification (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES outbox_event(id) ON DELETE RESTRICT,
  recipient_user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  home_node text NOT NULL CHECK (length(home_node) BETWEEN 1 AND 40),
  branch_id text NOT NULL,
  event_type text NOT NULL CHECK (event_type ~ '^[a-z_]+\.[a-z_]+$'),
  entity_type text NOT NULL CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION')),
  entity_id uuid NOT NULL,
  location_id uuid,
  entity_seq bigint NOT NULL,
  required_permission text NOT NULL CHECK (length(required_permission) BETWEEN 1 AND 60),
  kind text NOT NULL CHECK (kind IN ('ACTION', 'INFO')),
  actions text[] NOT NULL DEFAULT '{}' CHECK (actions <@ ARRAY['APPROVE', 'REJECT']::text[]),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (length(body) <= 400),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 2048),
  -- In-app path only: exactly one leading slash, a fixed character class (2.2).
  link text NOT NULL CHECK (link ~ '^/(?!/)[A-Za-z0-9/_?=&.-]*$'),
  occurrences integer NOT NULL DEFAULT 1 CHECK (occurrences > 0),
  escalation_step integer NOT NULL DEFAULT 0 CHECK (escalation_step >= 0),
  change_seq bigint NOT NULL CHECK (change_seq > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  live_delivered_at timestamptz,
  acted_at timestamptz,
  resolved_at timestamptz,
  resolution jsonb CHECK (resolution IS NULL OR (jsonb_typeof(resolution) = 'object' AND octet_length(resolution::text) <= 512)),
  UNIQUE (recipient_user_id, change_seq),
  CHECK ((resolved_at IS NULL) = (resolution IS NULL))
);
CREATE UNIQUE INDEX notification_one_open_action
  ON notification (recipient_user_id, event_type, entity_id) WHERE kind = 'ACTION' AND resolved_at IS NULL;
CREATE INDEX notification_inbox_idx ON notification (recipient_user_id, created_at DESC);
CREATE INDEX notification_unread_idx ON notification (recipient_user_id) WHERE read_at IS NULL;
CREATE INDEX notification_entity_open_idx ON notification (entity_type, entity_id) WHERE resolved_at IS NULL;

-- Backstop 2 (2.2): identity, recipient, scope and link are fixed;
-- change_seq never goes down and grows with every visible change;
-- entity_seq never goes down; read_at, acted_at, resolved_at are set once;
-- a resolved notification is frozen except being read, acted on (an action
-- that committed just before the resolve) and confirmed delivered.
CREATE FUNCTION platform_guard_notification_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.recipient_user_id IS DISTINCT FROM OLD.recipient_user_id
     OR NEW.home_node IS DISTINCT FROM OLD.home_node OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.event_type IS DISTINCT FROM OLD.event_type OR NEW.entity_type IS DISTINCT FROM OLD.entity_type
     OR NEW.entity_id IS DISTINCT FROM OLD.entity_id OR NEW.location_id IS DISTINCT FROM OLD.location_id
     OR NEW.required_permission IS DISTINCT FROM OLD.required_permission OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.actions IS DISTINCT FROM OLD.actions OR NEW.link IS DISTINCT FROM OLD.link
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A notification keeps its recipient, record, permission, buttons and link';
  END IF;
  IF NEW.change_seq < OLD.change_seq THEN
    RAISE EXCEPTION 'change_seq of a notification never goes down';
  END IF;
  IF NEW.entity_seq < OLD.entity_seq THEN
    RAISE EXCEPTION 'entity_seq of a notification never goes down';
  END IF;
  IF (OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at)
     OR (OLD.acted_at IS NOT NULL AND NEW.acted_at IS DISTINCT FROM OLD.acted_at)
     OR (OLD.resolved_at IS NOT NULL AND NEW.resolved_at IS DISTINCT FROM OLD.resolved_at) THEN
    RAISE EXCEPTION 'read_at, acted_at and resolved_at of a notification are set once';
  END IF;
  IF OLD.resolved_at IS NOT NULL AND (
       NEW.event_id IS DISTINCT FROM OLD.event_id OR NEW.entity_seq IS DISTINCT FROM OLD.entity_seq
       OR NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body
       OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW.occurrences IS DISTINCT FROM OLD.occurrences
       OR NEW.escalation_step IS DISTINCT FROM OLD.escalation_step OR NEW.resolution IS DISTINCT FROM OLD.resolution) THEN
    RAISE EXCEPTION 'A resolved notification is frozen';
  END IF;
  IF NEW.change_seq = OLD.change_seq AND (
       NEW.event_id IS DISTINCT FROM OLD.event_id OR NEW.entity_seq IS DISTINCT FROM OLD.entity_seq
       OR NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body
       OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW.occurrences IS DISTINCT FROM OLD.occurrences
       OR NEW.escalation_step IS DISTINCT FROM OLD.escalation_step OR NEW.read_at IS DISTINCT FROM OLD.read_at
       OR NEW.acted_at IS DISTINCT FROM OLD.acted_at OR NEW.resolved_at IS DISTINCT FROM OLD.resolved_at
       OR NEW.resolution IS DISTINCT FROM OLD.resolution) THEN
    RAISE EXCEPTION 'A visible change of a notification needs a new change_seq';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER notification_guard_update BEFORE UPDATE ON notification
FOR EACH ROW EXECUTE FUNCTION platform_guard_notification_update();
CREATE TRIGGER notification_no_delete BEFORE DELETE ON notification
FOR EACH ROW EXECUTE FUNCTION platform_reject_history_mutation();
CREATE TRIGGER notification_no_truncate BEFORE TRUNCATE ON notification
FOR EACH STATEMENT EXECUTE FUNCTION platform_reject_history_mutation();

-- 6. Append-only audit of actions taken from a notification (4.2).
-- Backstop 3: no UPDATE, DELETE or TRUNCATE, even for the schema owner.
CREATE TABLE notification_action (
  id uuid PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES notification(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN')),
  action text NOT NULL CHECK (action IN ('APPROVE', 'REJECT')),
  channel text NOT NULL CHECK (channel IN ('LIVE', 'CENTRE', 'PUSH', 'LOCK_SCREEN')),
  entity_type text NOT NULL CHECK (entity_type IN ('REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION')),
  entity_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('APPLIED', 'ALREADY_DONE', 'REFUSED')),
  http_status integer NOT NULL CHECK (http_status BETWEEN 100 AND 599),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 60),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX notification_action_notification_idx ON notification_action (notification_id);
CREATE TRIGGER notification_action_immutable BEFORE UPDATE OR DELETE ON notification_action
FOR EACH ROW EXECUTE FUNCTION platform_reject_history_mutation();
CREATE TRIGGER notification_action_no_truncate BEFORE TRUNCATE ON notification_action
FOR EACH STATEMENT EXECUTE FUNCTION platform_reject_history_mutation();

-- Down Migration
-- Refuses (and changes nothing) while any outbox event, cursor, notification
-- or notification action exists: that history is never deleted. Otherwise
-- drops the P1a objects.
LOCK TABLE outbox_event, notification_user_cursor, notification, notification_action IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM outbox_event) OR EXISTS (SELECT 1 FROM notification_user_cursor)
     OR EXISTS (SELECT 1 FROM notification) OR EXISTS (SELECT 1 FROM notification_action) THEN
    RAISE EXCEPTION 'Rollback of notifications refused: outbox events or notifications exist and are never deleted';
  END IF;
END $$;
DROP TABLE notification_action;
DROP TABLE notification;
DROP FUNCTION platform_guard_notification_update();
DROP TABLE notification_user_cursor;
DROP FUNCTION platform_guard_notification_cursor_update();
DROP TABLE outbox_event;
DROP FUNCTION platform_guard_outbox_event_update();
DROP SEQUENCE outbox_entity_seq;
DROP FUNCTION platform_reject_history_mutation();
