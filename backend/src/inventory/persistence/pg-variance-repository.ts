import type { Pool, QueryResultRow } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import { likePattern } from '../domain/paging.js';
import {
  VARIANCE_COLUMNS, type DailyVarianceQuery, type ItemVarianceQuery, type ItemVarianceSums, type VarianceColumn, type VarianceItem,
  type VariancePlace, type VarianceRow, type VarianceTotals,
} from '../domain/variance.js';
import { COUNT_DIFFERENCE_JOINS, countDaySql } from './count-difference-sql.js';
import { ITEM_FILTER, ITEM_FROM } from './pg-item-repository.js';
import { columnSql, reportScope } from './pg-stock-report-repository.js';

const COLUMNS = Object.keys(VARIANCE_COLUMNS) as VarianceColumn[];
/** V-5: a variance column over the ledger rows of `sm` = the sum of its 6.2 columns. */
export const varianceColumnSql = (column: VarianceColumn) => {
  const parts = columnSql('');
  return VARIANCE_COLUMNS[column].map(part => `COALESCE(${parts[part]}, 0)`).join(' + ');
};
/** 00:00 of a calendar day (a SQL date expression), Asia/Karachi. */
const dayStartSql = (day: string) => `(${day}::timestamp AT TIME ZONE 'Asia/Karachi')`;
const Q = (sql: string) => `(${sql})::numeric(18,6)::text`;
const RS = (sql: string) => `COALESCE(${sql}, 0)::numeric(20,2)::text`;
const PCT = (difference: string, recipe: string) => `CASE WHEN ${recipe} > 0 THEN round(abs(${difference}) * 100 / ${recipe}, 1)::text END`;

/** Parameters of both reports: $1 .. $4 ITEM_FILTER, $5 place, $6 scope, $7 / $8 first and last day, $9 kind. */

/** The submitted and posted counts of the days $7 .. $8 at the place $5 (null = all) in the scope $6. */
const COUNTS = `counts AS MATERIALIZED (
    SELECT sc.id, sc.count_number, sc.status, sc.count_type, sc.location_id, sl.name AS location_name, ${countDaySql('sc')} AS day
    FROM stock_count sc JOIN stock_location sl ON sl.id = sc.location_id
    WHERE sl.branch_id = $1 AND sc.status IN ('SUBMITTED', 'FINALISED') AND ${countDaySql('sc')} BETWEEN $7::date AND $8::date
      AND ($5::uuid IS NULL OR sc.location_id = $5) AND ($6::uuid[] IS NULL OR sc.location_id = ANY($6::uuid[]))
  )`;

/** The counted lines `x` (V-1: Din ka hisaab's difference) of the counts for the kind $9 (null = all), for the items of the CTE `items`. */
const counted = (where = '') => `SELECT c.day, l.item_id, c.location_id, c.location_name, c.id AS count_id, c.count_number, c.count_type, c.status AS count_status,
      l.counted_at, l.ledger_seq_at_count AS upto_seq, 'infinity'::timestamptz AS upto_at, l.book_at_count AS book, l.counted_quantity AS counted,
      x.diff, x.value, CASE WHEN x.diff <> 0 THEN x.reason_id END AS reason_id
    FROM counts c JOIN stock_count_line l ON l.stock_count_id = c.id JOIN items im ON im.id = l.item_id
    ${COUNT_DIFFERENCE_JOINS}
    WHERE ($9::text IS NULL OR c.count_type = $9)${where}`;

/**
 * V-3, V-4: from the CTE `targets` (counted lines, and items not counted: `upto_at` instead of a line) the last posted count of the pair,
 * the movements since it without its own correction, and the opening. Counts at a place follow each other (one open at a time), so the last
 * count is the one started last; when nothing moved between two counts (the same ledger place) counted_at tells which was first.
 */
