import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { PurchaseRecordRepository } from '../application/purchase-record-repository.js';
import { likePattern, toPage, withoutCursorText, type Page } from '../domain/paging.js';
import type {
  PurchaseListQuery, PurchaseRecord, PurchaseRecordInput, PurchaseRecordView, PurchaseSummary, RateComparisonQuery,
  RateComparisonResult, SupplierRateBreakdownEntry,
} from '../domain/purchase-record.js';
import { appendPurchaseRecordAudit } from './purchase-record-audit.js';
import { assertPackBrandAndUnitActive } from './active-references.js';
import { AGREED_IN_FORCE, KARACHI_TODAY } from './pg-supplier-price-repository.js';
import { readerFor, withTransaction } from './transaction.js';

// purchase_date is formatted server-side via to_char(...) rather than left to
// node-postgres's default DATE parsing, to avoid any local-timezone-shift
// ambiguity around midnight -- the API boundary always sees the exact plain
// calendar date that was stored.
const INSERT_RETURNING_COLUMNS =
  `id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, to_char(purchase_date, 'YYYY-MM-DD') AS purchase_date, created_at`;
const LIST_COLUMNS =
  `pr.id, pr.supplier_id, pr.item_id, pr.brand_id, pr.pack_variant_id, pr.quantity, pr.rate, to_char(pr.purchase_date, 'YYYY-MM-DD') AS purchase_date, pr.created_at`;
/** Display fields (ADR-0021 D-01.2): one request per screen, no lookups. */
const VIEW_COLUMNS = `${LIST_COLUMNS}, pr.created_at::text AS created_at_text,
  sm.name AS supplier_name, im.item_code, im.item_name, bu.name AS base_uom, b.name AS brand_name,
  pu.name AS pack_uom_name, pv.conversion_factor`;
const VIEW_FROM = `purchase_record pr
  JOIN item_master im ON im.id = pr.item_id
  JOIN uom_master bu ON bu.id = im.base_uom_id
  JOIN supplier_master sm ON sm.id = pr.supplier_id
  JOIN brand_master b ON b.id = pr.brand_id
  JOIN pack_variant pv ON pv.id = pr.pack_variant_id
  JOIN uom_master pu ON pu.id = pv.pack_uom_id`;

const FOREIGN_KEY_VIOLATION = '23503';

type PurchaseRecordRow = Omit<PurchaseRecord, 'created_at'> & { created_at: Date };
type PurchaseViewRow = Omit<PurchaseRecordView, 'created_at'> & { created_at: Date; created_at_text: string };

function toView(viewRow: PurchaseViewRow): PurchaseRecordView {
  const { created_at, ...row } = withoutCursorText(viewRow);
  return { ...row, created_at: created_at.toISOString() };
}

