import type { PoolClient } from 'pg';
import {
  packLabels, purchaseOrderLabels, supplierNames, type PurchaserOrderLineRow,
} from '../../inventory/contracts/purchaser-reads.js';
import { fromMicro, maxMicro, money, qty, toMicro } from '../domain/decimal.js';
import type {
  AssignedOrderLine, PhotoRef, PoMatchingLine, Purchase, PurchaseLine, PurchaseRow, PurchaseStatus,
} from '../domain/types.js';

/**
 * Purchaser-owned reads of purchaser_* tables (pur-1-contract.md 5.1, 6.6,
 * 8.2). Inventory data (PO numbers, supplier names, item labels) comes only
 * through inventory/contracts/purchaser-reads.ts.
 */
export type Reader = Pick<PoolClient, 'query'>;

interface RawRow {
  id: string; purchase_number: string; purchase_order_id: string; purchaser_id: string; purchaser_name: string;
  supplier_id: string | null; shop_name: string | null; purchased_on: string; status: PurchaseStatus; payment: 'CASH' | 'CREDIT';
  no_bill: boolean; total: string; revision: number; line_count: number; photo_count: number;
  submitted_at: Date | null; received_at: Date | null; updated_at: Date; created_at: Date; live_version: string; back_dated: boolean;
  bill_no: string | null; no_bill_reason: string | null; note: string | null; received_goods_receipt_id: string | null;
  received_by_name: string | null; receive_source: 'RECEIPT' | 'MANAGER_LINK' | null; cancelled_at: Date | null;
  cancelled_by_name: string | null; cancel_reason: string | null; branch_id: string;
}

const ROW_SQL = `SELECT p.id, p.purchase_number, p.purchase_order_id, p.purchaser_id, u.display_name AS purchaser_name, p.branch_id,
       p.supplier_id, p.shop_name, to_char(p.purchased_on, 'YYYY-MM-DD') AS purchased_on, p.status, p.payment, p.no_bill,
       p.total::text AS total, p.revision,
       (SELECT count(*) FROM purchaser_purchase_line l WHERE l.purchase_id = p.id AND l.revision = p.revision)::int AS line_count,
       (SELECT count(*) FROM purchaser_purchase_photo pp WHERE pp.purchase_id = p.id AND pp.revision = p.revision)::int AS photo_count,
       p.submitted_at, p.received_at, p.updated_at, p.created_at, p.live_version::text AS live_version,
       (p.submitted_at IS NOT NULL AND p.purchased_on < (p.submitted_at AT TIME ZONE 'Asia/Karachi')::date) AS back_dated,
       p.bill_no, p.no_bill_reason, p.note, p.received_goods_receipt_id, rb.display_name AS received_by_name, p.receive_source,
       p.cancelled_at, cb.display_name AS cancelled_by_name, p.cancel_reason
FROM purchaser_purchase p
JOIN app_user u ON u.id = p.purchaser_id
LEFT JOIN app_user rb ON rb.id = p.received_by
LEFT JOIN app_user cb ON cb.id = p.cancelled_by`;

const iso = (value: Date | null) => (value ? value.toISOString() : null);

async function rawRows(client: Reader, branchId: string, ids: readonly string[]): Promise<RawRow[]> {
  if (ids.length === 0) return [];
  const result = await client.query<RawRow>(`${ROW_SQL} WHERE p.id = ANY($1::uuid[]) AND p.branch_id = $2`, [[...new Set(ids)], branchId]);
  const byId = new Map(result.rows.map(row => [row.id, row]));
  return ids.map(id => byId.get(id)).filter((row): row is RawRow => row !== undefined);
}

async function labelled(client: Reader, branchId: string, rows: RawRow[]): Promise<{ raw: RawRow; row: PurchaseRow }[]> {
  const orders = await purchaseOrderLabels(client, branchId, rows.map(r => r.purchase_order_id));
  const suppliers = await supplierNames(client, rows.flatMap(r => (r.supplier_id ? [r.supplier_id] : [])));
  return rows.map(raw => ({
    raw,
    row: {
      id: raw.id, purchase_number: raw.purchase_number, purchase_order_id: raw.purchase_order_id,
      po_number: orders.get(raw.purchase_order_id)?.po_number ?? '',
      purchaser_id: raw.purchaser_id, purchaser_name: raw.purchaser_name,
      shop_name: raw.supplier_id ? (suppliers.get(raw.supplier_id) ?? null) : raw.shop_name,
      shop_typed: raw.supplier_id === null && raw.shop_name !== null,
      purchased_on: raw.purchased_on, status: raw.status, payment: raw.payment, no_bill: raw.no_bill,
      total: money(raw.total), line_count: raw.line_count, photo_count: raw.photo_count,
      submitted_at: iso(raw.submitted_at), received_at: iso(raw.received_at), updated_at: raw.updated_at.toISOString(),
      live_version: raw.live_version, back_dated: raw.back_dated,
    },
  }));
}

