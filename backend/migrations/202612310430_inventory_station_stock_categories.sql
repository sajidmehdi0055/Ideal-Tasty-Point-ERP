-- Up Migration
-- Mahir parity slice 4.5, issuance (docs/engineering/mahir-4.5-issuance-contract.md 3; requirements
-- docs/requirements/mahir-parity/4.5-issuance.md, owner OK 2026-12-23; PKQ-120: each station sees in "Mera stock" only
-- the goods of the categories set for it; none set = every item of its location). Design: docs/design/mahir-4.5/Setup.dc.html.
-- Additive only: two new insert-only tables, one view, guards. No existing row, constraint, permission or grant changes.
-- The rest of 4.5 is read-only and reads the stock ledger, transfers and demands as they are.
-- 1. Category set versions per POS department (station). A save is a new version with its full set of categories;
--    the old versions stay and are the audit trail (who, role, login, when, which set). category_count = 0 = "none set".
--    Stamped by the guard (no grant): created_role, created_at. version_no is sent by the application (expected + 1)
--    and checked under the department's lock, so a stale screen is refused (STATION_CATEGORIES_CHANGED).
CREATE TABLE station_stock_category_version (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  pos_department_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  category_count integer NOT NULL CHECK (category_count BETWEEN 0 AND 200),
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_role text NOT NULL,
  session_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT station_stock_category_version_department_fk FOREIGN KEY (pos_department_id, branch_id)
    REFERENCES pos_department (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT station_stock_category_version_unique UNIQUE (pos_department_id, version_no),
  CONSTRAINT station_stock_category_version_id_branch UNIQUE (id, branch_id)
);
-- 2. The categories of a version. The branch is repeated so that both foreign keys keep the branch (a category of
--    another branch cannot be named). Lines are written only in the transaction that wrote their version.
CREATE TABLE station_stock_category_line (
  version_id uuid NOT NULL,
  branch_id text NOT NULL,
  item_category_id uuid NOT NULL,
  PRIMARY KEY (version_id, item_category_id),
  CONSTRAINT station_stock_category_line_version_fk FOREIGN KEY (version_id, branch_id)
    REFERENCES station_stock_category_version (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT station_stock_category_line_category_fk FOREIGN KEY (item_category_id, branch_id)
    REFERENCES item_category (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX station_stock_category_line_category_idx ON station_stock_category_line (item_category_id);
-- 3. The one source of "which categories now": the newest version per department (no row = none set = all items).
CREATE VIEW station_stock_category_current AS
SELECT v.id AS version_id, v.branch_id, v.pos_department_id, v.version_no, v.category_count, v.created_by, v.created_role, v.created_at
FROM station_stock_category_version v
WHERE NOT EXISTS (SELECT 1 FROM station_stock_category_version n
                  WHERE n.pos_department_id = v.pos_department_id AND n.version_no > v.version_no);
-- 4. Guards. Codes are raised as a message prefix; the service checks first and maps them, the guard is the backstop.
CREATE FUNCTION inventory_guard_station_category_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE next_version integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('station_stock_category:' || NEW.pos_department_id::text, 0));
  -- Active user of the branch, never a department screen (the shared actor check).
  NEW.created_role := inventory_actor_role(NEW.created_by, NEW.branch_id);
  NEW.created_at := clock_timestamp();
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_version FROM station_stock_category_version
    WHERE pos_department_id = NEW.pos_department_id;
  IF NEW.version_no IS DISTINCT FROM next_version THEN
    RAISE EXCEPTION 'STATION_CATEGORIES_CHANGED: the categories were changed meanwhile (version % now)', next_version - 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER station_stock_category_version_guard BEFORE INSERT ON station_stock_category_version
FOR EACH ROW EXECUTE FUNCTION inventory_guard_station_category_version();
CREATE FUNCTION inventory_guard_station_category_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v record;
BEGIN
  SELECT id, xmin INTO v FROM station_stock_category_version WHERE id = NEW.version_id;
  IF v.id IS NULL OR v.xmin <> pg_current_xact_id()::xid THEN
    RAISE EXCEPTION 'STATION_CATEGORY_VERSION_CLOSED: categories are written only together with their version';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER station_stock_category_line_guard BEFORE INSERT ON station_stock_category_line
FOR EACH ROW EXECUTE FUNCTION inventory_guard_station_category_line();
-- At COMMIT a version has exactly category_count lines (no half-written set).
CREATE FUNCTION inventory_check_station_category_count() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM station_stock_category_line WHERE version_id = NEW.id;
  IF n <> NEW.category_count THEN
    RAISE EXCEPTION 'STATION_CATEGORY_COUNT_MISMATCH: version % has % categories, % expected', NEW.id, n, NEW.category_count;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER station_stock_category_version_count AFTER INSERT ON station_stock_category_version
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_station_category_count();
-- History is never changed or removed.
CREATE TRIGGER station_stock_category_version_immutable BEFORE UPDATE OR DELETE ON station_stock_category_version
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER station_stock_category_version_no_truncate BEFORE TRUNCATE ON station_stock_category_version
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER station_stock_category_line_immutable BEFORE UPDATE OR DELETE ON station_stock_category_line
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER station_stock_category_line_no_truncate BEFORE TRUNCATE ON station_stock_category_line
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- Down Migration
-- Refuses (and changes nothing) once any category set was saved: it is owner setup with its history. Otherwise
-- everything added above is empty and is removed.
LOCK TABLE station_stock_category_version, station_stock_category_line IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM station_stock_category_version) THEN
    RAISE EXCEPTION 'Rollback of slice 4.5 refused: station category sets exist';
  END IF;
END $$;
DROP VIEW station_stock_category_current;
DROP TABLE station_stock_category_line;
DROP TABLE station_stock_category_version;
DROP FUNCTION inventory_check_station_category_count();
DROP FUNCTION inventory_guard_station_category_line();
DROP FUNCTION inventory_guard_station_category_version();
