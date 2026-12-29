import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { likePattern, toPage, type Page } from '../domain/paging.js';
import { formatGrNumber } from '../domain/purchase-bill.js';
import { formatReturnNumber } from '../domain/purchase-return.js';
import {
  STOCK_REPORT_COLUMNS, type IngredientUsageQuery, type IngredientUsageRow, type IngredientWhereUsed, type IngredientWhereUsedQuery,
  type IngredientWhereUsedRow, type PurchaseDayFigures, type PurchaseDayRow, type PurchaseItemRow, type PurchaseReportQuery, type PurchaseSupplierRow,
  type PurchaseTotals, type StockReportColumn, type StockReportQuery, type StockReportRow,
} from '../domain/stock-reports.js';
import type {
  CostHistoryFilters, CostHistoryReportRow, CostHistoryUser, StockValueLine, StockValueQuery, StockValueSummary,
} from '../domain/stock-reports.js';
import type {
  DailyMovementQuery, DailyMovementReport, DayMovementQuery, DayMovementRow,
} from '../domain/stock-reports.js';
import { COST_HISTORY_COLUMNS, COST_HISTORY_FROM } from './cost-history-sql.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { recipesUsingItem } from './recipe-sql.js';
import { readerFor } from './transaction.js';

/**
 * The average of item `im` (a row of item_master) at the moment `before` (a SQL parameter, NULL = now): the current one, or the last
 * history row before that moment (6.1 D-5). Shared by Stock value and the Stock report.
 */
function averageAtSql(before: string): string {
  return `CASE WHEN ${before}::timestamptz IS NULL THEN (SELECT ic.avg_cost FROM item_cost ic WHERE ic.item_id = im.id)
    ELSE (SELECT h.avg_after FROM item_cost_history h WHERE h.branch_id = im.branch_id AND h.item_id = im.id AND h.created_at < ${before}
          ORDER BY h.created_at DESC, h.id DESC LIMIT 1) END`;
}

/**
 * Goods of transfers on the way at the moment `before` (NULL = now), per item and route, for the items of the CTE `items`
 * (6.1 D-4): sent before it, and still SENT then (not yet received or cancelled). `where` narrows the transfers.
 */
function inTransitSql(before: string, where: string): string {
  return `SELECT tl.item_id, t.from_location_id, t.to_location_id, sum(tl.sent_quantity) AS quantity
    FROM stock_transfer t JOIN stock_transfer_line tl ON tl.stock_transfer_id = t.id
    WHERE tl.item_id IN (SELECT id FROM items) AND ${where}
      AND CASE WHEN ${before}::timestamptz IS NULL THEN t.status = 'SENT'
               ELSE t.created_at < ${before} AND (t.status = 'SENT' OR t.updated_at >= ${before}) END
    GROUP BY tl.item_id, t.from_location_id, t.to_location_id`;
}

/**
 * Mahir 6.2 (contract D-2): which ledger types make each column, and the sign that shows them as a plus. Every movement type is in
 * exactly one column, so opening + every "in" − every "out" = closing; ADJUSTMENT and OPENING split by their sign.
 */
const IN_RANGE = 'sm.created_at >= $2';
/** The columns over the ledger rows of `sm` that also pass `when` (a SQL condition with its AND, or '' = every row; 6.6). */
export const columnSql = (when: string): Record<Exclude<StockReportColumn, 'opening' | 'closing'>, string> => ({
  purchase: `sum(sm.quantity_delta) FILTER (WHERE ${when}sm.movement_type = 'RECEIPT')`,
  production: `sum(sm.quantity_delta) FILTER (WHERE ${when}sm.movement_type IN ('PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL'))`,
  transfer_in: `sum(sm.quantity_delta) FILTER (WHERE ${when}sm.movement_type = 'TRANSFER_IN')`,
  adjust_in: `sum(sm.quantity_delta) FILTER (WHERE ${when}sm.movement_type IN ('ADJUSTMENT', 'OPENING') AND sm.quantity_delta > 0)`,
  purchase_return: `-sum(sm.quantity_delta) FILTER (WHERE ${when}sm.movement_type = 'PURCHASE_RETURN')`,
  transfer_out: `-sum(sm.quantity_delta) FILTER (WHERE ${when}sm.movement_type IN ('TRANSFER_OUT', 'TRANSFER_RETURN', 'TRANSFER_EXCESS_OUT'))`,
  production_used: `-sum(sm.quantity_delta) FILTER (WHERE ${when}sm.movement_type IN ('PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL'))`,
  sold: `-sum(sm.quantity_delta) FILTER (WHERE ${when}sm.movement_type IN ('SALE', 'SALE_REVERSAL'))`,
  wasted: `-sum(sm.quantity_delta) FILTER (WHERE ${when}sm.movement_type = 'WASTAGE')`,
  adjust_out: `-sum(sm.quantity_delta) FILTER (WHERE ${when}sm.movement_type IN ('ADJUSTMENT', 'OPENING') AND sm.quantity_delta < 0)`,
});
export const COLUMN_SQL = columnSql(`${IN_RANGE} AND `);
/** The movement types the columns cover (a unit test checks this against every ledger type). */
export const STOCK_REPORT_TYPES = ['RECEIPT', 'PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL', 'TRANSFER_IN', 'ADJUSTMENT', 'OPENING', 'PURCHASE_RETURN',
  'TRANSFER_OUT', 'TRANSFER_RETURN', 'TRANSFER_EXCESS_OUT', 'PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL', 'SALE', 'SALE_REVERSAL', 'WASTAGE'];

/**
 * Mahir 6.4 U-3 (docs/engineering/mahir-6.4-ingredient-usage-contract.md): the ledger types of each Ingredient usage column and
 * the sign that shows them; a regrouping of 6.2's types, every type in exactly one column, so Bacha / kami = Σ every entry =
 * closing − opening of the location(s). A unit test checks it against every ledger type.
 */
export const USAGE_COLUMN_TYPES = {
  came_in: { sign: 1, types: ['RECEIPT', 'TRANSFER_IN', 'TRANSFER_OUT', 'TRANSFER_RETURN', 'TRANSFER_EXCESS_OUT', 'PURCHASE_RETURN', 'PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL'] },
  used: { sign: -1, types: ['SALE', 'SALE_REVERSAL', 'PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL'] },
  wasted: { sign: -1, types: ['WASTAGE'] },
  count_diff: { sign: 1, types: ['ADJUSTMENT', 'OPENING'] },
} as const;
const typeList = (types: readonly string[]) => types.map(type => `'${type}'`).join(', ');
const usageSum = (column: keyof typeof USAGE_COLUMN_TYPES) => {
  const { sign, types } = USAGE_COLUMN_TYPES[column];
  return `COALESCE(${sign < 0 ? '-' : ''}sum(sm.quantity_delta) FILTER (WHERE sm.movement_type IN (${typeList(types)})), 0)`;
};
const PRODUCTION_INPUT_TYPES = typeList(['PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL']);
/** The ledger rows of the range at the chosen kitchens ($2 from, $3 to, $6 locations). */
const USAGE_RANGE = 'sm.location_id = ANY($6::uuid[]) AND sm.created_at >= $2 AND sm.created_at < $3';

interface UsageDbRow { rows: (Omit<IngredientUsageRow, 'dishes'> & { dishes: IngredientUsageRow['dishes'] | null })[] | null; no_recipe: number }

/** Mahir 6.3: the columns between opening and closing, in the 6.2 order. */
const MOVE_COLUMNS = STOCK_REPORT_COLUMNS.filter(c => c !== 'opening' && c !== 'closing') as Exclude<StockReportColumn, 'opening' | 'closing'>[];
/** The first instant after the calendar day `day` (a SQL date expression), Asia/Karachi. */
const dayEndSql = (day: string) => `((${day} + 1)::timestamp AT TIME ZONE 'Asia/Karachi')`;
/** 6.2 D-3 / 6.3 M-2: summed over several locations (`netting`, a SQL boolean) transfers between them cancel out. */
const nettedTransfersSql = (netting: string, row: string) =>
  `CASE WHEN ${netting} THEN greatest(${row}.transfer_in - ${row}.transfer_out, 0) ELSE ${row}.transfer_in END AS transfer_in,
   CASE WHEN ${netting} THEN greatest(${row}.transfer_out - ${row}.transfer_in, 0) ELSE ${row}.transfer_out END AS transfer_out`;
