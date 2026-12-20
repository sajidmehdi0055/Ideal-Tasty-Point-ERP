import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import type { PurchaseReturnRepository } from '../application/purchase-return-repository.js';
import type { Page } from '../domain/paging.js';
import { formatGrNumber } from '../domain/purchase-bill.js';
import {
  formatReturnNumber, invalidReturn, type PurchaseReturnDraft, type PurchaseReturnInput, type PurchaseReturnListQuery, type PurchaseReturnRow,
  type PurchaseReturnSummary, type PurchaseReturnView,
} from '../domain/purchase-return.js';
import { applyItemCostChange, lockItemCosts } from './item-cost.js';
import { refuseShortOutflow } from './outflow-stock.js';
import { lockStockPairs } from './pair-lock.js';
import { nextDocNumber } from './purchase-bill.js';
import { computeReturn, listPurchaseReturns, purchaseReturnSummary } from './purchase-return.js';
import { appendMovement } from './stock-audit.js';
import { readerFor, withTransaction } from './transaction.js';

/**
 * Mahir parity slice 4.3 (docs/engineering/mahir-4.3-purchase-demand-return-contract.md B-4, D-8..D-14, 5.3): goods
 * of a saved receipt sent back to its supplier, in one transaction: per-receipt-line locks → value and cost from the
 * bill lines (computeReturn) → stock check under the pair locks (never below zero, D-9) → RT number → header,
 * PURCHASE_RETURN movements, lines → item cost per line (the one cost function) → audit. The PO is not touched (D-14).
 */
type Db = Pick<PoolClient, 'query'>;

/**
 * O-3: a receipt saved before 4.2 has no bill to read a value from. PKQ-148 asked 2026-12-20, answer pending; runs on the
 * recommended 'Nahi' (DEFAULT).
 */
const receiptHasNoBill = () => new AppError(409, 'RECEIPT_HAS_NO_BILL',
  'This receipt was saved before purchase bills existed; its goods cannot be returned here because there is no bill value to return');

interface ReceiptRow {
  id: string; supplier_id: string; supplier_name: string; location_id: string; location_name: string; receipt_date: string;
  supplier_bill_no: string | null; bill_id: string | null; bill_number: string | null; bill_total: string | null; amount_paid: string | null;
  net_balance: string | null;
}

/** The receipt of the branch with its bill (null fields: no bill); null when missing / other branch. */
async function receiptOfBranch(db: Db, receiptId: string, branchId: string): Promise<ReceiptRow | null> {
  const result = await db.query<ReceiptRow>(
    `SELECT gr.id, gr.supplier_id, sm.name AS supplier_name, gr.location_id, sl.name AS location_name,
            to_char(gr.receipt_date, 'YYYY-MM-DD') AS receipt_date, gr.supplier_bill_no, b.id AS bill_id, b.bill_number::text AS bill_number,
            b.bill_total::text AS bill_total, b.amount_paid::text AS amount_paid,
            (b.balance - COALESCE((SELECT sum(r.return_value) FROM purchase_return r WHERE r.purchase_bill_id = b.id), 0))::numeric(18,2)::text AS net_balance
     FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id JOIN supplier_master sm ON sm.id = gr.supplier_id
     LEFT JOIN purchase_bill b ON b.goods_receipt_id = gr.id
     WHERE gr.id = $1 AND sl.branch_id = $2`,
    [receiptId, branchId],
  );
  return result.rows[0] ?? null;
}

const LABELS_FROM = `JOIN item_master im ON im.id = gl.item_id JOIN uom_master bu ON bu.id = im.base_uom_id
  JOIN brand_master br ON br.id = gl.brand_id JOIN pack_variant pv ON pv.id = gl.pack_variant_id JOIN uom_master pu ON pu.id = pv.pack_uom_id`;
const LABELS = `im.item_code, im.item_name, bu.name AS base_uom, gl.brand_id, br.name AS brand_name, gl.pack_variant_id,
  pu.name AS pack_uom_name, gl.conversion_factor::text AS conversion_factor`;
interface LabelColumns {
  item_id: string; item_code: string; item_name: string; base_uom: string; brand_id: string; brand_name: string; pack_variant_id: string;
  pack_uom_name: string; conversion_factor: string;
}
const labelled = (row: LabelColumns) => ({
  item: { id: row.item_id, item_code: row.item_code, item_name: row.item_name, base_uom: row.base_uom },
  brand: { id: row.brand_id, name: row.brand_name },
  pack: { id: row.pack_variant_id, pack_uom_name: row.pack_uom_name, conversion_factor: row.conversion_factor },
});

