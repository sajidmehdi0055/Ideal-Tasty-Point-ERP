import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import type { PurchaseDemandRepository } from '../application/purchase-demand-repository.js';
import { likePattern, toPage, type Page } from '../domain/paging.js';
import {
  demandNumberOf, formatDemandNumber, invalidDemand, type DemandItemLevels, type PurchaseDemandInput, type PurchaseDemandLineView,
  type PurchaseDemandListQuery, type PurchaseDemandRow, type PurchaseDemandStatus, type PurchaseDemandSummary, type PurchaseDemandView,
} from '../domain/purchase-demand.js';
import type { PurchaseOrderLineInput } from '../domain/purchase-order.js';
import { assertPackBrandAndUnitActive } from './active-references.js';
import { itemLevelsCtes } from './item-cost.js';
import { nextDocNumber } from './purchase-bill.js';
import { readerFor, withTransaction } from './transaction.js';

/**
 * Mahir parity slice 4.3 (docs/engineering/mahir-4.3-purchase-demand-return-contract.md B-1, B-2, D-1..D-7): purchase
 * demands, their rejections and cancel, and the demand-line links written inside the one PO create transaction.
 * Progress (ordered / rejected / open) is the view purchase_demand_line_progress; the status is DEMAND_STATUS_SQL.
 */
type Db = Pick<PoolClient, 'query'>;

/** D-7: the derived status over the per-demand counts (one definition for list, summary and detail). */
const DEMAND_STATUS_SQL = (cancelled: string, ordered: string, rejected: string, open: string) => `CASE
  WHEN ${cancelled} THEN 'CANCELLED'
  WHEN ${ordered} = 0 AND ${rejected} = 0 THEN 'OPEN'
  WHEN ${open} > 0 THEN 'PARTLY_ORDERED'
  WHEN ${rejected} = 0 THEN 'ORDERED'
  WHEN ${ordered} = 0 THEN 'REJECTED'
  ELSE 'CLOSED' END`;

/** One row per demand of branch $1 (and `extra` SQL conditions) with its counts and status. */
const DEMAND_ROWS = (extra = '') => `
  SELECT pd.id, pd.demand_number, pd.created_at, pd.created_at::text AS created_at_text, pd.created_role, pd.needed_by, pd.location_id,
         pd.created_by,
         count(*)::int AS line_count,
         count(*) FILTER (WHERE p.ordered_base > 0)::int AS ordered_lines,
         count(*) FILTER (WHERE p.rejected_base > 0)::int AS rejected_lines,
         count(*) FILTER (WHERE p.open_base > 0)::int AS open_lines,
         ${DEMAND_STATUS_SQL('EXISTS (SELECT 1 FROM purchase_demand_cancel c WHERE c.purchase_demand_id = pd.id)',
    'count(*) FILTER (WHERE p.ordered_base > 0)', 'count(*) FILTER (WHERE p.rejected_base > 0)', 'count(*) FILTER (WHERE p.open_base > 0)')} AS status
  FROM purchase_demand pd JOIN purchase_demand_line_progress p ON p.purchase_demand_id = pd.id
  WHERE pd.branch_id = $1${extra}
  GROUP BY pd.id`;

/** The demand lock (migration 202612310370 section 5): cancel, rejection and links take it, in demand id order. */
async function lockDemands(client: Db, demandIds: readonly string[]): Promise<void> {
  for (const id of [...new Set(demandIds)].sort()) await client.query('SELECT inventory_lock_purchase_demand($1::uuid)', [id]);
}