/** Every column of a row as numeric(18,6) text, the 6.2 shape. */
const quantityJsonSql = (row: string) =>
  `json_build_object(${STOCK_REPORT_COLUMNS.map(c => `'${c}', ${row}.${c}::numeric(18,6)::text`).join(', ')})`;
/**
 * 6.3 (contract 3.3): `locs` = the branch's locations the caller asked for and may see; `since` = the last built
 * snapshot day `b` before the day `firstDay` and the instant after it (-infinity when there is none). Opening =
 * snapshot closing at `b` + the ledger rows from `since.at` on: always the ledger's answer, the snapshot only skips history.
 */
const snapshotBaseSql = (branch: string, location: string, scope: string, firstDay: string) =>
  `locs AS (
     SELECT l.id FROM stock_location l
     WHERE l.branch_id = ${branch} AND (${location}::uuid IS NULL OR l.id = ${location}) AND (${scope}::uuid[] IS NULL OR l.id = ANY(${scope}::uuid[]))
   ), since AS (
     SELECT m.b, CASE WHEN m.b IS NULL THEN '-infinity'::timestamptz ELSE ${dayEndSql('m.b')} END AS at
     FROM (SELECT max(d.business_day) AS b FROM stock_snapshot_day d WHERE d.branch_id = ${branch} AND d.business_day < ${firstDay}::date) m
   )`;

interface DailyMovementDbRow {
  period_start: string; period_end: string; state: 'CLOSED' | 'TODAY'; q: Record<StockReportColumn, string>;
  unit_cost: string | null; cost_source: 'AVERAGE' | 'DEFAULT' | null; closing_value: string | null;
}

interface StockReportDbRow {
  item_id: string; item_code: string; item_name: string; category_name: string | null; base_uom: string; location_id: string | null;
  location_name: string | null; in_transit: string; unit_cost: string | null; cost_source: 'AVERAGE' | 'DEFAULT' | null;
  q: Record<StockReportColumn, string>; v: Record<StockReportColumn, string> | null;
}

/**
 * Mahir 6.7 (contract D-1, D-2, D-6): the items of the filter, every receipt line of the range ("bought": Rs = packs × rate, exact) and every
 * purchase return line of the range ("returned": Rs before discount and tax, and the value after them). Parameters: $1 branch, $2 / $3 the
 * days, $4 supplier, $5 location, $6 the Kitchen scope, $7 category, $8 search pattern.
 */
const PURCHASE_BASE = `items AS (
    SELECT im.id, im.item_code, im.item_name, cat.name AS category_name, um.name AS base_uom
    FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id LEFT JOIN item_category cat ON cat.id = im.category_id
    WHERE im.branch_id = $1 AND ($8::text IS NULL OR im.item_name ILIKE $8 OR im.item_code ILIKE $8) AND ($7::uuid IS NULL OR im.category_id = $7)
  ), bought AS (
    SELECT gl.id AS line_id, gr.id AS receipt_id, gr.receipt_date AS day, gr.supplier_id, gl.item_id, gl.base_quantity AS quantity,
           gl.pack_quantity * gl.rate AS amount, gl.rate / gl.conversion_factor AS unit_rate
    FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id JOIN goods_receipt_line gl ON gl.goods_receipt_id = gr.id
    WHERE sl.branch_id = $1 AND gr.receipt_date BETWEEN $2::date AND $3::date AND gl.item_id IN (SELECT id FROM items)
      AND ($4::uuid IS NULL OR gr.supplier_id = $4) AND ($5::uuid IS NULL OR gr.location_id = $5) AND ($6::uuid[] IS NULL OR gr.location_id = ANY($6::uuid[]))
  ), returned AS (
    SELECT pr.id AS return_id, pr.return_date AS day, pr.supplier_id, rl.item_id, rl.base_quantity AS quantity, rl.goods_amount AS amount, rl.return_value
    FROM purchase_return pr JOIN purchase_return_line rl ON rl.purchase_return_id = pr.id
    WHERE pr.branch_id = $1 AND pr.return_date BETWEEN $2::date AND $3::date AND rl.item_id IN (SELECT id FROM items)
      AND ($4::uuid IS NULL OR pr.supplier_id = $4) AND ($5::uuid IS NULL OR pr.location_id = $5) AND ($6::uuid[] IS NULL OR pr.location_id = ANY($6::uuid[]))
  )`;
const RS = (sql: string) => `round(${sql}, 2)::numeric(20,2)::text`;
const QTY = (sql: string) => `${sql}::numeric(18,6)::text`;
const RATE = (sql: string) => `round(${sql}, 6)::numeric(18,6)::text`;
/** D-3 cards: Rs bought (rounded once), returned and net (= the shown bought − returned), receipts, suppliers and returns. */
const PURCHASE_TOTALS = `json_build_object(
    'bought_value', ${RS('(SELECT COALESCE(sum(amount), 0) FROM bought)')},
    'returned_value', ${RS('(SELECT COALESCE(sum(amount), 0) FROM returned)')},
    'net_value', ${RS('round((SELECT COALESCE(sum(amount), 0) FROM bought), 2) - (SELECT COALESCE(sum(amount), 0) FROM returned)')},
    'receipts', (SELECT count(DISTINCT receipt_id) FROM bought), 'suppliers', (SELECT count(DISTINCT supplier_id) FROM bought),
    'returns', (SELECT count(DISTINCT return_id) FROM returned))`;

type HistoryRow = Omit<CostHistoryReportRow, 'created_at' | 'gr_number'> & { created_at: Date; created_at_text: string; bill_number: string | null };

/** The caller's location set (null = the whole branch); an unknown, foreign or out-of-scope location filter is 404. */
export async function reportScope(pool: Pool, auth: AuthContext, locationId: string | undefined): Promise<string[] | null> {
  const db = readerFor(pool);
  const scope = await allowedLocationIds(db as Pool, auth);
  if (locationId !== undefined) {
    const found = await db.query('SELECT 1 FROM stock_location WHERE id = $1 AND branch_id = $2', [locationId, auth.branchId]);
    if (found.rowCount === 0 || (scope !== null && !scope.includes(locationId))) throw new AppError(404, 'LOCATION_NOT_FOUND', 'Location not found');
  }
  return scope;
}

/** Mahir 6.1 reads (docs/engineering/mahir-6.1-stock-value-contract.md). No lock, no write. */
export class PgStockReportRepository {
  constructor(private readonly pool: Pool) {}

  private scope(auth: AuthContext, locationId: string | undefined): Promise<string[] | null> {
    return reportScope(this.pool, auth, locationId);
  }