/** PurchaseRow of each id (in the given order; ids of another branch dropped). */
export async function purchaseRows(client: Reader, branchId: string, ids: readonly string[]): Promise<PurchaseRow[]> {
  return (await labelled(client, branchId, await rawRows(client, branchId, ids))).map(entry => entry.row);
}

/** "Bought so far" per pack on a PO (5.1): SUBMITTED + RECEIVED, current revision lines; drafts and cancelled never count. */
export async function boughtByPack(client: Reader, poId: string): Promise<Map<string, { bought: bigint; boughtReceived: bigint }>> {
  const result = await client.query<{ pack_variant_id: string; bought: string; bought_received: string }>(
    `SELECT l.pack_variant_id, sum(l.quantity)::text AS bought,
            COALESCE(sum(l.quantity) FILTER (WHERE p.status = 'RECEIVED'), 0)::text AS bought_received
     FROM purchaser_purchase p
     JOIN purchaser_purchase_line l ON l.purchase_id = p.id AND l.revision = p.revision
     WHERE p.purchase_order_id = $1 AND p.status IN ('SUBMITTED', 'RECEIVED')
     GROUP BY l.pack_variant_id`,
    [poId],
  );
  return new Map(result.rows.map(r => [r.pack_variant_id, { bought: toMicro(r.bought), boughtReceived: toMicro(r.bought_received) }]));
}

/** An AssignedOrderLine without prices / stock (contract 1b line + "bought so far", 6.6). */
export function orderLine(line: PurchaserOrderLineRow, bought: bigint): AssignedOrderLine {
  const ordered = toMicro(line.ordered_quantity);
  const received = toMicro(line.received_quantity);
  const toBuy = ordered - maxMicro(bought, received);
  return {
    purchase_order_line_id: line.purchase_order_line_id, line_no: line.line_no, item_id: line.item_id, item_code: line.item_code,
    item_name: line.item_name, item_name_ur: line.item_name_ur, base_uom: line.base_uom, brand_name: line.brand_name,
    pack_variant_id: line.pack_variant_id, pack_uom_name: line.pack_uom_name, conversion_factor: qty(line.conversion_factor),
    ordered_quantity: fromMicro(ordered), received_quantity: fromMicro(received), bought_quantity: fromMicro(bought),
    to_buy_quantity: fromMicro(toBuy > 0n ? toBuy : 0n), over_bought: bought > ordered,
  };
}

/** Matching per current PO line (6.6, Manager view). */
export function matchingLine(line: PurchaserOrderLineRow, bought: { bought: bigint; boughtReceived: bigint } | undefined): PoMatchingLine {
  const ordered = toMicro(line.ordered_quantity);
  const received = toMicro(line.received_quantity);
  const b = bought?.bought ?? 0n;
  const br = bought?.boughtReceived ?? 0n;
  const toBuy = ordered - maxMicro(b, received);
  return {
    purchase_order_line_id: line.purchase_order_line_id, pack_variant_id: line.pack_variant_id, item_name: line.item_name,
    item_name_ur: line.item_name_ur, brand_name: line.brand_name, pack_uom_name: line.pack_uom_name,
    ordered_quantity: fromMicro(ordered), bought_quantity: fromMicro(b), bought_received_quantity: fromMicro(br),
    received_quantity: fromMicro(received), to_buy_quantity: fromMicro(toBuy > 0n ? toBuy : 0n),
    difference_quantity: fromMicro(received - br), over_bought: b > ordered,
  };
}

interface RawLine { id: string; line_no: number; purchase_order_line_id: string; pack_variant_id: string; quantity: string; rate: string; amount: string }

/** Lines and photos of a purchase's current revision. */
export async function currentContent(client: Reader, purchaseId: string, revision: number): Promise<{ lines: RawLine[]; photos: (PhotoRef & { position: 1 | 2 | 3 | 4 })[] }> {
  const lines = await client.query<RawLine>(
    `SELECT id, line_no, purchase_order_line_id, pack_variant_id, quantity::text AS quantity, rate::text AS rate, amount::text AS amount
     FROM purchaser_purchase_line WHERE purchase_id = $1 AND revision = $2 ORDER BY line_no`,
    [purchaseId, revision],
  );
  const photos = await client.query<Omit<PhotoRef, 'created_at'> & { created_at: Date; position: 1 | 2 | 3 | 4 }>(
    `SELECT pp.position, ph.id, ph.media_type, ph.size_bytes, ph.width, ph.height, ph.created_at
     FROM purchaser_purchase_photo pp JOIN purchaser_photo ph ON ph.id = pp.photo_id
     WHERE pp.purchase_id = $1 AND pp.revision = $2 ORDER BY pp.position`,
    [purchaseId, revision],
  );
  return { lines: lines.rows, photos: photos.rows.map(p => ({ ...p, created_at: p.created_at.toISOString() })) };
}

/**
 * The full Purchase answers of the given ids (8.2), with matching against the
 * PO's current lines (`orderLines`, contract 1b / 1c) and the PO's "bought so
 * far" (`bought`). Ids of another branch are dropped.
 */
