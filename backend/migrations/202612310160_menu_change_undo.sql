-- Up Migration
-- Mahir parity slice 3.5, menu changes and undo
-- (docs/engineering/mahir-3.5-menu-changes-undo-contract.md D-5, D-8, 3; owner
-- OK PKQ-109). Additive: no existing row changes.
-- An undo writes the old value back as a NEW change through the record's own
-- write path; the new history row points at the row it undid:
-- 1. menu_audit.undo_of -> menu_audit (an undo audit row is an UPDATE);
-- 2. menu_price_history.undo_of -> menu_price_history (an undo price row is a
--    SCREEN change with an old price).
-- Each change is undone at most once (unique where set). Both tables stay
-- insert-only and immutable (their triggers are unchanged).
-- 3. The "Menu changes" list reads price rows of a branch newest first.
ALTER TABLE menu_audit
  ADD COLUMN undo_of uuid,
  ADD CONSTRAINT menu_audit_undo_of FOREIGN KEY (undo_of) REFERENCES menu_audit (id) ON DELETE RESTRICT,
  ADD CONSTRAINT menu_audit_undo_update CHECK (undo_of IS NULL OR (action = 'UPDATE' AND entity_id IS NOT NULL AND undo_of <> id));
CREATE UNIQUE INDEX menu_audit_undo_of_key ON menu_audit (undo_of) WHERE undo_of IS NOT NULL;

ALTER TABLE menu_price_history
  ADD COLUMN undo_of uuid,
  ADD CONSTRAINT menu_price_history_undo_of FOREIGN KEY (undo_of) REFERENCES menu_price_history (id) ON DELETE RESTRICT,
  ADD CONSTRAINT menu_price_history_undo_screen CHECK (undo_of IS NULL OR (source = 'SCREEN' AND old_price IS NOT NULL AND undo_of <> id));
CREATE UNIQUE INDEX menu_price_history_undo_of_key ON menu_price_history (undo_of) WHERE undo_of IS NOT NULL;

CREATE INDEX menu_price_history_branch_idx ON menu_price_history (branch_id, changed_at DESC, id DESC);

-- Down Migration
-- Refuses (and changes nothing) once any undo row exists: the history would
-- lose which change it undid. Otherwise removes the two columns, their
-- checks, keys and the list index (202612310110 shape).
LOCK TABLE menu_audit, menu_price_history IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_audit WHERE undo_of IS NOT NULL) OR EXISTS (SELECT 1 FROM menu_price_history WHERE undo_of IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 3.5 refused: menu changes were undone';
  END IF;
END $$;
DROP INDEX menu_price_history_branch_idx;
DROP INDEX menu_price_history_undo_of_key;
ALTER TABLE menu_price_history
  DROP CONSTRAINT menu_price_history_undo_screen,
  DROP CONSTRAINT menu_price_history_undo_of,
  DROP COLUMN undo_of;
DROP INDEX menu_audit_undo_of_key;
ALTER TABLE menu_audit
  DROP CONSTRAINT menu_audit_undo_update,
  DROP CONSTRAINT menu_audit_undo_of,
  DROP COLUMN undo_of;
