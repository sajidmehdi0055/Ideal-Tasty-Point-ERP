-- Up Migration
-- Mahir parity slice 3.7, menu import (docs/engineering/mahir-3.7-menu-export-import-contract.md I-0, I-1):
-- the import log takes two new kinds, menu_sizes and menu_prices (widened only after checking the current text,
-- the pattern of 202612310090 section 3). No other change: the writes go through the existing menu tables,
-- price history (source IMPORT + import_batch_id) and menu_audit (import_batch_id), which already allow them.
DO $$ BEGIN
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
      WHERE c.conrelid = 'import_batch'::regclass AND c.conname = 'import_batch_kind_check')
     IS DISTINCT FROM 'CHECK ((kind = ANY (ARRAY[''units''::text, ''brands''::text, ''suppliers''::text, ''locations''::text, ''items''::text, ''pack_variants''::text, ''opening_stock''::text, ''menu_recipes''::text, ''batch_recipes''::text])))' THEN
    RAISE EXCEPTION 'import_batch_kind_check is not the expected definition: merge by hand';
  END IF;
END $$;
ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check,
  ADD CONSTRAINT import_batch_kind_check CHECK (kind IN ('units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants',
    'opening_stock', 'menu_recipes', 'batch_recipes', 'menu_sizes', 'menu_prices'));

-- Down Migration
LOCK TABLE import_batch IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM import_batch WHERE kind IN ('menu_sizes', 'menu_prices')) THEN
    RAISE EXCEPTION 'Rollback of slice 3.7 refused: menu imports exist and are never deleted';
  END IF;
END $$;
ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check,
  ADD CONSTRAINT import_batch_kind_check CHECK (kind IN ('units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants',
    'opening_stock', 'menu_recipes', 'batch_recipes'));
