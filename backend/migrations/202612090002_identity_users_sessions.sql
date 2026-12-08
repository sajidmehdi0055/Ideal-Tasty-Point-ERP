-- Up Migration
-- Identity slice 1A (ADR-0014): staff users, login sessions and a separate,
-- append-only security log (ADR-0005 "security logs retained separately").
-- Additive only: no existing table or row is touched. No account or password
-- is created here; the first Owner is created with `npm run user:create-owner`.

CREATE FUNCTION identity_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Identity records cannot be deleted and the security log is append-only';
END;
$$;

-- 1. Users. Never deleted (history); deactivate with active = false.
CREATE TABLE app_user (
  id uuid PRIMARY KEY,
  username text NOT NULL CHECK (username ~ '^[a-z0-9._-]{3,50}$'),
  display_name text NOT NULL CHECK (display_name = btrim(display_name) AND char_length(display_name) BETWEEN 1 AND 100),
  role text NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'STORE_KEEPER')),
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  -- Only the scrypt hash format is accepted, so a plain password can never be stored by mistake.
  password_hash text NOT NULL CHECK (password_hash ~ '^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$'),
  must_change_password boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  failed_login_count integer NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until timestamptz,
  last_login_at timestamptz,
  password_changed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX app_user_username_unique ON app_user (lower(username));
CREATE INDEX app_user_active_owner_idx ON app_user (role) WHERE active;

CREATE FUNCTION identity_preserve_user_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.username IS DISTINCT FROM OLD.username
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'User id, username and creation time are immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER app_user_identity_immutable BEFORE UPDATE ON app_user
FOR EACH ROW EXECUTE FUNCTION identity_preserve_user_identity();
CREATE TRIGGER app_user_no_delete BEFORE DELETE ON app_user
FOR EACH ROW EXECUTE FUNCTION identity_reject_mutation();
CREATE TRIGGER app_user_no_truncate BEFORE TRUNCATE ON app_user
FOR EACH STATEMENT EXECUTE FUNCTION identity_reject_mutation();

-- 2. Login sessions. Refresh tokens are stored only as SHA-256 hex. Every
-- replaced token hash is kept in user_session_refresh_history, so presenting
-- any earlier token of a session is recognised as reuse (theft detection).
CREATE TABLE user_session (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  refresh_token_hash text NOT NULL UNIQUE CHECK (refresh_token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text CHECK (revoked_reason IN
    ('LOGOUT', 'REFRESH_REUSE', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'USER_DEACTIVATED', 'REVOKED_BY_OWNER', 'ACCOUNT_LOCKED')),
  user_agent text CHECK (char_length(user_agent) <= 300),
  ip text CHECK (char_length(ip) <= 100),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL)),
  CHECK (idle_expires_at <= absolute_expires_at)
);
CREATE INDEX user_session_user_idx ON user_session (user_id) WHERE revoked_at IS NULL;

CREATE FUNCTION identity_guard_session() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER user_session_guard BEFORE UPDATE ON user_session
FOR EACH ROW EXECUTE FUNCTION identity_guard_session();
CREATE TRIGGER user_session_no_delete BEFORE DELETE ON user_session
FOR EACH ROW EXECUTE FUNCTION identity_reject_mutation();
CREATE TRIGGER user_session_no_truncate BEFORE TRUNCATE ON user_session
FOR EACH STATEMENT EXECUTE FUNCTION identity_reject_mutation();

-- Rotation history: one row per replaced refresh token. Append-only.
CREATE TABLE user_session_refresh_history (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  session_id uuid NOT NULL REFERENCES user_session(id) ON DELETE RESTRICT,
  rotated_at timestamptz NOT NULL,
  -- false for rotations caused by a security action (password change): the
  -- replaced token then gets no grace and any later use is reuse.
  grace_allowed boolean NOT NULL DEFAULT true
);
CREATE INDEX user_session_refresh_history_session_idx ON user_session_refresh_history (session_id);
CREATE TRIGGER user_session_refresh_history_immutable BEFORE UPDATE OR DELETE ON user_session_refresh_history
FOR EACH ROW EXECUTE FUNCTION identity_reject_mutation();
CREATE TRIGGER user_session_refresh_history_no_truncate BEFORE TRUNCATE ON user_session_refresh_history
FOR EACH STATEMENT EXECUTE FUNCTION identity_reject_mutation();

-- 3. Security log: append-only. Never holds passwords, hashes or tokens.
CREATE TABLE identity_audit (
  id uuid PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event_type text NOT NULL CHECK (event_type IN (
    'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'LOGOUT', 'REFRESH_REUSE_DETECTED',
    'PASSWORD_CHANGED', 'PASSWORD_RESET', 'USER_CREATED', 'USER_UPDATED', 'SESSIONS_REVOKED', 'REFRESH_GRACE_USED')),
  -- The acting user with their role and branch at that moment; all null when
  -- there is no actor (CLI, failed login, refresh reuse).
  actor_user_id uuid REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER')),
  actor_branch_id text CHECK (length(btrim(actor_branch_id)) > 0),
  target_user_id uuid REFERENCES app_user(id) ON DELETE RESTRICT,
  username_attempted text CHECK (char_length(username_attempted) <= 50),
  ip text CHECK (char_length(ip) <= 100),
  details jsonb,
  CHECK ((actor_user_id IS NULL AND actor_role IS NULL AND actor_branch_id IS NULL)
      OR (actor_user_id IS NOT NULL AND actor_role IS NOT NULL AND actor_branch_id IS NOT NULL))
);
CREATE INDEX identity_audit_target_idx ON identity_audit (target_user_id, occurred_at);
CREATE INDEX identity_audit_occurred_idx ON identity_audit (occurred_at);

CREATE TRIGGER identity_audit_immutable BEFORE UPDATE OR DELETE ON identity_audit
FOR EACH ROW EXECUTE FUNCTION identity_reject_mutation();
CREATE TRIGGER identity_audit_no_truncate BEFORE TRUNCATE ON identity_audit
FOR EACH STATEMENT EXECUTE FUNCTION identity_reject_mutation();

-- Down Migration
DO $$ BEGIN
  RAISE EXCEPTION 'Destructive Identity rollback is prohibited: preserve users, sessions and the security log (ADR-0014)';
END $$;
