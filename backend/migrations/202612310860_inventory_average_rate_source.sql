-- Up Migration

-- PKQ-313 (docs/engineering/fix-average-cost-and-item-list-contract.md 3): wastage and production lines are now priced
-- at the item's average rate (AVERAGE), else its default price (DEFAULT). Only the list of allowed sources grows: no row
-- is read into another value or rewritten, and an old line keeps PURCHASE with its stored rate and cost. No grant changes.
ALTER TABLE wastage_line DROP CONSTRAINT wastage_line_rate_source_check,
  ADD CONSTRAINT wastage_line_rate_source_check CHECK (rate_source IN ('PURCHASE', 'BATCH_RECIPE', 'AVERAGE', 'DEFAULT'));
ALTER TABLE production_batch_line DROP CONSTRAINT production_batch_line_rate_source_check,
  ADD CONSTRAINT production_batch_line_rate_source_check CHECK (rate_source IN ('PURCHASE', 'BATCH_RECIPE', 'AVERAGE', 'DEFAULT'));

-- Down Migration

-- Refused once a line was priced the new way: its source is history and is never rewritten.
LOCK TABLE wastage_line, production_batch_line IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM wastage_line WHERE rate_source IN ('AVERAGE', 'DEFAULT'))
     OR EXISTS (SELECT 1 FROM production_batch_line WHERE rate_source IN ('AVERAGE', 'DEFAULT')) THEN
    RAISE EXCEPTION 'Rollback of the average rate source refused: wastage or production lines were priced at the average rate or default price and are never rewritten';
  END IF;
END $$;
ALTER TABLE wastage_line DROP CONSTRAINT wastage_line_rate_source_check,
  ADD CONSTRAINT wastage_line_rate_source_check CHECK (rate_source IN ('PURCHASE', 'BATCH_RECIPE'));
ALTER TABLE production_batch_line DROP CONSTRAINT production_batch_line_rate_source_check,
  ADD CONSTRAINT production_batch_line_rate_source_check CHECK (rate_source IN ('PURCHASE', 'BATCH_RECIPE'));