  /**
   * D-1..D-6: the lines and their summary in one statement (one snapshot), so the totals always belong to the lines.
   * `before` null = now. `max` + 1 lines are read at most; the caller refuses more than `max`.
   */
  async stockValue(query: StockValueQuery, before: Date | null, max: number, auth: AuthContext): Promise<{ lines: StockValueLine[]; summary: StockValueSummary }> {
    const scope = await this.scope(auth, query.location_id);
    const result = await readerFor(this.pool).query<{ lines: StockValueLine[] | null; summary: StockValueSummary }>(
      `WITH items AS (
         SELECT im.id, im.item_code, im.item_name, cat.name AS category_name, um.name AS base_uom, im.default_price, ${averageAtSql('$8')} AS avg_cost
         FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id LEFT JOIN item_category cat ON cat.id = im.category_id
         WHERE im.branch_id = $1 AND ($2::text IS NULL OR im.item_name ILIKE $2 OR im.item_code ILIKE $2)
           AND ($3::uuid IS NULL OR im.category_id = $3) AND ($4::text IS NULL OR lower(um.name) = lower($4))
       ), at_location AS (
         SELECT sm.item_id, sm.location_id, sum(sm.quantity_delta) AS quantity,
                COALESCE(-sum(sm.quantity_delta) FILTER (WHERE sm.movement_type IN ('SALE', 'SALE_REVERSAL')), 0) AS sold,
                COALESCE(-sum(sm.quantity_delta) FILTER (WHERE sm.movement_type IN ('TRANSFER_OUT', 'TRANSFER_RETURN', 'TRANSFER_EXCESS_OUT')), 0) AS transferred,
                COALESCE(sum(sm.quantity_delta) FILTER (WHERE sm.movement_type = 'ADJUSTMENT'), 0) AS adjusted,
                COALESCE(-sum(sm.quantity_delta) FILTER (WHERE sm.movement_type = 'WASTAGE'), 0) AS wasted
         FROM stock_movement sm
         WHERE sm.item_id IN (SELECT id FROM items) AND ($5::uuid IS NULL OR sm.location_id = $5)
           AND ($6::uuid[] IS NULL OR sm.location_id = ANY($6::uuid[])) AND ($8::timestamptz IS NULL OR sm.created_at < $8)
         GROUP BY sm.item_id, sm.location_id
       ), in_transit AS (
         ${inTransitSql('$8', '$5::uuid IS NULL AND $6::uuid[] IS NULL')}
       ), joined AS (
         SELECT a.item_id, a.location_id, loc.name AS location_name, NULL::text AS from_location_name, NULL::text AS to_location_name,
                a.quantity, a.sold, a.transferred, a.adjusted, a.wasted,
                CASE WHEN a.quantity > 0 THEN 'IN_STOCK' WHEN a.quantity = 0 THEN 'OUT' ELSE 'MINUS' END AS status
         FROM at_location a JOIN stock_location loc ON loc.id = a.location_id
         UNION ALL
         SELECT t.item_id, NULL, NULL, f.name, d.name, t.quantity, NULL, NULL, NULL, NULL, 'IN_TRANSIT'
         FROM in_transit t JOIN stock_location f ON f.id = t.from_location_id JOIN stock_location d ON d.id = t.to_location_id
       ), lines AS (
         SELECT j.*, i.item_code, i.item_name, i.category_name, i.base_uom, COALESCE(i.avg_cost, i.default_price) AS unit_cost,
                CASE WHEN i.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN i.default_price IS NOT NULL THEN 'DEFAULT' END AS cost_source,
                CASE WHEN j.quantity >= 0 THEN round(j.quantity * COALESCE(i.avg_cost, i.default_price), 2) END AS value,
                CASE WHEN j.quantity < 0 THEN round(j.quantity * COALESCE(i.avg_cost, i.default_price), 2) END AS minus_value
         FROM joined j JOIN items i ON i.id = j.item_id
         WHERE $7::text IS NULL OR j.status = $7 OR ($7 = 'NO_RATE' AND i.avg_cost IS NULL AND i.default_price IS NULL)
       ), shown AS (
         SELECT l.*, row_number() OVER (ORDER BY lower(item_name), item_code, location_name IS NULL, lower(location_name), location_id,
           lower(from_location_name), lower(to_location_name)) AS position
         FROM lines l ORDER BY position LIMIT $9
       ), places AS (
         SELECT location_id, location_name, sum(value) AS value FROM lines WHERE value > 0 GROUP BY location_id, location_name
       )
       SELECT (SELECT json_agg(json_build_object(
                'item_id', item_id, 'item_code', item_code, 'item_name', item_name, 'category_name', category_name, 'base_uom', base_uom,
                'location_id', location_id, 'location_name', location_name, 'from_location_name', from_location_name, 'to_location_name', to_location_name,
                'status', status, 'quantity', quantity::numeric(18,6)::text, 'unit_cost', unit_cost::text, 'cost_source', cost_source,
                'value', value::numeric(20,2)::text, 'sold', sold::numeric(18,6)::text, 'transferred', transferred::numeric(18,6)::text,
                'adjusted', adjusted::numeric(18,6)::text, 'wasted', wasted::numeric(18,6)::text) ORDER BY position) FROM shown) AS lines,
              (SELECT json_build_object(
                'total_value', COALESCE(sum(value), 0)::numeric(20,2)::text, 'lines', count(*),
                'valued_lines', count(*) FILTER (WHERE value IS NOT NULL AND quantity > 0), 'out_lines', count(*) FILTER (WHERE status = 'OUT'),
                'minus_lines', count(*) FILTER (WHERE status = 'MINUS'), 'minus_value', COALESCE(sum(minus_value), 0)::numeric(20,2)::text,
                'no_rate_lines', count(*) FILTER (WHERE unit_cost IS NULL),
                'by_location', COALESCE((SELECT json_agg(json_build_object('location_id', location_id, 'location_name', location_name,
                   'value', value::numeric(20,2)::text) ORDER BY value DESC, lower(location_name)) FROM places), '[]'::json)) FROM lines) AS summary`,
      [auth.branchId, query.search === undefined ? null : likePattern(query.search), query.category_id ?? null, query.unit ?? null,
        query.location_id ?? null, scope, query.status ?? null, before, max + 1],
    );
    const row = result.rows[0]!;
    return { lines: row.lines ?? [], summary: row.summary };
  }

