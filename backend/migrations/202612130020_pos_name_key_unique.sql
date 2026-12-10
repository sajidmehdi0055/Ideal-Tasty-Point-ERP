-- Up Migration
-- POS-1 re-check follow-up (pos-2-contract.md 19) and review fix MINOR-5 (20):
-- the database holds the look-alike name rule of the API. Eight unique indexes
-- on pos_name_key(name) (migration 202612130005: lower case, NFC, without
-- default-ignorable characters), mapped by the API to the same 409 DUPLICATE_*
-- answers. The POS-1 lower(name) indexes stay. No row changes.
--
-- Refuses (and changes nothing) when existing names already collide, naming
-- each clash (table, what it is in POS setup, the names with hidden characters
-- shown as <U+XXXX>). The program of this version runs without these indexes
-- (its own duplicate checks use pos_name_key), so the names can be fixed in
-- POS setup. update.ps1 runs the same query (backend/scripts/pre-update-check.sql)
-- before it stops the ERP, so normally this refusal is never reached.
DO $check$
DECLARE
  clash text;
BEGIN
  SELECT string_agg(q.clash, E'\n' ORDER BY q.clash) INTO clash FROM (
-- check:pos-name-key:begin
WITH names AS (
  SELECT 'pos_department' AS tbl, 'Departments' AS what, branch_id AS scope, NULL::text AS parent, name FROM pos_department
  UNION ALL SELECT 'pos_counter', 'Counters', branch_id, NULL, name FROM pos_counter
  UNION ALL SELECT 'pos_table', 'Tables', branch_id, NULL, name FROM pos_table
  UNION ALL SELECT 'menu_category', 'Menu categories', branch_id, NULL, name FROM menu_category
  UNION ALL SELECT 'menu_item', 'Items and deals', branch_id, NULL, name FROM menu_item
  UNION ALL SELECT 'menu_item_size', 'Sizes of item', s.menu_item_id::text, i.name, s.name
    FROM menu_item_size s JOIN menu_item i ON i.id = s.menu_item_id
  UNION ALL SELECT 'menu_addon_group', 'Add-on groups', branch_id, NULL, name FROM menu_addon_group
  UNION ALL SELECT 'menu_addon', 'Add-ons of group', a.addon_group_id::text, g.name, a.name
    FROM menu_addon a JOIN menu_addon_group g ON g.id = a.addon_group_id
), keyed AS (
  SELECT tbl, what, scope, parent,
    lower(normalize(regexp_replace(name,
      U&'[\00AD\034F\061C\115F-\1160\17B4-\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0\FFF0-\FFF8\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0000-\+0E0FFF]',
      '', 'g'), NFC)) AS name_key,
    -- The name as plain ASCII: every other character as <U+XXXX>, so hidden ones show.
    (SELECT string_agg(CASE WHEN c ~ '^[ -~]$' THEN c ELSE '<U+' || upper(lpad(to_hex(ascii(c)), 4, '0')) || '>' END, '' ORDER BY i)
       FROM regexp_split_to_table(name, '') WITH ORDINALITY AS chars(c, i)) AS shown,
    (SELECT string_agg(CASE WHEN c ~ '^[ -~]$' THEN c ELSE '<U+' || upper(lpad(to_hex(ascii(c)), 4, '0')) || '>' END, '' ORDER BY i)
       FROM regexp_split_to_table(parent, '') WITH ORDINALITY AS chars(c, i)) AS parent_shown
  FROM names
)
SELECT tbl || ' (' || what || coalesce(' "' || parent_shown || '"', '') || '): "'
    || string_agg(shown, '" and "' ORDER BY shown) || '"' AS clash
  FROM keyed
  GROUP BY tbl, what, scope, parent_shown, name_key
  HAVING count(*) > 1
  ORDER BY 1

-- check:pos-name-key:end
  ) q;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION E'Some POS names look the same (they differ only in letter case or hidden characters):\n%\nOpen POS setup, rename one of them, then run the update again.', clash;
  END IF;
END $check$;

CREATE UNIQUE INDEX pos_department_branch_name_key_unique ON pos_department (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX pos_counter_branch_name_key_unique ON pos_counter (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX pos_table_branch_name_key_unique ON pos_table (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_category_branch_name_key_unique ON menu_category (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_item_branch_name_key_unique ON menu_item (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_item_size_name_key_unique ON menu_item_size (menu_item_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_addon_group_branch_name_key_unique ON menu_addon_group (branch_id, pos_name_key(name));
CREATE UNIQUE INDEX menu_addon_name_key_unique ON menu_addon (addon_group_id, pos_name_key(name));

-- Down Migration
-- Removes the eight indexes; no data is touched (the POS-1 lower(name) indexes
-- remain; the function goes with 202612130005).
DROP INDEX menu_addon_name_key_unique;
DROP INDEX menu_addon_group_branch_name_key_unique;
DROP INDEX menu_item_size_name_key_unique;
DROP INDEX menu_item_branch_name_key_unique;
DROP INDEX menu_category_branch_name_key_unique;
DROP INDEX pos_table_branch_name_key_unique;
DROP INDEX pos_counter_branch_name_key_unique;
DROP INDEX pos_department_branch_name_key_unique;
