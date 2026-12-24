import type { PoolClient } from 'pg';
import type { ClosingDay, ClosingDayInput } from '../domain/stock-count.js';

type Db = Pick<PoolClient, 'query'>;

/**
 * Din ka hisaab (Mahir 4.7, docs/engineering/mahir-4.7-closing-contract.md D-12, 5.3), ONE SQL statement, exported
 * for 6.6 (ideal vs actual). $1 branch, $2 from, $3 to, $4 locations (null = all), $5 types (null = all, counts
 * started before 4.7 included), $6 kitchen set (null = no limit).
 *
 * - day of a count = its business date, or (count before 4.7) its creation day in Asia/Karachi;
 * - a line of a FINALISED count: the stored difference, value and reason (never recomputed); of a SUBMITTED count:
 *   counted − book at count, round(difference × today's cost, 2), the draft reason, estimated; COUNTING: not summed;
 * - rows: one per SUBMITTED / FINALISED count of the range, plus one per day × active location without a SUBMITTED /
 *   FINALISED DAILY count (STARTED when a COUNTING daily count exists, else NOT_COUNTED), when DAILY is asked for;
 * - every total is the sum of the row values, so they agree to the paisa;
 * - by_reason: the lines of the rows by reason; last_7_days_value = posted value of that reason over [to − 6, to].
 * Every Rs figure is returned; the caller drops them without item.cost.view.
 */
