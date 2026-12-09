-- Up Migration
-- ADR-0017 D-01: data import (Owner only). Additive: one new append-only table.
--
-- Permission `data.import` (Owner only, group Administration) lives in the
-- catalog in src/identity/domain/permissions.ts. Like the other Owner-only
-- codes (users.manage, supplier.deactivate, location.deactivate) it is never
-- stored: Owners always have every code, role_permission only holds codes
-- granted to MANAGER / STORE_KEEPER, and the API refuses to grant (or block)
-- an Owner-only code. So no permission row is seeded here.

-- One row per committed import file: what was imported, from which file
-- (SHA-256 of its bytes as UTF-8 text), how many rows were inserted or
-- skipped, by whom and when. Written in the same transaction as the rows it
-- describes. Append-only: never updated or deleted.
CREATE TABLE import_batch (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  kind text NOT NULL CHECK (kind IN ('units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants', 'opening_stock')),
  file_name text NOT NULL CHECK (length(btrim(file_name)) > 0 AND char_length(file_name) <= 255),
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  rows_total integer NOT NULL CHECK (rows_total > 0),
  rows_new integer NOT NULL CHECK (rows_new >= 0),
  rows_skipped integer NOT NULL CHECK (rows_skipped >= 0),
  actor_user_id text NOT NULL CHECK (length(btrim(actor_user_id)) > 0),
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (rows_new + rows_skipped = rows_total)
);
CREATE INDEX import_batch_branch_created_idx ON import_batch (branch_id, created_at);
CREATE INDEX import_batch_file_idx ON import_batch (file_sha256);

CREATE TRIGGER import_batch_immutable BEFORE UPDATE OR DELETE ON import_batch
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER import_batch_no_truncate BEFORE TRUNCATE ON import_batch
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- Down Migration
-- Only while nothing has been imported: the import log is history and is
-- never deleted (AGENTS.md guardrail 7). With rows present this stops.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM import_batch) THEN
    RAISE EXCEPTION 'import_batch is not empty: the import log is history and cannot be removed (ADR-0017)';
  END IF;
END $$;
DROP TABLE import_batch;
