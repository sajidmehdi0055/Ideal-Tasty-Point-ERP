import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { likePattern, toPage, type Page } from '../domain/paging.js';
import { formatGrNumber } from '../domain/purchase-bill.js';
import { formatReturnNumber } from '../domain/purchase-return.js';
import type {
  CostHistoryFilters, CostHistoryReportRow, CostHistoryUser, StockValueLine, StockValueQuery, StockValueSummary,
} from '../domain/stock-reports.js';
import { COST_HISTORY_COLUMNS, COST_HISTORY_FROM } from './cost-history-sql.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { readerFor } from './transaction.js';

type HistoryRow = Omit<CostHistoryReportRow, 'created_at' | 'gr_number'> & { created_at: Date; created_at_text: string; bill_number: string | null };

/** Mahir 6.1 reads (docs/engineering/mahir-6.1-stock-value-contract.md). No lock, no write. */
export class PgStockReportRepository {
  constructor(private readonly pool: Pool) {}

  /** The caller's location set (null = the whole branch); an unknown or foreign location filter is 404. */
  private async scope(auth: AuthContext, locationId: string | undefined): Promise<string[] | null> {
    const db = readerFor(this.pool);
    const scope = await allowedLocationIds(db as Pool, auth);
    if (locationId !== undefined) {
      const found = await db.query('SELECT 1 FROM stock_location WHERE id = $1 AND branch_id = $2', [locationId, auth.branchId]);
      if (found.rowCount === 0 || (scope !== null && !scope.includes(locationId))) throw new AppError(404, 'LOCATION_NOT_FOUND', 'Location not found');
    }
    return scope;
  }

  /**
   * D-1..D-6: the lines and their summary in one statement (one snapshot), so the totals always belong to the lines.
   * `before` null = now. `max` + 1 lines are read at most; the caller refuses more than `max`.
   */
  async stockValue(query: StockValueQuery, before: Date | null, max: number, auth: AuthContext): Promise<{ lines: StockValueLine[]; summary: StockValueSummary }> {
    const scope = await this.scope(auth, query.location_id);
    const average = before === null
      ? '(SELECT ic.avg_cost FROM item_cost ic WHERE ic.item_id = im.id)'
      : `(SELECT h.avg_after FROM item_cost_history h WHERE h.branch_id = $1 AND h.item_id = im.id AND h.created_at < $8
          ORDER BY h.created_at DESC, h.id DESC LIMIT 1)`;
    const result = await readerFor(this.pool).query<{ lines: StockValueLine[] | null; summary: StockValueSummary }>(
      `WITH items AS (
         SELECT im.id, im.item_code, im.item_name, cat.name AS category_name, um.name AS base_uom, im.default_price, ${average} AS avg_cost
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
         SELECT tl.item_id, t.from_location_id, t.to_location_id, sum(tl.sent_quantity) AS quantity
         FROM stock_transfer t JOIN stock_transfer_line tl ON tl.stock_transfer_id = t.id
         WHERE tl.item_id IN (SELECT id FROM items) AND $5::uuid IS NULL AND $6::uuid[] IS NULL
           AND CASE WHEN $8::timestamptz IS NULL THEN t.status = 'SENT'
                    ELSE t.created_at < $8 AND (t.status = 'SENT' OR t.updated_at >= $8) END
         GROUP BY tl.item_id, t.from_location_id, t.to_location_id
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
