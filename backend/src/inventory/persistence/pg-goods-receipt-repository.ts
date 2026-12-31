import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import type { GoodsReceiptRepository } from '../application/goods-receipt-repository.js';
import type {
  GoodsReceipt, GoodsReceiptCounts, GoodsReceiptInput, GoodsReceiptLine, GoodsReceiptLineView, GoodsReceiptListQuery, GoodsReceiptSummary,
  GoodsReceiptView,
} from '../domain/goods-receipt.js';
import { karachiMonthStart } from '../domain/calendar-date.js';
import { likePattern, toPage, withoutCursorText, type Page } from '../domain/paging.js';
import type { PurchaseRecord } from '../domain/purchase-record.js';
import type { StockMovement } from '../domain/stock.js';
import { appendGoodsReceiptAudit } from './goods-receipt-audit.js';
import { appendPurchaseRecordAudit } from './purchase-record-audit.js';
import { appendStockMovementAudit } from './stock-audit.js';
import { assertPackBrandAndUnitActive } from './active-references.js';
import { withTransaction } from './transaction.js';
import {
  loadPurchaseOrderDetail, refreshPurchaseOrderAfterReceipt, selectPurchaseOrderHeader,
} from './pg-purchase-order-repository.js';
import type { PurchaseOrder } from '../domain/purchase-order.js';
import { lockStockPair } from './pair-lock.js';
import { applyReceiptLineCost, lockItemCosts } from './item-cost.js';
import { computeBill, loadReceiptBill, writeBill } from './purchase-bill.js';
import { checkPartsInDatabase } from './payment-parts.js';
import { formatGrNumber, invalidBill, ZERO_BILL, type PaymentStatus } from '../domain/purchase-bill.js';

/**
 * Business date for "not in the future" and "not before opening stock"
 * (ADR-0009 A-01): the restaurant operates in Pakistan, so a receipt entered
 * at 01:00 local time must count as that local day, not the previous UTC day.
 */
const BUSINESS_TIME_ZONE = 'Asia/Karachi';

const HEADER_COLUMNS = `gr.id, gr.supplier_id, gr.location_id, to_char(gr.receipt_date, 'YYYY-MM-DD') AS receipt_date, gr.supplier_bill_no, gr.purchase_order_id, gr.created_at`;
const LINE_COLUMNS = 'id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor, base_quantity, rate, purchase_record_id, stock_movement_id, purchase_order_line_id';

type HeaderRow = Omit<GoodsReceipt, 'created_at' | 'lines'> & { created_at: Date };
type SummaryRow = Omit<GoodsReceiptSummary, 'created_at' | 'gr_number' | 'bill_total' | 'payment_status'> & {
  created_at: Date; bill_number: string | null; bill_total: string | null; payment_status: PaymentStatus | null;
};
type TimestampRow<T> = Omit<T, 'created_at'> & { created_at: Date };

function iso<T extends { created_at: Date }>(row: T): Omit<T, 'created_at'> & { created_at: string } {
  return { ...row, created_at: row.created_at.toISOString() };
}

async function loadLines(client: Pool | PoolClient, receiptId: string): Promise<GoodsReceiptLine[]> {
  const result = await client.query<GoodsReceiptLine>(
    `SELECT ${LINE_COLUMNS} FROM goods_receipt_line WHERE goods_receipt_id = $1 ORDER BY line_no`, [receiptId],
  );
  return result.rows;
}

/**
 * ADR-0021 (A5): supplier, location, PO number and per-line item / brand /
 * pack names for API answers. Audit snapshots keep the plain receipt.
 */
