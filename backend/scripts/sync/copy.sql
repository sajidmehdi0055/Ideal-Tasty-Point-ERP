-- VPS: turns a freshly copied database into the read-only copy the ERP runs on (ADR-0028 D-02). Run as a superuser:
--   psql ... -v schema_name=public -v local_schema=itp_local -v copy_role=itp_copy -f scripts/sync/copy.sql
-- After the migrations and scripts/runtime-grants.sql (for copy_role), before the app starts.
--
-- 1. The copy's login may read what the ERP reads, and change nothing in the copied tables.
-- 2. What the VPS itself must write (its own logins, their log, phones for its alarm) is in local_schema. The app's
--    search_path is local_schema, schema_name: there these tables stand in front of the copied ones of the same name.
\set ON_ERROR_STOP on
BEGIN;
CREATE SCHEMA :"local_schema";
SET LOCAL search_path = :"local_schema";
SELECT format('CREATE TABLE %I (LIKE %I.%I INCLUDING ALL)', t, :'schema_name', t)
  FROM unnest(ARRAY['user_session', 'user_session_refresh_history', 'identity_audit', 'push_subscription', 'push_delivery',
                    'notification_action_token']) AS t \gexec
-- The same rules as the originals: exactly the ERP's column grants (read before they are taken away below), and the guards.
-- Not user_session_guard_insert: it locks the user's row, which this login may not do in a copied table. What it
-- refuses (a department screen's login, an approval phone) cannot start here: only COPY_SIGN_IN_ROLES sign in.
SELECT format('GRANT %s (%I) ON %I TO %I', p, a.attname, c.relname, :'copy_role')
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped, unnest(ARRAY['INSERT', 'UPDATE']) AS p
 WHERE c.relnamespace = :'schema_name'::regnamespace AND to_regclass(format('%I.%I', :'local_schema', c.relname)) IS NOT NULL
   AND has_column_privilege(:'copy_role', c.oid, a.attnum, p) \gexec
SELECT replace(pg_get_triggerdef(t.oid), format(' ON %I.%I ', :'schema_name', c.relname), format(' ON %I.%I ', :'local_schema', c.relname))
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE NOT t.tgisinternal AND t.tgname <> 'user_session_guard_insert' AND c.relnamespace = :'schema_name'::regnamespace
   AND to_regclass(format('%I.%I', :'local_schema', c.relname)) IS NOT NULL \gexec

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA :"schema_name" FROM :"copy_role";
-- Column grants are not taken back by the line above.
SELECT format('REVOKE INSERT (%1$s), UPDATE (%1$s) ON %2$I.%3$I FROM %4$I', string_agg(format('%I', attname), ', '), :'schema_name', c.relname, :'copy_role')
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
 WHERE c.relnamespace = :'schema_name'::regnamespace AND c.relkind IN ('r', 'p') GROUP BY c.relname \gexec
REVOKE ALL ON ALL SEQUENCES IN SCHEMA :"schema_name" FROM :"copy_role";
-- A SECURITY DEFINER function writes with its owner's rights, whatever the caller may do. One row written here would
-- meet the restaurant's own row later and stop the copy. The ones a read calls are replaced below.
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, %I', p.oid::regprocedure, :'copy_role')
  FROM pg_proc p WHERE p.pronamespace = :'schema_name'::regnamespace AND p.prosecdef AND p.provolatile = 'v' \gexec

-- The user's password at sign-in, as a fingerprint: a password change at the restaurant ends the login here.
-- And how many times his logins were ended or his user was changed there: one more, and the login here ends too.
ALTER TABLE user_session ADD COLUMN password_key text, ADD COLUMN restaurant_events bigint;
-- Wrong passwords and locks of the VPS. The copied app_user row is never written here.
CREATE TABLE login_state (
  user_id uuid PRIMARY KEY,
  failed_login_count integer NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until timestamptz,
  last_login_at timestamptz
);
-- When the last heartbeat arrived (this server's clock) and when it was written (the restaurant's clock).
CREATE TABLE sync_state (
  id smallint PRIMARY KEY CHECK (id = 1),
  received_at timestamptz,
  written_at timestamptz
);
INSERT INTO sync_state (id) VALUES (1);
GRANT USAGE ON SCHEMA :"local_schema" TO :"copy_role";
GRANT SELECT ON user_session, user_session_refresh_history, push_subscription, push_delivery, notification_action_token TO :"copy_role";
GRANT UPDATE (password_key, restaurant_events) ON user_session TO :"copy_role";
GRANT SELECT, INSERT, UPDATE ON login_state TO :"copy_role";
GRANT SELECT (target_user_id, event_type) ON :"schema_name".identity_audit TO :"copy_role";
GRANT SELECT ON sync_state TO :"copy_role";

-- Rows that arrive by the copy run only REPLICA triggers, and no NOTIFY of the restaurant arrives. These wake the open
-- screens of the VPS, delivered when the copied transaction commits. The copy works as the owner of the tables, who
-- has no right in local_schema: hence SECURITY DEFINER for the one that writes there.
SELECT set_config('itp.local_schema', :'local_schema', true), set_config('itp.schema_name', :'schema_name', true) \g /dev/null
DO $do$
DECLARE l text := current_setting('itp.local_schema'); s text := current_setting('itp.schema_name');
BEGIN
  -- Work some reads do first at the restaurant (day-end snapshot, first reasons, due repeating orders). Here its result
  -- arrives by the copy; these stand in front of the real functions and only read.
  EXECUTE format($f$CREATE FUNCTION %1$I.inventory_stock_snapshot_refresh(p_branch_id text, p_max_days integer)
    RETURNS TABLE (built_through date, built_days integer, rebuilt_from date) LANGUAGE sql STABLE AS
    'SELECT max(d.business_day), 0, NULL::date FROM %2$I.stock_snapshot_day d WHERE d.branch_id = $1'$f$, l, s);
  EXECUTE format($f$CREATE FUNCTION %I.inventory_seed_count_reasons(p_branch_id text) RETURNS void LANGUAGE sql STABLE AS 'SELECT'$f$, l);
  EXECUTE format($f$CREATE FUNCTION %I.inventory_seed_adjustment_reasons(p_branch_id text) RETURNS void LANGUAGE sql STABLE AS 'SELECT'$f$, l);
  EXECUTE format($f$CREATE FUNCTION %I.inventory_make_repeat_drafts(p_branch_id text) RETURNS integer LANGUAGE sql STABLE AS 'SELECT 0'$f$, l);
  EXECUTE format($f$CREATE FUNCTION %I.on_data_change() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS
    'BEGIN PERFORM pg_notify(''data_change'', NEW.branch_id); RETURN NULL; END'$f$, l);
  EXECUTE format($f$CREATE FUNCTION %I.on_notification() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS
    'BEGIN PERFORM pg_notify(''notification_user'', NEW.user_id::text); RETURN NULL; END'$f$, l);
  EXECUTE format($f$CREATE FUNCTION %I.on_user() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS
    'BEGIN PERFORM pg_notify(''identity_changed'', ''user:'' || NEW.id::text); RETURN NULL; END'$f$, l);
  EXECUTE format($f$CREATE FUNCTION %1$I.on_heartbeat() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS
    'BEGIN UPDATE %1$I.sync_state SET received_at = clock_timestamp(), written_at = NEW.written_at WHERE id = 1; RETURN NULL; END'$f$, l);
END $do$;
CREATE TRIGGER itp_copy_wake AFTER INSERT OR UPDATE ON :"schema_name".data_change_cursor FOR EACH ROW EXECUTE FUNCTION on_data_change();
CREATE TRIGGER itp_copy_wake AFTER INSERT OR UPDATE ON :"schema_name".notification_user_cursor FOR EACH ROW EXECUTE FUNCTION on_notification();
CREATE TRIGGER itp_copy_wake AFTER UPDATE ON :"schema_name".app_user FOR EACH ROW EXECUTE FUNCTION on_user();
CREATE TRIGGER itp_copy_wake AFTER INSERT OR UPDATE ON :"schema_name".sync_heartbeat FOR EACH ROW EXECUTE FUNCTION on_heartbeat();
ALTER TABLE :"schema_name".data_change_cursor ENABLE REPLICA TRIGGER itp_copy_wake;
ALTER TABLE :"schema_name".notification_user_cursor ENABLE REPLICA TRIGGER itp_copy_wake;
ALTER TABLE :"schema_name".app_user ENABLE REPLICA TRIGGER itp_copy_wake;
ALTER TABLE :"schema_name".sync_heartbeat ENABLE REPLICA TRIGGER itp_copy_wake;
COMMIT;