  /**
   * Mahir 6.2 (contract D-1..D-5): per item (or item and location) the opening at `from`, each column of the range and the closing at `to`
   * (instants, the calendar days' borders), the goods sent from there still on the way at `to`, and, with `withCost`, the rate at `to` and
   * each column in Rs. `max` + 1 rows are read at most.
   */
  async stockReport(query: StockReportQuery, from: Date, to: Date, withCost: boolean, max: number, auth: AuthContext): Promise<StockReportRow[]> {
    const scope = await this.scope(auth, query.location_id);
    const byLocation = query.view === 'LOCATION';
    const loc = byLocation ? 'sm.location_id' : 'NULL::uuid';
    const columns = STOCK_REPORT_COLUMNS.filter(c => c !== 'opening' && c !== 'closing') as Exclude<StockReportColumn, 'opening' | 'closing'>[];
    const result = await readerFor(this.pool).query<StockReportDbRow>(
      `WITH items AS (
         SELECT im.id, im.item_code, im.item_name, cat.name AS category_name, um.name AS base_uom, im.default_price, ${averageAtSql('$3')} AS avg_cost
         FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id LEFT JOIN item_category cat ON cat.id = im.category_id
         WHERE im.branch_id = $1 AND ($4::text IS NULL OR im.item_name ILIKE $4 OR im.item_code ILIKE $4)
           AND ($5::uuid IS NULL OR im.category_id = $5) AND ($6::text IS NULL OR im.primary_item_type = $6)
       ), moves AS (
         SELECT sm.item_id, ${loc} AS location_id,
                COALESCE(sum(sm.quantity_delta) FILTER (WHERE sm.created_at < $2), 0) AS opening,
                ${columns.map(c => `COALESCE(${COLUMN_SQL[c]}, 0) AS ${c}`).join(',\n                ')},
                sum(sm.quantity_delta) AS closing, count(*) FILTER (WHERE ${IN_RANGE}) AS entries
         FROM stock_movement sm
         WHERE sm.item_id IN (SELECT id FROM items) AND sm.created_at < $3
           AND ($7::uuid IS NULL OR sm.location_id = $7) AND ($8::uuid[] IS NULL OR sm.location_id = ANY($8::uuid[]))
         GROUP BY sm.item_id, ${loc}
       ), on_the_way AS (
         SELECT item_id, ${byLocation ? 'from_location_id' : 'NULL::uuid'} AS location_id, sum(quantity) AS quantity
         FROM (${inTransitSql('$3', '($7::uuid IS NULL OR t.from_location_id = $7) AND ($8::uuid[] IS NULL OR t.from_location_id = ANY($8::uuid[]))')}) w
         GROUP BY 1, 2
       ), netted AS (
         -- D-3: summed over several locations (item view without a location), transfers between them cancel out; only their net shows.
         SELECT m.item_id, m.location_id, m.opening, m.purchase, m.production,
                CASE WHEN $11::boolean THEN greatest(m.transfer_in - m.transfer_out, 0) ELSE m.transfer_in END AS transfer_in,
                m.adjust_in, m.purchase_return,
                CASE WHEN $11::boolean THEN greatest(m.transfer_out - m.transfer_in, 0) ELSE m.transfer_out END AS transfer_out,
                m.production_used, m.sold, m.wasted, m.adjust_out, m.closing, m.entries
         FROM moves m
       ), rows AS (
         SELECT m.*, i.item_code, i.item_name, i.category_name, i.base_uom, l.name AS location_name, COALESCE(w.quantity, 0) AS in_transit,
                COALESCE(i.avg_cost, i.default_price) AS unit_cost,
                CASE WHEN i.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN i.default_price IS NOT NULL THEN 'DEFAULT' END AS cost_source
         FROM netted m JOIN items i ON i.id = m.item_id LEFT JOIN stock_location l ON l.id = m.location_id
         LEFT JOIN on_the_way w ON w.item_id = m.item_id AND w.location_id IS NOT DISTINCT FROM m.location_id
         WHERE m.entries > 0 OR ($9::boolean AND (m.opening <> 0 OR m.closing <> 0))
       )
       SELECT item_id, item_code, item_name, category_name, base_uom, location_id, location_name, in_transit::numeric(18,6)::text AS in_transit,
              unit_cost::text AS unit_cost, cost_source,
              json_build_object(${['opening', ...columns, 'closing'].map(c => `'${c}', ${c}::numeric(18,6)::text`).join(', ')}) AS q,
              CASE WHEN unit_cost IS NOT NULL THEN json_build_object(${['opening', ...columns, 'closing'].map(c => `'${c}', round(${c} * unit_cost, 2)::numeric(20,2)::text`).join(', ')}) END AS v
       FROM rows ORDER BY lower(item_name), item_code, lower(location_name), location_id LIMIT $10`,
      [auth.branchId, from, to, query.search === undefined ? null : likePattern(query.search), query.category_id ?? null, query.item_type ?? null,
        query.location_id ?? null, scope, query.include_idle === 'true', max + 1, !byLocation && query.location_id === undefined],
    );
    return result.rows.map(row => ({
      item_id: row.item_id, item_code: row.item_code, item_name: row.item_name, category_name: row.category_name, base_uom: row.base_uom,
      location_id: row.location_id, location_name: row.location_name, quantity: row.q, in_transit: row.in_transit,
      ...(withCost ? { unit_cost: row.unit_cost, cost_source: row.cost_source, value: row.v } : {}),
    }));
  }

  /**
   * Mahir 6.4 U-2: one KITCHEN location, or every KITCHEN location of the branch in the caller's set. Another type, an unknown,
   * foreign or out-of-scope id is 404 (as scope()).
   */
  private async kitchens(auth: AuthContext, locationId: string | undefined): Promise<string[]> {
    const scope = await this.scope(auth, locationId);
    const result = await readerFor(this.pool).query<{ id: string }>(
      `SELECT id FROM stock_location WHERE branch_id = $1 AND location_type = 'KITCHEN' AND ($2::uuid IS NULL OR id = $2)
         AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[])) ORDER BY id`,
      [auth.branchId, locationId ?? null, scope],
    );
    if (locationId !== undefined && result.rows.length === 0) throw new AppError(404, 'LOCATION_NOT_FOUND', 'Location not found');
    return result.rows.map(row => row.id);
  }

