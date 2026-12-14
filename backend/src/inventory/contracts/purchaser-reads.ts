import type { PoolClient } from 'pg';
import { likePattern } from '../domain/paging.js';

/**
 * Inventory read contracts offered to the Purchaser module (PUR-1,
 * docs/engineering/pur-1-contract.md 5.1; MODULE-BOUNDARIES.md read contracts
 * 1 … 5). Inventory-owned SQL: the Purchaser module reads Inventory tables
 * only through these functions and never writes them. Every function takes
 * the caller's client (so it runs in the caller's transaction or snapshot) and
 * returns plain rows with display names. Decimal values are PostgreSQL text.
 */
type Reader = Pick<PoolClient, 'query'>;

export const OPEN_PO_STATUSES = ['ISSUED', 'PARTIALLY_RECEIVED'] as const;
export type OpenPoStatus = typeof OPEN_PO_STATUSES[number];

/** Contract 1: one open PO assigned to the user (the "My orders" row, without the purchaser's own draft count). */
export interface AssignedOpenOrderRow {
  purchase_order_id: string; po_number: string; supplier_name: string; order_date: string; status: OpenPoStatus;
  assigned_at: Date; live_version: string; line_count: number; open_line_count: number;
}

/** Contracts 1b / 1c: a current-revision line with the item's Urdu name (PKQ-78). */
export interface PurchaserOrderLineRow {
  purchase_order_line_id: string; line_no: number; item_id: string; item_code: string; item_name: string; item_name_ur: string | null;
  base_uom: string; brand_name: string; pack_variant_id: string; pack_uom_name: string; conversion_factor: string;
  ordered_quantity: string; received_quantity: string; po_rate: string | null;
}

export interface PurchaserOrderHeader {
  purchase_order_id: string; po_number: string; supplier_id: string; supplier_name: string; order_date: string; status: string;
  revision: number; live_version: string; assigned_purchaser_id: string | null; assigned_purchaser_name: string | null;
  assigned_at: Date | null;
}

export interface PurchaserOrderDetail extends PurchaserOrderHeader { lines: PurchaserOrderLineRow[] }

const LINE_SELECT = `SELECT l.id AS purchase_order_line_id, l.line_no, i.id AS item_id, i.item_code, i.item_name, i.name_ur AS item_name_ur,
       u.name AS base_uom, b.name AS brand_name, pv.id AS pack_variant_id, pu.name AS pack_uom_name, pv.conversion_factor::text AS conversion_factor,
       l.ordered_quantity::text AS ordered_quantity, COALESCE(r.received, 0)::text AS received_quantity, l.rate::text AS po_rate
FROM purchase_order po
JOIN purchase_order_line l ON l.purchase_order_id = po.id AND l.revision = po.revision
JOIN item_master i ON i.id = l.item_id
JOIN uom_master u ON u.id = i.base_uom_id
JOIN brand_master b ON b.id = l.brand_id
JOIN pack_variant pv ON pv.id = l.pack_variant_id
JOIN uom_master pu ON pu.id = pv.pack_uom_id
LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received FROM goods_receipt_line grl WHERE grl.purchase_order_line_id = l.id) r ON true`;

const HEADER_SELECT = `SELECT po.id AS purchase_order_id, po.po_number, po.supplier_id, sm.name AS supplier_name,
       to_char(po.order_date, 'YYYY-MM-DD') AS order_date, po.status, po.revision, po.live_version::text AS live_version,
       po.assigned_purchaser_id, au.display_name AS assigned_purchaser_name, po.assigned_at
FROM purchase_order po
JOIN supplier_master sm ON sm.id = po.supplier_id
LEFT JOIN app_user au ON au.id = po.assigned_purchaser_id`;

