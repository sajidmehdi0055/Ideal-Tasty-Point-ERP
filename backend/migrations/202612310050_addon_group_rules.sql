-- Up Migration
-- Mahir parity slice 3.3, add-on group rules
-- (docs/engineering/mahir-3.3-addons-studio-contract.md D-1, D-3, 3; owner OK
-- PKQ-109). Additive: every existing group gets min 0 and no max, which is
-- exactly today's behaviour (any number of its add-ons, none required).
-- 1. menu_addon_group.min_select (0 … 9, default 0): at least this many of the
--    group's add-ons are chosen on a line that offers the group ("lazmi" when
--    1 or more).
-- 2. menu_addon_group.max_select (1 … 20, NULL = no limit): at most this many.
-- 3. max_select is never below min_select.
-- min_select is at most the group's active add-on count: checked by the
-- service under the menu write lock (create, edit, studio save, switching an
-- add-on off). The cart checks the rules on every send (409 ADDON_RULE_BROKEN).
ALTER TABLE menu_addon_group
  ADD COLUMN min_select smallint NOT NULL DEFAULT 0,
  ADD COLUMN max_select smallint,
  ADD CONSTRAINT menu_addon_group_min_select CHECK (min_select BETWEEN 0 AND 9),
  ADD CONSTRAINT menu_addon_group_max_select CHECK (max_select IS NULL OR max_select BETWEEN 1 AND 20),
  ADD CONSTRAINT menu_addon_group_select_range CHECK (max_select IS NULL OR max_select >= min_select);

-- Down Migration
-- Refuses (and changes nothing) once any group has a rule (min above 0 or a
-- max): removing the columns would silently drop what the Counter enforces.
-- Otherwise it removes the two columns and their checks (202612120010 shape).
LOCK TABLE menu_addon_group IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_addon_group WHERE min_select > 0 OR max_select IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 3.3 refused: add-on groups with a min / max rule exist';
  END IF;
END $$;
ALTER TABLE menu_addon_group
  DROP CONSTRAINT menu_addon_group_select_range,
  DROP CONSTRAINT menu_addon_group_max_select,
  DROP CONSTRAINT menu_addon_group_min_select,
  DROP COLUMN max_select,
  DROP COLUMN min_select;
