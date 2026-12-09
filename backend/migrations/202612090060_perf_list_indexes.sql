-- Up Migration
-- ADR-0021 (speed first) D-01.6, performance audit 2026-12 slices A1-A3 / B2
-- (docs/engineering/performance-audit-2026-12.md 3.3): indexes for the paged
-- list endpoints. Additive: CREATE INDEX only; no table, column, row,
-- trigger or grant changes. Every index can be dropped again without data loss.
--
-- Note for upgrades: a plain CREATE INDEX blocks writes to its table while it
-- is built (well under a second at a year of restaurant data, measured on
-- 52 000 ledger rows). Run it with the API stopped, as for every migration.

-- Stock ledger, newest first by ledger_seq (A1). All locations use the
-- existing unique index on ledger_seq; one location / one item use these.
CREATE INDEX stock_movement_location_seq_idx ON stock_movement (location_id, ledger_seq DESC);
CREATE INDEX stock_movement_item_seq_idx ON stock_movement (item_id, ledger_seq DESC);
-- Rows written before migration 202612090040 have no ledger_seq; they are
-- older than every numbered row and are paged after them by time.
CREATE INDEX stock_movement_legacy_order_idx ON stock_movement (created_at DESC, id DESC) WHERE ledger_seq IS NULL;

-- Purchases list (A2): newest purchase date first, all records or one supplier.
CREATE INDEX purchase_record_list_idx ON purchase_record (purchase_date DESC, created_at DESC, id DESC);
CREATE INDEX purchase_record_supplier_list_idx ON purchase_record (supplier_id, purchase_date DESC, created_at DESC, id DESC);

-- Purchase orders list (A3): per branch and status tab, newest order date first.
CREATE INDEX purchase_order_branch_status_list_idx ON purchase_order (branch_id, status, order_date DESC, created_at DESC, id DESC);

-- Down Migration
DROP INDEX purchase_order_branch_status_list_idx;
DROP INDEX purchase_record_supplier_list_idx;
DROP INDEX purchase_record_list_idx;
DROP INDEX stock_movement_legacy_order_idx;
DROP INDEX stock_movement_item_seq_idx;
DROP INDEX stock_movement_location_seq_idx;
