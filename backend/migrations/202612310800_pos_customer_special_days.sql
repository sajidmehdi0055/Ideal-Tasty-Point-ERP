-- Up Migration
-- CRM-4, special days (docs/engineering/crm-4-special-days-contract.md 3; owner PKQ-345, PKQ-367, 2026-12-31).
-- Additive only; no existing value changes and no message is ever sent.
-- 1. pos_customer.birthday: a birthday without its year. With the year it stays in date_of_birth; never both.
--    pos_customer.special_day_1 / _2 with a name: up to two own days, written by Owner or Manager.
--    A day is month and day, MM-DD (02-29 is a day). Audited as CUSTOMER in pos_money_audit.
-- 2. pos_follow_up_call.special_date: the special day a call was made for. Never changes (pos_guard_follow_up_call).
-- Which days come next is worked out on every read and never stored.

-- 1. Customer.
ALTER TABLE pos_customer
  ADD COLUMN birthday text CONSTRAINT pos_customer_birthday
    CHECK (birthday ~ '^((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|[12][0-9]))$'),
  ADD COLUMN special_day_1 text CONSTRAINT pos_customer_special_day_1
    CHECK (special_day_1 ~ '^((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|[12][0-9]))$'),
  ADD COLUMN special_day_1_name text CONSTRAINT pos_customer_special_day_1_name
    CHECK (char_length(special_day_1_name) BETWEEN 1 AND 60 AND special_day_1_name = btrim(special_day_1_name) AND special_day_1_name !~ '[\x01-\x1f\x7f-\x9f]'),
  ADD COLUMN special_day_2 text CONSTRAINT pos_customer_special_day_2
    CHECK (special_day_2 ~ '^((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|[12][0-9]))$'),
  ADD COLUMN special_day_2_name text CONSTRAINT pos_customer_special_day_2_name
    CHECK (char_length(special_day_2_name) BETWEEN 1 AND 60 AND special_day_2_name = btrim(special_day_2_name) AND special_day_2_name !~ '[\x01-\x1f\x7f-\x9f]'),
  ADD CONSTRAINT pos_customer_one_birthday CHECK (birthday IS NULL OR date_of_birth IS NULL),
  -- A day and its name together; the second only after the first.
  ADD CONSTRAINT pos_customer_special_days CHECK (num_nonnulls(special_day_1, special_day_1_name) <> 1 AND num_nonnulls(special_day_2, special_day_2_name) <> 1
    AND (special_day_2 IS NULL OR special_day_1 IS NOT NULL));
COMMENT ON COLUMN pos_customer.birthday IS 'CRM-4: birthday as MM-DD when the year is not known; with the year it is date_of_birth. Never both.';
COMMENT ON COLUMN pos_customer.special_day_1 IS 'CRM-4: an own named day as MM-DD, written by Owner or Manager only (also special_day_2).';

CREATE FUNCTION pos_guard_customer_special_days() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  writer uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF num_nonnulls(NEW.special_day_1, NEW.special_day_1_name, NEW.special_day_2, NEW.special_day_2_name) = 0 THEN
      RETURN NEW;
    END IF;
    writer := NEW.created_by;
  ELSE
    IF (NEW.special_day_1, NEW.special_day_1_name, NEW.special_day_2, NEW.special_day_2_name)
       IS NOT DISTINCT FROM (OLD.special_day_1, OLD.special_day_1_name, OLD.special_day_2, OLD.special_day_2_name) THEN
      RETURN NEW;
    END IF;
    writer := NEW.updated_by;
  END IF;
  IF pos_follow_up_person(writer, NEW.branch_id) NOT IN ('OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'Only an Owner or Manager writes the named days of a customer (PKQ-367)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_customer_special_days_guard BEFORE INSERT OR UPDATE OF special_day_1, special_day_1_name, special_day_2, special_day_2_name ON pos_customer
FOR EACH ROW EXECUTE FUNCTION pos_guard_customer_special_days();

-- 2. Calls.
ALTER TABLE pos_follow_up_call
  ADD COLUMN special_date date CONSTRAINT pos_follow_up_call_special_date CHECK (special_date IS NULL OR kind = 'SPECIAL_DAY');
COMMENT ON COLUMN pos_follow_up_call.special_date IS 'CRM-4: the special day (its date in that year) this call was made for; due_date may be another day.';

-- Down Migration
-- Refuses (and changes nothing) while a customer has a birthday without a year or a named day, or a call names its
-- special day: recovery is by restoring a backup. Audit rows are never touched.
LOCK TABLE pos_customer, pos_follow_up_call IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_customer WHERE birthday IS NOT NULL OR special_day_1 IS NOT NULL OR special_day_2 IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_follow_up_call WHERE special_date IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of CRM-4 refused: birthdays without a year, named days or calls made for a special day exist and are never deleted';
  END IF;
END $$;
ALTER TABLE pos_follow_up_call DROP COLUMN special_date;
DROP TRIGGER pos_customer_special_days_guard ON pos_customer;
DROP FUNCTION pos_guard_customer_special_days();
ALTER TABLE pos_customer
  DROP CONSTRAINT pos_customer_special_days, DROP CONSTRAINT pos_customer_one_birthday,
  DROP COLUMN special_day_2_name, DROP COLUMN special_day_2, DROP COLUMN special_day_1_name, DROP COLUMN special_day_1, DROP COLUMN birthday;
