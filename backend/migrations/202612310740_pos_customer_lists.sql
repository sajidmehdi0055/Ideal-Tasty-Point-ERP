-- Up Migration
-- CRM-2, customer lists (docs/engineering/crm-2-customer-lists-contract.md 3; owner PKQ-341, PKQ-343, 2026-12-30).
-- Additive only: no existing value changes, no table, trigger or audit list changes.
-- 1. pos_customer.allergy and .preference: two optional texts of one line. Written with the other profile fields
--    (customer.credit.manage), audited as CUSTOMER in pos_money_audit.
-- 2. pos_setting.crm_*: the limits of the automatic lists with the owner's start values, one set per branch. A branch
--    without a setting row uses the same start values (service), so nothing is seeded. Audited as SETTING / UPDATE.
-- Who is on a list is worked out on every read and never stored.

-- 1. Customer.
ALTER TABLE pos_customer
  ADD COLUMN allergy text CONSTRAINT pos_customer_allergy
    CHECK (allergy IS NULL OR (char_length(allergy) BETWEEN 1 AND 100 AND allergy = btrim(allergy) AND allergy !~ '[\x01-\x1f\x7f-\x9f]')),
  ADD COLUMN preference text CONSTRAINT pos_customer_preference
    CHECK (preference IS NULL OR (char_length(preference) BETWEEN 1 AND 200 AND preference = btrim(preference) AND preference !~ '[\x01-\x1f\x7f-\x9f]'));

-- 2. Limits. A day is 24 hours.
ALTER TABLE pos_setting
  ADD COLUMN crm_new_days smallint NOT NULL DEFAULT 30 CONSTRAINT pos_setting_crm_new_days CHECK (crm_new_days BETWEEN 1 AND 365),
  ADD COLUMN crm_regular_days smallint NOT NULL DEFAULT 30 CONSTRAINT pos_setting_crm_regular_days CHECK (crm_regular_days BETWEEN 1 AND 365),
  ADD COLUMN crm_regular_orders smallint NOT NULL DEFAULT 4 CONSTRAINT pos_setting_crm_regular_orders CHECK (crm_regular_orders BETWEEN 1 AND 999),
  ADD COLUMN crm_not_seen_days smallint NOT NULL DEFAULT 30 CONSTRAINT pos_setting_crm_not_seen_days CHECK (crm_not_seen_days BETWEEN 1 AND 364),
  ADD COLUMN crm_lost_days smallint NOT NULL DEFAULT 60 CONSTRAINT pos_setting_crm_lost_days CHECK (crm_lost_days BETWEEN 2 AND 365),
  ADD COLUMN crm_top_days smallint NOT NULL DEFAULT 90 CONSTRAINT pos_setting_crm_top_days CHECK (crm_top_days BETWEEN 1 AND 365),
  ADD COLUMN crm_top_count smallint NOT NULL DEFAULT 50 CONSTRAINT pos_setting_crm_top_count CHECK (crm_top_count BETWEEN 1 AND 500),
  ADD COLUMN crm_complaint_days smallint NOT NULL DEFAULT 90 CONSTRAINT pos_setting_crm_complaint_days CHECK (crm_complaint_days BETWEEN 1 AND 365),
  ADD CONSTRAINT pos_setting_crm_lost_after_not_seen CHECK (crm_lost_days > crm_not_seen_days);
COMMENT ON COLUMN pos_setting.crm_lost_days IS 'CRM-2: the second "not seen" list; its customers are also on the first (crm_not_seen_days).';

-- Down Migration
-- Refuses (and changes nothing) while a customer has an allergy or a preference: recovery is by restoring a backup. The
-- limits go back to the start values on the next Up (as 202612310690). Audit rows are never touched.
LOCK TABLE pos_customer, pos_setting IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_customer WHERE allergy IS NOT NULL OR preference IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of CRM-2 refused: customers with an allergy or a preference exist and are never deleted';
  END IF;
END $$;
ALTER TABLE pos_setting
  DROP CONSTRAINT pos_setting_crm_lost_after_not_seen,
  DROP COLUMN crm_complaint_days, DROP COLUMN crm_top_count, DROP COLUMN crm_top_days, DROP COLUMN crm_lost_days,
  DROP COLUMN crm_not_seen_days, DROP COLUMN crm_regular_orders, DROP COLUMN crm_regular_days, DROP COLUMN crm_new_days;
ALTER TABLE pos_customer DROP COLUMN preference, DROP COLUMN allergy;
