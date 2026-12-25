-- Up Migration
-- Mahir parity slice 7.4 part 2: expired logins are marked ended (docs/engineering/mahir-7.4b-expired-logins-contract.md 2).
-- Adds the revoke reason 'EXPIRED' to the nine of 202612130010. No data statement: old rows are marked at the person's
-- next login by the API. The guard trigger and the runtime grants already allow revoked_at / revoked_reason.
ALTER TABLE user_session DROP CONSTRAINT user_session_revoked_reason_check;
ALTER TABLE user_session ADD CONSTRAINT user_session_revoked_reason_check CHECK (revoked_reason IN (
  'LOGOUT', 'REFRESH_REUSE', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'USER_DEACTIVATED', 'REVOKED_BY_OWNER', 'ACCOUNT_LOCKED',
  'STATION_CHANGED', 'REPLACED_BY_LOGIN', 'EXPIRED'));

-- Down Migration
-- Refused while a login is marked EXPIRED: history is never rewritten or deleted.
LOCK TABLE user_session IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM user_session WHERE revoked_reason = 'EXPIRED') THEN
    RAISE EXCEPTION 'Rollback of expired login marking refused: logins marked EXPIRED exist';
  END IF;
END $$;
ALTER TABLE user_session DROP CONSTRAINT user_session_revoked_reason_check;
ALTER TABLE user_session ADD CONSTRAINT user_session_revoked_reason_check CHECK (revoked_reason IN (
  'LOGOUT', 'REFRESH_REUSE', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'USER_DEACTIVATED', 'REVOKED_BY_OWNER', 'ACCOUNT_LOCKED',
  'STATION_CHANGED', 'REPLACED_BY_LOGIN'));
