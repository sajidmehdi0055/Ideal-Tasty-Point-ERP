-- Up Migration
-- Mahir parity slice 6.3, Daily stock movement, and the day-end stock snapshot (PERF-3);
-- docs/engineering/mahir-6.3-daily-movement-contract.md 3 and 6. Additive: two derived tables (not history, not
-- audited: rebuilt from the ledger at any time), one index on the ledger, three functions. Nothing existing changes:
-- no stock_movement column, CHECK, trigger, grant or row is touched. Day = calendar day in Asia/Karachi (PKQ-164).

-- 1. The ledger rows of one day (the day view, the recount G-3, building a day).
CREATE INDEX stock_movement_created_at_idx ON stock_movement (created_at);

-- 2. One marker per branch and built day. Built days of a branch are contiguous from its first ledger day to its
-- last built day S ("built through S"); today is never built.
CREATE TABLE stock_snapshot_day (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  business_day date NOT NULL,
  -- The ledger entries of the branch on that day when it was built (the recount G-3 compares with it).
  ledger_rows bigint NOT NULL CHECK (ledger_rows >= 0),
  -- max(stock_movement.ledger_seq) visible when built, 0 if none (the tripwire G-2 looks above it).
  built_seq bigint NOT NULL,
  -- Of those, the rows without a ledger_seq (older than ledger_seq, or written by the owner with triggers off); a
  -- different count for a built day makes the tripwire G-2 rebuild from that day.
  null_seq_rows bigint NOT NULL DEFAULT 0 CHECK (null_seq_rows >= 0),
  built_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, business_day)
);

