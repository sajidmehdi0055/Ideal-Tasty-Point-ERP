import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { PurchaseOrderRepository } from '../application/purchase-order-repository.js';
import { likePattern, toPage, withoutCursorText, type Page } from '../domain/paging.js';
import { PURCHASE_ORDER_STATUSES } from '../domain/purchase-order.js';
import type {
  PurchaseOrder, PurchaseOrderInput, PurchaseOrderLine, PurchaseOrderLineInput, PurchaseOrderLineView, PurchaseOrderListQuery,
  PurchaseOrderPatch, PurchaseOrderReceiptRef, PurchaseOrderStatus, PurchaseOrderStatusCounts, PurchaseOrderSummary, PurchaseOrderView,
} from '../domain/purchase-order.js';
import { appendPurchaseOrderAudit } from './purchase-order-audit.js';
import { assertPackBrandAndUnitActive } from './active-references.js';
import { withTransaction } from './transaction.js';
import type { PoReceiptLinkPort } from '../application/po-receipt-link-port.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { actorName, emitInventoryEvent } from './outbox-events.js';
import { clip } from '../domain/events.js';
import { queuePurchaserPoRows } from './purchaser-po-live.js';

/** Business date for "order date not in the future" (ADR-0010 A-01, same as ADR-0009 A-01). */
const BUSINESS_TIME_ZONE = 'Asia/Karachi';

const HEADER_COLUMNS = `po.id, po.po_number, po.branch_id, po.supplier_id, to_char(po.order_date, 'YYYY-MM-DD') AS order_date,
  po.status, po.status_reason, po.revision, po.created_at, po.updated_at, po.assigned_purchaser_id,
  (SELECT au.display_name FROM app_user au WHERE au.id = po.assigned_purchaser_id) AS assigned_purchaser_name, po.assigned_at`;

export interface PurchaseOrderHeaderRow {
  id: string;
  po_number: string;
  branch_id: string;
  supplier_id: string;
  order_date: string;
  status: PurchaseOrderStatus;
  status_reason: string | null;
  revision: number;
  created_at: Date;
  updated_at: Date;
  assigned_purchaser_id: string | null;
  assigned_purchaser_name: string | null;
  assigned_at: Date | null;
}

type Queryable = Pool | PoolClient;

