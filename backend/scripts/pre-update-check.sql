-- Read-only checks that deploy/local-server/update.ps1 runs BEFORE it stops the
-- ERP (pos-2-contract.md 20, MINOR-5). Each output line is one problem that a
-- migration of the new version would refuse; no output = nothing to fix. This
-- file is psql input (it uses \gset and \if) and must stay ASCII only (Windows
-- PowerShell 5.1 pipes it to psql as ASCII).
--
-- Look-alike POS names (migrations 202612130020_pos_name_key_unique and
-- 202612140005_pos_name_key_spaces refuse them): names that differ only in
-- letter case, Unicode form (NFC), spaces (runs of spaces, no-break and other
-- space characters, the Braille blank U+2800) or hidden (default-ignorable or
-- format) characters. The query between the markers is the same text as in
-- 202612140005 (a test checks it); its key is the newest one, so it also finds
-- every clash of the older key. Skipped on a database without the POS menu
-- tables (POS-1 not installed yet: nothing can clash).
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
    lower(normalize(btrim(regexp_replace(regexp_replace(regexp_replace(name,
      U&'[\00AD\034F\0600-\0605\061C\06DD\070F\0890-\0891\08E2\115F-\1160\17B4-\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0\FFF0-\FFFB\+0110BD\+0110CD\+013430-\+01343F\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0000-\+0E0FFF]',
      '', 'g'),
      U&'[\00A0\1680\2000-\200A\202F\205F\2800\3000]', ' ', 'g'),
      ' {2,}', ' ', 'g'), ' '), NFC)) AS name_key,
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

-- POS-3 upgrade (pos-3-contract.md 2.2 and 15 item 3, review MINOR-6): the POS-3
-- migration must run with no OPEN business day (orders of a day open at that
-- moment would be unpaid and stop its close). Skipped once POS-3 is installed
-- (pos_bill exists) and on a database without POS-2 (no pos_business_day).
SELECT to_regclass('pos_business_day') IS NOT NULL AND to_regclass('pos_bill') IS NULL AS itp_needs_closed_day \gset
\if :itp_needs_closed_day
SELECT 'A business day is open: close it in POS (Business days) before this update' AS problem
  FROM pos_business_day WHERE status = 'OPEN' LIMIT 1;
\endif

-- POS-4 upgrade (pos-4-contract.md 2.2, Security / Design review of 127f978
-- MAJOR-1): the POS-4 migration must run with no OPEN business day too (a
-- delivery order of an open day made before it would have no delivery area,
-- and the POS-3 block above is skipped once pos_bill exists). Skipped once
-- POS-4 is installed (pos_rider exists) and on a database without POS-3.
SELECT to_regclass('pos_bill') IS NOT NULL AND to_regclass('pos_rider') IS NULL AS itp_needs_closed_day_pos4 \gset
\if :itp_needs_closed_day_pos4
SELECT 'A business day is open: close it in POS (Business days) before this update' AS problem
  FROM pos_business_day WHERE status = 'OPEN' LIMIT 1;
\endif

-- POS-5 upgrade (pos-5-contract.md 2.2 and 16 item 1): the POS-5 migration (202612200010)
-- must run with no OPEN business day too (orders of a day open at that moment
-- were made before discounts, cancellations and approvals existed). Read-only:
-- it asks for the same day close as the POS-3 and POS-4 blocks. Skipped once
-- POS-5 is installed (pos_discount exists) and on a database without POS-4.
SELECT to_regclass('pos_rider') IS NOT NULL AND to_regclass('pos_discount') IS NULL AS itp_needs_closed_day_pos5 \gset
\if :itp_needs_closed_day_pos5
SELECT 'A business day is open: close it in POS (Business days) before this update' AS problem
  FROM pos_business_day WHERE status = 'OPEN' LIMIT 1;
\endif

-- POS-6 upgrade (pos-6-contract.md 17 item 2, review MAJOR-2): the POS-6 migration (202612210010)
-- refuses while a business day or a spare is OPEN, so no spare can name a Ready made before
-- stock from sales existed (the day close wastes the open spares). Read-only. Skipped once
-- POS-6 is installed (sale_consumption exists) and on a database without POS-5 (no pos_spare).
SELECT to_regclass('pos_spare') IS NOT NULL AND to_regclass('sale_consumption') IS NULL AS itp_needs_closed_day_pos6 \gset
\if :itp_needs_closed_day_pos6
SELECT 'A business day is open: close it in POS (Business days) before this update' AS problem
  FROM pos_business_day WHERE status = 'OPEN' LIMIT 1;
SELECT 'A spare is still open: close the business day in POS (Business days) before this update' AS problem
  FROM pos_spare WHERE status = 'OPEN' LIMIT 1;
\endif