/** Contract 1: open POs assigned to `userId`, at most 100, oldest order date first. */
export async function assignedOpenOrders(client: Reader, branchId: string, userId: string): Promise<AssignedOpenOrderRow[]> {
  const result = await client.query<AssignedOpenOrderRow>({
    name: 'inventory-purchaser-assigned-open-orders-v1',
    text: `SELECT po.id AS purchase_order_id, po.po_number, sm.name AS supplier_name, to_char(po.order_date, 'YYYY-MM-DD') AS order_date,
       po.status, po.assigned_at, po.live_version::text AS live_version, c.line_count, c.open_line_count
FROM purchase_order po
JOIN supplier_master sm ON sm.id = po.supplier_id
CROSS JOIN LATERAL (
  SELECT count(*)::int AS line_count,
         count(*) FILTER (WHERE l.ordered_quantity > COALESCE(r.received, 0))::int AS open_line_count
  FROM purchase_order_line l
  LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received FROM goods_receipt_line grl WHERE grl.purchase_order_line_id = l.id) r ON true
  WHERE l.purchase_order_id = po.id AND l.revision = po.revision) c
WHERE po.branch_id = $1 AND po.assigned_purchaser_id = $2 AND po.status IN ('ISSUED', 'PARTIALLY_RECEIVED')
ORDER BY po.order_date, po.created_at, po.id
LIMIT 100`,
    values: [branchId, userId],
  });
  return result.rows;
}

/**
 * Contract 1b: one of the user's open assigned POs with its current-revision
 * lines; null when it is not assigned to him, not open or of another branch.
 */
export async function assignedOrderDetail(client: Reader, branchId: string, userId: string, poId: string): Promise<PurchaserOrderDetail | null> {
  const header = await client.query<PurchaserOrderHeader>(
    `${HEADER_SELECT} WHERE po.id = $3 AND po.branch_id = $1 AND po.assigned_purchaser_id = $2 AND po.status IN ('ISSUED', 'PARTIALLY_RECEIVED')`,
    [branchId, userId, poId],
  );
  const row = header.rows[0];
  if (!row) return null;
  const lines = await client.query<PurchaserOrderLineRow>(
    `${LINE_SELECT}
WHERE po.id = $3 AND po.branch_id = $1 AND po.assigned_purchaser_id = $2 AND po.status IN ('ISSUED', 'PARTIALLY_RECEIVED')
ORDER BY l.line_no`,
    [branchId, userId, poId],
  );
  return { ...row, lines: lines.rows };
}

/**
 * Contract 1c: any PO of the branch (no assignee filter) with its header and
 * current lines; for `purchaser.purchase.view_all` and `receipt.create`
 * holders only (the Purchaser service checks the code first). Null when the
 * PO is not in the branch.
 */
export async function orderLinesForReview(client: Reader, branchId: string, poId: string): Promise<PurchaserOrderDetail | null> {
  const header = await client.query<PurchaserOrderHeader>(`${HEADER_SELECT} WHERE po.id = $2 AND po.branch_id = $1`, [branchId, poId]);
  const row = header.rows[0];
  if (!row) return null;
  const lines = await client.query<PurchaserOrderLineRow>(`${LINE_SELECT} WHERE po.id = $2 AND po.branch_id = $1 ORDER BY l.line_no`, [branchId, poId]);
  return { ...row, lines: lines.rows };
}

/** Contract 1b / 1c, write side: the PO state a purchaser write depends on, read FOR SHARE (2.4 point 1). */
export interface PurchaserOrderLock {
  purchase_order_id: string; po_number: string; status: string; order_date: string; revision: number; assigned_purchaser_id: string | null;
  /** Every line of every revision: the purchaser module tells "an older revision" (409 PO_CHANGED) from "not on this PO" (400). */
  lines: { id: string; revision: number; pack_variant_id: string; ordered_quantity: string }[];
}

export async function lockOrderForPurchaser(client: Reader, branchId: string, poId: string): Promise<PurchaserOrderLock | null> {
  const header = await client.query<Omit<PurchaserOrderLock, 'lines'>>(
    `SELECT po.id AS purchase_order_id, po.po_number, po.status, to_char(po.order_date, 'YYYY-MM-DD') AS order_date, po.revision,
            po.assigned_purchaser_id
     FROM purchase_order po WHERE po.id = $1 AND po.branch_id = $2 FOR SHARE`,
    [poId, branchId],
  );
  const row = header.rows[0];
  if (!row) return null;
  const lines = await client.query<PurchaserOrderLock['lines'][number]>(
    `SELECT id, revision, pack_variant_id, ordered_quantity::text AS ordered_quantity FROM purchase_order_line
     WHERE purchase_order_id = $1 ORDER BY revision, line_no`,
    [poId],
  );
  return { ...row, lines: lines.rows };
}