/** Header in the caller's branch; `forUpdate` serialises edits, cancel/close and receipts (ADR-0010 D-05). */
export async function selectPurchaseOrderHeader(
  client: Queryable, id: string, branchId: string, forUpdate: boolean,
): Promise<PurchaseOrderHeaderRow | null> {
  const result = await client.query<PurchaseOrderHeaderRow>(
    `SELECT ${HEADER_COLUMNS} FROM purchase_order po WHERE po.id = $1 AND po.branch_id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
    [id, branchId],
  );
  const row = result.rows[0] ?? null;
  // PUR-1 (2.4): a PO locked for a write may publish its PURCHASER_PO rows at commit.
  if (row && forUpdate && 'release' in client) markRecordLocked(client, 'PURCHASE_ORDER', row.id);
  return row;
}

/** Current-revision lines with received/pending/excess derived in NUMERIC (ADR-0010 D-04), plus linked receipts. */
export async function loadPurchaseOrderDetail(client: Queryable, header: PurchaseOrderHeaderRow): Promise<PurchaseOrder> {
  const lines = await client.query<PurchaseOrderLine>(
    `SELECT l.id, l.line_no, l.item_id, l.brand_id, l.pack_variant_id, l.ordered_quantity, l.rate,
            round(r.received, 6)::text AS received_quantity,
            round(greatest(l.ordered_quantity - r.received, 0), 6)::text AS pending_quantity,
            round(greatest(r.received - l.ordered_quantity, 0), 6)::text AS excess_quantity
     FROM purchase_order_line l
     CROSS JOIN LATERAL (SELECT COALESCE(sum(grl.pack_quantity), 0)::numeric AS received
                         FROM goods_receipt_line grl WHERE grl.purchase_order_line_id = l.id) r
     WHERE l.purchase_order_id = $1 AND l.revision = $2
     ORDER BY l.line_no`,
    [header.id, header.revision],
  );
  const receipts = await client.query<Omit<PurchaseOrderReceiptRef, 'created_at'> & { created_at: Date }>(
    `SELECT id, to_char(receipt_date, 'YYYY-MM-DD') AS receipt_date, supplier_bill_no, created_at
     FROM goods_receipt WHERE purchase_order_id = $1 ORDER BY receipt_date, created_at, id`,
    [header.id],
  );
  return {
    ...header,
    created_at: header.created_at.toISOString(),
    updated_at: header.updated_at.toISOString(),
    assigned_at: header.assigned_at ? header.assigned_at.toISOString() : null,
    lines: lines.rows,
    receipts: receipts.rows.map(r => ({ ...r, created_at: r.created_at.toISOString() })),
  };
}

/**
 * Adds the display fields to a loaded detail (ADR-0021 D-01.2): supplier name
 * and, per line, item code / name / base unit, brand and pack unit. Only API
 * responses carry them; audit snapshots keep the plain detail.
 */
export async function withPurchaseOrderLabels(client: Queryable, order: PurchaseOrder): Promise<PurchaseOrderView> {
  const supplier = await client.query<{ name: string }>('SELECT name FROM supplier_master WHERE id = $1', [order.supplier_id]);
  const labels = await client.query<Omit<PurchaseOrderLineView, keyof PurchaseOrderLine> & { pack_variant_id: string }>(
    `SELECT pv.id AS pack_variant_id, im.item_code, im.item_name, bu.name AS base_uom, b.name AS brand_name,
            pu.name AS pack_uom_name, pv.conversion_factor
     FROM pack_variant pv
     JOIN item_master im ON im.id = pv.item_id
     JOIN uom_master bu ON bu.id = im.base_uom_id
     JOIN brand_master b ON b.id = pv.brand_id
     JOIN uom_master pu ON pu.id = pv.pack_uom_id
     WHERE pv.id = ANY($1::uuid[])`,
    [[...new Set(order.lines.map(line => line.pack_variant_id))]],
  );
  const byPack = new Map(labels.rows.map(({ pack_variant_id, ...label }) => [pack_variant_id, label]));
  return {
    ...order,
    supplier_name: supplier.rows[0]?.name ?? '',
    lines: order.lines.map(line => {
      const label = byPack.get(line.pack_variant_id);
      if (!label) throw new Error('Purchase order line references a missing pack variant');
      return { ...line, ...label };
    }),
  };
}

/**
 * Called inside the goods receipt transaction after the receipt lines are
 * written. The PO row is already locked FOR UPDATE and `before` was loaded
 * before the receipt was inserted. Status becomes RECEIVED when every current
 * line has received at least its ordered quantity, otherwise
 * PARTIALLY_RECEIVED (owner decisions O-03/O-06); audited as action RECEIPT.
 */
export async function refreshPurchaseOrderAfterReceipt(
  client: PoolClient, header: PurchaseOrderHeaderRow, before: PurchaseOrder, goodsReceiptId: string, auth: AuthContext,
): Promise<void> {
  const complete = await client.query<{ complete: boolean }>(
    `SELECT COALESCE(bool_and(r.received >= l.ordered_quantity), false) AS complete
     FROM purchase_order_line l
     CROSS JOIN LATERAL (SELECT COALESCE(sum(grl.pack_quantity), 0) AS received
                         FROM goods_receipt_line grl WHERE grl.purchase_order_line_id = l.id) r
     WHERE l.purchase_order_id = $1 AND l.revision = $2`,
    [header.id, header.revision],
  );
  const status: PurchaseOrderStatus = complete.rows[0]?.complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
  const updated = await client.query<PurchaseOrderHeaderRow>(
    `UPDATE purchase_order po SET status = $2, updated_at = clock_timestamp() WHERE po.id = $1 RETURNING ${HEADER_COLUMNS}`,
    [header.id, status],
  );
  const after = await loadPurchaseOrderDetail(client, updated.rows[0]!);
  await appendPurchaseOrderAudit(client, auth, 'RECEIPT', before, after, goodsReceiptId);
  await queuePurchaserPoRows(client, auth.branchId, header.id);
}

/** PUR-1 (9.1): 409 PURCHASER_NOT_ASSIGNABLE unless the user is an active PURCHASER of the branch (trigger backstop). */
async function assertAssignable(client: PoolClient, userId: string, branchId: string): Promise<void> {
  const user = await client.query<{ ok: boolean }>(
    `SELECT true AS ok FROM app_user WHERE id = $1 AND branch_id = $2 AND role = 'PURCHASER' AND active`, [userId, branchId],
  );
  if (!user.rows[0]) throw new AppError(409, 'PURCHASER_NOT_ASSIGNABLE', 'A purchase order can only be assigned to an active Purchaser of this branch');
}

/** PUR-1 (11): po.assigned to the named assignee only (dedupe po:<id>:assigned:<audit id>). */
async function emitPoAssigned(client: PoolClient, auth: AuthContext, order: PurchaseOrderView, auditId: string): Promise<void> {
  if (!order.assigned_purchaser_id) return;
  await emitInventoryEvent(client, auth, 'po.assigned', {
    entityId: order.id, locationId: null, dedupeKey: `po:${order.id}:assigned:${auditId}`,
    facts: {
      purchase_order_id: order.id, po_number: order.po_number, supplier_name: clip(order.supplier_name || order.po_number),
      line_count: order.lines.length, assigned_user_id: order.assigned_purchaser_id, assigned_by_name: await actorName(client, auth),
    },
  });
}

async function assertOrderDateNotFuture(client: PoolClient, orderDate: string): Promise<void> {
  const check = await client.query<{ future: boolean }>(
    `SELECT $1::date > (now() AT TIME ZONE '${BUSINESS_TIME_ZONE}')::date AS future`, [orderDate],
  );
  if (check.rows[0]?.future) throw new AppError(400, 'INVALID_ORDER_DATE', 'order_date cannot be in the future');
}

async function assertSupplierUsable(client: PoolClient, supplierId: string): Promise<void> {
  const supplier = await client.query<{ active: boolean }>('SELECT active FROM supplier_master WHERE id = $1 FOR SHARE', [supplierId]);
  if (!supplier.rows[0]) throw new AppError(400, 'INVALID_REFERENCE', 'supplier_id does not reference an existing supplier');
  if (!supplier.rows[0].active) throw new AppError(409, 'SUPPLIER_INACTIVE', 'A purchase order cannot be placed with an inactive supplier');
}

/**
 * Branch ownership first (false = some item is missing or in another branch,
 * reported as 404 without leaking), then active items and matching, active
 * pack variants (ADR-0010 A-02).
 */
async function checkLines(client: PoolClient, lines: PurchaseOrderLineInput[], auth: AuthContext): Promise<boolean> {
  const itemIds = [...new Set(lines.map(l => l.item_id))];
  // FOR SHARE (in id order): an item cannot be deactivated while this order is written.
  const items = await client.query<{ id: string; branch_id: string; active: boolean }>(
    'SELECT id, branch_id, active FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [itemIds],
  );
  const itemById = new Map(items.rows.map(r => [r.id, r]));
  if (itemIds.some(id => itemById.get(id)?.branch_id !== auth.branchId)) return false;
  lines.forEach((line, i) => {
    if (!itemById.get(line.item_id)?.active) throw new AppError(409, 'ITEM_INACTIVE', `lines[${i}]: item is inactive`);
  });
  const packIds = [...new Set(lines.map(l => l.pack_variant_id))];
  const packs = await client.query<{ id: string; item_id: string; brand_id: string; active: boolean }>(
    'SELECT id, item_id, brand_id, active FROM pack_variant WHERE id = ANY($1::uuid[]) FOR SHARE', [packIds],
  );
  const packById = new Map(packs.rows.map(r => [r.id, r]));
  lines.forEach((line, i) => {
    const pack = packById.get(line.pack_variant_id);
    if (!pack || pack.item_id !== line.item_id || pack.brand_id !== line.brand_id) {
      throw new AppError(400, 'INVALID_REFERENCE', `lines[${i}]: pack_variant_id does not belong to the given item_id/brand_id combination`);
    }
    if (!pack.active) throw new AppError(409, 'PACK_VARIANT_INACTIVE', `lines[${i}]: pack variant is inactive`);
  });
  await assertPackBrandAndUnitActive(client, lines.map(l => l.pack_variant_id), i => `lines[${i}]: `);
  return true;
}

async function insertLines(client: PoolClient, orderId: string, revision: number, lines: PurchaseOrderLineInput[]): Promise<void> {
  for (const [i, line] of lines.entries()) {
    await client.query(
      `INSERT INTO purchase_order_line (id, purchase_order_id, revision, line_no, item_id, brand_id, pack_variant_id, ordered_quantity, rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [randomUUID(), orderId, revision, i + 1, line.item_id, line.brand_id, line.pack_variant_id, line.ordered_quantity, line.rate ?? null],
    );
  }
}

