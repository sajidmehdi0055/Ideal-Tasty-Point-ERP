-- Up Migration
-- Mahir parity slice 3.4, food timing (docs/engineering/mahir-3.4-food-timing-contract.md
-- D-1 … D-3, 3; owner OK PKQ-109). Additive: every existing category and item
-- gets no timing (sold all the time, today's behaviour).
-- On menu_category and menu_item (items and deals), all three NULL or all set:
-- 1. sell_days: bit mask of ISO week days (bit 0 = Monday … bit 6 = Sunday), 1 … 127.
-- 2. sell_from / sell_to: Asia/Karachi wall clock, whole minutes. from < to: same
--    day; from > to: crosses midnight (belongs to its start day); from = to: whole day.
-- An item's own timing replaces its category's; a deal's parts follow the deal.
-- The cart checks it on every send (409 ITEM_OUTSIDE_TIME; override with
-- menu.availability). Written with menu.manage in a menu write (version, audit).
ALTER TABLE menu_category
  ADD COLUMN sell_days smallint,
  ADD COLUMN sell_from time(0),
  ADD COLUMN sell_to time(0),
  ADD CONSTRAINT menu_category_sell_days CHECK (sell_days BETWEEN 1 AND 127),
  ADD CONSTRAINT menu_category_sell_minutes CHECK (extract(second FROM sell_from) = 0 AND extract(second FROM sell_to) = 0),
  ADD CONSTRAINT menu_category_sell_timing CHECK ((sell_days IS NULL) = (sell_from IS NULL) AND (sell_days IS NULL) = (sell_to IS NULL));
ALTER TABLE menu_item
  ADD COLUMN sell_days smallint,
  ADD COLUMN sell_from time(0),
  ADD COLUMN sell_to time(0),
  ADD CONSTRAINT menu_item_sell_days CHECK (sell_days BETWEEN 1 AND 127),
  ADD CONSTRAINT menu_item_sell_minutes CHECK (extract(second FROM sell_from) = 0 AND extract(second FROM sell_to) = 0),
  ADD CONSTRAINT menu_item_sell_timing CHECK ((sell_days IS NULL) = (sell_from IS NULL) AND (sell_days IS NULL) = (sell_to IS NULL));

-- Down Migration
-- Refuses (and changes nothing) once any category or item has a timing:
-- removing the columns would silently drop what the Counter enforces.
-- Otherwise it removes the six columns and their checks (202612310060 shape).
LOCK TABLE menu_category, menu_item IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_category WHERE sell_days IS NOT NULL) OR EXISTS (SELECT 1 FROM menu_item WHERE sell_days IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 3.4 refused: categories or items with a selling time exist';
  END IF;
END $$;
ALTER TABLE menu_item
  DROP CONSTRAINT menu_item_sell_timing,
  DROP CONSTRAINT menu_item_sell_minutes,
  DROP CONSTRAINT menu_item_sell_days,
  DROP COLUMN sell_to,
  DROP COLUMN sell_from,
  DROP COLUMN sell_days;
ALTER TABLE menu_category
  DROP CONSTRAINT menu_category_sell_timing,
  DROP CONSTRAINT menu_category_sell_minutes,
  DROP CONSTRAINT menu_category_sell_days,
  DROP COLUMN sell_to,
  DROP COLUMN sell_from,
  DROP COLUMN sell_days;
