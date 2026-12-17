-- Up Migration
-- Mahir parity slice 1.2, customer record and address book
-- (docs/engineering/mahir-1.2-customer-address-contract.md 2; PKQ-44, PKQ-45;
-- ADR-0026 branch on new tables). Additive only; no existing row is rewritten
-- (Q-2: no backfill of old orders).
-- 1. pos_customer gets optional profile fields (type, alternate phone,
--    landline, email, date of birth, city, NTN) and the blacklist flag (warns,
--    never blocks). Credit columns are untouched.
-- 2. pos_customer_address: a customer's delivery addresses (first table under
--    ADR-0026); never deleted, removed by active = false.
-- 3. pos_order.customer_id: the customer of a takeaway / delivery order; every
--    NEW delivery order names one (trigger on INSERT, so old delivery orders
--    without one stay valid); the name / phone snapshot equals the record of
--    that moment; never changes afterwards.
-- 4. Money audit entity CUSTOMER_ADDRESS (CREATE / UPDATE: the existing ELSE
--    branch of pos_money_audit_action already allows them).

-- 1. Customer profile fields.
ALTER TABLE pos_customer
  ADD COLUMN customer_type text NOT NULL DEFAULT 'INDIVIDUAL' CHECK (customer_type IN ('INDIVIDUAL', 'BUSINESS')),
  ADD COLUMN alt_phone text CHECK (alt_phone IS NULL OR alt_phone ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  ADD COLUMN alt_phone_key text GENERATED ALWAYS AS (pos_phone_key(alt_phone)) STORED,
  ADD COLUMN landline text CHECK (landline IS NULL OR landline ~ '^[+]?[0-9][0-9 -]{5,18}[0-9]$'),
  ADD COLUMN email text CHECK (email IS NULL OR (char_length(email) BETWEEN 3 AND 120 AND email = btrim(email) AND email ~ '^[^@\s]+@[^@\s]+$')),
  ADD COLUMN date_of_birth date CHECK (date_of_birth IS NULL OR date_of_birth >= DATE '1900-01-01'),
  ADD COLUMN city text CHECK (city IS NULL OR (char_length(city) BETWEEN 1 AND 60 AND city = btrim(city))),
  ADD COLUMN ntn text CHECK (ntn IS NULL OR ntn ~ '^[0-9A-Za-z-]{1,20}$'),
  ADD COLUMN blacklisted boolean NOT NULL DEFAULT false;
-- Not unique: a family may share a number.
CREATE INDEX pos_customer_alt_phone_idx ON pos_customer (branch_id, alt_phone_key) WHERE alt_phone_key IS NOT NULL;

-- 2. Address book. Text 200 + " (" + landmark 80 + ")" fits pos_order.delivery_address (300).
CREATE TABLE pos_customer_address (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  customer_id uuid NOT NULL,
  label text NOT NULL CHECK (label IN ('GHAR', 'DAFTAR', 'DOOSRA')),
  address_text text NOT NULL CHECK (char_length(address_text) BETWEEN 1 AND 200 AND address_text = btrim(address_text)),
  landmark text CHECK (landmark IS NULL OR (char_length(landmark) BETWEEN 1 AND 80 AND landmark = btrim(landmark))),
  delivery_area_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_customer_address_id_branch_unique UNIQUE (id, branch_id),
  CONSTRAINT pos_customer_address_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT pos_customer_address_area FOREIGN KEY (delivery_area_id, branch_id) REFERENCES pos_delivery_area (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX pos_customer_address_list_idx ON pos_customer_address (customer_id, created_at, id) WHERE active;
-- A double tap cannot save the same address twice (same text after deactivation is allowed).
CREATE UNIQUE INDEX pos_customer_address_same_unique ON pos_customer_address (customer_id, lower(address_text)) WHERE active;
-- id, branch, creation time (pos_guard_master_update), customer and creator are fixed; updated_at stamped.
CREATE TRIGGER pos_customer_address_guard BEFORE UPDATE ON pos_customer_address
FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update('customer_id', 'created_by');
CREATE TRIGGER pos_customer_address_no_delete BEFORE DELETE ON pos_customer_address FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_customer_address_no_truncate BEFORE TRUNCATE ON pos_customer_address FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- The delivery area of an address is active when it is set or changed.
CREATE FUNCTION pos_guard_customer_address_area() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.delivery_area_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.delivery_area_id IS DISTINCT FROM OLD.delivery_area_id)
     AND NOT EXISTS (SELECT 1 FROM pos_delivery_area a WHERE a.id = NEW.delivery_area_id AND a.branch_id = NEW.branch_id AND a.active) THEN
    RAISE EXCEPTION 'An address names an active delivery area of its branch';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_customer_address_area_guard BEFORE INSERT OR UPDATE OF delivery_area_id ON pos_customer_address
FOR EACH ROW EXECUTE FUNCTION pos_guard_customer_address_area();

-- 3. The customer of an order (takeaway optional, delivery required, dine-in none).
ALTER TABLE pos_order
  ADD COLUMN customer_id uuid,
  ADD CONSTRAINT pos_order_customer FOREIGN KEY (customer_id, branch_id) REFERENCES pos_customer (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_order_customer_type CHECK (order_type <> 'DINE_IN' OR customer_id IS NULL);
CREATE INDEX pos_order_customer_idx ON pos_order (customer_id, created_at DESC, id DESC) WHERE customer_id IS NOT NULL;

-- A trigger on INSERT, not a CHECK: old delivery orders without a customer
-- keep accepting their later updates (paid_at, live_version, ...).
CREATE FUNCTION pos_guard_order_customer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.order_type = 'DELIVERY' AND NEW.customer_id IS NULL THEN
      RAISE EXCEPTION 'A delivery order names its customer (PKQ-44)';
    END IF;
    IF NEW.customer_id IS NOT NULL THEN
      SELECT name, phone, active INTO c FROM pos_customer WHERE id = NEW.customer_id AND branch_id = NEW.branch_id;
      IF NOT FOUND OR NOT c.active THEN
        RAISE EXCEPTION 'An order names an active customer of its branch';
      END IF;
      IF NEW.customer_name IS DISTINCT FROM c.name OR NEW.customer_phone IS DISTINCT FROM c.phone THEN
        RAISE EXCEPTION 'An order keeps its customer''s name and phone of this moment';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
    RAISE EXCEPTION 'An order keeps its customer';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_order_customer_guard BEFORE INSERT OR UPDATE OF customer_id ON pos_order
FOR EACH ROW EXECUTE FUNCTION pos_guard_order_customer();

-- 4. Money audit: CUSTOMER_ADDRESS.
ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION', 'DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER', 'BUSINESS_DAY', 'DISCOUNT', 'CANCELLATION', 'REFUND',
    'APPROVAL_REQUEST', 'RIDER_WRITEOFF', 'RIDER_DEBT_PAYMENT', 'SPARE', 'CUSTOMER_ADDRESS'));

-- Down Migration
-- Refuses (and changes nothing) once any slice 1.2 data exists: an address, an
-- order with a customer, a customer with a profile field or the blacklist set,
-- or a CUSTOMER_ADDRESS money-audit row. Otherwise it removes the 1.2 objects
-- and restores the money-audit entity list of 202612200010.
LOCK TABLE pos_customer, pos_customer_address, pos_order, pos_money_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_customer_address) OR EXISTS (SELECT 1 FROM pos_order WHERE customer_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_customer WHERE customer_type <> 'INDIVIDUAL' OR blacklisted OR alt_phone IS NOT NULL OR landline IS NOT NULL
                OR email IS NOT NULL OR date_of_birth IS NOT NULL OR city IS NOT NULL OR ntn IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_money_audit WHERE entity_type = 'CUSTOMER_ADDRESS') THEN
    RAISE EXCEPTION 'Rollback of slice 1.2 refused: customer addresses, order customers, customer profile fields or their audit rows exist and are never deleted';
  END IF;
