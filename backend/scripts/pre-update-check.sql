-- Read-only checks that deploy/local-server/update.ps1 runs BEFORE it stops the
-- ERP (pos-2-contract.md 20, MINOR-5). Each output line is one problem that a
-- migration of the new version would refuse; no output = nothing to fix. This
-- file is psql input (it uses \gset and \if) and must stay ASCII only (Windows
-- PowerShell 5.1 pipes it to psql as ASCII).
--
-- Look-alike POS names (migration 202612130020_pos_name_key_unique refuses
-- them): names that differ only in letter case, Unicode form (NFC) or
-- default-ignorable characters. The query between the markers is the same text
-- as in that migration (a test checks it). Skipped on a database without the
-- POS menu tables (POS-1 not installed yet: nothing can clash).
SELECT to_regclass('menu_addon') IS NOT NULL AS itp_has_pos_menu \gset
\if :itp_has_pos_menu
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
;
-- check:pos-name-key:end
\endif