/** 5.3: a return of the branch with its lines, cost (removed by the service without item.cost.view) and the bill's net after it. */
export async function loadReturnView(db: Db, id: string, branchId: string): Promise<PurchaseReturnView | null> {
  const header = (await db.query<{
    id: string; return_number: string; return_date: string; goods_receipt_id: string; receipt_date: string; supplier_bill_no: string | null;
    bill_number: string; supplier_id: string; supplier_name: string; location_id: string; location_name: string; goods_amount: string;
    discount_amount: string; tax_amount: string; return_value: string; bill_net_balance_after: string; created_by_name: string | null;
    created_role: string; created_at: Date;
  }>(
    `SELECT r.id, r.return_number::text AS return_number, to_char(r.return_date, 'YYYY-MM-DD') AS return_date, r.goods_receipt_id,
            to_char(gr.receipt_date, 'YYYY-MM-DD') AS receipt_date, gr.supplier_bill_no, b.bill_number::text AS bill_number,
            r.supplier_id, sm.name AS supplier_name, r.location_id, sl.name AS location_name, r.goods_amount::text AS goods_amount,
            r.discount_amount::text AS discount_amount, r.tax_amount::text AS tax_amount, r.return_value::text AS return_value,
            (b.balance - (SELECT sum(o.return_value) FROM purchase_return o WHERE o.purchase_bill_id = b.id AND o.return_number <= r.return_number))
              ::numeric(18,2)::text AS bill_net_balance_after,
            u.display_name AS created_by_name, r.created_role, r.created_at
     FROM purchase_return r JOIN goods_receipt gr ON gr.id = r.goods_receipt_id JOIN purchase_bill b ON b.id = r.purchase_bill_id
     JOIN supplier_master sm ON sm.id = r.supplier_id JOIN stock_location sl ON sl.id = r.location_id LEFT JOIN app_user u ON u.id = r.created_by
     WHERE r.id = $1 AND r.branch_id = $2`,
    [id, branchId],
  )).rows[0];
  if (!header) return null;
  const lines = (await db.query<LabelColumns & {
    id: string; line_no: number; goods_receipt_line_id: string; pack_quantity: string; base_quantity: string; goods_amount: string;
    discount_amount: string; tax_amount: string; return_value: string; reason: string; cost_value: string; avg_before: string | null; avg_after: string;
  }>(
    `SELECT l.id, l.line_no, l.goods_receipt_line_id, l.item_id, ${LABELS}, l.pack_quantity::text AS pack_quantity,
            l.base_quantity::text AS base_quantity, l.goods_amount::text AS goods_amount, l.discount_amount::text AS discount_amount,
            l.tax_amount::text AS tax_amount, l.return_value::text AS return_value, l.reason, l.cost_value::text AS cost_value,
            h.avg_before::text AS avg_before, h.avg_after::text AS avg_after
     FROM purchase_return_line l JOIN goods_receipt_line gl ON gl.id = l.goods_receipt_line_id ${LABELS_FROM}
     JOIN item_cost_history h ON h.purchase_return_line_id = l.id
     WHERE l.purchase_return_id = $1 ORDER BY l.line_no`,
    [id],
  )).rows;
  return {
    id: header.id, return_number: formatReturnNumber(header.return_number), return_date: header.return_date,
    receipt: { id: header.goods_receipt_id, gr_number: formatGrNumber(header.bill_number), receipt_date: header.receipt_date, supplier_bill_no: header.supplier_bill_no },
    supplier: { id: header.supplier_id, name: header.supplier_name }, location: { id: header.location_id, name: header.location_name },
    lines: lines.map(row => ({
      id: row.id, line_no: row.line_no, goods_receipt_line_id: row.goods_receipt_line_id, ...labelled(row),
      pack_quantity: row.pack_quantity, base_quantity: row.base_quantity, goods_amount: row.goods_amount, discount_amount: row.discount_amount,
      tax_amount: row.tax_amount, return_value: row.return_value, reason: row.reason,
      cost: { cost_value: row.cost_value, avg_before: row.avg_before, avg_after: row.avg_after },
    })),
    goods_amount: header.goods_amount, discount_amount: header.discount_amount, tax_amount: header.tax_amount, return_value: header.return_value,
    bill_net_balance_after: header.bill_net_balance_after, created_by_name: header.created_by_name, created_role: header.created_role,
    created_at: header.created_at.toISOString(),
  };
}

export class PgPurchaseReturnRepository implements PurchaseReturnRepository {
  constructor(private readonly pool: Pool) {}

