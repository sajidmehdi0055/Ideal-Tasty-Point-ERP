-- Up Migration
-- Mahir parity slice 8.5, kitchen and delivery time report
-- (docs/engineering/mahir-8.5-timing-waiter-contract.md 3; owner PKQ-228
-- 2026-12-25: the limits are settings, never fixed). Additive; no existing row
-- changes and nothing is back-filled: no branch has a delivery limit
-- afterwards, until someone with pos.setup sets one.
-- pos_setting.delivery_limit_minutes = minutes from the order written to the
-- rider's Delivered, 5 to 240; NULL = not set. The kitchen limit stays
-- pos_setting.late_after_minutes. Changed with PATCH /api/pos/settings
-- (pos.setup), audited as SETTING / UPDATE like the other keys of the row.
ALTER TABLE pos_setting ADD COLUMN delivery_limit_minutes smallint
  CONSTRAINT pos_setting_delivery_limit_minutes CHECK (delivery_limit_minutes BETWEEN 5 AND 240);

-- Down Migration
-- Refuses (and changes nothing) once any branch has a delivery limit set: a
-- setting someone typed is not thrown away by a rollback. Otherwise it drops
-- the (empty) column. Audit rows are never touched.
LOCK TABLE pos_setting IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_setting WHERE delivery_limit_minutes IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 8.5 refused: a delivery time limit is set';
  END IF;
END $$;

ALTER TABLE pos_setting DROP COLUMN delivery_limit_minutes;