export class PgPurchaseOrderRepository implements PurchaseOrderRepository {
  /** `receiptLinks`: the Purchaser port (5.2); without it the PO edit relies on the database trigger (test harness only). */
  constructor(private readonly pool: Pool, private readonly receiptLinks?: PoReceiptLinkPort) {}

  async create(input: PurchaseOrderInput, auth: AuthContext): Promise<PurchaseOrderView | null> {
    return withTransaction(this.pool, async (client) => {
      if (!await checkLines(client, input.lines, auth)) return null;
      await assertSupplierUsable(client, input.supplier_id);
      await assertOrderDateNotFuture(client, input.order_date);
      const assignee = input.assigned_purchaser_id ?? null;
      if (assignee !== null) await assertAssignable(client, assignee, auth.branchId);
      const inserted = await client.query<PurchaseOrderHeaderRow>(
        `INSERT INTO purchase_order AS po (id, branch_id, supplier_id, order_date, assigned_purchaser_id, assigned_by)
         VALUES ($1, $2, $3, $4::date, $5, $6) RETURNING ${HEADER_COLUMNS}`,
        [randomUUID(), auth.branchId, input.supplier_id, input.order_date, assignee, assignee === null ? null : auth.userId],
      );
      const header = inserted.rows[0];
      if (!header) throw new Error('Purchase order insert did not return a record');
      markRecordLocked(client, 'PURCHASE_ORDER', header.id);
      await insertLines(client, header.id, header.revision, input.lines);
      const order = await loadPurchaseOrderDetail(client, header);
      const auditId = await appendPurchaseOrderAudit(client, auth, 'CREATE', null, order);
      const view = await withPurchaseOrderLabels(client, order);
      if (assignee !== null) {
        await emitPoAssigned(client, auth, view, auditId);
        await queuePurchaserPoRows(client, auth.branchId, header.id);
      }
      return view;
    });
  }