const ROWS = `rows AS MATERIALIZED (
    SELECT t.*, im.item_code, im.item_name, im.base_uom, im.category_name, p.id AS last_id, p.counted_at AS last_counted_at, p.day AS last_day,
           s.opening, ${COLUMNS.map(c => `m.${c}`).join(', ')}, s.opening + m.came_in - m.went_out - m.wasted - m.recipe AS should_be
    FROM targets t JOIN items im ON im.id = t.item_id
    LEFT JOIN LATERAL (
      SELECT pl.id, pl.counted_quantity, pl.counted_at, pl.ledger_seq_at_count, ${countDaySql('pc')} AS day
      FROM stock_count pc JOIN stock_count_line pl ON pl.stock_count_id = pc.id AND pl.item_id = t.item_id
      WHERE pc.location_id = t.location_id AND pc.status = 'FINALISED'
        AND CASE WHEN t.upto_seq IS NULL THEN pl.counted_at < t.upto_at ELSE (pl.ledger_seq_at_count, pl.counted_at) < (t.upto_seq, t.counted_at) END
      ORDER BY pc.created_at DESC LIMIT 1
    ) p ON true
    LEFT JOIN stock_count_result pr ON pr.stock_count_line_id = p.id
    CROSS JOIN LATERAL (
      SELECT ${COLUMNS.map(c => `${varianceColumnSql(c)} AS ${c}`).join(',\n             ')},
             COALESCE(sum(sm.quantity_delta), 0) AS net
      FROM (
        SELECT a.movement_type, a.quantity_delta FROM stock_movement a
        WHERE p.id IS NOT NULL AND a.item_id = t.item_id AND a.location_id = t.location_id AND a.ledger_seq > p.ledger_seq_at_count
          AND a.ledger_seq <= COALESCE(t.upto_seq, 9223372036854775807) AND a.created_at < t.upto_at AND a.id IS DISTINCT FROM pr.adjustment_movement_id
        UNION ALL
        SELECT a.movement_type, a.quantity_delta FROM stock_movement a
        WHERE p.id IS NULL AND a.item_id = t.item_id AND a.location_id = t.location_id AND a.created_at >= ${dayStartSql('t.day')}
          AND a.created_at < t.upto_at AND (t.upto_seq IS NULL OR a.ledger_seq <= t.upto_seq)
      ) sm
    ) m
    LEFT JOIN LATERAL (
      -- Never counted before and not counted now: the system stock at the end of the day.
      SELECT COALESCE(sum(b.quantity_delta), 0) AS stock FROM stock_movement b
      WHERE p.id IS NULL AND t.upto_seq IS NULL AND b.item_id = t.item_id AND b.location_id = t.location_id AND b.created_at < t.upto_at
    ) e ON true
    CROSS JOIN LATERAL (
      SELECT CASE WHEN p.id IS NOT NULL THEN p.counted_quantity WHEN t.upto_seq IS NOT NULL THEN t.book - m.net ELSE e.stock - m.net END AS opening
    ) s
  )`;

const TOTALS = `'short_value', ${RS('sum(value) FILTER (WHERE value < 0)')}, 'over_value', ${RS('sum(value) FILTER (WHERE value > 0)')},
    'net_value', ${RS('sum(value)')}, 'short_rows', count(*) FILTER (WHERE diff < 0), 'over_rows', count(*) FILTER (WHERE diff > 0),
    'no_cost_rows', count(*) FILTER (WHERE diff <> 0 AND value IS NULL),
    'estimated_included', COALESCE(bool_or(count_status = 'SUBMITTED'), false)`;