END $$;

ALTER TABLE pos_money_audit
  DROP CONSTRAINT pos_money_audit_entity_type_check,
  ADD CONSTRAINT pos_money_audit_entity_type_check CHECK (entity_type IN ('SHIFT', 'BILL', 'CUSTOMER', 'PAYMENT_METHOD', 'CREDIT_REQUEST',
    'COLLECTION', 'DELIVERY_AREA', 'RIDER', 'RIDER_SLIP', 'RIDER_RECEIPT', 'ORDER', 'BUSINESS_DAY', 'DISCOUNT', 'CANCELLATION', 'REFUND',
    'APPROVAL_REQUEST', 'RIDER_WRITEOFF', 'RIDER_DEBT_PAYMENT', 'SPARE'));

DROP TRIGGER pos_order_customer_guard ON pos_order;
DROP FUNCTION pos_guard_order_customer();
DROP INDEX pos_order_customer_idx;
ALTER TABLE pos_order
  DROP CONSTRAINT pos_order_customer_type,
  DROP CONSTRAINT pos_order_customer,
  DROP COLUMN customer_id;

DROP TABLE pos_customer_address;
DROP FUNCTION pos_guard_customer_address_area();

DROP INDEX pos_customer_alt_phone_idx;
ALTER TABLE pos_customer
  DROP COLUMN blacklisted,
  DROP COLUMN ntn,
  DROP COLUMN city,
  DROP COLUMN date_of_birth,
  DROP COLUMN email,
  DROP COLUMN landline,
  DROP COLUMN alt_phone_key,
  DROP COLUMN alt_phone,
  DROP COLUMN customer_type;