  /**
   * PUR-1 (9.1): set, change or remove the purchaser of an open PO. The same
   * assignee again answers the PO and writes nothing.
   */
  async assign(id: string, purchaserId: string | null, auth: AuthContext): Promise<PurchaseOrderView | null> {
    return withTransaction(this.pool, async (client) => {
      const header = await selectPurchaseOrderHeader(client, id, auth.branchId, true);
      if (!header) return null;
      if (header.status !== 'ISSUED' && header.status !== 'PARTIALLY_RECEIVED') {
        throw new AppError(409, 'PO_NOT_OPEN', `Purchase order ${header.po_number} is ${header.status}; only an open purchase order can be assigned`);
      }
      const before = await loadPurchaseOrderDetail(client, header);
      if (header.assigned_purchaser_id === purchaserId) return withPurchaseOrderLabels(client, before);
      if (purchaserId !== null) await assertAssignable(client, purchaserId, auth.branchId);
      const updated = await client.query<PurchaseOrderHeaderRow>(
        `UPDATE purchase_order po SET assigned_purchaser_id = $2, assigned_by = $3, updated_at = clock_timestamp()
         WHERE po.id = $1 RETURNING ${HEADER_COLUMNS}`,
        [id, purchaserId, purchaserId === null ? null : auth.userId],
      );
      const after = await loadPurchaseOrderDetail(client, updated.rows[0]!);
      const auditId = await appendPurchaseOrderAudit(client, auth, purchaserId === null ? 'UNASSIGN' : 'ASSIGN', before, after);
      const view = await withPurchaseOrderLabels(client, after);
      await emitPoAssigned(client, auth, view, auditId);
      await queuePurchaserPoRows(client, auth.branchId, id, header.assigned_purchaser_id);
      return view;
    });
  }