/** Contract 2: per pack variant, the last two purchase records (rate, date, supplier), newest first. */
export interface ReceiptRateRow { pack_variant_id: string; rate: string; purchase_date: string; supplier_name: string }

export async function lastReceiptRates(client: Reader, packVariantIds: readonly string[]): Promise<ReceiptRateRow[]> {
  if (packVariantIds.length === 0) return [];
  const result = await client.query<ReceiptRateRow>({
    name: 'inventory-purchaser-last-rates-v1',
    text: `SELECT pv.id AS pack_variant_id, x.rate::text AS rate, to_char(x.purchase_date, 'YYYY-MM-DD') AS purchase_date, sm.name AS supplier_name
FROM pack_variant pv
CROSS JOIN LATERAL (SELECT pr.rate, pr.purchase_date, pr.created_at, pr.supplier_id FROM purchase_record pr
                    WHERE pr.item_id = pv.item_id AND pr.brand_id = pv.brand_id AND pr.pack_variant_id = pv.id
                    ORDER BY pr.purchase_date DESC, pr.created_at DESC LIMIT 2) x
JOIN supplier_master sm ON sm.id = x.supplier_id
WHERE pv.id = ANY($1::uuid[])
ORDER BY pv.id, x.purchase_date DESC, x.created_at DESC`,
    values: [[...new Set(packVariantIds)]],
  });
  return result.rows;
}