const ISO = (at: string) => `to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
/** One row of `rows r` as the API answers it. `book` = opening and the columns (book at count exactly, contract acceptance 1). */
const ROW_JSON = `json_build_object(
    'status', CASE WHEN r.count_id IS NULL THEN 'NOT_COUNTED' ELSE 'COUNTED' END, 'day', to_char(r.day, 'YYYY-MM-DD'),
    'item', json_build_object('id', r.item_id, 'item_code', r.item_code, 'item_name', r.item_name, 'base_uom', r.base_uom, 'category_name', r.category_name),
    'place', json_build_object('id', r.location_id, 'name', r.location_name),
    'count', CASE WHEN r.count_id IS NOT NULL THEN json_build_object('id', r.count_id, 'number', r.count_number, 'type', r.count_type, 'status', r.count_status) END,
    'counted_at', ${ISO('r.counted_at')}, 'last_counted_at', ${ISO('r.last_counted_at')}, 'last_day', to_char(r.last_day, 'YYYY-MM-DD'),
    'first_count', r.last_id IS NULL, 'opening', ${Q('r.opening')}, ${COLUMNS.map(c => `'${c}', ${Q(`r.${c}`)}`).join(', ')},
    'book', ${Q('r.should_be')}, 'counted', ${Q('r.counted')}, 'used', ${Q('r.recipe - r.diff')}, 'difference', ${Q('r.diff')},
    'difference_pct', ${PCT('r.diff', 'r.recipe')}, 'difference_value', r.value::numeric(20,2)::text,
    'reason', (SELECT scr.name FROM stock_count_reason scr WHERE scr.id = r.reason_id), 'estimated', COALESCE(r.count_status = 'SUBMITTED', false))`;

const SHOW_SQL = { DIFFERENCE: ' AND x.diff <> 0', SHORT: ' AND x.diff < 0', OVER: ' AND x.diff > 0', NOT_COUNTED: ' AND false' } as const;

/** Mahir 6.6 reads (docs/engineering/mahir-6.6-daily-variance-contract.md 3). No lock, no write; one statement per report. */
export class PgVarianceRepository {
  constructor(private readonly pool: Pool) {}

  /** The report's one statement, without JIT: compiling its many expressions takes seconds, running it a tenth of one. */
  private read<Row extends QueryResultRow>(sql: string, values: unknown[]): Promise<Row> {
    return inTransaction(this.pool, 'BEGIN READ ONLY', async client => {
      await client.query('SET LOCAL jit = off');
      return (await client.query<Row>(sql, values)).rows[0]!;
    });
  }

  /** The day's rows (at most `max` + 1), their Rs totals, and how many (different) items were not counted whatever `show` is. */
  async daily(query: DailyVarianceQuery, max: number, auth: AuthContext): Promise<{ rows: VarianceRow[]; totals: VarianceTotals; not_counted: number }> {
    const scope = await reportScope(this.pool, auth, query.location_id);
    const missingShown = query.show === undefined || query.show === 'NOT_COUNTED';
    // V-9: losses, over (each the largest Rs first), a difference without Rs, no difference, not counted; then the name.
    const order = `CASE WHEN r.count_id IS NULL THEN 5 WHEN r.diff = 0 THEN 4 WHEN r.value IS NULL THEN 3 WHEN r.diff > 0 THEN 2 ELSE 1 END, COALESCE(abs(r.value), 0) DESC, lower(r.item_name), r.item_code, lower(r.location_name), r.location_id, r.count_number`;
    const row = await this.read<{ rows: VarianceRow[] | null; totals: VarianceTotals; not_counted: number }>(
      `WITH items AS MATERIALIZED (
         SELECT im.id, im.item_code, im.item_name, im.active, im.default_price, um.name AS base_uom, cat.name AS category_name FROM ${ITEM_FROM}
         WHERE ${ITEM_FILTER}
       ), ${COUNTS}, places AS MATERIALIZED (
         -- V-8: only when daily counts are asked for.
         SELECT sl.id, sl.name, EXISTS (SELECT 1 FROM stock_count_daily_item d WHERE d.location_id = sl.id AND d.active) AS has_list
         FROM stock_location sl
         WHERE sl.branch_id = $1 AND sl.active AND ($9::text IS NULL OR $9 = 'DAILY') AND ($5::uuid IS NULL OR sl.id = $5) AND ($6::uuid[] IS NULL OR sl.id = ANY($6::uuid[]))
       ), wanted AS (
         -- Without a ledger entry there up to the end of the day it could not be counted (4.7 D-4 skips it too).
         SELECT d.location_id, d.item_id FROM stock_count_daily_item d JOIN places p ON p.id = d.location_id
         WHERE d.active AND EXISTS (SELECT 1 FROM stock_movement sm WHERE sm.item_id = d.item_id AND sm.location_id = d.location_id
                                      AND sm.created_at < ${dayStartSql('($7::date + 1)')})
         UNION
         -- No list: what moved there that day. A posted count's own correction is not a movement of goods.
         SELECT sm.location_id, sm.item_id FROM stock_movement sm
         WHERE sm.created_at >= ${dayStartSql('$7::date')} AND sm.created_at < ${dayStartSql('($7::date + 1)')}
           AND sm.location_id IN (SELECT id FROM places WHERE NOT has_list)
           AND NOT (sm.movement_type = 'ADJUSTMENT' AND EXISTS (SELECT 1 FROM stock_count_result cr WHERE cr.adjustment_movement_id = sm.id))
       ), done AS MATERIALIZED (
         SELECT c.location_id, l.item_id FROM counts c JOIN stock_count_line l ON l.stock_count_id = c.id WHERE c.count_type = 'DAILY' AND l.counted_quantity IS NOT NULL
       ), missing AS MATERIALIZED (
         SELECT w.item_id, w.location_id, p.name AS location_name
         FROM wanted w JOIN places p ON p.id = w.location_id JOIN items i ON i.id = w.item_id AND i.active
         WHERE NOT EXISTS (SELECT 1 FROM done d WHERE d.location_id = w.location_id AND d.item_id = w.item_id)
       ), targets AS (
         ${counted(query.show === undefined ? '' : SHOW_SQL[query.show])}
         UNION ALL
         SELECT $7::date, mi.item_id, mi.location_id, mi.location_name, NULL, NULL, NULL, NULL, NULL, NULL, ${dayStartSql('($7::date + 1)')}, NULL, NULL, NULL, NULL, NULL
         FROM missing mi WHERE $10::boolean
         LIMIT $11
       ), ${ROWS}
       SELECT (SELECT json_agg(${ROW_JSON} ORDER BY ${order}) FROM rows r) AS rows, (SELECT json_build_object(${TOTALS}) FROM rows) AS totals,
              (SELECT count(DISTINCT item_id)::int FROM missing) AS not_counted`,
      [auth.branchId, query.search === undefined ? null : likePattern(query.search), null, query.category_id ?? null, query.location_id ?? null, scope,
        query.day, query.day, query.count_type ?? null, missingShown, max + 1],
    );
    return { rows: row.rows ?? [], totals: row.totals, not_counted: row.not_counted };
  }

  /** V-11: every count of the item at the place in the days, oldest first, with the sums. */
  async item(query: ItemVarianceQuery, auth: AuthContext): Promise<{
    item: VarianceItem; place: VariancePlace; rows: VarianceRow[]; totals: VarianceTotals & ItemVarianceSums; left_out: number;
  }> {
    const scope = await reportScope(this.pool, auth, query.location_id);
    const row = await this.read<{
      item: VarianceItem | null; place: VariancePlace; rows: VarianceRow[] | null; totals: VarianceTotals & ItemVarianceSums; left_out: number;
    }>(
      `WITH items AS MATERIALIZED (
         SELECT im.id, im.item_code, im.item_name, im.default_price, um.name AS base_uom, cat.name AS category_name FROM ${ITEM_FROM}
         WHERE ${ITEM_FILTER} AND im.id = $10
       ), ${COUNTS}, targets AS (
         ${counted()}
       ), ${ROWS}
       SELECT (SELECT json_build_object('id', id, 'item_code', item_code, 'item_name', item_name, 'base_uom', base_uom, 'category_name', category_name) FROM items) AS item,
              (SELECT json_build_object('id', id, 'name', name) FROM stock_location WHERE id = $5) AS place,
              (SELECT json_agg(${ROW_JSON} ORDER BY r.upto_seq, r.counted_at) FROM rows r) AS rows,
              (SELECT json_build_object(${TOTALS}, ${COLUMNS.map(c => `'${c}', ${Q(`COALESCE(sum(${c}), 0)`)}`).join(', ')},
                 'used', ${Q('COALESCE(sum(recipe - diff), 0)')}, 'difference', ${Q('COALESCE(sum(diff), 0)')},
                 'difference_pct', ${PCT('sum(diff)', 'sum(recipe)')}) FROM rows) AS totals,
              (SELECT count(*)::int FROM counts c JOIN stock_count_line l ON l.stock_count_id = c.id JOIN items i ON i.id = l.item_id
               WHERE $9::text IS NOT NULL AND c.count_type IS DISTINCT FROM $9) AS left_out`,
      [auth.branchId, null, null, null, query.location_id, scope, query.date_from, query.date_to, query.count_type ?? null, query.item_id],
    );
    if (row.item === null) throw new AppError(404, 'ITEM_NOT_FOUND', 'Stock item not found');
    return { ...row, item: row.item, rows: row.rows ?? [] };
  }
}
