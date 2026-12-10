-- Up Migration
-- POS-1 re-check follow-up (pos-2-contract.md 19): look-alike duplicate names.
-- "Grill" and "Grill" + ZWNJ (or with a ZWJ, LRM or RLM anywhere) looked the
-- same to staff but passed the case-insensitive unique indexes of POS-1. The
-- API now strips these marks at the start and end of a name and compares names
-- with pos_name_key(); these indexes make the database hold the same rule.
-- Additive: one function and eight unique indexes. The POS-1 lower(name)
-- indexes stay (implied by the new ones). No row changes.

-- lower(name) without ZWNJ, ZWJ, LRM and RLM (U+200C … U+200F), wherever they are.
-- SQL-standard body: bound at creation, so it does not depend on search_path.
CREATE FUNCTION pos_name_key(name text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN pg_catalog.lower(pg_catalog.regexp_replace(name, '[‌-‏]', '', 'g'));

-- Refuse (and change nothing) when existing names already collide, naming the table.
DO $$
DECLARE
  clash text;
BEGIN
  SELECT string_agg(t, ', ') INTO clash FROM (
    SELECT 'pos_department' AS t WHERE EXISTS (SELECT 1 FROM pos_department GROUP BY branch_id, pos_name_key(name) HAVING count(*) > 1)
    UNION ALL SELECT 'pos_counter' WHERE EXISTS (SELECT 1 FROM pos_counter GROUP BY branch_id, pos_name_key(name) HAVING count(*) > 1)
    UNION ALL SELECT 'pos_table' WHERE EXISTS (SELECT 1 FROM pos_table GROUP BY branch_id, pos_name_key(name) HAVING count(*) > 1)
    UNION ALL SELECT 'menu_category' WHERE EXISTS (SELECT 1 FROM menu_category GROUP BY branch_id, pos_name_key(name) HAVING count(*) > 1)
    UNION ALL SELECT 'menu_item' WHERE EXISTS (SELECT 1 FROM menu_item GROUP BY branch_id, pos_name_key(name) HAVING count(*) > 1)
    UNION ALL SELECT 'menu_item_size' WHERE EXISTS (SELECT 1 FROM menu_item_size GROUP BY menu_item_id, pos_name_key(name) HAVING count(*) > 1)
    UNION ALL SELECT 'menu_addon_group' WHERE EXISTS (SELECT 1 FROM menu_addon_group GROUP BY branch_id, pos_name_key(name) HAVING count(*) > 1)
    UNION ALL SELECT 'menu_addon' WHERE EXISTS (SELECT 1 FROM menu_addon GROUP BY addon_group_id, pos_name_key(name) HAVING count(*) > 1)
  ) clashes;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION 'Look-alike duplicate names exist (differing only in ZWNJ / ZWJ / LRM / RLM or letter case) in: %. Rename them in POS setup, then run the migration again', clash;
  END IF;
END $$;

CREATE UNIQUE INDEX pos_department_branch_name_key_unique ON pos_department (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX pos_counter_branch_name_key_unique ON pos_counter (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX pos_table_branch_name_key_unique ON pos_table (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_category_branch_name_key_unique ON menu_category (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_item_branch_name_key_unique ON menu_item (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_item_size_name_key_unique ON menu_item_size (menu_item_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_addon_group_branch_name_key_unique ON menu_addon_group (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_addon_name_key_unique ON menu_addon (addon_group_id, pos_name_key(name));

-- Down Migration
-- Removes the eight indexes and the function; no data is touched (the POS-1
-- lower(name) indexes remain).
DROP INDEX menu_addon_name_key_unique;
DROP INDEX menu_addon_group_branch_name_key_unique;
DROP INDEX menu_item_size_name_key_unique;
DROP INDEX menu_item_branch_name_key_unique;
DROP INDEX menu_category_branch_name_key_unique;
DROP INDEX pos_table_branch_name_key_unique;
DROP INDEX pos_counter_branch_name_key_unique;
DROP INDEX pos_department_branch_name_key_unique;
DROP FUNCTION pos_name_key(text);