  /**
   * Mahir 6.4 U-2..U-7: per stock item the columns of the range at the kitchen(s), the rate at `to` and the Rs cells; with
   * `withDishes` the dish rows of the sales part (U-6, an exact split per ledger row) and the production row; the no-recipe card.
   * One statement (one snapshot). `max` + 1 rows are read at most; the caller refuses more than `max`.
   */
  async ingredientUsage(query: IngredientUsageQuery, from: Date, to: Date, max: number, auth: AuthContext): Promise<{ rows: IngredientUsageRow[]; noRecipe: number }> {
    const locations = await this.kitchens(auth, query.location_id);
    const result = await readerFor(this.pool).query<UsageDbRow>(
      `WITH items AS (
         SELECT im.id, im.item_code, im.item_name, cat.name AS category_name, um.name AS base_uom, im.default_price, ${averageAtSql('$3')} AS avg_cost
         FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id LEFT JOIN item_category cat ON cat.id = im.category_id
         WHERE im.branch_id = $1 AND ($4::text IS NULL OR im.item_name ILIKE $4 OR im.item_code ILIKE $4) AND ($5::uuid IS NULL OR im.category_id = $5)
       ), moves AS (
         SELECT sm.item_id, ${usageSum('came_in')} AS came_in, ${usageSum('used')} AS used,
                COALESCE(-sum(sm.quantity_delta) FILTER (WHERE sm.movement_type IN (${PRODUCTION_INPUT_TYPES})), 0) AS used_production,
                count(*) FILTER (WHERE sm.movement_type IN (${PRODUCTION_INPUT_TYPES})) AS production_entries,
                ${usageSum('wasted')} AS wasted, ${usageSum('count_diff')} AS count_diff,
                COALESCE(sum(sm.quantity_delta) FILTER (WHERE sm.movement_type = 'ADJUSTMENT'
                  AND EXISTS (SELECT 1 FROM stock_count_result r WHERE r.adjustment_movement_id = sm.id)), 0) AS count_part,
                sum(sm.quantity_delta) AS balance
         FROM stock_movement sm
         WHERE sm.item_id IN (SELECT id FROM items) AND ${USAGE_RANGE}
         GROUP BY sm.item_id
       ), shown AS (
         SELECT m.*, i.item_code, i.item_name, i.category_name, i.base_uom, COALESCE(i.avg_cost, i.default_price) AS unit_cost,
                CASE WHEN i.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN i.default_price IS NOT NULL THEN 'DEFAULT' END AS cost_source
         FROM moves m JOIN items i ON i.id = m.item_id
         WHERE NOT $7::boolean OR m.balance < 0
         ORDER BY lower(i.item_name), i.item_code LIMIT $8
       ), parts AS MATERIALIZED (
         -- U-6: the SALE / SALE_REVERSAL rows of the sales part, each with the parts of its consumption whose stored version has a
         -- line of the item; weight = units x quantity_base.
         SELECT sm.id, sm.item_id, sm.movement_type, -sm.quantity_delta AS taken, p.part_no, p.target_kind, p.target_id, l.quantity_base,
                l.order_types, c.quantity * p.quantity AS units, c.quantity * p.quantity * l.quantity_base AS weight
         FROM stock_movement sm JOIN sale_movement smv ON smv.movement_id = sm.id
         JOIN sale_consumption c ON c.id = smv.consumption_id
         JOIN sale_consumption_part p ON p.consumption_id = c.id
         JOIN menu_recipe_line l ON l.version_id = p.recipe_version_id AND l.item_id = sm.item_id
         WHERE $9::boolean AND sm.item_id IN (SELECT item_id FROM shown) AND ${USAGE_RANGE} AND sm.movement_type IN ('SALE', 'SALE_REVERSAL')
       ), totals AS (
         SELECT id, sum(weight) AS total, max(part_no) AS last_part FROM parts GROUP BY id
       ), checked AS (
         SELECT pt.*, t.last_part, CASE WHEN pt.movement_type = 'SALE' THEN t.total ELSE -t.total END AS expected
         FROM parts pt JOIN totals t ON t.id = pt.id
       ), shares AS (
         -- Each ledger row is split in proportion to the weights. Where it equals the sum of the weights (no order-type limit dropped a
         -- line) each part's share is its weight exactly; otherwise shares are rounded and the last part takes what rounding left, so the
         -- shares of each ledger row always add up to it exactly.
         SELECT item_id, target_kind, target_id, quantity_base, order_types, CASE WHEN movement_type = 'SALE' THEN weight ELSE -weight END AS share,
                CASE WHEN movement_type = 'SALE' THEN units ELSE -units END AS sold
         FROM checked WHERE taken = expected
         UNION ALL
         SELECT item_id, target_kind, target_id, quantity_base, order_types,
                CASE WHEN part_no = last_part THEN taken - (sum(rounded) OVER (PARTITION BY id) - rounded) ELSE rounded END,
                CASE WHEN movement_type = 'SALE' THEN units ELSE -units END
         FROM (SELECT ck.*, round(ck.taken * ck.weight / abs(ck.expected), 6) AS rounded FROM checked ck WHERE ck.taken <> ck.expected) uneven
       ), dish_rows AS (
         SELECT g.item_id, g.target_kind, g.target_id, t.item_name, t.size_name, g.order_types, g.sold::text AS sold,
                g.quantity_base::numeric(18,6)::text AS per_unit, g.used, 0 AS place
         FROM (SELECT item_id, target_kind, target_id, quantity_base, order_types, sum(share) AS used, sum(sold) AS sold
               FROM shares GROUP BY item_id, target_kind, target_id, quantity_base, order_types) g
         LEFT JOIN pos_menu_recipe_target t ON t.target_id = g.target_id AND t.target_kind = g.target_kind
         UNION ALL
         -- Q-2: the production part as one row "Batch banane mein".
         SELECT item_id, 'PRODUCTION', NULL, NULL, NULL, NULL, NULL, NULL, used_production, 1 FROM shown WHERE $9::boolean AND production_entries > 0
       ), dishes AS (
         SELECT d.item_id, json_agg(json_build_object(
                  'target_kind', d.target_kind, 'target_id', d.target_id, 'item_name', d.item_name, 'size_name', d.size_name,
                  'order_types', d.order_types, 'sold', d.sold, 'per_unit', d.per_unit, 'used', d.used::numeric(18,6)::text,
                  'used_value', round(d.used * s.unit_cost, 2)::numeric(20,2)::text)
                ORDER BY d.place, lower(d.item_name), lower(d.size_name), d.target_id, d.per_unit, d.order_types::text) AS list
         FROM dish_rows d JOIN shown s ON s.item_id = d.item_id
         GROUP BY d.item_id
       )
       SELECT (SELECT json_agg(json_build_object(
                'item_id', s.item_id, 'item_code', s.item_code, 'item_name', s.item_name, 'category_name', s.category_name, 'base_uom', s.base_uom,
                'came_in', s.came_in::numeric(18,6)::text, 'used', s.used::numeric(18,6)::text,
                'used_production', s.used_production::numeric(18,6)::text, 'wasted', s.wasted::numeric(18,6)::text,
                'count_diff', s.count_diff::numeric(18,6)::text, 'count_part', s.count_part::numeric(18,6)::text,
                'balance', s.balance::numeric(18,6)::text, 'unit_cost', s.unit_cost::text, 'cost_source', s.cost_source,
                'used_value', round(s.used * s.unit_cost, 2)::numeric(20,2)::text, 'balance_value', round(s.balance * s.unit_cost, 2)::numeric(20,2)::text,
                'dishes', CASE WHEN $9::boolean THEN COALESCE(d.list, '[]'::json) END)
                ORDER BY lower(s.item_name), s.item_code)
               FROM shown s LEFT JOIN dishes d ON d.item_id = s.item_id) AS rows,
              -- U-7: units sold without a recipe in the range at the kitchen(s), not taken back.
              (SELECT COALESCE(sum(c.quantity), 0)::int FROM sale_consumption c
               WHERE c.branch_id = $1 AND c.kind = 'NO_RECIPE' AND c.location_id = ANY($6::uuid[]) AND c.created_at >= $2 AND c.created_at < $3
                 AND c.reversed_at IS NULL) AS no_recipe`,
      [auth.branchId, from, to, query.search === undefined ? null : likePattern(query.search), query.category_id ?? null, locations,
        query.only_short === 'true', max + 1, query.with_dishes === 'true'],
    );
    const row = result.rows[0]!;
    const withDishes = query.with_dishes === 'true';
    return {
      rows: (row.rows ?? []).map(({ dishes, ...rest }) => (withDishes ? { ...rest, dishes: dishes ?? [] } : rest)),
      noRecipe: row.no_recipe,
    };
  }

  /**
   * Mahir 6.4 U-8: the recipes in force with a line of the item (recipe-sql's recipesUsingItem) and, for sizes and add-ons, the
   * units sold in the range at the caller's locations, not taken back, whose stored version has the item. Another branch's
   * or an unknown item is 404 ITEM_NOT_FOUND.
   */
  async whereUsed(query: IngredientWhereUsedQuery, from: Date, to: Date, auth: AuthContext): Promise<Omit<IngredientWhereUsed, 'date_from' | 'date_to'>> {
    const db = readerFor(this.pool);
    const item = (await db.query<IngredientWhereUsed['item']>(
      `SELECT im.id, im.item_code AS code, im.item_name AS name, um.name AS base_uom
       FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id WHERE im.id = $1 AND im.branch_id = $2`,
      [query.item_id, auth.branchId],
    )).rows[0];
    if (!item) throw new AppError(404, 'ITEM_NOT_FOUND', 'Stock item not found');
    const scope = await this.scope(auth, undefined);
    const recipes = await recipesUsingItem(db, auth.branchId, item.id, query.department_id ?? null);
    const menuIds = recipes.filter(row => row.target_kind !== 'BATCH').map(row => row.target_id);
    const sold = new Map<string, number>();
    if (menuIds.length > 0) {
      const result = await db.query<{ target_id: string; sold: number }>(
        `SELECT p.target_id, sum(c.quantity * p.quantity)::int AS sold
         FROM sale_consumption c JOIN sale_consumption_part p ON p.consumption_id = c.id
         WHERE c.branch_id = $1 AND c.created_at >= $2 AND c.created_at < $3 AND c.reversed_at IS NULL
           AND ($4::uuid[] IS NULL OR c.location_id = ANY($4::uuid[])) AND p.target_id = ANY($5::uuid[])
           AND EXISTS (SELECT 1 FROM menu_recipe_line l WHERE l.version_id = p.recipe_version_id AND l.item_id = $6)
         GROUP BY p.target_id`,
        [auth.branchId, from, to, scope, menuIds, item.id],
      );
      for (const row of result.rows) sold.set(row.target_id, row.sold);
    }
    return {
      item,
      rows: recipes.map((row): IngredientWhereUsedRow => {
        const batch = row.target_kind === 'BATCH';
        return {
          kind: row.target_kind as IngredientWhereUsedRow['kind'], target_id: row.target_id, item_name: row.item_name,
          size_name: batch ? null : row.size_name, department_name: row.department_name, active: row.active, version_no: row.version_no,
          per_unit: batch ? row.quantity_stock_base : row.quantity_base, order_types: batch ? null : row.order_types,
          output_quantity: batch ? row.output_quantity : null, output_uom: batch ? row.output_uom : null,
          sold: batch ? null : sold.get(row.target_id) ?? 0,
        };
      }),
    };
  }

  /** 6.3 (contract 3.2): brings the branch's day-end snapshot up to date (at most 7 new days); no figures come back. */
  async refreshSnapshot(branchId: string, maxDays = 7): Promise<{ built_through: string | null; built_days: number; rebuilt_from: string | null }> {
    const result = await readerFor(this.pool).query<{ built_through: string | null; built_days: number; rebuilt_from: string | null }>(
      `SELECT to_char(built_through, 'YYYY-MM-DD') AS built_through, built_days, to_char(rebuilt_from, 'YYYY-MM-DD') AS rebuilt_from
       FROM inventory_stock_snapshot_refresh($1, $2)`,
      [branchId, maxDays],
    );
    return result.rows[0]!;
  }