function toPurchaseRecord(row: PurchaseRecordRow): PurchaseRecord {
  return { ...row, created_at: row.created_at.toISOString() };
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

export class PgPurchaseRecordRepository implements PurchaseRecordRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: PurchaseRecordInput, auth: AuthContext): Promise<PurchaseRecordView | null> {
    try {
      return await withTransaction(this.pool, async (client) => {
        // Purchase Record carries no branch_id of its own; branch ownership is
        // enforced here via the referenced item, exactly like Pack Variant.
        const itemCheck = await client.query<{ branch_id: string; active: boolean }>(
          'SELECT branch_id, active FROM item_master WHERE id = $1 FOR SHARE',
          [input.item_id],
        );
        const itemRow = itemCheck.rows[0];
        if (!itemRow || itemRow.branch_id !== auth.branchId) return null;

        // The referenced pack variant must actually belong to the given
        // item_id + brand_id combination -- this is a business-rule check,
        // not merely a foreign key, so it is validated in application code.
        const packVariantCheck = await client.query<{ item_id: string; brand_id: string; active: boolean }>(
          'SELECT item_id, brand_id, active FROM pack_variant WHERE id = $1 FOR SHARE',
          [input.pack_variant_id],
        );
        const packVariantRow = packVariantCheck.rows[0];
        if (!packVariantRow || packVariantRow.item_id !== input.item_id || packVariantRow.brand_id !== input.brand_id) {
          throw new AppError(400, 'INVALID_REFERENCE', 'pack_variant_id does not belong to the given item_id/brand_id combination');
        }

        // ADR-0016 D-02: a new purchase record may not use an inactive
        // supplier, item, pack variant, brand or pack unit.
        const supplierCheck = await client.query<{ active: boolean }>(
          'SELECT active FROM supplier_master WHERE id = $1 FOR SHARE', [input.supplier_id],
        );
        const supplierRow = supplierCheck.rows[0];
        if (!supplierRow) throw new AppError(400, 'INVALID_REFERENCE', 'supplier_id does not reference an existing supplier');
        if (!supplierRow.active) throw new AppError(409, 'SUPPLIER_INACTIVE', 'A purchase cannot be recorded with an inactive supplier');
        if (!itemRow.active) throw new AppError(409, 'ITEM_INACTIVE', 'A purchase cannot be recorded for an inactive item');
        if (!packVariantRow.active) throw new AppError(409, 'PACK_VARIANT_INACTIVE', 'A purchase cannot be recorded with an inactive pack variant');
        await assertPackBrandAndUnitActive(client, [input.pack_variant_id]);

        const result = await client.query<PurchaseRecordRow>(
          `INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date) RETURNING ${INSERT_RETURNING_COLUMNS}`,
          [randomUUID(), input.supplier_id, input.item_id, input.brand_id, input.pack_variant_id, input.quantity, input.rate, input.purchase_date],
        );
        const row = result.rows[0];
        if (!row) throw new Error('Purchase record insert did not return a record');
        const record = toPurchaseRecord(row);
        await appendPurchaseRecordAudit(client, auth, record);
        // The saved row with its display fields, so the screen inserts it without a reload (ADR-0021 D-01.1).
        const view = await client.query<PurchaseViewRow>(`SELECT ${VIEW_COLUMNS} FROM ${VIEW_FROM} WHERE pr.id = $1`, [record.id]);
        return toView(view.rows[0]!);
      });
    } catch (error) {
      if (hasCode(error, FOREIGN_KEY_VIOLATION)) {
        throw new AppError(400, 'INVALID_REFERENCE', 'supplier_id, brand_id or pack_variant_id does not reference an existing row');
      }
      throw error;
    }
  }

  async list(query: Omit<PurchaseListQuery, 'summary'>, auth: AuthContext): Promise<Page<PurchaseRecordView>> {
    const limit = query.limit;
    const cursor = query.cursor ?? null;
    const result = await readerFor(this.pool).query<PurchaseViewRow>(
      `SELECT ${VIEW_COLUMNS}
       FROM ${VIEW_FROM}
       WHERE im.branch_id = $1
         AND ($2::uuid IS NULL OR pr.supplier_id = $2) AND ($3::uuid IS NULL OR pr.item_id = $3)
         AND ($4::date IS NULL OR pr.purchase_date >= $4::date) AND ($5::date IS NULL OR pr.purchase_date <= $5::date)
         AND ($6::text IS NULL OR im.item_name ILIKE $6 OR im.item_code ILIKE $6 OR sm.name ILIKE $6
              OR b.name ILIKE $6 OR pu.name ILIKE $6)
         AND ($7::date IS NULL OR (pr.purchase_date, pr.created_at, pr.id) < ($7::date, $8::timestamptz, $9::uuid))
       ORDER BY pr.purchase_date DESC, pr.created_at DESC, pr.id DESC
       LIMIT $10`,
      [
        auth.branchId, query.supplier_id ?? null, query.item_id ?? null, query.date_from ?? null, query.date_to ?? null,
        query.search ? likePattern(query.search) : null,
        cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, limit === undefined ? null : limit + 1,
      ],
    );
    if (limit === undefined) return { rows: result.rows.map(toView), next_cursor: null };
    return toPage(result.rows, limit, row => [row.purchase_date, row.created_at_text, row.id], toView);
  }

  async summary(auth: AuthContext): Promise<PurchaseSummary> {
    const result = await readerFor(this.pool).query<{
      record_count: number; item_count: number; pack_variant_count: number; supplier_count: number;
      latest_date: string | null; latest_rate: string | null;
    }>(
      `SELECT count(*)::int AS record_count, count(DISTINCT pr.item_id)::int AS item_count,
              count(DISTINCT pr.pack_variant_id)::int AS pack_variant_count, count(DISTINCT pr.supplier_id)::int AS supplier_count,
              (array_agg(to_char(pr.purchase_date, 'YYYY-MM-DD') ORDER BY pr.purchase_date DESC, pr.created_at DESC, pr.id DESC))[1] AS latest_date,
              (array_agg(pr.rate::text ORDER BY pr.purchase_date DESC, pr.created_at DESC, pr.id DESC))[1] AS latest_rate
       FROM purchase_record pr JOIN item_master im ON im.id = pr.item_id
       WHERE im.branch_id = $1`,
      [auth.branchId],
    );
    const row = result.rows[0]!;
    return {
      record_count: row.record_count, item_count: row.item_count,
      pack_variant_count: row.pack_variant_count, supplier_count: row.supplier_count,
      latest: row.latest_date !== null && row.latest_rate !== null ? { purchase_date: row.latest_date, rate: row.latest_rate } : null,
    };
  }

  async getRateComparison(query: RateComparisonQuery, auth: AuthContext, withAgreed = false): Promise<RateComparisonResult | null> {
    const itemCheck = await this.pool.query<{ branch_id: string }>(
      'SELECT branch_id FROM item_master WHERE id = $1',
      [query.item_id],
    );
    const itemRow = itemCheck.rows[0];
    if (!itemRow || itemRow.branch_id !== auth.branchId) return null;

    const packVariantCheck = await this.pool.query<{ item_id: string; brand_id: string; conversion_factor: string }>(
      'SELECT item_id, brand_id, conversion_factor FROM pack_variant WHERE id = $1',
      [query.pack_variant_id],
    );
    const packVariantRow = packVariantCheck.rows[0];
    if (!packVariantRow || packVariantRow.item_id !== query.item_id || packVariantRow.brand_id !== query.brand_id) {
      throw new AppError(400, 'INVALID_REFERENCE', 'pack_variant_id does not belong to the given item_id/brand_id combination');
    }

    const recentResult = await this.pool.query<{ rate: string }>(
      `SELECT rate FROM purchase_record
       WHERE item_id = $1 AND brand_id = $2 AND pack_variant_id = $3
       ORDER BY purchase_date DESC, created_at DESC
       LIMIT 3`,
      [query.item_id, query.brand_id, query.pack_variant_id],
    );
    const recentRates = recentResult.rows.map(r => r.rate);
    const currentRate = recentRates[0] ?? null;
    const previousRate = recentRates[1] ?? null;

    let averageRateLast3: string | null = null;
    if (recentRates.length > 0) {
      // Averages the same last-(up to 3) window as above, computed in
      // PostgreSQL with NUMERIC arithmetic (never JS float) end to end.
      const avgResult = await this.pool.query<{ avg_rate: string }>(
        `SELECT round(avg(rate), 6)::text AS avg_rate FROM (
           SELECT rate FROM purchase_record
           WHERE item_id = $1 AND brand_id = $2 AND pack_variant_id = $3
           ORDER BY purchase_date DESC, created_at DESC
           LIMIT 3
         ) recent`,
        [query.item_id, query.brand_id, query.pack_variant_id],
      );
      averageRateLast3 = avgResult.rows[0]?.avg_rate ?? null;
    }

    let currentRatePerBaseUom: string | null = null;
    if (currentRate !== null) {
      const perBaseResult = await this.pool.query<{ per_base: string }>(
        'SELECT round($1::numeric / $2::numeric, 6)::text AS per_base',
        [currentRate, packVariantRow.conversion_factor],
      );
      currentRatePerBaseUom = perBaseResult.rows[0]?.per_base ?? null;
    }

    let percentageChange: string | null = null;
    if (currentRate !== null && previousRate !== null && Number(previousRate) !== 0) {
      const pctResult = await this.pool.query<{ pct: string }>(
        'SELECT round((($1::numeric - $2::numeric) / $2::numeric) * 100, 6)::text AS pct',
        [currentRate, previousRate],
      );
      percentageChange = pctResult.rows[0]?.pct ?? null;
    }

    // Mahir 4.4 Part B (contract 4, D-8): the one breakdown query; the dates filter only it. With `withAgreed`: the
    // agreed rate in force today (supplier_price_period, AGREED_IN_FORCE) and the suppliers that have one but no purchase.
    const breakdownResult = await this.pool.query<{
      supplier_id: string; supplier_name: string; purchase_count: number; latest_rate: string | null; average_rate: string | null;
      min_rate: string | null; max_rate: string | null; last_purchase_date: string | null; agreed_rate: string | null;
    }>(
      `WITH bought AS (
         SELECT pr.supplier_id, count(pr.id)::int AS purchase_count,
                (array_agg(pr.rate ORDER BY pr.purchase_date DESC, pr.created_at DESC))[1] AS latest_rate,
                round(avg(pr.rate), 6) AS average_rate, min(pr.rate) AS min_rate, max(pr.rate) AS max_rate, max(pr.purchase_date) AS last_purchase_date
         FROM purchase_record pr
         WHERE pr.item_id = $1 AND pr.brand_id = $2 AND pr.pack_variant_id = $3
           AND ($4::date IS NULL OR pr.purchase_date >= $4::date) AND ($5::date IS NULL OR pr.purchase_date <= $5::date)
         GROUP BY pr.supplier_id),
       agreed AS (
         SELECT p.supplier_id, p.rate FROM supplier_price_period p
         WHERE $6::boolean AND p.branch_id = $7 AND p.pack_variant_id = $3 AND ${AGREED_IN_FORCE('p', KARACHI_TODAY)} AND p.rate IS NOT NULL)
       SELECT s.id AS supplier_id, s.name AS supplier_name, COALESCE(b.purchase_count, 0) AS purchase_count, b.latest_rate::text AS latest_rate,
              b.average_rate::text AS average_rate, b.min_rate::text AS min_rate, b.max_rate::text AS max_rate,
              to_char(b.last_purchase_date, 'YYYY-MM-DD') AS last_purchase_date, a.rate::text AS agreed_rate
       FROM bought b FULL JOIN agreed a ON a.supplier_id = b.supplier_id
       JOIN supplier_master s ON s.id = COALESCE(b.supplier_id, a.supplier_id)
       ORDER BY b.latest_rate ASC NULLS LAST, s.name, s.id`,
      [query.item_id, query.brand_id, query.pack_variant_id, query.date_from ?? null, query.date_to ?? null, withAgreed, auth.branchId],
    );

    const supplierBreakdown: SupplierRateBreakdownEntry[] = breakdownResult.rows.map(({ agreed_rate: agreedRate, ...entry }) =>
      (withAgreed ? { ...entry, agreed_rate: agreedRate } : entry));

    return {
      item_id: query.item_id,
      brand_id: query.brand_id,
      pack_variant_id: query.pack_variant_id,
      records_considered: recentRates.length,
      current_rate: currentRate,
      previous_rate: previousRate,
      average_rate_last_3: averageRateLast3,
      current_rate_per_base_uom: currentRatePerBaseUom,
      percentage_change: percentageChange,
      supplier_breakdown: supplierBreakdown,
    };
  }
}
