-- Up Migration
-- POS-2 re-check follow-ups C-a and C-b (pos-3-contract.md 15 item 6): the
-- comparison key of POS names also ignores every format character (Cf: e.g.
-- U+0600-0605, U+06DD, U+FFF9-FFFB, U+110BD) as well as every
-- default-ignorable one, treats every space separator (Zs: no-break space
-- U+00A0, U+1680, U+2000-200A, U+202F, U+205F, ideographic space U+3000) and
-- the Braille blank U+2800 as a plain space, collapses runs of spaces to one
-- and trims them, then NFC and lower case. "Grill<NBSP>Pizza", "Grill  Pizza"
-- and "Grill<U+2800>Pizza" are then the same name as "Grill Pizza".
-- Ordered before 202612140010 (POS-3), so the payment-method name index is
-- built with the new key; it is the FIRST migration of the POS-3 update, so a
-- refusal here changes nothing and update.ps1 starts the old program again
-- (LOCAL-SERVER.md, "If the update stops because of look-alike names").
--
-- (1) Refuses (and changes nothing) when existing names collide under the NEW
-- key, naming each clash as 202612130020 does (hidden characters shown as
-- <U+XXXX>); backend/scripts/pre-update-check.sql holds the same query (a test
-- checks it), so update.ps1 normally stops before the ERP is stopped.
-- (2) The new function body (SQL-standard, bound at creation; the API's
-- nameKey() in backend/src/pos/domain/schemas.ts is the same, checked by tests
-- over every code point of the classes).
-- (3) REINDEX of the eight name-key indexes: replacing an IMMUTABLE function
-- does not rebuild the indexes that use it.
-- ASCII only (U& escapes).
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

-- check:pos-name-key:end
  ) q;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION E'Some POS names look the same (they differ only in letter case, spaces or hidden characters):\n%\nOpen POS setup, rename one of them, then run the update again.', clash;
  END IF;
END $check$;

CREATE OR REPLACE FUNCTION pos_name_key(name text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN pg_catalog.lower(pg_catalog.normalize(pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace(name,
      U&'[\00AD\034F\0600-\0605\061C\06DD\070F\0890-\0891\08E2\115F-\1160\17B4-\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0\FFF0-\FFFB\+0110BD\+0110CD\+013430-\+01343F\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0000-\+0E0FFF]',
      '', 'g'),
      U&'[\00A0\1680\2000-\200A\202F\205F\2800\3000]', ' ', 'g'),
      ' {2,}', ' ', 'g'), ' '), 'NFC'));

REINDEX INDEX pos_department_branch_name_key_unique;
REINDEX INDEX pos_counter_branch_name_key_unique;
REINDEX INDEX pos_table_branch_name_key_unique;
REINDEX INDEX menu_category_branch_name_key_unique;
REINDEX INDEX menu_item_branch_name_key_unique;
REINDEX INDEX menu_item_size_name_key_unique;
REINDEX INDEX menu_addon_group_branch_name_key_unique;
REINDEX INDEX menu_addon_name_key_unique;

-- Down Migration
-- The 202612130005 body again, and the indexes rebuilt with it. The old key
-- is finer than the new one (it keeps spaces and Cf characters that are not
-- default-ignorable), so two names distinct under the new key are distinct
-- under the old one: Down never meets a clash. No row changes.
CREATE OR REPLACE FUNCTION pos_name_key(name text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN pg_catalog.lower(pg_catalog.normalize(pg_catalog.regexp_replace(name,
    U&'[\00AD\034F\061C\115F-\1160\17B4-\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0\FFF0-\FFF8\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0000-\+0E0FFF]',
    '', 'g'), 'NFC'));

REINDEX INDEX pos_department_branch_name_key_unique;
REINDEX INDEX pos_counter_branch_name_key_unique;
REINDEX INDEX pos_table_branch_name_key_unique;
REINDEX INDEX menu_category_branch_name_key_unique;
REINDEX INDEX menu_item_branch_name_key_unique;
REINDEX INDEX menu_item_size_name_key_unique;
REINDEX INDEX menu_addon_group_branch_name_key_unique;
REINDEX INDEX menu_addon_name_key_unique;