-- 3. The closing per location, item and built day; an absent row = 0. No branch_id: inherited from the location (as
-- the ledger); every read joins stock_location on the caller's branch.
CREATE TABLE stock_day_snapshot (
  business_day date NOT NULL,
  location_id uuid NOT NULL REFERENCES stock_location(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  closing numeric(18,6) NOT NULL CHECK (closing <> 0),
  PRIMARY KEY (business_day, location_id, item_id)
);
CREATE INDEX stock_day_snapshot_item_idx ON stock_day_snapshot (item_id, location_id, business_day);
COMMENT ON TABLE stock_snapshot_day IS 'Mahir 6.3 (PERF-3): one marker per branch and built day of the day-end stock snapshot; derived data, written only by inventory_stock_snapshot_refresh.';
COMMENT ON TABLE stock_day_snapshot IS 'Mahir 6.3 (PERF-3): closing per location, item and built day (absent = 0) = the ledger up to that day''s end (Asia/Karachi); derived, rebuilt from the ledger.';

-- 4. The settle rule's clock part (G-1): day D may be built only from 10 minutes after its end (created_at is taken a
-- moment before the transaction gets its xid). A separate function so the rule can be tested at chosen times.
CREATE FUNCTION inventory_stock_snapshot_settled(p_day date, p_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_at >= ((p_day + 1)::timestamp AT TIME ZONE 'Asia/Karachi') + interval '10 minutes'
$$;

-- 5. Build / repair the snapshot of one branch (contract 3.2). Returns no figures. SECURITY DEFINER: the runtime role
-- has SELECT only on both tables, so rows are written only here (owner = the migration owner, fixed search_path, no
-- EXECUTE for PUBLIC; the runtime role gets EXECUTE in runtime-grants.sql). Bounded work: at most p_max_days new days
-- per call (0..366); the maintenance command calls it again until nothing is left. Deleting snapshot rows (a rebuild)
-- is allowed here only: derived data; no ledger, audit or business row is ever deleted.
CREATE FUNCTION inventory_stock_snapshot_refresh(p_branch_id text, p_max_days integer)
RETURNS TABLE (built_through date, built_days integer, rebuilt_from date)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER AS $$
DECLARE
  v_today date;
  v_last date;
  v_last_seq bigint;
  v_stale date;
  v_rebuilt date;
  v_next date;
  v_xid xid8;
  v_settled boolean;
  v_seq bigint;
  v_built integer := 0;
BEGIN
  IF p_branch_id IS NULL OR length(btrim(p_branch_id)) = 0 OR p_max_days IS NULL OR p_max_days < 0 OR p_max_days > 366 THEN
    RAISE EXCEPTION 'inventory_stock_snapshot_refresh: a branch and 0..366 days are required' USING ERRCODE = '22023';
  END IF;
  -- Never waits: another call is building this branch; the reader reads more ledger rows meanwhile (3.3).
  IF NOT pg_try_advisory_xact_lock(hashtextextended('stock_snapshot:' || p_branch_id, 0)) THEN
    RETURN QUERY SELECT (SELECT max(d.business_day) FROM stock_snapshot_day d WHERE d.branch_id = p_branch_id), 0, NULL::date;
    RETURN;
  END IF;

  SELECT d.business_day, d.built_seq INTO v_last, v_last_seq
  FROM stock_snapshot_day d WHERE d.branch_id = p_branch_id ORDER BY d.business_day DESC LIMIT 1;

  IF v_last IS NOT NULL THEN
    -- G-2 (tripwire): a ledger row written after the last build but dated on or before S (a back-dated entry with a
    -- ledger_seq from its trigger), or a built day (or a day before the first built one) whose rows without a
    -- ledger_seq (written with triggers off) are not the ones counted when it was built. A row written with triggers off AND an explicit ledger_seq at or below built_seq
    -- is not seen here (only by G-3 in the last two days): `npm run stock:snapshot -- verify`, then `rebuild --from`.
    SELECT (min(sm.created_at) AT TIME ZONE 'Asia/Karachi')::date INTO v_stale
    FROM stock_movement sm JOIN stock_location l ON l.id = sm.location_id AND l.branch_id = p_branch_id
    WHERE sm.ledger_seq > v_last_seq AND sm.created_at < ((v_last + 1)::timestamp AT TIME ZONE 'Asia/Karachi');
    SELECT least(v_stale, min(n.business_day)) INTO v_stale
    FROM (SELECT (sm.created_at AT TIME ZONE 'Asia/Karachi')::date AS business_day, count(*) AS rows
          FROM stock_movement sm JOIN stock_location l ON l.id = sm.location_id AND l.branch_id = p_branch_id
          WHERE sm.ledger_seq IS NULL AND sm.created_at < ((v_last + 1)::timestamp AT TIME ZONE 'Asia/Karachi')
          GROUP BY 1) n
    LEFT JOIN stock_snapshot_day d ON d.branch_id = p_branch_id AND d.business_day = n.business_day
    WHERE n.rows <> COALESCE(d.null_seq_rows, 0);
    -- G-3 (recount): the last two built days still hold exactly the rows they were built from (append-only ledger).
    SELECT least(v_stale, min(d.business_day)) INTO v_stale
    FROM stock_snapshot_day d
    WHERE d.branch_id = p_branch_id AND d.business_day >= v_last - 1
      AND d.ledger_rows <> (SELECT count(*) FROM stock_movement sm JOIN stock_location l ON l.id = sm.location_id AND l.branch_id = p_branch_id
                            WHERE sm.created_at >= (d.business_day::timestamp AT TIME ZONE 'Asia/Karachi')
                              AND sm.created_at < ((d.business_day + 1)::timestamp AT TIME ZONE 'Asia/Karachi'));
    IF v_stale IS NOT NULL THEN
      DELETE FROM stock_day_snapshot s USING stock_location l
      WHERE l.id = s.location_id AND l.branch_id = p_branch_id AND s.business_day >= v_stale;
      DELETE FROM stock_snapshot_day d WHERE d.branch_id = p_branch_id AND d.business_day >= v_stale;
      v_rebuilt := v_stale;
      SELECT max(d.business_day) INTO v_last FROM stock_snapshot_day d WHERE d.branch_id = p_branch_id;
    END IF;
  END IF;

  -- G-1 (settle rule): no transaction older than this call may still be running, so every row dated before a day's
  -- end is visible to the statements below. Otherwise nothing new is built this time. After this call has its xid, the
  -- next statement's snapshot has xmin = the oldest xid still running (an older one may also sit at or above xmax, not
  -- in the in-progress list): xmin >= our xid means every older transaction has ended.
  -- No transaction id is taken when no day could be built now (nothing written, nothing to wait for).
  v_today := (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date;
  IF p_max_days > 0 AND v_last IS NOT NULL
     AND (v_last + 1 >= v_today OR NOT inventory_stock_snapshot_settled(v_last + 1, clock_timestamp())) THEN
    v_settled := false;
  ELSIF p_max_days > 0 AND v_last IS NULL
     AND NOT EXISTS (SELECT 1 FROM stock_location l WHERE l.branch_id = p_branch_id
                     AND EXISTS (SELECT 1 FROM stock_movement sm WHERE sm.location_id = l.id)) THEN
    v_settled := false;
  ELSIF p_max_days > 0 THEN
    v_xid := pg_current_xact_id();
    SELECT pg_snapshot_xmin(pg_current_snapshot()) >= v_xid INTO v_settled;
  ELSE
    v_settled := false;
  END IF;

  IF v_settled THEN
    -- Taken before any day is read: a row above it is checked by G-2 at the next call.
    SELECT COALESCE(max(sm.ledger_seq), 0) INTO v_seq FROM stock_movement sm;
    IF v_last IS NULL THEN
      SELECT (min(f.created_at) AT TIME ZONE 'Asia/Karachi')::date INTO v_next
      FROM stock_location l
      CROSS JOIN LATERAL (SELECT sm.created_at FROM stock_movement sm WHERE sm.location_id = l.id ORDER BY sm.created_at LIMIT 1) f
      WHERE l.branch_id = p_branch_id;
    ELSE
      v_next := v_last + 1;
    END IF;
    WHILE v_next IS NOT NULL AND v_next < v_today AND v_built < p_max_days
          AND inventory_stock_snapshot_settled(v_next, clock_timestamp()) LOOP
      -- One statement (one snapshot): the closing rows and the marker's counts see exactly the same ledger rows, so a
      -- row committed meanwhile is either in both or in neither (then G-2 / G-3 see it).
      WITH day_rows AS MATERIALIZED (
        SELECT sm.location_id, sm.item_id, sm.quantity_delta, sm.ledger_seq
        FROM stock_movement sm JOIN stock_location l ON l.id = sm.location_id AND l.branch_id = p_branch_id
        WHERE sm.created_at >= (v_next::timestamp AT TIME ZONE 'Asia/Karachi')
          AND sm.created_at < ((v_next + 1)::timestamp AT TIME ZONE 'Asia/Karachi')
      ), closing AS (
        INSERT INTO stock_day_snapshot (business_day, location_id, item_id, closing)
        SELECT v_next, c.location_id, c.item_id, sum(c.quantity)
        FROM (
          SELECT s.location_id, s.item_id, s.closing AS quantity
          FROM stock_day_snapshot s JOIN stock_location l ON l.id = s.location_id AND l.branch_id = p_branch_id
          WHERE s.business_day = v_next - 1
          UNION ALL
          SELECT r.location_id, r.item_id, r.quantity_delta FROM day_rows r
        ) c
        GROUP BY c.location_id, c.item_id
        HAVING sum(c.quantity) <> 0
        RETURNING 1
      )
      INSERT INTO stock_snapshot_day (branch_id, business_day, ledger_rows, built_seq, null_seq_rows)
      SELECT p_branch_id, v_next, count(*), v_seq, count(*) FILTER (WHERE r.ledger_seq IS NULL) FROM day_rows r;
      v_last := v_next;
      v_next := v_next + 1;
      v_built := v_built + 1;
    END LOOP;
  END IF;

  RETURN QUERY SELECT v_last, v_built, v_rebuilt;
END $$;

-- 6. The owner's repair (3.4): drops the branch's snapshot days from p_from on (markers and their rows), so the next
-- refresh or `npm run stock:snapshot -- rebuild --from` builds them again from the ledger. For a difference the guards
-- cannot see (a row written by the owner with triggers off and an explicit ledger_seq). Waits for a running build of
-- the branch. Not SECURITY DEFINER and no EXECUTE for the runtime role or PUBLIC: the migration owner only. Returns the
-- number of days dropped; never touches a ledger, audit or business row.
CREATE FUNCTION inventory_stock_snapshot_rebuild_from(p_branch_id text, p_from date) RETURNS integer
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  v_days integer;
BEGIN
  IF p_branch_id IS NULL OR p_from IS NULL THEN
    RAISE EXCEPTION 'inventory_stock_snapshot_rebuild_from: a branch and a day are required' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('stock_snapshot:' || p_branch_id, 0));
  DELETE FROM stock_day_snapshot s USING stock_location l
  WHERE l.id = s.location_id AND l.branch_id = p_branch_id AND s.business_day >= p_from;
  DELETE FROM stock_snapshot_day d WHERE d.branch_id = p_branch_id AND d.business_day >= p_from;
  GET DIAGNOSTICS v_days = ROW_COUNT;
  RETURN v_days;