  async draft(receiptId: string, auth: AuthContext): Promise<PurchaseReturnDraft | null> {
    const db = readerFor(this.pool);
    const receipt = await receiptOfBranch(db, receiptId, auth.branchId);
    if (!receipt) return null;
    if (receipt.bill_id === null) throw receiptHasNoBill();
    const lines = (await db.query<LabelColumns & {
      goods_receipt_line_id: string; line_no: number; pack_quantity: string; base_quantity: string; returned_pack_quantity: string;
      returnable_pack_quantity: string; location_balance_base: string; rate: string; discount: string; tax: string; charges: string;
      value: string; landed_unit_cost: string;
    }>(
      `SELECT gl.id AS goods_receipt_line_id, gl.line_no, gl.item_id, ${LABELS}, gl.pack_quantity::text AS pack_quantity,
              gl.base_quantity::text AS base_quantity, COALESCE(r.packs, 0)::numeric(18,6)::text AS returned_pack_quantity,
              greatest(gl.pack_quantity - COALESCE(r.packs, 0), 0)::numeric(18,6)::text AS returnable_pack_quantity,
              (SELECT COALESCE(sum(sm.quantity_delta), 0) FROM stock_movement sm WHERE sm.item_id = gl.item_id AND sm.location_id = $2)
                ::numeric(18,6)::text AS location_balance_base,
              gl.rate::text AS rate, round(bl.discount_share / gl.pack_quantity, 6)::text AS discount,
              round(bl.tax_share / gl.pack_quantity, 6)::text AS tax, round(bl.charges_share / gl.pack_quantity, 6)::text AS charges,
              round((bl.line_amount - bl.discount_share + bl.tax_share) / gl.pack_quantity, 6)::text AS value,
              round(bl.landed_amount / gl.base_quantity, 6)::text AS landed_unit_cost
       FROM goods_receipt_line gl ${LABELS_FROM} JOIN purchase_bill_line bl ON bl.goods_receipt_line_id = gl.id
       LEFT JOIN LATERAL (SELECT sum(pack_quantity) AS packs FROM purchase_return_line WHERE goods_receipt_line_id = gl.id) r ON true
       WHERE gl.goods_receipt_id = $1 ORDER BY gl.line_no`,
      [receiptId, receipt.location_id],
    )).rows;
    return {
      receipt: {
        id: receipt.id, gr_number: formatGrNumber(receipt.bill_number!), receipt_date: receipt.receipt_date,
        supplier: { id: receipt.supplier_id, name: receipt.supplier_name }, location: { id: receipt.location_id, name: receipt.location_name },
        supplier_bill_no: receipt.supplier_bill_no, bill_total: receipt.bill_total!, amount_paid: receipt.amount_paid!, net_balance: receipt.net_balance!,
      },
      lines: lines.map(row => ({
        goods_receipt_line_id: row.goods_receipt_line_id, line_no: row.line_no, ...labelled(row), pack_quantity: row.pack_quantity,
        base_quantity: row.base_quantity, returned_pack_quantity: row.returned_pack_quantity, returnable_pack_quantity: row.returnable_pack_quantity,
        location_balance_base: row.location_balance_base,
        per_pack: { rate: row.rate, discount: row.discount, tax: row.tax, charges_not_refunded: row.charges, return_value: row.value },
        landed_unit_cost: row.landed_unit_cost,
      })),
    };
  }

