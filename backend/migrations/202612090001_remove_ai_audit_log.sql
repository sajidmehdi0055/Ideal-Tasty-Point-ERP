-- Up Migration
-- AI-REMOVE-001 (ADR-0013, owner decision 2026-12-09): the AI layer was removed
-- from the ERP. Drops the AI audit table created by 202609270004 and its guard
-- function. No inventory table or row is touched.
--
-- Safety: the migration refuses to run while ai_audit_log still holds rows, so
-- audit history is never destroyed silently. If it stops here, follow ADR-0013
-- ("If the table is not empty"): export the rows with an owner/admin
-- connection, drop the table by hand, then run the migration again.
DO $$ BEGIN
  IF to_regclass('ai_audit_log') IS NOT NULL THEN
    -- Block writers first, so a row inserted by a still-running old API cannot
    -- slip in between the emptiness check and the DROP.
    LOCK TABLE ai_audit_log IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM ai_audit_log) THEN
      RAISE EXCEPTION 'ai_audit_log is not empty: export its rows before removing the AI layer (ADR-0013)';
    END IF;
  END IF;
END $$;
DROP TABLE IF EXISTS ai_audit_log;
DROP FUNCTION IF EXISTS ai_reject_audit_mutation();

-- Down Migration
DO $$ BEGIN
  RAISE EXCEPTION 'The AI layer was removed (ADR-0013); re-introduce it with a new migration, not a rollback';
END $$;