/** Contract 3: active suppliers, case-insensitive substring, name order, at most 50. */
export async function activeSupplierNames(client: Reader, search: string, limit: number): Promise<{ id: string; name: string }[]> {
  const pattern = search === '' ? null : likePattern(search);
  const result = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM supplier_master WHERE active AND ($1::text IS NULL OR name ILIKE $1) ORDER BY name, id LIMIT $2`,
    [pattern, Math.min(Math.max(limit, 1), 50)],
  );
  return result.rows;
}

/** Contract 3 (shop check at save): the supplier when it exists, with its active flag, read FOR SHARE. */
export async function supplierForShop(client: Reader, supplierId: string): Promise<{ id: string; name: string; active: boolean } | null> {
  const result = await client.query<{ id: string; name: string; active: boolean }>(
    'SELECT id, name, active FROM supplier_master WHERE id = $1 FOR SHARE', [supplierId],
  );
  return result.rows[0] ?? null;
}

/** Contract 4: store balances (STORE + its FREEZERs) of the items on the PO's current lines; per item, per store. */
export interface StoreStockRow { item_id: string; store_id: string; store_name: string; quantity: string }

export async function storeStockOfAssignedItems(client: Reader, branchId: string, userId: string, poId: string): Promise<StoreStockRow[]> {
  const result = await client.query<StoreStockRow>({
    // The reference SQL of 5.1, reshaped (not widened): the movements are summed per item and location
    // first (a hash aggregate over few groups), then the locations are mapped to their STORE.
    name: 'inventory-purchaser-store-stock-v2',
    text: `WITH my_items AS (
  SELECT DISTINCT l.item_id FROM purchase_order po
  JOIN purchase_order_line l ON l.purchase_order_id = po.id AND l.revision = po.revision
  WHERE po.id = $3 AND po.branch_id = $1 AND po.assigned_purchaser_id = $2 AND po.status IN ('ISSUED', 'PARTIALLY_RECEIVED')
), store_of AS (
  SELECT l.id AS location_id, CASE WHEN l.location_type = 'STORE' THEN l.id ELSE p.id END AS store_id
  FROM stock_location l LEFT JOIN stock_location p ON p.id = l.parent_id
  WHERE l.branch_id = $1 AND (l.location_type = 'STORE' OR (l.location_type = 'FREEZER' AND p.location_type = 'STORE'))
), sums AS (
  SELECT m.item_id, m.location_id, sum(m.quantity_delta) AS quantity
  FROM stock_movement m
  WHERE m.item_id IN (SELECT item_id FROM my_items) AND m.location_id IN (SELECT location_id FROM store_of)
  GROUP BY m.item_id, m.location_id
)
SELECT s.item_id, st.id AS store_id, st.name AS store_name, sum(s.quantity)::text AS quantity
FROM sums s
JOIN store_of x ON x.location_id = s.location_id
JOIN stock_location st ON st.id = x.store_id
WHERE st.active
GROUP BY s.item_id, st.id, st.name
ORDER BY s.item_id, st.name`,
    values: [branchId, userId, poId],
  });
  return result.rows;
}

/** Contract 5 (recorded, M-1): a goods receipt of the branch for linking and matching. */
export interface ReceiptForLink {
  id: string; purchase_order_id: string | null; receipt_date: string; supplier_id: string; supplier_name: string;
  location_id: string; location_name: string;
  lines: { pack_variant_id: string; purchase_order_line_id: string | null; pack_quantity: string; rate: string }[];
}

export async function receiptForLink(client: Reader, branchId: string, receiptId: string): Promise<ReceiptForLink | null> {
  const header = await client.query<Omit<ReceiptForLink, 'lines'>>(
    `SELECT gr.id, gr.purchase_order_id, to_char(gr.receipt_date, 'YYYY-MM-DD') AS receipt_date, gr.supplier_id, sm.name AS supplier_name,
            gr.location_id, sl.name AS location_name
     FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id JOIN supplier_master sm ON sm.id = gr.supplier_id
     WHERE gr.id = $1 AND sl.branch_id = $2`,
    [receiptId, branchId],
  );
  const row = header.rows[0];
  if (!row) return null;
  const lines = await client.query<ReceiptForLink['lines'][number]>(
    `SELECT pack_variant_id, purchase_order_line_id, pack_quantity::text AS pack_quantity, rate::text AS rate
     FROM goods_receipt_line WHERE goods_receipt_id = $1 ORDER BY line_no`,
    [receiptId],
  );
  return { ...row, lines: lines.rows };
}

/*
 * Display labels for Purchaser answers (contracts 1c / 3, narrowed): only
 * names and numbers those contracts already return, for many records at once.
 */

/** PO number, status and order date of POs of the branch. */
export async function purchaseOrderLabels(
  client: Reader, branchId: string, poIds: readonly string[],
): Promise<Map<string, { po_number: string; status: string; order_date: string }>> {
  if (poIds.length === 0) return new Map();
  const result = await client.query<{ id: string; po_number: string; status: string; order_date: string }>(
    `SELECT id, po_number, status, to_char(order_date, 'YYYY-MM-DD') AS order_date FROM purchase_order WHERE id = ANY($1::uuid[]) AND branch_id = $2`,
    [[...new Set(poIds)], branchId],
  );
  return new Map(result.rows.map(({ id, ...label }) => [id, label]));
}

/** Supplier names by id (active or not: a purchase keeps the shop it named). */
export async function supplierNames(client: Reader, supplierIds: readonly string[]): Promise<Map<string, string>> {
  if (supplierIds.length === 0) return new Map();
  const result = await client.query<{ id: string; name: string }>('SELECT id, name FROM supplier_master WHERE id = ANY($1::uuid[])', [[...new Set(supplierIds)]]);
  return new Map(result.rows.map(row => [row.id, row.name]));
}

/** Item and pack labels of pack variants (PurchaseLine display fields; item_name_ur: PKQ-78). */
export interface PackLabel { item_code: string; item_name: string; item_name_ur: string | null; brand_name: string; pack_uom_name: string }

export async function packLabels(client: Reader, packVariantIds: readonly string[]): Promise<Map<string, PackLabel>> {
  if (packVariantIds.length === 0) return new Map();
  const result = await client.query<PackLabel & { pack_variant_id: string }>(
    `SELECT pv.id AS pack_variant_id, i.item_code, i.item_name, i.name_ur AS item_name_ur, b.name AS brand_name, pu.name AS pack_uom_name
     FROM pack_variant pv JOIN item_master i ON i.id = pv.item_id JOIN brand_master b ON b.id = pv.brand_id JOIN uom_master pu ON pu.id = pv.pack_uom_id
     WHERE pv.id = ANY($1::uuid[])`,
    [[...new Set(packVariantIds)]],
  );
  return new Map(result.rows.map(({ pack_variant_id, ...label }) => [pack_variant_id, label]));
}

/** The ids of the branch's POs whose number, and of suppliers whose name, contain `pattern` (an ILIKE pattern), for the list search. */
export async function searchOrderAndSupplierIds(client: Reader, branchId: string, pattern: string): Promise<{ poIds: string[]; supplierIds: string[] }> {
  const result = await client.query<{ po_ids: string[]; supplier_ids: string[] }>(
    `SELECT ARRAY(SELECT id FROM purchase_order WHERE branch_id = $1 AND po_number ILIKE $2 LIMIT 500)::text[] AS po_ids,
            ARRAY(SELECT id FROM supplier_master WHERE name ILIKE $2 LIMIT 500)::text[] AS supplier_ids`,
    [branchId, pattern],
  );
  return { poIds: result.rows[0]?.po_ids ?? [], supplierIds: result.rows[0]?.supplier_ids ?? [] };
}

/** Contract 1, counted (8.14): open POs per assignee of the branch. */
export async function openAssignedCounts(client: Reader, branchId: string): Promise<Map<string, number>> {
  const result = await client.query<{ user_id: string; n: number }>(
    `SELECT assigned_purchaser_id AS user_id, count(*)::int AS n FROM purchase_order
     WHERE branch_id = $1 AND assigned_purchaser_id IS NOT NULL AND status IN ('ISSUED', 'PARTIALLY_RECEIVED')
     GROUP BY assigned_purchaser_id`,
    [branchId],
  );
  return new Map(result.rows.map(row => [row.user_id, row.n]));
}

/**
 * Contract 5b (PUR-2, docs/engineering/pur-2-contract.md 5.1; B-2 in
 * MODULE-BOUNDARIES.md): per CURRENT line of each given PO of the branch, the
 * PO header labels, the line's item / pack labels, the ordered quantity and
 * PO rate, and what the store received on it: received_quantity = Σ receipt
 * pack quantities, received_value = Σ round(pack quantity × rate, 2) over the
 * receipt lines of that PO line. One statement for the whole set; no stock, no
 * movements. The Purchaser service checks purchaser.match.view before calling.
 * Ordered by PO order date desc, PO number desc, line no (the matching order).
 */
export interface ReceivedByPoLineRow {
  purchase_order_id: string; po_number: string; order_date: string; status: string; supplier_name: string;
  purchase_order_line_id: string; line_no: number; item_id: string; item_name: string; item_name_ur: string | null; item_code: string;
  brand_name: string; pack_variant_id: string; pack_label: string; ordered_quantity: string; po_rate: string | null;
  received_quantity: string; received_value: string;
}

export async function receivedByPoLines(client: Reader, branchId: string, purchaseOrderIds: readonly string[]): Promise<ReceivedByPoLineRow[]> {
  if (purchaseOrderIds.length === 0) return [];
  const result = await client.query<ReceivedByPoLineRow>({
    name: 'inventory-purchaser-received-by-po-lines-v1',
    text: `SELECT po.id AS purchase_order_id, po.po_number, to_char(po.order_date, 'YYYY-MM-DD') AS order_date, po.status, sm.name AS supplier_name,
       l.id AS purchase_order_line_id, l.line_no, i.id AS item_id, i.item_name, i.name_ur AS item_name_ur, i.item_code, b.name AS brand_name,
       pv.id AS pack_variant_id, pu.name || ' of ' || trim_scale(pv.conversion_factor)::text || ' ' || u.name AS pack_label,
       l.ordered_quantity::text AS ordered_quantity, l.rate::text AS po_rate,
       COALESCE(r.received, 0)::text AS received_quantity, COALESCE(r.received_value, 0)::numeric(14,2)::text AS received_value
FROM purchase_order po
JOIN supplier_master sm ON sm.id = po.supplier_id
JOIN purchase_order_line l ON l.purchase_order_id = po.id AND l.revision = po.revision
JOIN item_master i ON i.id = l.item_id
JOIN uom_master u ON u.id = i.base_uom_id
JOIN brand_master b ON b.id = l.brand_id
JOIN pack_variant pv ON pv.id = l.pack_variant_id
JOIN uom_master pu ON pu.id = pv.pack_uom_id
LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received, sum(round(grl.pack_quantity * grl.rate, 2)) AS received_value
                   FROM goods_receipt_line grl WHERE grl.purchase_order_line_id = l.id) r ON true
