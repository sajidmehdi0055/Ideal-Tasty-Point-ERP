-- Up Migration
-- Mahir parity slice 9.4, customer groups and levels (docs/engineering/mahir-9.4-groups-levels-contract.md 4; PKQ-237; ADR-0026
-- branch on new tables). Additive only; no existing row is rewritten. Group and level are labels: no price, bill or credit
-- rule reads them.
-- 1. pos_customer_group (setup list like pos_waiter) and pos_customer.group_id.
-- 2. pos_customer_level: only the limits. Who holds a level is worked out from the bills on every read, never stored.
-- 3. pos_bill_paid_idx: read speed only, no rule of the bill changes.
-- 4. menu_audit takes CUSTOMER_GROUP and CUSTOMER_LEVEL rows (no menu version, as WAITER).
-- 5. The owner's Gold and Silver for every branch that has users. customer.export is seeded to no role.

-- 1. Groups.
CREATE TABLE pos_customer_group (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_customer_group_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_customer_group_branch_name_key_unique ON pos_customer_group (branch_id, pos_name_key(name));
CREATE INDEX pos_customer_group_list_idx ON pos_customer_group (branch_id, sort_order, lower(name), id);
CREATE TRIGGER pos_customer_group_guard_update BEFORE UPDATE ON pos_customer_group FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER pos_customer_group_no_delete BEFORE DELETE ON pos_customer_group FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_customer_group_no_truncate BEFORE TRUNCATE ON pos_customer_group FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

ALTER TABLE pos_customer
  ADD COLUMN group_id uuid,
  ADD CONSTRAINT pos_customer_group FOREIGN KEY (group_id, branch_id) REFERENCES pos_customer_group (id, branch_id) ON DELETE RESTRICT;
CREATE INDEX pos_customer_group_idx ON pos_customer (branch_id, group_id, lower(name), id) WHERE group_id IS NOT NULL;

-- 2. Levels.
CREATE TABLE pos_customer_level (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  colour text NOT NULL CHECK (colour IN ('AMBER', 'GREY', 'BLUE', 'GREEN')),
  rank smallint NOT NULL CHECK (rank BETWEEN 1 AND 99),
  min_spend numeric(14,2) NOT NULL CHECK (min_spend >= 0),
  min_orders integer NOT NULL CHECK (min_orders >= 0),
  window_days smallint NOT NULL CHECK (window_days BETWEEN 1 AND 365),
  hold_days smallint NOT NULL CHECK (hold_days BETWEEN 1 AND 365),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_customer_level_condition CHECK (min_spend > 0 OR min_orders > 0)
);
COMMENT ON TABLE pos_customer_level IS 'Limits of a customer level (slice 9.4), 0 = this condition is not used, higher rank is better. The holders are worked out on reading (customer-figures-sql.ts).';
CREATE UNIQUE INDEX pos_customer_level_branch_name_key_unique ON pos_customer_level (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX pos_customer_level_branch_rank_unique ON pos_customer_level (branch_id, rank) WHERE active;
CREATE TRIGGER pos_customer_level_guard_update BEFORE UPDATE ON pos_customer_level FOR EACH ROW EXECUTE FUNCTION pos_guard_master_update();
CREATE TRIGGER pos_customer_level_no_delete BEFORE DELETE ON pos_customer_level FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_customer_level_no_truncate BEFORE TRUNCATE ON pos_customer_level FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();

-- 3. The bills of the last days of a branch, without reading the bill rows.
CREATE INDEX pos_bill_paid_idx ON pos_bill (branch_id, paid_at) INCLUDE (order_id, total);

-- 4. The setup audit takes both lists. The two checks are extended in their present form, whatever other slices added to their
-- lists; any other form is refused (as the list helper of 202612310600 and 202612310610).
CREATE OR REPLACE FUNCTION pg_temp.mahir94_set_values(p_constraint text, p_shape text, p_add text[], p_remove text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = 'menu_audit'::regclass AND c.conname = p_constraint;
  SELECT array_agg(r.m[1] ORDER BY r.ord) INTO current_values FROM regexp_matches(def, '''([A-Z_]+)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format(p_shape,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of menu_audit does not have the expected form; refused: %', p_constraint, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE menu_audit DROP CONSTRAINT %I', p_constraint);
  EXECUTE format('ALTER TABLE menu_audit ADD CONSTRAINT %I ', p_constraint)
    || format(p_shape, (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(wanted) WITH ORDINALITY AS x(v, o)));
END $$;
SELECT pg_temp.mahir94_set_values('menu_audit_entity_type_check', 'CHECK ((entity_type = ANY (ARRAY[%s])))', ARRAY['CUSTOMER_GROUP', 'CUSTOMER_LEVEL'], ARRAY[]::text[]);
SELECT pg_temp.mahir94_set_values('menu_audit_version', 'CHECK (((entity_type = ANY (ARRAY[%s])) = (menu_version IS NULL)))', ARRAY['CUSTOMER_GROUP', 'CUSTOMER_LEVEL'], ARRAY[]::text[]);

-- 5. The owner's two levels (PKQ-237), only for a branch without any level row, so changed limits are never reset. A fresh
-- install has no user yet: scripts/create-owner.ts calls this after the owner is created.
CREATE FUNCTION pos_seed_customer_levels(branch text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO pos_customer_level (id, branch_id, name, colour, rank, min_spend, min_orders, window_days, hold_days)
  SELECT gen_random_uuid(), branch, v.name, v.colour, v.rank, v.min_spend, v.min_orders, 30, 30
  FROM (VALUES ('Gold', 'AMBER', 2, 20000, 15), ('Silver', 'GREY', 1, 10000, 8)) AS v(name, colour, rank, min_spend, min_orders)
  WHERE NOT EXISTS (SELECT 1 FROM pos_customer_level l WHERE l.branch_id = branch)
$$;
REVOKE ALL ON FUNCTION pos_seed_customer_levels(text) FROM PUBLIC;
SELECT pos_seed_customer_levels(b.branch_id) FROM (SELECT DISTINCT branch_id FROM app_user) b;

-- Down Migration
-- Refuses (and changes nothing) once a group, a customer with a group or an audit row of the two lists exists, or customer.export
-- was given to or blocked for a person, or put in a role's or custom role's list. The seeded levels do not block it while
-- untouched (every change of them leaves an audit row). With data, recovery is by restoring a backup.
LOCK TABLE pos_customer_group, pos_customer_level, pos_customer, menu_audit, user_permission_override, role_permission,
  custom_role_permission IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_customer_group) OR EXISTS (SELECT 1 FROM pos_customer WHERE group_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM menu_audit WHERE entity_type IN ('CUSTOMER_GROUP', 'CUSTOMER_LEVEL'))
     OR EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code = 'customer.export')
     OR EXISTS (SELECT 1 FROM role_permission WHERE permission_code = 'customer.export')
     OR EXISTS (SELECT 1 FROM custom_role_permission WHERE permission_code = 'customer.export') THEN
    RAISE EXCEPTION 'Rollback of slice 9.4 refused: customer groups, changed levels or settings of customer.export exist';
  END IF;
END $$;

-- The same list helper as in Up.
CREATE OR REPLACE FUNCTION pg_temp.mahir94_set_values(p_constraint text, p_shape text, p_add text[], p_remove text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  def text;
  current_values text[];
  wanted text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = 'menu_audit'::regclass AND c.conname = p_constraint;
  SELECT array_agg(r.m[1] ORDER BY r.ord) INTO current_values FROM regexp_matches(def, '''([A-Z_]+)''', 'g') WITH ORDINALITY AS r(m, ord);
  IF current_values IS NULL OR def IS DISTINCT FROM format(p_shape,
       (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(current_values) WITH ORDINALITY AS x(v, o))) THEN
    RAISE EXCEPTION 'Constraint % of menu_audit does not have the expected form; refused: %', p_constraint, def;
  END IF;
  SELECT array_agg(v ORDER BY o) INTO wanted FROM (
    SELECT v, o FROM unnest(current_values) WITH ORDINALITY AS x(v, o) WHERE NOT (v = ANY (p_remove))
    UNION ALL
    SELECT v, 100000 + o FROM unnest(p_add) WITH ORDINALITY AS y(v, o) WHERE NOT (v = ANY (current_values))) z;
  EXECUTE format('ALTER TABLE menu_audit DROP CONSTRAINT %I', p_constraint);
  EXECUTE format('ALTER TABLE menu_audit ADD CONSTRAINT %I ', p_constraint)
    || format(p_shape, (SELECT string_agg(quote_literal(x.v) || '::text', ', ' ORDER BY x.o) FROM unnest(wanted) WITH ORDINALITY AS x(v, o)));
END $$;
SELECT pg_temp.mahir94_set_values('menu_audit_version', 'CHECK (((entity_type = ANY (ARRAY[%s])) = (menu_version IS NULL)))', ARRAY[]::text[], ARRAY['CUSTOMER_GROUP', 'CUSTOMER_LEVEL']);
SELECT pg_temp.mahir94_set_values('menu_audit_entity_type_check', 'CHECK ((entity_type = ANY (ARRAY[%s])))', ARRAY[]::text[], ARRAY['CUSTOMER_GROUP', 'CUSTOMER_LEVEL']);
DROP FUNCTION pos_seed_customer_levels(text);
DROP INDEX pos_bill_paid_idx;
DROP TABLE pos_customer_level;
DROP INDEX pos_customer_group_idx;
ALTER TABLE pos_customer DROP CONSTRAINT pos_customer_group, DROP COLUMN group_id;
DROP TABLE pos_customer_group;