  async create(input: PurchaseReturnInput, auth: AuthContext, requestKey: string, requestHash: string): Promise<PurchaseReturnView | null> {
    return withTransaction(this.pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))',
        [JSON.stringify(['purchase_return', auth.branchId, auth.userId, requestKey])]);
      const previous = (await client.query<{ id: string; request_hash: string }>(
        'SELECT id, request_hash FROM purchase_return WHERE branch_id = $1 AND created_by = $2 AND request_key = $3',
        [auth.branchId, auth.userId, requestKey],
      )).rows[0];
      if (previous) {
        assertSameRequest(previous.request_hash, requestHash, 'Idempotency-Key was already used with a different return');
        return loadReturnView(client, previous.id, auth.branchId);
      }
      // 1. The receipt of the branch and its bill (404 / 409 before any other signal); the lines are its lines.
      const receipt = await receiptOfBranch(client, input.receipt_id, auth.branchId);
      if (!receipt) return null;
      if (receipt.bill_id === null) throw receiptHasNoBill();
      const ofReceipt = new Set((await client.query<{ id: string }>('SELECT id FROM goods_receipt_line WHERE goods_receipt_id = $1', [receipt.id])).rows
        .map(row => row.id));
      input.lines.forEach((line, i) => {
        if (!ofReceipt.has(line.goods_receipt_line_id)) {
          throw invalidReturn('LINE_NOT_OF_RECEIPT', { line_index: i, goods_receipt_line_id: line.goods_receipt_line_id });
        }
      });
      // 2. One lock per receipt line (id order; only returns take it): "returned so far" is exact from here.
      for (const lineId of input.lines.map(l => l.goods_receipt_line_id).sort()) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('purchase_return:' || $1::text, 0))", [lineId]);
      }
      const computed = await computeReturn(client, input.lines);
      // 3. Never below zero at the receipt's location (D-9), under the pair locks; then the items' cost locks.
      await lockStockPairs(client, computed.lines.map(l => ({ itemId: l.item_id, locationId: receipt.location_id })));
      await lockItemCosts(client, computed.lines.map(l => l.item_id));
      const perItem = (await client.query<{ item_id: string; q: string }>(
        `SELECT t.item_id::text AS item_id, sum(t.q)::text AS q FROM unnest($1::uuid[], $2::numeric[]) AS t(item_id, q) GROUP BY t.item_id ORDER BY t.item_id`,
        [computed.lines.map(l => l.item_id), computed.lines.map(l => l.base_quantity)],
      )).rows;
      await refuseShortOutflow(client, receipt.location_id, perItem.map(row => ({ itemId: row.item_id, quantityBase: row.q })), short =>
        new AppError(409, 'PURCHASE_RETURN_STOCK_SHORT', 'There is not enough of this item at the receipt\'s location to send back',
          { ...short[0]!, items: short }));
      // 4. Number, header, then per line: movement, line, cost.
      const number = await nextDocNumber(client, auth.branchId, 'PURCHASE_RETURN');
      const id = randomUUID();
      await client.query(
        `INSERT INTO purchase_return (id, branch_id, return_number, goods_receipt_id, purchase_bill_id, supplier_id, location_id, goods_amount,
           discount_amount, tax_amount, return_value, created_by, request_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [id, auth.branchId, number, receipt.id, receipt.bill_id, receipt.supplier_id, receipt.location_id, computed.goods_amount,
          computed.discount_amount, computed.tax_amount, computed.return_value, auth.userId, requestKey, requestHash],
      );
      for (const [i, line] of computed.lines.entries()) {
        const movement = await appendMovement(client, auth, line.item_id, receipt.location_id, 'PURCHASE_RETURN', `-${line.base_quantity}`);
        const lineId = randomUUID();
        await client.query(
          `INSERT INTO purchase_return_line (id, purchase_return_id, branch_id, line_no, goods_receipt_line_id, item_id, pack_quantity, goods_amount,
             discount_amount, tax_amount, return_value, cost_value, reason, stock_movement_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [lineId, id, auth.branchId, i + 1, line.goods_receipt_line_id, line.item_id, line.pack_quantity, line.goods_amount, line.discount_amount,
            line.tax_amount, line.return_value, line.cost_value, input.lines[i]!.reason, movement.id],
        );
        // D-11 (PKQ-144): goods leave at the receipt line's landed cost; the average of what stays is recalculated.
        await applyItemCostChange(client, auth, {
          source: 'PURCHASE_RETURN', item_id: line.item_id, stock_movement_id: movement.id, quantity: `-${line.base_quantity}`,
          value: `-${line.cost_value}`, purchase_return_line_id: lineId,
        });
      }
      const view = (await loadReturnView(client, id, auth.branchId))!;
      await client.query(
        `INSERT INTO purchase_return_audit (id, purchase_return_id, branch_id, actor_id, action, after_data) VALUES ($1, $2, $3, $4, 'CREATE', $5::jsonb)`,
        [randomUUID(), id, auth.branchId, auth.userId, JSON.stringify(view)],
      );
      return view;
    });
  }

  list(query: Omit<PurchaseReturnListQuery, 'summary'>, auth: AuthContext): Promise<Page<PurchaseReturnRow>> {
    return listPurchaseReturns(readerFor(this.pool), query, auth.branchId);
  }

  summary(query: Omit<PurchaseReturnListQuery, 'summary'>, auth: AuthContext, now?: Date): Promise<PurchaseReturnSummary> {
    return purchaseReturnSummary(readerFor(this.pool), query, auth.branchId, now);
  }

  get(id: string, auth: AuthContext): Promise<PurchaseReturnView | null> {
    return loadReturnView(readerFor(this.pool), id, auth.branchId);
  }
}