  /**
   * Mahir 6.3 item view (M-1..M-5): one item, one row per day (or per week from Monday / calendar month, cut at the range
   * ends) of `query.date_from` .. `query.date_to`; `today` marks the open day. 404 for an item or location the caller cannot see.
   */
  async dailyMovement(query: DailyMovementQuery, from: Date, to: Date, today: string, auth: AuthContext): Promise<Omit<DailyMovementReport, 'date_from' | 'date_to' | 'group' | 'location_id'>> {
    const scope = await this.scope(auth, query.location_id);
    const db = readerFor(this.pool);
    const item = (await db.query<DailyMovementReport['item']>(
      `SELECT im.id, im.item_code, im.item_name, um.name AS base_uom FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id
       WHERE im.id = $1 AND im.branch_id = $2`, [query.item_id, auth.branchId])).rows[0];
    if (!item) throw new AppError(404, 'ITEM_NOT_FOUND', 'Stock item not found');
    await this.refreshSnapshot(auth.branchId);
    const result = await db.query<DailyMovementDbRow>(
      `WITH ${snapshotBaseSql('$1', '$5', '$6', '$7')}, opening AS (
         SELECT COALESCE((SELECT sum(s.closing) FROM stock_day_snapshot s, since
                          WHERE s.business_day = since.b AND s.item_id = $4 AND s.location_id IN (SELECT id FROM locs)), 0)
              + COALESCE((SELECT sum(sm.quantity_delta) FROM stock_movement sm, since
                          WHERE sm.item_id = $4 AND sm.location_id IN (SELECT id FROM locs) AND sm.created_at >= since.at AND sm.created_at < $2), 0) AS quantity
       ), moves AS (
         SELECT (sm.created_at AT TIME ZONE 'Asia/Karachi')::date AS d,
                ${MOVE_COLUMNS.map(c => `COALESCE(${COLUMN_SQL[c]}, 0) AS ${c}`).join(',\n                ')},
                sum(sm.quantity_delta) AS delta
         FROM stock_movement sm
         WHERE sm.item_id = $4 AND sm.location_id IN (SELECT id FROM locs) AND sm.created_at >= $2 AND sm.created_at < $3
         GROUP BY 1
       ), days AS (
         SELECT g.d::date AS d, ${MOVE_COLUMNS.map(c => `COALESCE(m.${c}, 0) AS ${c}`).join(', ')}, COALESCE(m.delta, 0) AS delta,
                (SELECT quantity FROM opening) + sum(COALESCE(m.delta, 0)) OVER (ORDER BY g.d) AS closing
         FROM generate_series($7::date, $8::date, interval '1 day') AS g(d) LEFT JOIN moves m ON m.d = g.d::date
       ), periods AS (
         SELECT greatest(CASE $9::text WHEN 'WEEK' THEN date_trunc('week', d::timestamp)::date WHEN 'MONTH' THEN date_trunc('month', d::timestamp)::date
                         ELSE d END, $7::date) AS period_start,
                max(d) AS period_end, ${MOVE_COLUMNS.map(c => `sum(${c}) AS ${c}`).join(', ')},
                (array_agg(closing - delta ORDER BY d))[1] AS opening, (array_agg(closing ORDER BY d DESC))[1] AS closing
         FROM days GROUP BY 1
       ), netted AS (
         SELECT p.period_start, p.period_end, p.opening, p.purchase, p.production, p.adjust_in, p.purchase_return, p.production_used, p.sold, p.wasted,
                p.adjust_out, p.closing, ${nettedTransfersSql('$10::boolean', 'p')}
         FROM periods p
       )
       SELECT to_char(n.period_start, 'YYYY-MM-DD') AS period_start, to_char(n.period_end, 'YYYY-MM-DD') AS period_end,
              CASE WHEN n.period_end >= $11::date THEN 'TODAY' ELSE 'CLOSED' END AS state, ${quantityJsonSql('n')} AS q,
              r.unit_cost::text AS unit_cost, r.cost_source,
              CASE WHEN r.unit_cost IS NOT NULL THEN round(n.closing * r.unit_cost, 2)::numeric(20,2)::text END AS closing_value
       FROM netted n CROSS JOIN LATERAL (
         SELECT COALESCE(a.avg_cost, im.default_price) AS unit_cost,
                CASE WHEN a.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN im.default_price IS NOT NULL THEN 'DEFAULT' END AS cost_source
         FROM item_master im CROSS JOIN LATERAL (SELECT ${averageAtSql(dayEndSql('n.period_end'))} AS avg_cost) a
         WHERE im.id = $4
       ) r
       ORDER BY n.period_start`,
      [auth.branchId, from, to, query.item_id, query.location_id ?? null, scope, query.date_from, query.date_to, query.group ?? 'DAY',
        query.location_id === undefined, today],
    );
    return {
      item,
      rows: result.rows.map(row => ({
        period_start: row.period_start, period_end: row.period_end, state: row.state, quantity: row.q, unit_cost: row.unit_cost,
        cost_source: row.cost_source, closing_value: row.closing_value,
      })),
    };
  }

  /**
   * Mahir 6.3 day view (M-6, Q-C): one day, every item of the filters with an entry that day or a non-zero opening or
   * closing, summed over the location or the caller's locations. `max` + 1 rows are read at most.
   */
  async dayMovement(query: DayMovementQuery, from: Date, to: Date, max: number, auth: AuthContext): Promise<DayMovementRow[]> {
    const scope = await this.scope(auth, query.location_id);
    await this.refreshSnapshot(auth.branchId);
    const result = await readerFor(this.pool).query<Omit<DayMovementRow, 'quantity'> & { q: Record<StockReportColumn, string> }>(
      `WITH items AS (
         SELECT im.id, im.item_code, im.item_name, cat.name AS category_name, um.name AS base_uom, im.default_price, ${averageAtSql('$3')} AS avg_cost
         FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id LEFT JOIN item_category cat ON cat.id = im.category_id
         WHERE im.branch_id = $1 AND ($4::text IS NULL OR im.item_name ILIKE $4 OR im.item_code ILIKE $4) AND ($5::uuid IS NULL OR im.category_id = $5)
       ), ${snapshotBaseSql('$1', '$6', '$7', '$8')}, opening AS (
         SELECT o.item_id, sum(o.quantity) AS quantity FROM (
           SELECT s.item_id, s.closing AS quantity FROM stock_day_snapshot s, since
           WHERE s.business_day = since.b AND s.location_id IN (SELECT id FROM locs) AND s.item_id IN (SELECT id FROM items)
           UNION ALL
           SELECT sm.item_id, sm.quantity_delta FROM stock_movement sm, since
           WHERE sm.location_id IN (SELECT id FROM locs) AND sm.item_id IN (SELECT id FROM items) AND sm.created_at >= since.at AND sm.created_at < $2
         ) o GROUP BY o.item_id
       ), moves AS (
         SELECT sm.item_id, ${MOVE_COLUMNS.map(c => `COALESCE(${COLUMN_SQL[c]}, 0) AS ${c}`).join(',\n                ')},
                sum(sm.quantity_delta) AS delta, count(*) AS entries
         FROM stock_movement sm
         WHERE sm.created_at >= $2 AND sm.created_at < $3 AND sm.location_id IN (SELECT id FROM locs) AND sm.item_id IN (SELECT id FROM items)
         GROUP BY sm.item_id
       ), joined AS (
         SELECT COALESCE(o.item_id, m.item_id) AS item_id, COALESCE(o.quantity, 0) AS opening,
                ${MOVE_COLUMNS.map(c => `COALESCE(m.${c}, 0) AS ${c}`).join(', ')},
                COALESCE(o.quantity, 0) + COALESCE(m.delta, 0) AS closing, COALESCE(m.entries, 0) AS entries
         FROM opening o FULL JOIN moves m ON m.item_id = o.item_id
       ), netted AS (
         SELECT j.item_id, j.opening, j.purchase, j.production, j.adjust_in, j.purchase_return, j.production_used, j.sold, j.wasted, j.adjust_out,
                j.closing, ${nettedTransfersSql('$10::boolean', 'j')}
         FROM joined j WHERE j.entries > 0 OR j.opening <> 0 OR j.closing <> 0
       )
       SELECT i.id AS item_id, i.item_code, i.item_name, i.category_name, i.base_uom, ${quantityJsonSql('n')} AS q,
              COALESCE(i.avg_cost, i.default_price)::text AS unit_cost,
              CASE WHEN i.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN i.default_price IS NOT NULL THEN 'DEFAULT' END AS cost_source,
              round(n.closing * COALESCE(i.avg_cost, i.default_price), 2)::numeric(20,2)::text AS closing_value
       FROM netted n JOIN items i ON i.id = n.item_id
       ORDER BY lower(i.item_name), i.item_code LIMIT $9`,
      [auth.branchId, from, to, query.search === undefined ? null : likePattern(query.search), query.category_id ?? null, query.location_id ?? null,
        scope, query.day, max + 1, query.location_id === undefined],
    );
    return result.rows.map(({ q, ...row }) => ({ ...row, quantity: q }));
  }

