-- Up Migration
-- Mahir parity slice 5.1, packing by order type
-- (docs/engineering/mahir-5.1-packing-order-type-contract.md 1, 2): a recipe
-- line may be limited to order types. Additive: one nullable column on
-- menu_recipe_line, its CHECK, one helper function and one BEFORE INSERT
-- trigger. No existing row changes (NULL = all order types; no backfill).
-- 1. inventory_recipe_order_types_ok(text[]): a set is 1 … 4 values of the
--    POS order-type list (pos_order_order_type_check), one-dimensional,
--    strictly increasing in "C" order (so sorted and without duplicates).
--    The list is widened only, later, if POS adds an order type.
-- 2. menu_recipe_line.order_types text[] NULL with that CHECK.
-- 3. inventory_normalise_recipe_line_order_types(): BEFORE INSERT, sorts a
--    one-dimensional set without NULLs ("C" order; duplicates are kept so the
--    CHECK refuses them) and stores the full set of five as NULL. Lines stay
--    insert-only (menu_recipe_line_no_update is unchanged).
-- The runtime role gets INSERT on the new column (scripts/runtime-grants.sql).

-- 1. The value check (IMMUTABLE: used by a CHECK).
CREATE FUNCTION inventory_recipe_order_types_ok(p_types text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT p_types IS NULL OR (
    array_ndims(p_types) = 1 AND array_lower(p_types, 1) = 1
    AND cardinality(p_types) BETWEEN 1 AND 4
    AND array_position(p_types, NULL) IS NULL
    AND p_types <@ ARRAY['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE']::text[]
    AND NOT EXISTS (SELECT 1 FROM generate_series(2, cardinality(p_types)) AS i
                    WHERE NOT (p_types[i - 1] COLLATE "C" < p_types[i] COLLATE "C")))
$$;
COMMENT ON FUNCTION inventory_recipe_order_types_ok(text[]) IS
  'Mahir 5.1: a recipe line''s order types: NULL (all) or 1 … 4 distinct POS order types, sorted ("C" order). Widened only with pos_order_order_type_check.';

-- 2. The column.
ALTER TABLE menu_recipe_line
  ADD COLUMN order_types text[],
  ADD CONSTRAINT menu_recipe_line_order_types CHECK (inventory_recipe_order_types_ok(order_types));

-- 3. Normalise before the CHECK: sorted; all five -> NULL.
CREATE FUNCTION inventory_normalise_recipe_line_order_types() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sorted text[];
BEGIN
  IF NEW.order_types IS NULL OR array_ndims(NEW.order_types) IS DISTINCT FROM 1 OR array_position(NEW.order_types, NULL) IS NOT NULL THEN
    RETURN NEW;
  END IF;
  sorted := ARRAY(SELECT t FROM unnest(NEW.order_types) AS t ORDER BY t COLLATE "C");
  IF sorted = ARRAY['CAR_SERVICE', 'DELIVERY', 'DINE_IN', 'MARKET_DELIVERY', 'TAKEAWAY']::text[] THEN
    NEW.order_types := NULL;
  ELSE
    NEW.order_types := sorted;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_line_order_types BEFORE INSERT ON menu_recipe_line
FOR EACH ROW EXECUTE FUNCTION inventory_normalise_recipe_line_order_types();

-- Down Migration
-- Refuses (and changes nothing) once any recipe line is limited to order
-- types: dropping the column would silently make those lines deduct for
-- every order type. Otherwise it removes the 5.1 objects.
LOCK TABLE menu_recipe_line IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_recipe_line WHERE order_types IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 5.1 refused: recipe lines limited to order types exist';
  END IF;
END $$;

DROP TRIGGER menu_recipe_line_order_types ON menu_recipe_line;
DROP FUNCTION inventory_normalise_recipe_line_order_types();
ALTER TABLE menu_recipe_line
  DROP CONSTRAINT menu_recipe_line_order_types,
  DROP COLUMN order_types;
DROP FUNCTION inventory_recipe_order_types_ok(text[]);