WHERE po.id = ANY($1::uuid[]) AND po.branch_id = $2
ORDER BY po.order_date DESC, po.po_number DESC, l.line_no`,
    values: [[...new Set(purchaseOrderIds)], branchId],
  });
  return result.rows;
}

/**
 * Contract 5b, figures only (PUR-2 8.9 speed, 14.4): the same per-line figures
 * as receivedByPoLines for every CURRENT line of the given POs of the branch,
 * without labels and unordered, so the matching list can derive the status of
 * every line of its window in one light statement and read the labels of its
 * page only. The receipt sums are grouped once over the receipts of these POs
 * (a PO receipt line always references a current line of its receipt's PO,
 * inventory_validate_goods_receipt_line_po).
 */
export interface PoLineFiguresRow {
  purchase_order_id: string; po_number: string; order_date: string; purchase_order_line_id: string; line_no: number; pack_variant_id: string;
  ordered_quantity: string; received_quantity: string; received_value: string;
}

export async function poLineFigures(client: Reader, branchId: string, purchaseOrderIds: readonly string[]): Promise<PoLineFiguresRow[]> {
  if (purchaseOrderIds.length === 0) return [];
  const result = await client.query<PoLineFiguresRow>({
    name: 'inventory-purchaser-po-line-figures-v1',
    text: `SELECT po.id AS purchase_order_id, po.po_number, to_char(po.order_date, 'YYYY-MM-DD') AS order_date, l.id AS purchase_order_line_id, l.line_no,
       l.pack_variant_id, l.ordered_quantity::text AS ordered_quantity,
       COALESCE(r.received, 0)::text AS received_quantity, COALESCE(r.received_value, 0)::numeric(14,2)::text AS received_value