async function withReceiptLabels(client: Pool | PoolClient, receipt: GoodsReceipt): Promise<GoodsReceiptView> {
  const header = await client.query<{ supplier_name: string; location_name: string; po_number: string | null }>(
    `SELECT sm.name AS supplier_name, sl.name AS location_name, po.po_number
     FROM supplier_master sm, stock_location sl LEFT JOIN purchase_order po ON po.id = $3
     WHERE sm.id = $1 AND sl.id = $2`,
    [receipt.supplier_id, receipt.location_id, receipt.purchase_order_id],
  );
  // Mahir 4.1 (5.5, B-2): the line's cost row; the service removes `cost` for callers without item.cost.view.
  // Mahir 4.3 (5.4): packs already returned. Mahir 4.2 (5.2): the line amount; `cost.unit_rate` is the landed unit cost of the history row (line_value ÷ quantity).
  const labels = await client.query<Omit<GoodsReceiptLineView, keyof GoodsReceiptLine | 'cost' | 'bill_shares'> & {
    id: string; unit_rate: string; avg_before: string | null; avg_after: string | null;
  }>(
    `SELECT l.id, im.item_code, im.item_name, bu.name AS base_uom, b.name AS brand_name, pu.name AS pack_uom_name,
            round(l.pack_quantity * l.rate, 6)::text AS amount,
            (SELECT COALESCE(sum(prl.pack_quantity), 0)::numeric(18,6) FROM purchase_return_line prl
             WHERE prl.goods_receipt_line_id = l.id)::text AS returned_pack_quantity,
            round(h.line_value / h.quantity, 6)::text AS unit_rate, h.avg_before::text AS avg_before,
            h.avg_after::text AS avg_after
     FROM goods_receipt_line l
     JOIN item_master im ON im.id = l.item_id
     JOIN uom_master bu ON bu.id = im.base_uom_id
     JOIN brand_master b ON b.id = l.brand_id
     JOIN pack_variant pv ON pv.id = l.pack_variant_id
     JOIN uom_master pu ON pu.id = pv.pack_uom_id
     LEFT JOIN item_cost_history h ON h.goods_receipt_line_id = l.id
     WHERE l.goods_receipt_id = $1`,
    [receipt.id],
  );
  const byLine = new Map(labels.rows.map(({ id, unit_rate, avg_before, avg_after, ...label }) => [id, {
    ...label, ...(avg_after === null ? {} : { cost: { unit_rate, avg_before, avg_after } }),
  }]));
  const names = header.rows[0];
  if (!names) throw new Error('Goods receipt references a missing supplier or location');
  // Mahir 4.2 (5.2, B-3): the bill, its files and the line shares; the service removes them without purchase.view.
  const billed = await loadReceiptBill(client, receipt.id);
  return {
    ...receipt,
    ...names,
    lines: receipt.lines.map(line => {
      const label = byLine.get(line.id);
      if (!label) throw new Error('Goods receipt line could not be labelled');
      const shares = billed?.shares.get(line.id);
      if (billed && !shares) throw new Error('Goods receipt line has no purchase bill line');
      return { ...line, ...label, ...(shares ? { bill_shares: shares } : {}) };
    }),
    ...(billed ? { bill: billed.bill } : {}),
  };
}