  async update(id: string, patch: PurchaseOrderPatch, auth: AuthContext): Promise<PurchaseOrderView | null> {
    return withTransaction(this.pool, async (client) => {
      const header = await selectPurchaseOrderHeader(client, id, auth.branchId, true);
      if (!header) return null;
      if (header.status !== 'ISSUED') {
        throw new AppError(409, 'PO_NOT_EDITABLE', `Purchase order ${header.po_number} is ${header.status}; it can only be edited before its first receipt`);
      }
      const before = await loadPurchaseOrderDetail(client, header);
      if (patch.lines && !await checkLines(client, patch.lines, auth)) {
        throw new AppError(404, 'NOT_FOUND', 'Referenced item not found');
      }
      const supplierId = patch.supplier_id ?? header.supplier_id;
      await assertSupplierUsable(client, supplierId);
      if (patch.order_date !== undefined) await assertOrderDateNotFuture(client, patch.order_date);
      // PUR-1 re-check N-7 (9.1): the order date is fixed once a purchaser purchase on this PO is submitted (trigger backstop).
      if (patch.order_date !== undefined && patch.order_date !== header.order_date && this.receiptLinks
          && await this.receiptLinks.hasSubmittedPurchases(client, auth.branchId, id)) {
        throw new AppError(409, 'PO_DATE_LOCKED', 'Purchaser entries exist on this PO; its date cannot change.');
      }
      const revision = patch.lines ? header.revision + 1 : header.revision;
      const updated = await client.query<PurchaseOrderHeaderRow>(
        `UPDATE purchase_order po SET supplier_id = $2, order_date = $3::date, revision = $4, updated_at = clock_timestamp()
         WHERE po.id = $1 RETURNING ${HEADER_COLUMNS}`,
        [id, supplierId, patch.order_date ?? header.order_date, revision],
      );
      const updatedHeader = updated.rows[0]!;
      if (patch.lines) await insertLines(client, id, revision, patch.lines);
      const after = await loadPurchaseOrderDetail(client, updatedHeader);
      await appendPurchaseOrderAudit(client, auth, 'UPDATE', before, after);
      await queuePurchaserPoRows(client, auth.branchId, id);
      return withPurchaseOrderLabels(client, after);
    });
  }

  async cancel(id: string, reason: string, auth: AuthContext): Promise<PurchaseOrderView | null> {
    return this.finish(id, reason, auth, 'ISSUED', 'CANCELLED', 'CANCEL',
      'Only a purchase order without receipts (ISSUED) can be cancelled; a partly received one is closed instead');
  }

  async close(id: string, reason: string, auth: AuthContext): Promise<PurchaseOrderView | null> {
    return this.finish(id, reason, auth, 'PARTIALLY_RECEIVED', 'CLOSED', 'CLOSE',
      'Only a partly received purchase order can be closed; one without receipts is cancelled instead');
  }

  private async finish(
    id: string, reason: string, auth: AuthContext,
    from: PurchaseOrderStatus, to: PurchaseOrderStatus, action: 'CANCEL' | 'CLOSE', conflictMessage: string,
  ): Promise<PurchaseOrderView | null> {
    return withTransaction(this.pool, async (client) => {
      const header = await selectPurchaseOrderHeader(client, id, auth.branchId, true);
      if (!header) return null;
      if (header.status !== from) {
        throw new AppError(409, 'PO_STATUS_CONFLICT', `Purchase order ${header.po_number} is ${header.status}. ${conflictMessage}`);
      }
      const before = await loadPurchaseOrderDetail(client, header);
      const updated = await client.query<PurchaseOrderHeaderRow>(
        `UPDATE purchase_order po SET status = $2, status_reason = $3, updated_at = clock_timestamp()
         WHERE po.id = $1 RETURNING ${HEADER_COLUMNS}`,
        [id, to, reason],
      );
      const after = await loadPurchaseOrderDetail(client, updated.rows[0]!);
      await appendPurchaseOrderAudit(client, auth, action, before, after);
      await queuePurchaserPoRows(client, auth.branchId, id);
      return withPurchaseOrderLabels(client, after);
    });
  }