END $$;

-- 7. The proof (3.4): every (built day, location, item) of the branch in [p_from, p_to] where the snapshot (0 if
-- absent) differs from Σ ledger up to that day's end. Not for the runtime role (tests and `npm run stock:snapshot`).
CREATE FUNCTION inventory_stock_snapshot_diff(p_branch_id text, p_from date, p_to date)
RETURNS TABLE (business_day date, location_id uuid, item_id uuid, snapshot numeric, ledger numeric)
LANGUAGE sql STABLE SECURITY DEFINER AS $$
  WITH days AS (
    SELECT d.business_day FROM stock_snapshot_day d
    WHERE d.branch_id = p_branch_id AND d.business_day BETWEEN p_from AND p_to
  ), bounds AS (
    SELECT min(business_day) AS first_day, max(business_day) AS last_day FROM days
  ), locs AS (
    SELECT l.id FROM stock_location l WHERE l.branch_id = p_branch_id
  ), base AS (
    SELECT sm.location_id, sm.item_id, sum(sm.quantity_delta) AS quantity
    FROM stock_movement sm, bounds b
    WHERE sm.location_id IN (SELECT id FROM locs) AND sm.created_at < (b.first_day::timestamp AT TIME ZONE 'Asia/Karachi')
    GROUP BY sm.location_id, sm.item_id
  ), daily AS (
    SELECT sm.location_id, sm.item_id, (sm.created_at AT TIME ZONE 'Asia/Karachi')::date AS business_day, sum(sm.quantity_delta) AS quantity
    FROM stock_movement sm, bounds b
    WHERE sm.location_id IN (SELECT id FROM locs) AND sm.created_at >= (b.first_day::timestamp AT TIME ZONE 'Asia/Karachi')
      AND sm.created_at < ((b.last_day + 1)::timestamp AT TIME ZONE 'Asia/Karachi')
    GROUP BY 1, 2, 3
  ), snap AS (
    SELECT s.business_day, s.location_id, s.item_id, s.closing
    FROM stock_day_snapshot s JOIN days d ON d.business_day = s.business_day
    WHERE s.location_id IN (SELECT id FROM locs)
  ), pairs AS (
    SELECT location_id, item_id FROM base UNION SELECT location_id, item_id FROM daily UNION SELECT location_id, item_id FROM snap
  ), grid AS (
    SELECT p.location_id, p.item_id, d.business_day,
           COALESCE(b.quantity, 0) + sum(COALESCE(y.quantity, 0)) OVER (PARTITION BY p.location_id, p.item_id ORDER BY d.business_day) AS ledger
    FROM pairs p CROSS JOIN days d
    LEFT JOIN base b ON b.location_id = p.location_id AND b.item_id = p.item_id
    LEFT JOIN daily y ON y.location_id = p.location_id AND y.item_id = p.item_id AND y.business_day = d.business_day
  )
  SELECT g.business_day, g.location_id, g.item_id, COALESCE(s.closing, 0), g.ledger
  FROM grid g LEFT JOIN snap s ON s.business_day = g.business_day AND s.location_id = g.location_id AND s.item_id = g.item_id
  WHERE COALESCE(s.closing, 0) <> g.ledger
  ORDER BY 1, 2, 3