export async function purchaseDetails(
  client: Reader, branchId: string, ids: readonly string[],
  context: { orderLines: (poId: string) => Promise<PurchaserOrderLineRow[]> },
): Promise<Purchase[]> {
  const entries = await labelled(client, branchId, await rawRows(client, branchId, ids));
  const contents = await Promise.all(entries.map(({ raw }) => currentContent(client, raw.id, raw.revision)));
  const labels = await packLabels(client, contents.flatMap(c => c.lines.map(l => l.pack_variant_id)));
  const poCache = new Map<string, Promise<{ lines: PurchaserOrderLineRow[]; bought: Map<string, { bought: bigint }> }>>();
  const poData = (poId: string) => {
    let pending = poCache.get(poId);
    if (!pending) {
      pending = (async () => ({ lines: await context.orderLines(poId), bought: await boughtByPack(client, poId) }))();
      poCache.set(poId, pending);
    }
    return pending;
  };
  const result: Purchase[] = [];
  for (const [i, { raw, row }] of entries.entries()) {
    const content = contents[i]!;
    const po = await poData(raw.purchase_order_id);
    const orderedByPack = new Map(po.lines.map(l => [l.pack_variant_id, toMicro(l.ordered_quantity)]));
    const lines: PurchaseLine[] = content.lines.map(line => {
      const label = labels.get(line.pack_variant_id);
      if (!label) throw new Error('Purchaser purchase line references a missing pack variant');
      return {
        id: line.id, line_no: line.line_no, purchase_order_line_id: line.purchase_order_line_id, pack_variant_id: line.pack_variant_id,
        item_code: label.item_code, item_name: label.item_name, item_name_ur: label.item_name_ur, brand_name: label.brand_name,
        pack_uom_name: label.pack_uom_name, quantity: qty(line.quantity), rate: money(line.rate), amount: money(line.amount),
        on_current_po: orderedByPack.has(line.pack_variant_id),
      };
    });
    const over = content.lines.filter(line => {
      const ordered = orderedByPack.get(line.pack_variant_id);
      if (ordered === undefined) return false;
      const own = raw.status === 'DRAFT' ? toMicro(line.quantity) : 0n;
      return (po.bought.get(line.pack_variant_id)?.bought ?? 0n) + own > ordered;
    }).map(line => line.id);
    result.push({
      ...row, revision: raw.revision, supplier_id: raw.supplier_id, bill_no: raw.bill_no, no_bill_reason: raw.no_bill_reason, note: raw.note,
      lines, photos: content.photos, received_goods_receipt_id: raw.received_goods_receipt_id, received_by_name: raw.received_by_name,
      receive_source: raw.receive_source, cancelled_at: iso(raw.cancelled_at), cancelled_by_name: raw.cancelled_by_name,
      cancel_reason: raw.cancel_reason, over_bought_line_ids: over, created_at: raw.created_at.toISOString(),
    });
  }
  return result;
}

/**
 * The plain audit snapshots of purchases (12): every header column (live
 * version excepted), the current lines and photo ids; no display names. One
 * statement for any number of purchases.
 */
export async function auditSnapshots(client: Reader, purchaseIds: readonly string[]): Promise<Map<string, Record<string, unknown>>> {
  if (purchaseIds.length === 0) return new Map();
  const result = await client.query<{ id: string; snapshot: Record<string, unknown> }>(
    `SELECT p.id, (to_jsonb(p) - 'live_version') || jsonb_build_object(
              'purchased_on', to_char(p.purchased_on, 'YYYY-MM-DD'), 'total', p.total::text,
              'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('line_no', l.line_no, 'purchase_order_line_id', l.purchase_order_line_id,
                                   'pack_variant_id', l.pack_variant_id, 'quantity', l.quantity::text, 'rate', l.rate::text, 'amount', l.amount::text)
                                   ORDER BY l.line_no)
                                 FROM purchaser_purchase_line l WHERE l.purchase_id = p.id AND l.revision = p.revision), '[]'::jsonb),
              'photo_ids', COALESCE((SELECT jsonb_agg(pp.photo_id ORDER BY pp.position)
                                     FROM purchaser_purchase_photo pp WHERE pp.purchase_id = p.id AND pp.revision = p.revision), '[]'::jsonb)
            ) AS snapshot
     FROM purchaser_purchase p WHERE p.id = ANY($1::uuid[])`,
    [[...new Set(purchaseIds)]],
  );
  return new Map(result.rows.map(row => [row.id, row.snapshot]));
}

/** The plain audit snapshot of one purchase (12). */
export async function auditSnapshot(client: Reader, purchaseId: string): Promise<Record<string, unknown>> {
  const snapshot = (await auditSnapshots(client, [purchaseId])).get(purchaseId);
  if (!snapshot) throw new Error('Purchaser purchase disappeared inside its transaction');
  return snapshot;
}