const CLOSING_DAY_SQL = `
WITH days AS (
  SELECT d::date AS day FROM generate_series($2::date, $3::date, interval '1 day') AS d
), locs AS (
  SELECT sl.id, sl.name FROM stock_location sl
  WHERE sl.branch_id = $1 AND sl.active AND ($4::uuid[] IS NULL OR sl.id = ANY($4::uuid[])) AND ($6::uuid[] IS NULL OR sl.id = ANY($6::uuid[]))
), counts AS (
  SELECT sc.id, sc.count_number, sc.status, sc.count_type, sc.location_id, sl.name AS location_name,
         COALESCE(sc.business_date, (sc.created_at AT TIME ZONE 'Asia/Karachi')::date) AS day
  FROM stock_count sc
  JOIN stock_location sl ON sl.id = sc.location_id
  WHERE sl.branch_id = $1 AND sc.status <> 'CANCELLED'
    AND COALESCE(sc.business_date, (sc.created_at AT TIME ZONE 'Asia/Karachi')::date) BETWEEN least($2::date, $3::date - 6) AND $3::date
    AND ($4::uuid[] IS NULL OR sc.location_id = ANY($4::uuid[])) AND ($6::uuid[] IS NULL OR sc.location_id = ANY($6::uuid[]))
    AND ($5::text[] IS NULL OR sc.count_type = ANY($5::text[]))
), diffs AS (
  SELECT c.id AS count_id, c.day, c.status, l.line_no, l.item_id, im.item_name, um.name AS base_uom, x.diff, x.value, x.reason_id
  FROM counts c
  JOIN stock_count_line l ON l.stock_count_id = c.id
  JOIN item_master im ON im.id = l.item_id
  JOIN uom_master um ON um.id = im.base_uom_id
  LEFT JOIN stock_count_result r ON r.stock_count_line_id = l.id
  LEFT JOIN stock_count_line_reason lr ON lr.line_id = l.id
  LEFT JOIN item_cost ic ON ic.item_id = l.item_id
  CROSS JOIN LATERAL (SELECT
      CASE WHEN c.status = 'FINALISED' THEN r.difference_quantity ELSE l.counted_quantity - l.book_at_count END AS diff,
      CASE WHEN c.status = 'FINALISED' THEN r.difference_value
           ELSE round((l.counted_quantity - l.book_at_count) * COALESCE(ic.avg_cost, im.default_price), 2) END AS value,
      CASE WHEN c.status = 'FINALISED' THEN r.reason_id ELSE lr.reason_id END AS reason_id) x
  WHERE c.status IN ('SUBMITTED', 'FINALISED') AND x.diff <> 0
), in_range AS (
  SELECT * FROM diffs WHERE day >= $2::date
), count_rows AS (
  SELECT c.day, c.location_id, c.location_name, c.status, c.id AS count_id, c.count_number, c.count_type,
         count(d.count_id)::int AS difference_lines,
         COALESCE(sum(d.value) FILTER (WHERE d.value < 0), 0)::numeric(18,2) AS short_value,
         COALESCE(sum(d.value) FILTER (WHERE d.value > 0), 0)::numeric(18,2) AS over_value,
         COALESCE(sum(d.value), 0)::numeric(18,2) AS net_value,
         c.status = 'SUBMITTED' AS value_estimated
  FROM counts c
  LEFT JOIN in_range d ON d.count_id = c.id
  WHERE c.status IN ('SUBMITTED', 'FINALISED') AND c.day >= $2::date
  GROUP BY c.day, c.location_id, c.location_name, c.status, c.id, c.count_number, c.count_type
), missing AS (
  SELECT dy.day, lc.id AS location_id, lc.name AS location_name, st.id AS count_id, st.count_number
  FROM days dy
  CROSS JOIN locs lc
  LEFT JOIN LATERAL (SELECT c.id, c.count_number FROM counts c
                     WHERE c.day = dy.day AND c.location_id = lc.id AND c.count_type = 'DAILY' AND c.status = 'COUNTING' LIMIT 1) st ON true
  WHERE ($5::text[] IS NULL OR 'DAILY' = ANY($5::text[]))
    AND NOT EXISTS (SELECT 1 FROM counts c WHERE c.day = dy.day AND c.location_id = lc.id AND c.count_type = 'DAILY'
                      AND c.status IN ('SUBMITTED', 'FINALISED'))
), all_rows AS (
  SELECT cr.day, cr.location_id, cr.location_name, cr.status, cr.count_id, cr.count_number, cr.count_type, cr.difference_lines,
         cr.short_value, cr.over_value, cr.net_value, cr.value_estimated,
         (SELECT jsonb_build_object('item_id', t.item_id, 'item_name', t.item_name, 'base_uom', t.base_uom,
                                    'difference_quantity', t.diff::text, 'difference_value', t.value::text)
          FROM in_range t WHERE t.count_id = cr.count_id ORDER BY abs(t.value) DESC NULLS LAST, t.line_no LIMIT 1) AS top_item
  FROM count_rows cr
  UNION ALL
  SELECT m.day, m.location_id, m.location_name, CASE WHEN m.count_id IS NULL THEN 'NOT_COUNTED' ELSE 'STARTED' END, m.count_id,
         m.count_number, 'DAILY', NULL, NULL, NULL, NULL, NULL, NULL
  FROM missing m
), reasons AS (
  SELECT d.reason_id, d.reason_id IS NULL AND d.status = 'FINALISED' AS old_posted, count(*)::int AS lines,
         COALESCE(sum(d.value) FILTER (WHERE d.value < 0), 0)::numeric(18,2) AS short_value,
         COALESCE(sum(d.value) FILTER (WHERE d.value > 0), 0)::numeric(18,2) AS over_value
  FROM in_range d
  GROUP BY d.reason_id, d.reason_id IS NULL AND d.status = 'FINALISED'
)
SELECT
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'business_date', to_char(a.day, 'YYYY-MM-DD'), 'location_id', a.location_id, 'location_name', a.location_name, 'status', a.status,
      'count_id', a.count_id, 'count_number', a.count_number, 'count_type', a.count_type, 'difference_lines', a.difference_lines,
      'short_value', a.short_value::text, 'over_value', a.over_value::text, 'net_value', a.net_value::text,
      'value_estimated', a.value_estimated, 'top_item', a.top_item)
    ORDER BY a.day, a.location_name, a.location_id, a.count_number NULLS LAST) FROM all_rows a), '[]'::jsonb) AS day_rows,
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'reason_id', rs.reason_id,
      'name', CASE WHEN rs.reason_id IS NOT NULL THEN scr.name WHEN rs.old_posted THEN 'Purani ginti' ELSE 'Wajah baqi' END,
      'lines', rs.lines, 'short_value', rs.short_value::text, 'over_value', rs.over_value::text,
      'last_7_days_value', CASE WHEN rs.reason_id IS NULL THEN NULL ELSE
        (SELECT COALESCE(sum(w.value), 0)::numeric(18,2)::text FROM diffs w
         WHERE w.reason_id = rs.reason_id AND w.status = 'FINALISED' AND w.day BETWEEN $3::date - 6 AND $3::date) END)
    ORDER BY rs.reason_id IS NULL, rs.short_value, scr.sort_order, scr.name, rs.old_posted)
    FROM reasons rs LEFT JOIN stock_count_reason scr ON scr.id = rs.reason_id), '[]'::jsonb) AS by_reason,
  (SELECT jsonb_build_object(
      'short_value', COALESCE(sum(a.short_value), 0)::numeric(18,2)::text,
      'over_value', COALESCE(sum(a.over_value), 0)::numeric(18,2)::text,
      'net_value', COALESCE(sum(a.net_value), 0)::numeric(18,2)::text,
      'difference_lines', COALESCE(sum(a.difference_lines), 0)::int,
      'not_counted_locations', count(*) FILTER (WHERE a.status IN ('NOT_COUNTED', 'STARTED'))::int,
      'estimated_included', COALESCE(bool_or(a.value_estimated), false))
   FROM all_rows a) AS totals`;

export async function readClosingDay(db: Db, input: ClosingDayInput): Promise<ClosingDay> {
  const result = await db.query<{ day_rows: ClosingDay['rows']; by_reason: ClosingDay['by_reason']; totals: ClosingDay['totals'] }>(CLOSING_DAY_SQL,
    [input.branchId, input.from, input.to, input.locationIds, input.types, input.allowedLocations]);
  const row = result.rows[0]!;
  return { from: input.from, to: input.to, rows: row.day_rows, by_reason: row.by_reason, totals: row.totals };
}