  async list(query: Omit<PurchaseOrderListQuery, 'summary'>, auth: AuthContext): Promise<Page<PurchaseOrderSummary>> {
    const limit = query.limit;
    const cursor = query.cursor ?? null;
    const result = await this.pool.query<Omit<PurchaseOrderSummary, 'created_at' | 'updated_at'> & {
      created_at: Date; updated_at: Date; created_at_text: string;
    }>(
      `SELECT po.id, po.po_number, po.supplier_id, sm.name AS supplier_name, to_char(po.order_date, 'YYYY-MM-DD') AS order_date,
              po.status,
              (SELECT count(*) FROM purchase_order_line l WHERE l.purchase_order_id = po.id AND l.revision = po.revision)::int AS line_count,
              (SELECT count(*) FROM goods_receipt gr WHERE gr.purchase_order_id = po.id)::int AS receipt_count,
              po.assigned_purchaser_id, (SELECT au.display_name FROM app_user au WHERE au.id = po.assigned_purchaser_id) AS assigned_purchaser_name,
              po.created_at, po.updated_at, po.created_at::text AS created_at_text
       FROM purchase_order po JOIN supplier_master sm ON sm.id = po.supplier_id
       WHERE po.branch_id = $1 AND ($2::text IS NULL OR po.status = $2)
         AND ($3::uuid IS NULL OR po.supplier_id = $3)
         AND ($4::date IS NULL OR po.order_date >= $4::date) AND ($5::date IS NULL OR po.order_date <= $5::date)
         AND ($6::text IS NULL OR po.po_number ILIKE $6 OR sm.name ILIKE $6)
         AND ($7::date IS NULL OR (po.order_date, po.created_at, po.id) < ($7::date, $8::timestamptz, $9::uuid))
         AND ($11::uuid IS NULL OR po.assigned_purchaser_id = $11)
         AND ($12::text IS NULL OR ($12 = 'yes') = (po.assigned_purchaser_id IS NOT NULL))
       ORDER BY po.order_date DESC, po.created_at DESC, po.id DESC
       LIMIT $10`,
      [
        auth.branchId, query.status ?? null, query.supplier_id ?? null, query.date_from ?? null, query.date_to ?? null,
        query.search ? likePattern(query.search) : null,
        cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, limit === undefined ? null : limit + 1,
        query.purchaser_id ?? null, query.assigned ?? null,
      ],
    );
    const map = (row: (typeof result.rows)[number]): PurchaseOrderSummary => {
      const r = withoutCursorText(row);
      return { ...r, created_at: r.created_at.toISOString(), updated_at: r.updated_at.toISOString() };
    };
    if (limit === undefined) return { rows: result.rows.map(map), next_cursor: null };
    return toPage(result.rows, limit, row => [row.order_date, row.created_at_text, row.id], map);
  }

  async statusCounts(auth: AuthContext): Promise<PurchaseOrderStatusCounts> {
    const result = await this.pool.query<{ status: PurchaseOrderStatus; n: number }>(
      'SELECT status, count(*)::int AS n FROM purchase_order WHERE branch_id = $1 GROUP BY status',
      [auth.branchId],
    );
    const counts = Object.fromEntries(PURCHASE_ORDER_STATUSES.map(status => [status, 0])) as PurchaseOrderStatusCounts;
    for (const row of result.rows) counts[row.status] = row.n;
    return counts;
  }

  async get(id: string, auth: AuthContext): Promise<PurchaseOrderView | null> {
    // One snapshot for header, lines and receipts, so a concurrent receipt or
    // edit can never produce a mixed view.
    const client = await this.pool.connect();
    let rollbackFailed = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const header = await selectPurchaseOrderHeader(client, id, auth.branchId, false);
      const order = header ? await withPurchaseOrderLabels(client, await loadPurchaseOrderDetail(client, header)) : null;
      await client.query('COMMIT');
      return order;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        rollbackFailed = true;
        throw new AggregateError([error, rollbackError], 'Read and rollback failed');
      }
      throw error;
    } finally {
      client.release(rollbackFailed);
    }
  }
}