async function appendDemandAudit(client: Db, auth: AuthContext, demandId: string, action: 'CREATE' | 'CANCEL' | 'REJECT',
  after: unknown, demandLineId: string | null = null): Promise<void> {
  await client.query(
    `INSERT INTO purchase_demand_audit (id, purchase_demand_id, branch_id, actor_id, action, demand_line_id, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [randomUUID(), demandId, auth.branchId, auth.userId, action, demandLineId, JSON.stringify(after)],
  );
}

interface HeaderRow {
  id: string; demand_number: string; status: PurchaseDemandStatus; location_id: string; location_name: string; needed_by: string | null;
  note: string | null; created_by: string; created_by_name: string | null; created_role: string; created_at: Date;
  cancel_reason: string | null; cancel_by_name: string | null; cancel_at: Date | null;
}

interface LineRow {
  id: string; line_no: number; item_id: string; item_code: string; item_name: string; base_uom: string;
  brand_id: string | null; brand_name: string | null; pack_variant_id: string | null; pack_uom_name: string | null; pack_active: boolean | null;
  quantity: string; conversion_factor: string; quantity_base: string; note: string | null;
  ordered_base: string; rejected_base: string; open_base: string; open_packs: string | null;
  store_stock: string; reorder_qty: string | null; suggested_qty: string | null;
  lp_supplier_id: string | null; lp_supplier_name: string | null; lp_brand_id: string | null; lp_brand_name: string | null;
  lp_pack_variant_id: string | null; lp_pack_uom_name: string | null; lp_conversion_factor: string | null; lp_pack_active: boolean | null;
  lp_rate: string | null;
}

/** The detail (5.1) of a demand of the branch, every optional field filled; null when missing / other branch. */
export async function loadDemandView(db: Db, id: string, branchId: string): Promise<PurchaseDemandView | null> {
  const header = (await db.query<HeaderRow>(
    `WITH d AS (${DEMAND_ROWS(' AND pd.id = $2')})
     SELECT d.id, d.demand_number::text AS demand_number, d.status, d.location_id, sl.name AS location_name,
            to_char(d.needed_by, 'YYYY-MM-DD') AS needed_by, pd.note, d.created_by, u.display_name AS created_by_name, d.created_role,
            d.created_at, c.reason AS cancel_reason, cu.display_name AS cancel_by_name, c.created_at AS cancel_at
     FROM d JOIN purchase_demand pd ON pd.id = d.id JOIN stock_location sl ON sl.id = d.location_id
     LEFT JOIN app_user u ON u.id = d.created_by
     LEFT JOIN purchase_demand_cancel c ON c.purchase_demand_id = d.id LEFT JOIN app_user cu ON cu.id = c.cancelled_by`,
    [branchId, id],
  )).rows[0];
  if (!header) return null;
  const lines = (await db.query<LineRow>(
    `WITH base AS (
       SELECT im.id, im.alert_qty, im.reorder_qty, im.max_qty, im.default_price FROM item_master im
       WHERE im.id IN (SELECT item_id FROM purchase_demand_line WHERE purchase_demand_id = $2)
     ), ${itemLevelsCtes('$1')}
     SELECT l.id, l.line_no, l.item_id, im.item_code, im.item_name, bu.name AS base_uom, l.brand_id, b.name AS brand_name,
            l.pack_variant_id, pu.name AS pack_uom_name, pv.active AS pack_active, l.quantity::text AS quantity,
            l.conversion_factor::text AS conversion_factor, l.quantity_base::text AS quantity_base, l.note,
            p.ordered_base::text AS ordered_base, p.rejected_base::text AS rejected_base, p.open_base::text AS open_base,
            CASE WHEN l.pack_variant_id IS NULL THEN NULL ELSE round(p.open_base / l.conversion_factor, 6)::text END AS open_packs,
            lv.store_stock::text AS store_stock, im.reorder_qty::text AS reorder_qty, lv.suggested_qty::text AS suggested_qty,
            CASE WHEN sup.active THEN pr.supplier_id END AS lp_supplier_id, CASE WHEN sup.active THEN sup.name END AS lp_supplier_name,
            pr.brand_id AS lp_brand_id, lb.name AS lp_brand_name, pr.pack_variant_id AS lp_pack_variant_id, lpu.name AS lp_pack_uom_name,
            lpv.conversion_factor::text AS lp_conversion_factor, lpv.active AS lp_pack_active, pr.rate::text AS lp_rate
     FROM purchase_demand_line l
     JOIN purchase_demand_line_progress p ON p.demand_line_id = l.id
     JOIN item_master im ON im.id = l.item_id JOIN uom_master bu ON bu.id = im.base_uom_id
     LEFT JOIN brand_master b ON b.id = l.brand_id
     LEFT JOIN pack_variant pv ON pv.id = l.pack_variant_id LEFT JOIN uom_master pu ON pu.id = pv.pack_uom_id
     JOIN levels lv ON lv.item_id = l.item_id
     LEFT JOIN purchase_record pr ON pr.id = lv.last_purchase_record_id
     LEFT JOIN supplier_master sup ON sup.id = pr.supplier_id
     LEFT JOIN brand_master lb ON lb.id = pr.brand_id
     LEFT JOIN pack_variant lpv ON lpv.id = pr.pack_variant_id LEFT JOIN uom_master lpu ON lpu.id = lpv.pack_uom_id
     WHERE l.purchase_demand_id = $2
     ORDER BY l.line_no`,
    [branchId, id],
  )).rows;
  const rejections = (await db.query<{ demand_line_id: string; quantity_base: string; reason: string; by_name: string | null; at: Date }>(
    `SELECT x.demand_line_id, x.rejected_quantity_base::text AS quantity_base, x.reason, u.display_name AS by_name, x.created_at AS at
     FROM purchase_demand_line_rejection x JOIN purchase_demand_line l ON l.id = x.demand_line_id LEFT JOIN app_user u ON u.id = x.rejected_by
     WHERE l.purchase_demand_id = $1 ORDER BY x.created_at, x.id`, [id],
  )).rows;
  const links = (await db.query<{ demand_line_id: string; po_id: string; po_number: string; po_status: string; quantity_base: string }>(
    `SELECT k.demand_line_id, po.id AS po_id, po.po_number, po.status AS po_status, k.quantity_base::text AS quantity_base
     FROM purchase_demand_order_link k JOIN purchase_demand_line l ON l.id = k.demand_line_id JOIN purchase_order po ON po.id = k.purchase_order_id
     WHERE l.purchase_demand_id = $1 ORDER BY k.created_at, k.id`, [id],
  )).rows;
  const viewLines: PurchaseDemandLineView[] = lines.map(row => ({
    id: row.id, line_no: row.line_no,
    item: { id: row.item_id, item_code: row.item_code, item_name: row.item_name, base_uom: row.base_uom },
    brand: row.brand_id === null ? null : { id: row.brand_id, name: row.brand_name! },
    pack: row.pack_variant_id === null ? null
      : { id: row.pack_variant_id, pack_uom_name: row.pack_uom_name!, conversion_factor: row.conversion_factor, active: row.pack_active! },
    quantity: row.quantity, unit_label: row.pack_uom_name ?? row.base_uom, conversion_factor: row.conversion_factor,
    quantity_base: row.quantity_base, note: row.note,
    ordered_base: row.ordered_base, rejected_base: row.rejected_base, open_base: row.open_base, open_packs: row.open_packs,
    rejections: rejections.filter(r => r.demand_line_id === row.id)
      .map(r => ({ quantity_base: r.quantity_base, reason: r.reason, by_name: r.by_name, at: r.at.toISOString() })),
    links: links.filter(k => k.demand_line_id === row.id)
      .map(k => ({ po_id: k.po_id, po_number: k.po_number, po_status: k.po_status, quantity_base: k.quantity_base })),
    levels: { store_stock: row.store_stock, reorder_qty: row.reorder_qty, suggested_qty: row.suggested_qty },
    last_supplier: row.lp_supplier_id === null ? null : { id: row.lp_supplier_id, name: row.lp_supplier_name! },
    last_pack: row.lp_pack_variant_id === null ? null : {
      brand_id: row.lp_brand_id!, brand_name: row.lp_brand_name!, pack_variant_id: row.lp_pack_variant_id,
      pack_uom_name: row.lp_pack_uom_name!, conversion_factor: row.lp_conversion_factor!, active: row.lp_pack_active!,
    },
    last_rate: row.lp_rate,
  }));
  return {
    id: header.id, demand_number: formatDemandNumber(header.demand_number), status: header.status,
    location: { id: header.location_id, name: header.location_name }, needed_by: header.needed_by, note: header.note,
    created_by: header.created_by, created_by_name: header.created_by_name, created_role: header.created_role,
    created_at: header.created_at.toISOString(),
    cancel: header.cancel_reason === null ? null
      : { reason: header.cancel_reason, by_name: header.cancel_by_name, at: header.cancel_at!.toISOString() },
    lines: viewLines,
  };
}

export interface DemandLinkRef { line_no: number; demand_number: string; demand_line_id: string; quantity_base: string }

/** 5.2: the demand lines a PO's lines cover (PO line no order), for the PO view and its CREATE audit. */
export async function loadDemandLinks(db: Db, purchaseOrderId: string): Promise<DemandLinkRef[]> {
  const result = await db.query<Omit<DemandLinkRef, 'demand_number'> & { demand_number: string }>(
    `SELECT pol.line_no, pd.demand_number::text AS demand_number, k.demand_line_id, k.quantity_base::text AS quantity_base
     FROM purchase_demand_order_link k JOIN purchase_order_line pol ON pol.id = k.purchase_order_line_id
     JOIN purchase_demand_line l ON l.id = k.demand_line_id JOIN purchase_demand pd ON pd.id = l.purchase_demand_id
     WHERE k.purchase_order_id = $1 ORDER BY pol.line_no, k.created_at, k.id`, [purchaseOrderId],
  );
  return result.rows.map(row => ({ ...row, demand_number: formatDemandNumber(row.demand_number) }));
}

/**
 * B-2 / D-4 / D-5, inside the PO create transaction after its lines: each PO line's base quantity (ordered packs ×
 * the pack's factor) is spread over its demand lines in the given order up to each open remainder, the last one
 * taking any excess. Any refusal throws (the whole PO rolls back): 404 DEMAND_LINE_NOT_FOUND, 409 DEMAND_CANCELLED,
 * 400 DEMAND_LINE_ITEM_MISMATCH, 409 DEMAND_LINE_NOT_OPEN, 400 DEMAND_LINE_NOT_COVERED (the PO line's quantity runs
 * out before this demand line). Returns the links written (empty when no line names a demand line).
 */
export async function linkDemandLines(client: PoolClient, auth: AuthContext, purchaseOrderId: string,
  inputLines: readonly PurchaseOrderLineInput[]): Promise<DemandLinkRef[]> {
  const wanted = inputLines.flatMap((line, i) => (line.demand_line_ids ?? []).map(id => ({ index: i, id: id.toLowerCase(), item_id: line.item_id })));
  if (wanted.length === 0) return [];
  const found = new Map((await client.query<{ id: string; purchase_demand_id: string; item_id: string }>(
    'SELECT id, purchase_demand_id, item_id FROM purchase_demand_line WHERE id = ANY($1::uuid[]) AND branch_id = $2',
    [wanted.map(w => w.id), auth.branchId],
  )).rows.map(row => [row.id, row]));
  for (const w of wanted) {
    const line = found.get(w.id);
    if (!line) throw new AppError(404, 'DEMAND_LINE_NOT_FOUND', `lines[${w.index}]: demand line not found`, { demand_line_id: w.id });
    if (line.item_id !== w.item_id) {
      throw new AppError(400, 'DEMAND_LINE_ITEM_MISMATCH', `lines[${w.index}]: the demand line is for another item`, { demand_line_id: w.id });
    }
  }
  await lockDemands(client, [...found.values()].map(line => line.purchase_demand_id));
  const cancelled = (await client.query<{ id: string }>(
    `SELECT l.id FROM purchase_demand_line l JOIN purchase_demand_cancel c ON c.purchase_demand_id = l.purchase_demand_id
     WHERE l.id = ANY($1::uuid[]) ORDER BY l.id LIMIT 1`, [wanted.map(w => w.id)],
  )).rows[0];
  if (cancelled) throw new AppError(409, 'DEMAND_CANCELLED', 'The demand of this line was cancelled', { demand_line_id: cancelled.id });
  // The spread, NUMERIC in PostgreSQL, per PO line (revision 1, line no = index + 1), under the demand locks.
  const spread = (await client.query<{ n: number; po_line_id: string; demand_line_id: string; quantity_base: string; is_open: boolean; covered: boolean }>(
    `WITH w AS (
       SELECT t.po_line_no::int AS po_line_no, t.demand_line_id, t.n::int AS n
       FROM unnest($2::int[], $3::uuid[]) WITH ORDINALITY AS t(po_line_no, demand_line_id, n)
     ), x AS (
       SELECT w.n, w.po_line_no, w.demand_line_id, pol.id AS po_line_id, p.open_base,
              round(pol.ordered_quantity * pv.conversion_factor, 6) AS po_base,
              COALESCE(sum(p.open_base) OVER (PARTITION BY w.po_line_no ORDER BY w.n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before,
              w.n = max(w.n) OVER (PARTITION BY w.po_line_no) AS last
       FROM w JOIN purchase_order_line pol ON pol.purchase_order_id = $1 AND pol.revision = 1 AND pol.line_no = w.po_line_no
       JOIN pack_variant pv ON pv.id = pol.pack_variant_id
       JOIN purchase_demand_line_progress p ON p.demand_line_id = w.demand_line_id
     ), q AS (
       SELECT x.*, CASE WHEN last THEN greatest(po_base - before, 0) ELSE least(open_base, greatest(po_base - before, 0)) END AS quantity FROM x
     )
     SELECT n, po_line_id, demand_line_id, quantity::text AS quantity_base, open_base > 0 AS is_open, quantity > 0 AS covered
     FROM q ORDER BY n`,
    [purchaseOrderId, wanted.map(w => w.index + 1), wanted.map(w => w.id)],
  )).rows;
  if (spread.length !== wanted.length) throw new Error('Demand link spread did not return every demand line');
  for (const row of spread) {
    if (!row.is_open) {
      throw new AppError(409, 'DEMAND_LINE_NOT_OPEN', 'Nothing of this demand line is open any more', { demand_line_id: row.demand_line_id });
    }
    if (!row.covered) {
      throw new AppError(400, 'DEMAND_LINE_NOT_COVERED', 'The purchase order line quantity runs out before this demand line; raise it or remove the demand line',
        { demand_line_id: row.demand_line_id });
    }
  }
  await client.query(
    `INSERT INTO purchase_demand_order_link (id, demand_line_id, branch_id, purchase_order_id, purchase_order_line_id, quantity_base, created_by)
     SELECT gen_random_uuid(), t.demand_line_id, $1, $2, t.po_line_id, t.q, $3
     FROM unnest($4::uuid[], $5::uuid[], $6::numeric[]) WITH ORDINALITY AS t(demand_line_id, po_line_id, q, n) ORDER BY t.n`,
    [auth.branchId, purchaseOrderId, auth.userId, spread.map(r => r.demand_line_id), spread.map(r => r.po_line_id), spread.map(r => r.quantity_base)],
  );
  return loadDemandLinks(client, purchaseOrderId);
}

/** The text columns of a demand list row (cursor text kept for toPage). */
type ListRow = Omit<PurchaseDemandRow, 'created_at' | 'demand_number' | 'po_numbers'> & {
  created_at: Date; created_at_text: string; demand_number: string; po_numbers: string[] | null;
};

export class PgPurchaseDemandRepository implements PurchaseDemandRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: PurchaseDemandInput, auth: AuthContext, requestKey: string, requestHash: string): Promise<PurchaseDemandView | null> {
    return withTransaction(this.pool, async client => {
      // Serialise retries of the same key before any check; the request row is the demand itself.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))',
        [JSON.stringify(['purchase_demand', auth.branchId, auth.userId, requestKey])]);
      const previous = (await client.query<{ id: string; request_hash: string }>(
        'SELECT id, request_hash FROM purchase_demand WHERE branch_id = $1 AND created_by = $2 AND request_key = $3',
        [auth.branchId, auth.userId, requestKey],
      )).rows[0];
      if (previous) {
        assertSameRequest(previous.request_hash, requestHash, 'Idempotency-Key was already used with a different demand');
        return loadDemandView(client, previous.id, auth.branchId);
      }
      // 1. Branch ownership first (404 before any other signal).
      const location = (await client.query<{ branch_id: string; active: boolean; store: boolean }>(
        `SELECT l.branch_id, l.active, (l.location_type = 'STORE' OR (l.location_type = 'FREEZER' AND p.location_type = 'STORE')) AS store
         FROM stock_location l LEFT JOIN stock_location p ON p.id = l.parent_id WHERE l.id = $1 FOR SHARE OF l`, [input.location_id],
      )).rows[0];
      if (!location || location.branch_id !== auth.branchId) return null;
      const itemIds = [...new Set(input.lines.map(l => l.item_id))].sort();
      const items = new Map((await client.query<{ id: string; branch_id: string; active: boolean }>(
        'SELECT id, branch_id, active FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [itemIds],
      )).rows.map(row => [row.id, row]));
      if (itemIds.some(id => items.get(id)?.branch_id !== auth.branchId)) return null;
      // 2. Reference and status checks.
      if (!location.store) throw invalidDemand('LOCATION_NOT_STORE');
      if (!location.active) throw new AppError(409, 'LOCATION_INACTIVE', 'A demand cannot be written for an inactive location');
      input.lines.forEach((line, i) => {
        if (!items.get(line.item_id)!.active) throw invalidDemand('ITEM_INACTIVE', { line_index: i, item_id: line.item_id });
      });
      const packIds = [...new Set(input.lines.flatMap(l => (l.pack_variant_id ? [l.pack_variant_id] : [])))];
      const packs = new Map((await client.query<{ id: string; item_id: string; brand_id: string; conversion_factor: string; active: boolean }>(
        'SELECT id, item_id, brand_id, conversion_factor::text AS conversion_factor, active FROM pack_variant WHERE id = ANY($1::uuid[]) FOR SHARE',
        [packIds],
      )).rows.map(row => [row.id, row]));
      const facts = input.lines.map((line, i) => {
        if (!line.pack_variant_id) return { brand_id: null, factor: '1' };
        const pack = packs.get(line.pack_variant_id);
        if (!pack || pack.item_id !== line.item_id) throw invalidDemand('PACK_NOT_OF_ITEM', { line_index: i, pack_variant_id: line.pack_variant_id });
        if (!pack.active) throw invalidDemand('PACK_INACTIVE', { line_index: i, pack_variant_id: line.pack_variant_id });
        return { brand_id: pack.brand_id, factor: pack.conversion_factor };
      });
      const withPacks = input.lines.flatMap((line, i) => (line.pack_variant_id ? [{ id: line.pack_variant_id, i }] : []));
      await assertPackBrandAndUnitActive(client, withPacks.map(p => p.id), i => `lines[${withPacks[i]!.i}]: `);
      // 3. Base quantities, NUMERIC in PostgreSQL.
      const quantities = (await client.query<{ base: string; ok: boolean }>(
        `SELECT round(q::numeric * f::numeric, 6)::text AS base, round(q::numeric * f::numeric, 6) BETWEEN 0.000001 AND 999999999999.999999 AS ok
         FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS t(q, f, n) ORDER BY n`,
        [input.lines.map(l => l.quantity), facts.map(f => f.factor)],
      )).rows;
      quantities.forEach((q, i) => {
        if (!q.ok) throw new AppError(400, 'INVALID_QUANTITY', `lines[${i}]: base quantity must be greater than 0 and below 1,000,000,000,000`);
      });
      // 4. Number, header, lines, audit.
      const number = await nextDocNumber(client, auth.branchId, 'PURCHASE_DEMAND');
      const id = randomUUID();
      await client.query(
        `INSERT INTO purchase_demand (id, branch_id, demand_number, location_id, needed_by, note, created_by, request_key, request_hash)
         VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9)`,
        [id, auth.branchId, number, input.location_id, input.needed_by ?? null, input.note ?? null, auth.userId, requestKey, requestHash],
      );
      await client.query(
        `INSERT INTO purchase_demand_line (id, purchase_demand_id, branch_id, line_no, item_id, brand_id, pack_variant_id, quantity,
           conversion_factor, quantity_base, note)
         SELECT gen_random_uuid(), $1, $2, t.n, t.item_id, t.brand_id, t.pack_id, t.q, t.f, t.base, t.note
         FROM unnest($3::uuid[], $4::uuid[], $5::uuid[], $6::numeric[], $7::numeric[], $8::numeric[], $9::text[])
           WITH ORDINALITY AS t(item_id, brand_id, pack_id, q, f, base, note, n)`,
        [id, auth.branchId, input.lines.map(l => l.item_id), facts.map(f => f.brand_id), input.lines.map(l => l.pack_variant_id ?? null),
          input.lines.map(l => l.quantity), facts.map(f => f.factor), quantities.map(q => q.base), input.lines.map(l => l.note ?? null)],
      );
      const view = (await loadDemandView(client, id, auth.branchId))!;
      await appendDemandAudit(client, auth, id, 'CREATE', { ...input, demand_number: view.demand_number, lines: view.lines.map(l => ({
        id: l.id, line_no: l.line_no, item_id: l.item.id, brand_id: l.brand?.id ?? null, pack_variant_id: l.pack?.id ?? null, quantity: l.quantity,
        conversion_factor: l.conversion_factor, quantity_base: l.quantity_base, note: l.note,
      })) });
      return view;
    });
  }

  async list(query: PurchaseDemandListQuery, auth: AuthContext): Promise<Page<PurchaseDemandRow>> {
    const params: unknown[] = [auth.branchId];
    const at = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    const conditions: string[] = [];
    if (query.status) conditions.push(`d.status = ANY(${at(query.status)}::text[])`);
    if (query.date_from) conditions.push(`d.created_at >= (${at(query.date_from)}::date::timestamp AT TIME ZONE 'Asia/Karachi')`);
    if (query.date_to) conditions.push(`d.created_at < ((${at(query.date_to)}::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi')`);
    if (query.search) {
      const pattern = at(likePattern(query.search));
      const number = demandNumberOf(query.search);
      conditions.push(`(EXISTS (SELECT 1 FROM purchase_demand_line l JOIN item_master im ON im.id = l.item_id WHERE l.purchase_demand_id = d.id
        AND (im.item_name ILIKE ${pattern} OR im.item_code ILIKE ${pattern}))${number === null ? '' : ` OR d.demand_number = ${at(number)}::bigint`})`);
    }
    if (query.cursor) conditions.push(`(d.created_at, d.id) < (${at(query.cursor[0])}::timestamptz, ${at(query.cursor[1])}::uuid)`);
    const limit = query.limit;
    const result = await readerFor(this.pool).query<ListRow>(
      `WITH d AS (${DEMAND_ROWS()})
       SELECT d.id, d.demand_number::text AS demand_number, d.created_at, d.created_at_text, u.display_name AS created_by_name, d.created_role,
              sl.name AS location_name, to_char(d.needed_by, 'YYYY-MM-DD') AS needed_by, d.line_count, d.status, d.ordered_lines,
              d.rejected_lines, d.open_lines,
              (SELECT array_agg(DISTINCT po.po_number ORDER BY po.po_number) FROM purchase_demand_order_link k
               JOIN purchase_demand_line l ON l.id = k.demand_line_id JOIN purchase_order po ON po.id = k.purchase_order_id
               WHERE l.purchase_demand_id = d.id AND po.status <> 'CANCELLED') AS po_numbers
       FROM d JOIN stock_location sl ON sl.id = d.location_id LEFT JOIN app_user u ON u.id = d.created_by
       ${conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY d.created_at DESC, d.id DESC
       ${limit === undefined ? '' : `LIMIT ${at(limit + 1)}`}`,
      params,
    );
    const map = (row: ListRow): PurchaseDemandRow => {
      const { created_at_text: _cursor, ...rest } = row;
      void _cursor;
      return { ...rest, demand_number: formatDemandNumber(row.demand_number), created_at: row.created_at.toISOString(), po_numbers: row.po_numbers ?? [] };
    };
    if (limit === undefined) return { rows: result.rows.map(map), next_cursor: null };
    return toPage(result.rows, limit, row => [row.created_at_text, row.id], map);
  }

  async summary(auth: AuthContext): Promise<PurchaseDemandSummary> {
    const result = await readerFor(this.pool).query<PurchaseDemandSummary>(
      `WITH d AS (${DEMAND_ROWS()})
       SELECT count(*) FILTER (WHERE status = 'OPEN')::int AS open, count(*) FILTER (WHERE status = 'PARTLY_ORDERED')::int AS partly_ordered FROM d`,
      [auth.branchId],
    );
    return result.rows[0]!;
  }

  get(id: string, auth: AuthContext): Promise<PurchaseDemandView | null> {
    return loadDemandView(readerFor(this.pool), id, auth.branchId);
  }

  async cancel(id: string, reason: string, auth: AuthContext, anyDemand: boolean): Promise<PurchaseDemandView | null> {
    return withTransaction(this.pool, async client => {
      const demand = (await client.query<{ created_by: string }>(
        'SELECT created_by FROM purchase_demand WHERE id = $1 AND branch_id = $2', [id, auth.branchId])).rows[0];
      if (!demand) return null;
      if (!anyDemand && demand.created_by !== auth.userId) {
        throw new AppError(403, 'FORBIDDEN', 'Only the writer of this demand, or an Owner or Manager, can cancel it');
      }
      await lockDemands(client, [id]);
      const before = (await loadDemandView(client, id, auth.branchId))!;
      if (before.status !== 'OPEN') {
        throw new AppError(409, 'DEMAND_NOT_CANCELLABLE', `Demand ${before.demand_number} is ${before.status}; only a demand with nothing ordered or rejected can be cancelled`);
      }
      await client.query('INSERT INTO purchase_demand_cancel (purchase_demand_id, branch_id, reason, cancelled_by) VALUES ($1, $2, $3, $4)',
        [id, auth.branchId, reason, auth.userId]);
      const after = (await loadDemandView(client, id, auth.branchId))!;
      await appendDemandAudit(client, auth, id, 'CANCEL', { reason, status: after.status });
      return after;
    });
  }

  async reject(id: string, lineId: string, reason: string, auth: AuthContext): Promise<PurchaseDemandView | null> {
    return withTransaction(this.pool, async client => {
      const demand = (await client.query<{ id: string }>('SELECT id FROM purchase_demand WHERE id = $1 AND branch_id = $2', [id, auth.branchId])).rows[0];
      if (!demand) return null;
      if (!(await client.query('SELECT 1 FROM purchase_demand_line WHERE id = $1 AND purchase_demand_id = $2', [lineId, id])).rows[0]) {
        throw new AppError(404, 'DEMAND_LINE_NOT_FOUND', 'Demand line not found');
      }
      await lockDemands(client, [id]);
      const before = (await loadDemandView(client, id, auth.branchId))!;
      if (before.status === 'CANCELLED') throw new AppError(409, 'DEMAND_CANCELLED', `Demand ${before.demand_number} was cancelled`);
      // Compared as NUMERIC in PostgreSQL, under the demand lock.
      const open = (await client.query<{ is_open: boolean }>(
        'SELECT open_base > 0 AS is_open FROM purchase_demand_line_progress WHERE demand_line_id = $1', [lineId])).rows[0];
      if (!open?.is_open) {
        throw new AppError(409, 'DEMAND_LINE_NOT_OPEN', 'Nothing of this demand line is open any more', { demand_line_id: lineId });
      }
      const saved = (await client.query<{ rejected_quantity_base: string }>(
        `INSERT INTO purchase_demand_line_rejection (id, demand_line_id, branch_id, reason, rejected_by) VALUES ($1, $2, $3, $4, $5)
         RETURNING rejected_quantity_base::text AS rejected_quantity_base`,
        [randomUUID(), lineId, auth.branchId, reason, auth.userId],
      )).rows[0]!;
      const after = (await loadDemandView(client, id, auth.branchId))!;
      await appendDemandAudit(client, auth, id, 'REJECT', { reason, rejected_quantity_base: saved.rejected_quantity_base, status: after.status }, lineId);
      return after;
    });
  }

  async itemLevels(itemIds: string[], auth: AuthContext): Promise<DemandItemLevels[]> {
    const result = await readerFor(this.pool).query<DemandItemLevels>(
      `WITH base AS (
         SELECT im.id, im.alert_qty, im.reorder_qty, im.max_qty, im.default_price FROM item_master im
         WHERE im.id = ANY($2::uuid[]) AND im.branch_id = $1
       ), ${itemLevelsCtes('$1')}
       SELECT lv.item_id, um.name AS base_uom, lv.store_stock::text AS store_stock, lv.reorder_qty::text AS reorder_qty,
              lv.suggested_qty::text AS suggested_qty
       FROM levels lv JOIN item_master im ON im.id = lv.item_id JOIN uom_master um ON um.id = im.base_uom_id
       ORDER BY array_position($2::uuid[], lv.item_id)`,
      [auth.branchId, itemIds],
    );
    return result.rows;
  }
}