FROM purchase_order po
JOIN purchase_order_line l ON l.purchase_order_id = po.id AND l.revision = po.revision
LEFT JOIN (SELECT grl.purchase_order_line_id AS id, sum(grl.pack_quantity) AS received, sum(round(grl.pack_quantity * grl.rate, 2)) AS received_value
           FROM goods_receipt gr JOIN goods_receipt_line grl ON grl.goods_receipt_id = gr.id
           WHERE gr.purchase_order_id = ANY($1::uuid[]) AND grl.purchase_order_line_id IS NOT NULL
           GROUP BY grl.purchase_order_line_id) r ON r.id = l.id
WHERE po.id = ANY($1::uuid[]) AND po.branch_id = $2`,
    values: [[...new Set(purchaseOrderIds)], branchId],
  });
  return result.rows;
}

/**
 * Contract 5b companion (PUR-2 8.2 MatchDetail.receipts): the receipt lines of one PO line, oldest first.
 * A goods receipt has no number of its own: receipt_number is its supplier bill no, or its receipt date when it has none.
 */
export interface ReceiptLineOfPoLine { goods_receipt_id: string; receipt_number: string; received_at: Date; quantity: string; rate: string }

export async function receiptLinesOfPoLine(client: Reader, branchId: string, poLineId: string): Promise<ReceiptLineOfPoLine[]> {
  const result = await client.query<ReceiptLineOfPoLine>(
    `SELECT gr.id AS goods_receipt_id, COALESCE(gr.supplier_bill_no, to_char(gr.receipt_date, 'YYYY-MM-DD')) AS receipt_number, gr.created_at AS received_at, grl.pack_quantity::text AS quantity, grl.rate::text AS rate
     FROM goods_receipt_line grl JOIN goods_receipt gr ON gr.id = grl.goods_receipt_id JOIN stock_location sl ON sl.id = gr.location_id
     WHERE grl.purchase_order_line_id = $1 AND sl.branch_id = $2
     ORDER BY gr.created_at, gr.id, grl.line_no`,
    [poLineId, branchId],
  );
  return result.rows;
}

/** Contract 5b companion (PUR-2 8.10, 8.11): the PO of the branch a CURRENT PO line belongs to; null otherwise. No lock. */
export async function orderOfCurrentLine(client: Reader, branchId: string, poLineId: string): Promise<{ purchase_order_id: string } | null> {
  const result = await client.query<{ purchase_order_id: string }>(
    `SELECT po.id AS purchase_order_id FROM purchase_order_line l JOIN purchase_order po ON po.id = l.purchase_order_id AND po.revision = l.revision
     WHERE l.id = $1 AND po.branch_id = $2`,
    [poLineId, branchId],
  );
  return result.rows[0] ?? null;
}