export class PgGoodsReceiptRepository implements GoodsReceiptRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: GoodsReceiptInput, auth: AuthContext, idempotencyKey?: string): Promise<GoodsReceiptView | null> {
    return withTransaction(this.pool, async (client) => {
      // Serialize retry keys before mutable PO/status checks. Mapping commits with receipt.
      const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      if (idempotencyKey !== undefined) {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [JSON.stringify(['receipt', auth.branchId, auth.userId, idempotencyKey])]);
        const previous = await client.query<{ request_hash: string; receipt_id: string }>(
          'SELECT request_hash, receipt_id FROM goods_receipt_request WHERE branch_id=$1 AND actor_id=$2 AND request_key=$3',
          [auth.branchId, auth.userId, idempotencyKey]);
        const saved = previous.rows[0];
        if (saved) {
          assertSameRequest(saved.request_hash, requestHash, 'Idempotency-Key was already used with a different receipt');
          const result = await client.query<HeaderRow>(
            `SELECT ${HEADER_COLUMNS} FROM goods_receipt gr JOIN stock_location sl ON sl.id=gr.location_id WHERE gr.id=$1 AND sl.branch_id=$2`, [saved.receipt_id, auth.branchId]);
          const row = result.rows[0];
          if (!row) throw new Error('Committed receipt request has no branch-visible receipt');
          return withReceiptLabels(client, { ...iso(row), lines: await loadLines(client, row.id) });
        }
      }
      // 1. Branch ownership first (404 before any other signal, nothing leaked).
      const location = await client.query<{ branch_id: string; active: boolean }>(
        'SELECT branch_id, active FROM stock_location WHERE id = $1 FOR SHARE', [input.location_id],
      );
      const locationRow = location.rows[0];
      if (!locationRow || locationRow.branch_id !== auth.branchId) return null;
      const itemIds = [...new Set(input.lines.map(l => l.item_id))].sort();
      // FOR SHARE (in id order, after the location): an item cannot be deactivated while this receipt is in flight.
      const items = await client.query<{ id: string; branch_id: string; active: boolean }>(
        'SELECT id, branch_id, active FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [itemIds],
      );
      const itemById = new Map(items.rows.map(r => [r.id, r]));
      if (itemIds.some(id => itemById.get(id)?.branch_id !== auth.branchId)) return null;

      // 1b. Optional Purchase Order link (ADR-0010 O-02). The PO row lock
      // serialises this receipt with other receipts, edits, cancel and close.
      const po = input.purchase_order_id === undefined
        ? null
        : await selectPurchaseOrderHeader(client, input.purchase_order_id, auth.branchId, true);
      let poBefore: PurchaseOrder | null = null;
      if (input.purchase_order_id !== undefined) {
        if (!po) throw new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Purchase order not found');
        if (po.status !== 'ISSUED' && po.status !== 'PARTIALLY_RECEIVED') {
          throw new AppError(409, 'PO_NOT_OPEN', `Purchase order ${po.po_number} is ${po.status} and cannot receive goods`);
        }
        if (po.supplier_id !== input.supplier_id) {
          throw new AppError(400, 'PO_SUPPLIER_MISMATCH', 'supplier_id must be the supplier of the purchase order');
        }
        poBefore = await loadPurchaseOrderDetail(client, po);
        const poLineById = new Map(poBefore.lines.map(l => [l.id, l]));
        input.lines.forEach((line, i) => {
          const poLine = line.purchase_order_line_id === undefined ? undefined : poLineById.get(line.purchase_order_line_id);
          if (!poLine || poLine.item_id !== line.item_id || poLine.brand_id !== line.brand_id || poLine.pack_variant_id !== line.pack_variant_id) {
            throw new AppError(400, 'PO_LINE_MISMATCH',
              `lines[${i}]: purchase_order_line_id must be a current line of this purchase order with the same item, brand and pack variant`);
          }
        });
      }

      // 2. Reference and status checks.
      if (!locationRow.active) throw new AppError(409, 'LOCATION_INACTIVE', 'Stock cannot be received into an inactive location');
      input.lines.forEach((line, i) => {
        if (!itemById.get(line.item_id)?.active) throw new AppError(409, 'ITEM_INACTIVE', `lines[${i}]: item is inactive`);
      });
      // ADR-0019 Q-037: an item that needs approval for a kitchen is received
      // at a store, never directly at a kitchen or a kitchen freezer (trigger backstop).
      const approvalAtKitchen = await client.query<{ line_no: number; item_id: string; item_code: string; item_name: string }>(
        `SELECT t.n::int AS line_no, im.id::text AS item_id, im.item_code, im.item_name
         FROM unnest($1::uuid[]) WITH ORDINALITY AS t(item_id, n) JOIN item_master im ON im.id = t.item_id
         WHERE im.needs_kitchen_approval AND inventory_kitchen_of($2::uuid) IS NOT NULL ORDER BY t.n`,
        [input.lines.map(l => l.item_id), input.location_id],
      );
      if (approvalAtKitchen.rows.length > 0) {
        throw new AppError(409, 'APPROVAL_REQUIRED',
          `${approvalAtKitchen.rows.map(r => r.item_name).join(', ')} needs approval for a kitchen: receive it at a store and send it from an approved demand`,
          { lines: approvalAtKitchen.rows });
      }
      const supplier = await client.query<{ active: boolean }>('SELECT active FROM supplier_master WHERE id = $1 FOR SHARE', [input.supplier_id]);
      if (!supplier.rows[0]) throw new AppError(400, 'INVALID_REFERENCE', 'supplier_id does not reference an existing supplier');
      if (!supplier.rows[0].active) throw new AppError(409, 'SUPPLIER_INACTIVE', 'Goods cannot be received from an inactive supplier');
      const packIds = [...new Set(input.lines.map(l => l.pack_variant_id))];
      const packs = await client.query<{ id: string; item_id: string; brand_id: string; conversion_factor: string; active: boolean }>(
        'SELECT id, item_id, brand_id, conversion_factor, active FROM pack_variant WHERE id = ANY($1::uuid[]) FOR SHARE', [packIds],
      );
      const packById = new Map(packs.rows.map(r => [r.id, r]));
      const factors = input.lines.map((line, i) => {
        const pack = packById.get(line.pack_variant_id);
        if (!pack || pack.item_id !== line.item_id || pack.brand_id !== line.brand_id) {
          throw new AppError(400, 'INVALID_REFERENCE', `lines[${i}]: pack_variant_id does not belong to the given item_id/brand_id combination`);
        }
        if (!pack.active) throw new AppError(409, 'PACK_VARIANT_INACTIVE', `lines[${i}]: pack variant is inactive`);
        return pack.conversion_factor;
      });
      await assertPackBrandAndUnitActive(client, input.lines.map(l => l.pack_variant_id), i => `lines[${i}]: `);

      // 3. Receipt date: not after today's business date.
      const dateCheck = await client.query<{ future: boolean }>(
        `SELECT $1::date > (now() AT TIME ZONE '${BUSINESS_TIME_ZONE}')::date AS future`, [input.receipt_date],
      );
      if (dateCheck.rows[0]?.future) throw new AppError(400, 'INVALID_RECEIPT_DATE', 'receipt_date cannot be in the future');
      if (po && input.receipt_date < po.order_date) {
        throw new AppError(409, 'RECEIPT_BEFORE_ORDER', `receipt_date is before the purchase order date (${po.order_date})`);
      }

      // 4. Base quantities, NUMERIC arithmetic in PostgreSQL (never JS floats).
      const quantities = await client.query<{ base: string; positive: boolean; fits: boolean }>(
        `SELECT round(p::numeric * c::numeric, 6)::text AS base,
                round(p::numeric * c::numeric, 6) > 0 AS positive,
                round(p::numeric * c::numeric, 6) < 1000000000000 AS fits
         FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS t(p, c, n) ORDER BY n`,
        [input.lines.map(l => l.pack_quantity), factors],
      );
      quantities.rows.forEach((q, i) => {
        if (!q.positive || !q.fits) throw new AppError(400, 'INVALID_QUANTITY', `lines[${i}]: base quantity must be greater than 0 and below 1,000,000,000,000`);
      });
      // Mahir 4.2 (B-1, D-2..D-4): the bill (line amounts, discount, shares, landed amounts, total), before any write.
      const bill = await computeBill(client, input.lines, input.bill ?? ZERO_BILL);
      // Mahir 10.4a (contract 2): the parts of the money given add up to it, each on an active account of the branch.
      const payments = input.bill?.payments ?? [];
      await checkPartsInDatabase(client, auth.branchId, bill.amount_paid, payments, invalidBill);

      // 5. Serialise against every other writer of these item+location pairs
      // (same advisory lock as S-04 and the ledger trigger), in a fixed order.
      for (const itemId of itemIds) {
        await lockStockPair(client, itemId, input.location_id);
      }
      // Mahir 4.1 (B-1): the items' average costs, after the pair locks, in item id order.
      await lockItemCosts(client, itemIds);
      const openings = await client.query<{ item_id: string; opening_date: string }>(
        `SELECT item_id, to_char((created_at AT TIME ZONE '${BUSINESS_TIME_ZONE}')::date, 'YYYY-MM-DD') AS opening_date
         FROM stock_movement WHERE location_id = $1 AND item_id = ANY($2::uuid[]) AND movement_type = 'OPENING'`,
        [input.location_id, itemIds],
      );
      for (const opening of openings.rows) {
        if (input.receipt_date < opening.opening_date) {
          throw new AppError(409, 'RECEIPT_BEFORE_OPENING', `receipt_date is before the opening stock date (${opening.opening_date}) for item ${opening.item_id}`);
        }
      }

      // 6. Write header, then per line: purchase record + stock movement + line, each audited.
      const header = await client.query<HeaderRow>(
        `INSERT INTO goods_receipt AS gr (id, supplier_id, location_id, receipt_date, supplier_bill_no, purchase_order_id)
         VALUES ($1, $2, $3, $4::date, $5, $6) RETURNING ${HEADER_COLUMNS}`,
        [randomUUID(), input.supplier_id, input.location_id, input.receipt_date, input.supplier_bill_no ?? null, input.purchase_order_id ?? null],
      );
      const headerRow = header.rows[0];
      if (!headerRow) throw new Error('Goods receipt insert did not return a record');
      const lines: GoodsReceiptLine[] = [];
      for (const [i, line] of input.lines.entries()) {
        const pr = await client.query<TimestampRow<PurchaseRecord>>(
          `INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date)
           RETURNING id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, to_char(purchase_date, 'YYYY-MM-DD') AS purchase_date, created_at`,
          [randomUUID(), input.supplier_id, line.item_id, line.brand_id, line.pack_variant_id, line.pack_quantity, line.rate, input.receipt_date],
        );
        const purchaseRecord = iso(pr.rows[0]!) as PurchaseRecord;
        await appendPurchaseRecordAudit(client, auth, purchaseRecord);
        const mv = await client.query<TimestampRow<StockMovement>>(
          `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason)
           VALUES ($1, $2, $3, 'RECEIPT', $4, NULL)
           RETURNING id, item_id, location_id, movement_type, quantity_delta, reason, created_at`,
          [randomUUID(), line.item_id, input.location_id, quantities.rows[i]!.base],
        );
        const movement = iso(mv.rows[0]!) as StockMovement;
        await appendStockMovementAudit(client, auth, movement);
        const saved = await client.query<GoodsReceiptLine>(
          `INSERT INTO goods_receipt_line (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id,
             pack_quantity, conversion_factor, base_quantity, rate, purchase_record_id, stock_movement_id, purchase_order_line_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING ${LINE_COLUMNS}`,
          [randomUUID(), headerRow.id, i + 1, line.item_id, line.brand_id, line.pack_variant_id,
            line.pack_quantity, factors[i], quantities.rows[i]!.base, line.rate, purchaseRecord.id, movement.id,
            line.purchase_order_line_id ?? null],
        );
        const savedLine = saved.rows[0]!;
        // Mahir 4.1 (D-2, B-1): the item's weighted average cost, line by line in line order;
        // Mahir 4.2 (B-2, D-4): from the line's landed amount (discount and charges in, tax out; PKQ-118).
        await applyReceiptLineCost(client, auth, savedLine, bill.lines[i]!.landed_amount);
        lines.push(savedLine);
      }
      const receipt: GoodsReceipt = { ...iso(headerRow), lines };
      // Mahir 4.2 (B-3): the GR number and the bill with its lines, in this transaction.
      const saved = await writeBill(client, auth, receipt.id, input.supplier_id, input.receipt_date, lines, bill, payments);
      if (po && poBefore) await refreshPurchaseOrderAfterReceipt(client, po, poBefore, receipt.id, auth);
      await appendGoodsReceiptAudit(client, auth, receipt, { id: saved.id, gr_number: formatGrNumber(saved.bill_number), ...bill, payments: saved.payments });
      if (idempotencyKey !== undefined) {
        await client.query('INSERT INTO goods_receipt_request (branch_id, actor_id, request_key, request_hash, receipt_id) VALUES ($1,$2,$3,$4,$5)',
          [auth.branchId, auth.userId, idempotencyKey, requestHash, receipt.id]);
      }
      return withReceiptLabels(client, receipt);
    });
  }

  async list(query: GoodsReceiptListQuery, auth: AuthContext): Promise<Page<GoodsReceiptSummary>> {
    const limit = query.limit;
    const cursor = query.cursor ?? null;
    const result = await this.pool.query<SummaryRow & { created_at_text: string }>(
      `SELECT ${HEADER_COLUMNS}, gr.created_at::text AS created_at_text, sm.name AS supplier_name, sl.name AS location_name, po.po_number,
              (SELECT count(*) FROM goods_receipt_line l WHERE l.goods_receipt_id = gr.id)::int AS line_count,
              pb.bill_number::text AS bill_number, pb.bill_total::text AS bill_total, pb.payment_status
       FROM goods_receipt gr
       JOIN stock_location sl ON sl.id = gr.location_id
       JOIN supplier_master sm ON sm.id = gr.supplier_id
       LEFT JOIN purchase_order po ON po.id = gr.purchase_order_id
       LEFT JOIN purchase_bill pb ON pb.goods_receipt_id = gr.id
       WHERE sl.branch_id = $1
         AND ($2::uuid IS NULL OR gr.supplier_id = $2) AND ($3::uuid IS NULL OR gr.location_id = $3)
         AND ($4::uuid IS NULL OR gr.purchase_order_id = $4)
         AND ($5::date IS NULL OR gr.receipt_date >= $5::date) AND ($6::date IS NULL OR gr.receipt_date <= $6::date)
         AND ($7::text IS NULL OR sm.name ILIKE $7 OR gr.supplier_bill_no ILIKE $7 OR po.po_number ILIKE $7)
         AND ($8::date IS NULL OR (gr.receipt_date, gr.created_at, gr.id) < ($8::date, $9::timestamptz, $10::uuid))
         AND ($12::text IS NULL OR ($12 = 'po') = (gr.purchase_order_id IS NOT NULL))
       ORDER BY gr.receipt_date DESC, gr.created_at DESC, gr.id DESC
       LIMIT $11`,
      [
        auth.branchId, query.supplier_id ?? null, query.location_id ?? null, query.purchase_order_id ?? null,
        query.date_from ?? null, query.date_to ?? null, query.search ? likePattern(query.search) : null,
        cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, limit === undefined ? null : limit + 1,
        query.origin ?? null,
      ],
    );
    // Mahir 4.2 (5.2): gr_number, bill_total and payment_status when the receipt has a bill (the service keeps them for purchase.view).
    const map = (row: (typeof result.rows)[number]): GoodsReceiptSummary => {
      const { bill_number: billNumber, bill_total: billTotal, payment_status: paymentStatus, ...rest } = iso(withoutCursorText(row));
      return billNumber === null || billTotal === null || paymentStatus === null
        ? rest
        : { ...rest, gr_number: formatGrNumber(billNumber), bill_total: billTotal, payment_status: paymentStatus };
    };
    if (limit === undefined) return { rows: result.rows.map(map), next_cursor: null };
    return toPage(result.rows, limit, row => [row.receipt_date, row.created_at_text, row.id], map);
  }

  /** `now`: test seam for the Asia/Karachi month boundary of `this_month`. */
  async counts(auth: AuthContext, now: Date = new Date()): Promise<GoodsReceiptCounts> {
    const result = await this.pool.query<{
      total: number; this_month: number; against_po: number; suppliers: number;
      latest_date: string | null; latest_supplier: string | null;
    }>(
      `WITH mine AS (
         SELECT gr.* FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id WHERE sl.branch_id = $1
       )
       SELECT count(*)::int AS total,
              count(*) FILTER (WHERE receipt_date >= $2::date)::int AS this_month,
              count(purchase_order_id)::int AS against_po,
              count(DISTINCT supplier_id)::int AS suppliers,
              (SELECT m.receipt_date::text FROM mine m ORDER BY m.receipt_date DESC, m.created_at DESC, m.id DESC LIMIT 1) AS latest_date,
              (SELECT sm.name FROM mine m JOIN supplier_master sm ON sm.id = m.supplier_id
                ORDER BY m.receipt_date DESC, m.created_at DESC, m.id DESC LIMIT 1) AS latest_supplier
       FROM mine`,
      [auth.branchId, karachiMonthStart(now)],
    );
    const row = result.rows[0]!;
    return {
      total: row.total,
      this_month: row.this_month,
      against_po: row.against_po,
      suppliers: row.suppliers,
      latest: row.latest_date && row.latest_supplier ? { receipt_date: row.latest_date, supplier_name: row.latest_supplier } : null,
    };
  }

  async get(id: string, auth: AuthContext): Promise<GoodsReceiptView | null> {
    const result = await this.pool.query<HeaderRow>(
      `SELECT ${HEADER_COLUMNS} FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id
       WHERE gr.id = $1 AND sl.branch_id = $2`,
      [id, auth.branchId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return withReceiptLabels(this.pool, { ...iso(row), lines: await loadLines(this.pool, row.id) });
  }
}
