-- Up Migration
-- POS-1 re-check follow-up (pos-2-contract.md 19) and review fix S-MINOR-1 / MINOR-5 (20):
-- the comparison key of POS names. Only the function: it never fails, so the
-- POS-2 program (whose duplicate checks call it) works even when the unique
-- indexes of 202612130020 are refused because old look-alike names exist.
-- Ordered before the POS-2 orders migration for that reason.
--
-- pos_name_key(name) = lower(NFC(name without default-ignorable characters)).
-- The class is every Default_Ignorable_Code_Point (Unicode 17): U+00AD, U+034F,
-- U+061C, U+115F-1160, U+17B4-17B5, U+180B-180F, U+200B-200F (ZWNJ / ZWJ /
-- LRM / RLM included), U+202A-202E, U+2060-206F, U+3164, U+FE00-FE0F, U+FEFF,
-- U+FFA0, U+FFF0-FFF8, U+1BCA0-1BCA3, U+1D173-1D17A, U+E0000-E0FFF. Written
-- with U& escapes (no invisible character in this file); the API's nameKey()
-- (backend/src/pos/domain/schemas.ts) is the same, checked by tests.
-- normalize() is IMMUTABLE in PostgreSQL 16 (it needs a UTF8 database, as
-- this one is). SQL-standard body: bound at creation, independent of search_path.
CREATE FUNCTION pos_name_key(name text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN pg_catalog.lower(pg_catalog.normalize(pg_catalog.regexp_replace(name,
    U&'[\00AD\034F\061C\115F-\1160\17B4-\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0\FFF0-\FFF8\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0000-\+0E0FFF]',
    '', 'g'), 'NFC'));

-- Down Migration
-- Nothing depends on the function once 202612130020 is rolled back.
DROP FUNCTION pos_name_key(text);