  private async purchaseParams(query: PurchaseReportQuery, auth: AuthContext): Promise<unknown[]> {
    const scope = await this.scope(auth, query.location_id);
    return [auth.branchId, query.date_from, query.date_to, query.supplier_id ?? null, query.location_id ?? null, scope, query.category_id ?? null,
      query.search === undefined ? null : likePattern(query.search)];
  }

  /** Mahir 6.7 Item wise (D-3), in one statement; `max` + 1 rows are read at most. */
  async purchaseByItem(query: PurchaseReportQuery, max: number, auth: AuthContext): Promise<{ rows: PurchaseItemRow[]; totals: PurchaseTotals }> {
    const result = await readerFor(this.pool).query<{ rows: PurchaseItemRow[] | null; totals: PurchaseTotals }>(
      `WITH ${PURCHASE_BASE}, by_item AS (
         SELECT item_id, sum(quantity) AS quantity, sum(amount) AS amount, min(unit_rate) AS lowest, max(unit_rate) AS highest,
                count(DISTINCT receipt_id) AS receipts, count(DISTINCT supplier_id) AS suppliers
         FROM bought GROUP BY item_id
       ), back AS (
         SELECT item_id, sum(quantity) AS quantity, sum(amount) AS amount FROM returned GROUP BY item_id
       ), shown AS (
         SELECT i.*, COALESCE(b.quantity, 0) AS bq, COALESCE(b.amount, 0) AS ba, COALESCE(r.quantity, 0) AS rq, COALESCE(r.amount, 0) AS ra,
                b.quantity AS rate_base, b.lowest, b.highest, COALESCE(b.receipts, 0) AS receipts, COALESCE(b.suppliers, 0) AS suppliers
         FROM items i LEFT JOIN by_item b ON b.item_id = i.id LEFT JOIN back r ON r.item_id = i.id
         WHERE b.item_id IS NOT NULL OR r.item_id IS NOT NULL
         ORDER BY lower(i.item_name), i.item_code, i.id LIMIT $9
       )
       SELECT (SELECT json_agg(json_build_object(
                'item_id', id, 'item_code', item_code, 'item_name', item_name, 'category_name', category_name, 'base_uom', base_uom,
                'bought_quantity', ${QTY('bq')}, 'returned_quantity', ${QTY('rq')}, 'bought_value', ${RS('ba')}, 'returned_value', ${RS('ra')},
                'net_value', ${RS('round(ba, 2) - ra')}, 'average_rate', ${RATE('ba / rate_base')}, 'lowest_rate', ${RATE('lowest')},
                'highest_rate', ${RATE('highest')}, 'receipts', receipts, 'suppliers', suppliers) ORDER BY lower(item_name), item_code, id) FROM shown) AS rows,
              ${PURCHASE_TOTALS} AS totals`,
      [...await this.purchaseParams(query, auth), max + 1],
    );
    const row = result.rows[0]!;
    return { rows: row.rows ?? [], totals: row.totals };
  }

  /** Mahir 6.7 Supplier wise (D-4): each supplier and under it each item; `max` + 1 item lines are read at most. */
  async purchaseBySupplier(query: PurchaseReportQuery, max: number, auth: AuthContext): Promise<{ rows: PurchaseSupplierRow[]; totals: PurchaseTotals }> {
    const result = await readerFor(this.pool).query<{ rows: PurchaseSupplierRow[] | null; totals: PurchaseTotals }>(
      `WITH ${PURCHASE_BASE}, pairs AS (
         SELECT supplier_id, item_id, sum(bq) AS bq, sum(ba) AS ba, sum(ra) AS ra
         FROM (SELECT supplier_id, item_id, quantity AS bq, amount AS ba, 0::numeric AS ra FROM bought
               UNION ALL SELECT supplier_id, item_id, 0, 0, amount FROM returned) u
         GROUP BY supplier_id, item_id
       ), per_supplier AS (
         SELECT supplier_id, sum(ba) AS ba, sum(ra) AS ra FROM pairs GROUP BY supplier_id
       ), shown AS (
         SELECT p.*, i.item_code, i.item_name, i.base_uom, s.name AS supplier_name,
                row_number() OVER (ORDER BY lower(s.name), s.id, lower(i.item_name), i.item_code, i.id) AS position
         FROM pairs p JOIN items i ON i.id = p.item_id JOIN supplier_master s ON s.id = p.supplier_id
         ORDER BY position LIMIT $9
       ), grouped AS (
         SELECT sh.supplier_id, min(sh.supplier_name) AS supplier_name, min(sh.position) AS position, ps.ba, ps.ra,
                json_agg(json_build_object('item_id', sh.item_id, 'item_code', sh.item_code, 'item_name', sh.item_name, 'base_uom', sh.base_uom,
                  'bought_quantity', ${QTY('sh.bq')}, 'average_rate', ${RATE('sh.ba / NULLIF(sh.bq, 0)')}, 'bought_value', ${RS('sh.ba')},
                  'returned_value', ${RS('sh.ra')}) ORDER BY sh.position) AS items
         FROM shown sh JOIN per_supplier ps ON ps.supplier_id = sh.supplier_id
         GROUP BY sh.supplier_id, ps.ba, ps.ra
       )
       SELECT (SELECT json_agg(json_build_object('supplier_id', supplier_id, 'supplier_name', supplier_name, 'bought_value', ${RS('ba')},
                'returned_value', ${RS('ra')}, 'net_value', ${RS('round(ba, 2) - ra')}, 'items', items) ORDER BY position) FROM grouped) AS rows,
              ${PURCHASE_TOTALS} AS totals`,
      [...await this.purchaseParams(query, auth), max + 1],
    );
    const row = result.rows[0]!;
    return { rows: row.rows ?? [], totals: row.totals };
  }

