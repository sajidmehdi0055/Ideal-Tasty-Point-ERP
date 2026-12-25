-- Up Migration
-- Mahir parity slice 8.5, kitchen and delivery time report
-- (docs/engineering/mahir-8.5-timing-waiter-contract.md 3; owner PKQ-228 and
-- PKQ-229, 2026-12-25: the limits are settings; the delivery limit starts at
-- 40 minutes for every branch and is changed in the setting screen).
-- Additive: every existing setting row gets 40, nothing else changes.
-- pos_setting.delivery_limit_minutes = minutes from the order written to the
-- rider's Delivered, 5 to 240. The kitchen limit stays
-- pos_setting.late_after_minutes. Changed with PATCH /api/pos/settings
-- (pos.setup), audited as SETTING / UPDATE like the other keys of the row.
ALTER TABLE pos_setting ADD COLUMN delivery_limit_minutes smallint NOT NULL DEFAULT 40
  CONSTRAINT pos_setting_delivery_limit_minutes CHECK (delivery_limit_minutes BETWEEN 5 AND 240);

-- Down Migration
-- Drops the column; a changed limit goes back to the start value on the next
-- Up. Audit rows are never touched.
ALTER TABLE pos_setting DROP COLUMN delivery_limit_minutes;