$$;

DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION inventory_stock_snapshot_settled(date, timestamptz) SET search_path = %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION inventory_stock_snapshot_refresh(text, integer) SET search_path = %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION inventory_stock_snapshot_diff(text, date, date) SET search_path = %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION inventory_stock_snapshot_rebuild_from(text, date) SET search_path = %I, pg_temp', current_schema());
END $$;
REVOKE ALL ON FUNCTION inventory_stock_snapshot_settled(date, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION inventory_stock_snapshot_refresh(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION inventory_stock_snapshot_diff(text, date, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION inventory_stock_snapshot_rebuild_from(text, date) FROM PUBLIC;

-- Down Migration
-- Drops the snapshot without refusal (contract 6, Q-D / PKQ-189): derived data, no history is lost; Up and
-- `npm run stock:snapshot -- build` rebuild it exactly from the ledger. Never touches stock_movement rows.
DROP FUNCTION inventory_stock_snapshot_diff(text, date, date);
DROP FUNCTION inventory_stock_snapshot_rebuild_from(text, date);
DROP FUNCTION inventory_stock_snapshot_refresh(text, integer);
DROP FUNCTION inventory_stock_snapshot_settled(date, timestamptz);
DROP TABLE stock_day_snapshot;
DROP TABLE stock_snapshot_day;
DROP INDEX stock_movement_created_at_idx;