  /**
   * Mahir 6.7 Date wise (D-5): per day the receipts, their items Rs and their bills' discount, tax, charges and total, and the returns' value
   * on their own day. A bill whose lines are only partly in the filter (category or item search) counts with the shares of those lines.
   */
  async purchaseByDay(query: PurchaseReportQuery, auth: AuthContext): Promise<{ rows: PurchaseDayRow[]; totals: PurchaseDayFigures & { returns: number } }> {
    const figures = (r: string) => `'receipts', ${r}.receipts, 'unbilled_receipts', ${r}.unbilled, 'items_value', ${RS(`${r}.items`)},
                'discount', ${RS(`${r}.discount`)}, 'tax', ${RS(`${r}.tax`)}, 'charges', ${RS(`${r}.charges`)}, 'bill_total', ${RS(`${r}.bill_total`)},
                'returned_value', ${RS(`${r}.back`)}, 'net_value', ${RS(`round(${r}.bill_total, 2) - ${r}.back`)}`;
    const result = await readerFor(this.pool).query<{ rows: PurchaseDayRow[] | null; totals: PurchaseDayFigures & { returns: number } }>(
      `WITH ${PURCHASE_BASE}, per_receipt AS (
         SELECT b.receipt_id, b.day, sum(b.amount) AS amount, count(*) AS matched,
                (SELECT count(*) FROM goods_receipt_line x WHERE x.goods_receipt_id = b.receipt_id) AS all_lines
         FROM bought b GROUP BY b.receipt_id, b.day
       ), receipt_figures AS (
         SELECT p.day, p.amount, pb.id IS NULL AS unbilled,
                CASE WHEN pb.id IS NULL THEN 0 WHEN p.matched = p.all_lines THEN pb.discount_amount ELSE s.discount END AS discount,
                CASE WHEN pb.id IS NULL THEN 0 WHEN p.matched = p.all_lines THEN pb.tax_amount ELSE s.tax END AS tax,
                CASE WHEN pb.id IS NULL THEN 0 WHEN p.matched = p.all_lines THEN pb.other_charges ELSE s.charges END AS charges,
                CASE WHEN pb.id IS NULL THEN 0 WHEN p.matched = p.all_lines THEN pb.bill_total ELSE p.amount - s.discount + s.tax + s.charges END AS bill_total
         FROM per_receipt p LEFT JOIN purchase_bill pb ON pb.goods_receipt_id = p.receipt_id
         LEFT JOIN LATERAL (
           SELECT COALESCE(sum(bl.discount_share), 0) AS discount, COALESCE(sum(bl.tax_share), 0) AS tax, COALESCE(sum(bl.charges_share), 0) AS charges
           FROM purchase_bill_line bl WHERE bl.purchase_bill_id = pb.id AND bl.goods_receipt_line_id IN (SELECT line_id FROM bought WHERE receipt_id = p.receipt_id)
         ) s ON true
       ), in_days AS (
         SELECT day, count(*) AS receipts, count(*) FILTER (WHERE unbilled) AS unbilled, sum(amount) AS items, sum(discount) AS discount,
                sum(tax) AS tax, sum(charges) AS charges, sum(bill_total) AS bill_total
         FROM receipt_figures GROUP BY day
       ), back_days AS (
         SELECT day, sum(return_value) AS back FROM returned GROUP BY day
       ), days AS (
         SELECT COALESCE(a.day, r.day) AS day, COALESCE(a.receipts, 0) AS receipts, COALESCE(a.unbilled, 0) AS unbilled, COALESCE(a.items, 0) AS items,
                COALESCE(a.discount, 0) AS discount, COALESCE(a.tax, 0) AS tax, COALESCE(a.charges, 0) AS charges,
                COALESCE(a.bill_total, 0) AS bill_total, COALESCE(r.back, 0) AS back
         FROM in_days a FULL JOIN back_days r ON r.day = a.day
       ), whole AS (
         SELECT count(*) AS receipts, count(*) FILTER (WHERE unbilled) AS unbilled, COALESCE(sum(amount), 0) AS items,
                COALESCE(sum(discount), 0) AS discount, COALESCE(sum(tax), 0) AS tax, COALESCE(sum(charges), 0) AS charges,
                COALESCE(sum(bill_total), 0) AS bill_total, (SELECT COALESCE(sum(return_value), 0) FROM returned) AS back,
                (SELECT count(DISTINCT return_id) FROM returned) AS returns
         FROM receipt_figures
       )
       SELECT (SELECT json_agg(json_build_object('day', to_char(d.day, 'YYYY-MM-DD'), ${figures('d')}) ORDER BY d.day) FROM days d) AS rows,
              (SELECT json_build_object(${figures('w')}, 'returns', w.returns) FROM whole w) AS totals`,
      await this.purchaseParams(query, auth),
    );
    const row = result.rows[0]!;
    return { rows: row.rows ?? [], totals: row.totals };
  }

  /** The average cost history over all items, newest first; `limit` + 1 rows are read. */
  private async historyRows(filters: CostHistoryFilters, cursor: readonly [string, string] | null, limit: number, auth: AuthContext): Promise<HistoryRow[]> {
    const scope = await this.scope(auth, filters.location_id);
    const result = await readerFor(this.pool).query<HistoryRow>(
      `SELECT ${COST_HISTORY_COLUMNS}, h.item_id, im.item_code, im.item_name, um.name AS base_uom, pb.bill_number::text AS bill_number,
              loc.id AS location_id, loc.name AS location_name, round(h.line_value / NULLIF(h.quantity, 0), 6)::text AS unit_rate, h.actor_id
       FROM ${COST_HISTORY_FROM}
       JOIN item_master im ON im.id = h.item_id JOIN uom_master um ON um.id = im.base_uom_id
       LEFT JOIN purchase_bill pb ON pb.goods_receipt_id = gr.id
       LEFT JOIN stock_location loc ON loc.id = COALESCE(prt.location_id, gr.location_id)
       WHERE h.branch_id = $1 AND ($2::text IS NULL OR im.item_name ILIKE $2 OR im.item_code ILIKE $2)
         AND ($3::uuid IS NULL OR loc.id = $3) AND ($4::uuid[] IS NULL OR loc.id = ANY($4::uuid[]))
         AND ($5::text IS NULL OR h.source = $5) AND ($6::text IS NULL OR h.actor_id = $6)
         AND ($7::date IS NULL OR h.created_at >= ($7::date::timestamp AT TIME ZONE 'Asia/Karachi'))
         AND ($8::date IS NULL OR h.created_at < (($8::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi'))
         AND ($9::timestamptz IS NULL OR (h.created_at, h.id) < ($9::timestamptz, $10::uuid))
       ORDER BY h.created_at DESC, h.id DESC LIMIT $11`,
      [auth.branchId, filters.search === undefined ? null : likePattern(filters.search), filters.location_id ?? null, scope, filters.source ?? null,
        filters.user_id ?? null, filters.date_from ?? null, filters.date_to ?? null, cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1],
    );
    return result.rows;
  }

  async costHistory(filters: CostHistoryFilters, cursor: readonly [string, string] | null, limit: number, withGrNumber: boolean, auth: AuthContext): Promise<Page<CostHistoryReportRow>> {
    return toPage(await this.historyRows(filters, cursor, limit, auth), limit, row => [row.created_at_text, row.id], row => ({
      id: row.id, created_at: row.created_at.toISOString(), source: row.source, item_id: row.item_id, item_code: row.item_code, item_name: row.item_name,
      base_uom: row.base_uom, receipt_id: row.receipt_id, receipt_date: row.receipt_date,
      ...(withGrNumber ? { gr_number: row.bill_number === null ? null : formatGrNumber(row.bill_number) } : {}),
      return_number: row.return_number === null ? null : formatReturnNumber(row.return_number), supplier_name: row.supplier_name,
      location_id: row.location_id, location_name: row.location_name, stock_before: row.stock_before, avg_before: row.avg_before, quantity: row.quantity,
      unit_rate: row.unit_rate, avg_after: row.avg_after, actor_id: row.actor_id, actor_name: row.actor_name,
    }));
  }

  /** Who appears in the history the caller may see (the user filter of the list). */
  async costHistoryUsers(auth: AuthContext): Promise<CostHistoryUser[]> {
    const scope = await this.scope(auth, undefined);
    const result = await readerFor(this.pool).query<CostHistoryUser>(
      `SELECT DISTINCT u.id::text AS id, u.display_name AS name, lower(u.display_name) AS sort_name
       FROM ${COST_HISTORY_FROM}
       WHERE h.branch_id = $1 AND u.id IS NOT NULL AND ($2::uuid[] IS NULL OR COALESCE(prt.location_id, gr.location_id) = ANY($2::uuid[]))
       ORDER BY sort_name, id`,
      [auth.branchId, scope],
    );
    return result.rows.map(row => ({ id: row.id, name: row.name }));
  }
}
