import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  assignedOrderDetail, lockOrderForPurchaser, orderLinesForReview, supplierForShop, type PurchaserOrderLock,
} from '../../inventory/contracts/purchaser-reads.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { markRecordLocked, queuePurchaserChange } from '../../platform/outbox/record-locks.js';
import { clip, PURCHASE_SUBMITTED, purchaseSubmittedFacts } from '../domain/events.js';
import { purchaseLiveRow } from '../domain/live-rows.js';
import type { PurchaseFields } from '../domain/schemas.js';
import type { Purchase } from '../domain/types.js';
import { writePurchaseEntry } from './account-sql.js';
import { auditSnapshot, boughtByPack, orderLine, purchaseDetails, purchaseRows } from './purchase-read.js';

/**
 * Purchaser writes (pur-1-contract.md 6, 8.8 – 8.11). Lock order (2.4): the
 * PO FOR SHARE, then purchaser_purchase rows FOR UPDATE (id order), then
 * purchaser_photo rows FOR UPDATE (id order), then inserts, the outbox, and
 * the queued live rows (written at commit). Every check here comes first with
 * a clear code; the database triggers repeat the essentials.
 */
export const OPEN = new Set(['ISSUED', 'PARTIALLY_RECEIVED']);
export const MAX_PHOTOS_PER_REVISION = 4;
export const MAX_PHOTOS_ATTACHED = 8;

export const purchaseNotFound = () => new AppError(404, 'PURCHASE_NOT_FOUND', 'Purchase not found');
export const poNotFound = () => new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Purchase order not found');

/** 6.2 point 1: the PO in the branch, assigned to the caller (else 404), open (else 409 PO_NOT_OPEN); FOR SHARE. */
export async function lockAssignedOpenOrder(client: PoolClient, auth: AuthContext, poId: string): Promise<PurchaserOrderLock> {
  const po = await lockOrderForPurchaser(client, auth.branchId, poId);
  if (!po || po.assigned_purchaser_id !== auth.userId) throw poNotFound();
  if (!OPEN.has(po.status)) throw new AppError(409, 'PO_NOT_OPEN', `Purchase order ${po.po_number} is ${po.status}; purchases are recorded only on an open order`);
  return po;
}

export interface CheckedContent {
  lines: { purchase_order_line_id: string; pack_variant_id: string; quantity: string; rate: string; amount: string }[];
  total: string;
  supplierId: string | null;
  shopName: string | null;
  photoIds: string[];
  newPhotoIds: string[];
}

/** The current PO lines (no prices / stock), for 409 PO_CHANGED (the client re-maps by pack). */
async function poChanged(client: PoolClient, auth: AuthContext, poId: string): Promise<AppError> {
  const detail = await assignedOrderDetail(client, auth.branchId, auth.userId, poId);
  const bought = await boughtByPack(client, poId);
  return new AppError(409, 'PO_CHANGED', 'The order was changed. Please check it again.', {
    lines: (detail?.lines ?? []).map(line => orderLine(line, bought.get(line.pack_variant_id)?.bought ?? 0n)),
  });
}

/** Asia/Karachi today, read on the caller's transaction client (re-check N-7: the trigger's now() is the same transaction's). */
export async function karachiToday(client: PoolClient): Promise<{ today: string; twoBack: string }> {
  const result = await client.query<{ today: string; two_back: string }>(
    `SELECT to_char(t, 'YYYY-MM-DD') AS today, to_char(t - 2, 'YYYY-MM-DD') AS two_back
     FROM (SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS t) x`,
  );
  const row = result.rows[0]!;
  return { today: row.today, twoBack: row.two_back };
}

/** 6.2 point 5 (O-3): today − 2 … today, never before the PO's order date; measured at submit. */
export async function checkPurchaseDate(client: PoolClient, purchasedOn: string, orderDate: string): Promise<void> {
  const { today, twoBack } = await karachiToday(client);
  const earliest = orderDate > twoBack ? orderDate : twoBack;
  const latest = today;
  if (earliest > latest) {
    throw new AppError(400, 'PURCHASE_DATE_INVALID', `This PO starts on ${orderDate}; record purchases from that day.`,
      { earliest, latest, reason: 'PO_NOT_STARTED' });
  }
  if (purchasedOn < earliest || purchasedOn > latest) {
    throw new AppError(400, 'PURCHASE_DATE_INVALID', `The purchase date must be from ${earliest} to ${latest}`, { earliest, latest });
  }
}

/**
 * 6.2 points 2 – 6 on the request's content. `purchaseId` is null for a new
 * purchase. With `submit` false only the draft rules apply (8.8).
 */
export async function checkContent(
  client: PoolClient, auth: AuthContext, po: PurchaserOrderLock, fields: PurchaseFields, purchaseId: string | null, submit: boolean,
): Promise<CheckedContent> {
  // 2. Lines: current lines of the PO, each once.
  const current = new Map(po.lines.filter(l => l.revision === po.revision).map(l => [l.id, l]));
  const any = new Set(po.lines.map(l => l.id));
  if (submit && fields.lines.length === 0) throw new AppError(400, 'VALIDATION_ERROR', 'A purchase needs at least one line', { field: 'lines' });
  const seenLines = new Set<string>();
  const seenPacks = new Set<string>();
  const lines: CheckedContent['lines'] = [];
  for (const [i, line] of fields.lines.entries()) {
    const poLine = current.get(line.purchase_order_line_id);
    if (!poLine) {
      if (any.has(line.purchase_order_line_id)) throw await poChanged(client, auth, po.purchase_order_id);
      throw new AppError(400, 'PO_LINE_NOT_ON_PO', `lines[${i}]: not a line of this purchase order`);
    }
    if (seenLines.has(poLine.id) || seenPacks.has(poLine.pack_variant_id)) {
      throw new AppError(400, 'DUPLICATE_PO_LINE', `lines[${i}]: this purchase order line is already in the purchase`);
    }
    seenLines.add(poLine.id);
    seenPacks.add(poLine.pack_variant_id);
    lines.push({ purchase_order_line_id: poLine.id, pack_variant_id: poLine.pack_variant_id, quantity: line.quantity, rate: line.rate, amount: '' });
  }
  // 3. Amounts and total in PostgreSQL numeric.
  let total = '0.00';
  if (lines.length > 0) {
    const amounts = await client.query<{ amount: string; fits: boolean; total: string; total_fits: boolean }>(
      `SELECT round(q::numeric * r::numeric, 2)::text AS amount, round(q::numeric * r::numeric, 2) < 1000000000000 AS fits,
              sum(round(q::numeric * r::numeric, 2)) OVER ()::text AS total,
              sum(round(q::numeric * r::numeric, 2)) OVER () < 1000000000000 AS total_fits
       FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS t(q, r, n) ORDER BY n`,
      [lines.map(l => l.quantity), lines.map(l => l.rate)],
    );
    amounts.rows.forEach((row, i) => {
      if (!row.fits || !row.total_fits) throw new AppError(400, 'AMOUNT_TOO_LARGE', `lines[${i}]: the amount is too large`);
      lines[i]!.amount = row.amount;
    });
    total = amounts.rows[0]!.total;
  }
  // 4. Shop: exactly one of a supplier of the list or a typed name.
  let supplierId: string | null = null;
  let shopName: string | null = null;
  if (fields.shop && 'supplier_id' in fields.shop) {
    const supplier = await supplierForShop(client, fields.shop.supplier_id);
    if (!supplier || !supplier.active) throw new AppError(400, 'INVALID_SHOP', 'The shop must be an active supplier of the list, or a typed name');
    supplierId = supplier.id;
  } else if (fields.shop) {
    shopName = fields.shop.name;
  }
  if (submit && supplierId === null && shopName === null) throw new AppError(400, 'SHOP_REQUIRED', 'Choose the shop from the list or type its name');
  if (fields.no_bill_reason !== null && !fields.no_bill) {
    throw new AppError(400, 'VALIDATION_ERROR', 'A reason is given only with "Bill nahi mila"', { field: 'no_bill_reason' });
  }
  if (fields.no_bill_reason !== null && fields.no_bill_reason.length < 3) {
    throw new AppError(400, 'NO_BILL_REASON_REQUIRED', 'Write why there is no bill (at least 3 characters)');
  }
  // 5. Date (O-3), at submit only.
  if (submit) await checkPurchaseDate(client, fields.purchased_on, po.order_date);
  // 6. Photos.
  if (fields.photo_ids.length > MAX_PHOTOS_PER_REVISION) {
    throw new AppError(400, 'TOO_MANY_PHOTOS', `At most ${MAX_PHOTOS_PER_REVISION} bill photos per purchase`);
  }
  let newPhotoIds: string[] = [];
  if (fields.photo_ids.length > 0) {
    const photos = await client.query<{ id: string; uploaded_by: string; branch_id: string; purchase_id: string | null }>(
      'SELECT id, uploaded_by, branch_id, purchase_id FROM purchaser_photo WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [fields.photo_ids],
    );
    const byId = new Map(photos.rows.map(p => [p.id, p]));
    const unusable = fields.photo_ids.filter(photoId => {
      const photo = byId.get(photoId);
      return !photo || photo.uploaded_by !== auth.userId || photo.branch_id !== auth.branchId
        || (photo.purchase_id !== null && photo.purchase_id !== purchaseId);
    });
    if (unusable.length > 0) throw new AppError(409, 'PHOTO_NOT_USABLE', 'A photo is not yours or belongs to another purchase', { photo_ids: unusable });
    newPhotoIds = fields.photo_ids.filter(photoId => byId.get(photoId)!.purchase_id === null);
    if (newPhotoIds.length > 0) {
      const attached = purchaseId === null ? 0 : Number((await client.query<{ n: string }>(
        'SELECT count(*) AS n FROM purchaser_photo WHERE purchase_id = $1', [purchaseId])).rows[0]!.n);
      if (attached + newPhotoIds.length > MAX_PHOTOS_ATTACHED) {
        throw new AppError(409, 'PHOTO_ATTACH_LIMIT', 'Too many photos on this draft. Discard it and start again.');
      }
    }
  }
  if (submit && !fields.no_bill && fields.photo_ids.length === 0) {
    throw new AppError(409, 'PHOTO_REQUIRED', 'Add a bill photo, or tick "Bill nahi mila" and write why');
  }
  if (submit && fields.no_bill && fields.no_bill_reason === null) {
    throw new AppError(400, 'NO_BILL_REASON_REQUIRED', 'Write why there is no bill');
  }
  return { lines, total, supplierId, shopName, photoIds: fields.photo_ids, newPhotoIds };
}

/** Inserts the revision's lines and photo links (photos new to this purchase are attached first). */
export async function writeContent(client: PoolClient, purchaseId: string, revision: number, content: CheckedContent): Promise<void> {
  for (const [i, line] of content.lines.entries()) {
    await client.query(
      `INSERT INTO purchaser_purchase_line (id, purchase_id, revision, line_no, purchase_order_line_id, pack_variant_id, quantity, rate, amount)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [randomUUID(), purchaseId, revision, i + 1, line.purchase_order_line_id, line.pack_variant_id, line.quantity, line.rate, line.amount],
    );
  }
  for (const photoId of [...content.newPhotoIds].sort()) {
    await client.query('UPDATE purchaser_photo SET purchase_id = $1 WHERE id = $2 AND purchase_id IS NULL', [purchaseId, photoId]);
  }
  for (const [i, photoId] of content.photoIds.entries()) {
    await client.query('INSERT INTO purchaser_purchase_photo (purchase_id, revision, position, photo_id) VALUES ($1, $2, $3, $4)',
      [purchaseId, revision, i + 1, photoId]);
  }
}

export type PurchaseAuditAction = 'CREATE' | 'SAVE' | 'SUBMIT' | 'RECEIVE' | 'LINK' | 'CANCEL';

/** 12: one audit row in the same transaction, with before / after snapshots. */
export async function appendPurchaseAudit(
  client: PoolClient, auth: AuthContext, purchaseId: string, action: PurchaseAuditAction,
  before: Record<string, unknown> | null, after: Record<string, unknown>, goodsReceiptId: string | null = null,
): Promise<void> {
  await appendPurchaseAudits(client, auth, [{ purchaseId, action, before, after, goodsReceiptId }]);
}

/** 12: several audit rows in one statement (the receipt link port). */
export async function appendPurchaseAudits(client: PoolClient, auth: AuthContext, entries: {
  purchaseId: string; action: PurchaseAuditAction; before: Record<string, unknown> | null; after: Record<string, unknown>; goodsReceiptId: string | null;
}[]): Promise<void> {
  if (entries.length === 0) return;
  await client.query(
    `INSERT INTO purchaser_purchase_audit (id, branch_id, purchase_id, action, actor_id, actor_role, session_id, goods_receipt_id, before_data, after_data)
     SELECT r.id, $2, r.purchase_id, r.action, $3, $4, $5, r.goods_receipt_id, r.before_data, r.after_data
     FROM jsonb_to_recordset($1::jsonb) AS r(ord int, id uuid, purchase_id uuid, action text, goods_receipt_id uuid, before_data jsonb, after_data jsonb)
     ORDER BY r.ord`,
    [JSON.stringify(entries.map((e, i) => ({
      ord: i, id: randomUUID(), purchase_id: e.purchaseId, action: e.action, goods_receipt_id: e.goodsReceiptId, before_data: e.before, after_data: e.after,
    }))), auth.branchId, auth.userId, auth.role, auth.sessionId ?? null],
  );
}

/** Locks one purchase of the branch FOR UPDATE (after the PO FOR SHARE) and marks it for the live writer. */
export async function lockPurchase(client: PoolClient, branchId: string, id: string) {
  const result = await client.query<{
    id: string; purchase_number: string; purchase_order_id: string; purchaser_id: string; status: string; revision: number;
    received_goods_receipt_id: string | null; submitted_at: Date | null;
  }>(
    `SELECT id, purchase_number, purchase_order_id, purchaser_id, status, revision, received_goods_receipt_id, submitted_at
     FROM purchaser_purchase WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
    [id, branchId],
  );
  const row = result.rows[0] ?? null;
  if (row) markRecordLocked(client, 'PURCHASER_PURCHASE', row.id);
  return row;
}

/** The PO id of a purchase without a lock (to take the PO lock first, 2.4). */
export async function purchaseHead(client: Pick<PoolClient, 'query'>, branchId: string, id: string) {
  const result = await client.query<{ purchase_order_id: string; purchaser_id: string; status: string }>(
    'SELECT purchase_order_id, purchaser_id, status FROM purchaser_purchase WHERE id = $1 AND branch_id = $2', [id, branchId],
  );
  return result.rows[0] ?? null;
}

/** The full Purchase answer, read in the caller's transaction. */
export async function detailOf(client: PoolClient, branchId: string, id: string): Promise<Purchase> {
  const [detail] = await purchaseDetails(client, branchId, [id], {
    orderLines: async poId => (await orderLinesForReview(client, branchId, poId))?.lines ?? [],
  });
  if (!detail) throw new Error('Purchaser purchase disappeared inside its transaction');
  return detail;
}

/** Queues the PURCHASER_PURCHASE live rows of submitted purchases (10.3; written at commit). */
export async function queuePurchaseRows(client: PoolClient, branchId: string, ids: readonly string[]): Promise<void> {
  for (const row of await purchaseRows(client, branchId, ids)) {
    if (row.submitted_at === null) continue;
    markRecordLocked(client, 'PURCHASER_PURCHASE', row.id);
    queuePurchaserChange(client, branchId, { kind: 'purchase', id: row.id, fields: purchaseLiveRow(row) });
  }
}

/** Queues the PURCHASER_PURCHASE live row of one submitted purchase. */
export async function queuePurchaseRow(client: PoolClient, branchId: string, id: string): Promise<void> {
  await queuePurchaseRows(client, branchId, [id]);
}

/** Submit (6.2): the status change, audit SUBMIT, the PUR-2 cash entry, the outbox event and the live row. */
export async function submitStored(client: PoolClient, auth: AuthContext, id: string): Promise<void> {
  const before = await auditSnapshot(client, id);
  await client.query(`UPDATE purchaser_purchase SET status = 'SUBMITTED' WHERE id = $1`, [id]);
  await appendPurchaseAudit(client, auth, id, 'SUBMIT', before, await auditSnapshot(client, id));
  // PUR-2 (pur-2-contract.md 6.1): a CASH purchase reduces the purchaser's advance at submit (R-95, R-100).
  await writePurchaseEntry(client, auth, id, 'PURCHASE');
  const [row] = await purchaseRows(client, auth.branchId, [id]);
  if (!row) throw new Error('Submitted purchase disappeared inside its transaction');
  const facts = purchaseSubmittedFacts.parse({
    purchase_id: row.id, purchase_number: row.purchase_number, purchase_order_id: row.purchase_order_id, po_number: row.po_number,
    purchaser_name: clip(row.purchaser_name, 120), shop_name: clip(row.shop_name ?? '', 60), line_count: row.line_count, no_bill: row.no_bill,
    purchased_on: row.purchased_on,
  });
  await appendOutboxEvent(client, {
    eventType: PURCHASE_SUBMITTED, branchId: auth.branchId, entityType: 'PURCHASER_PURCHASE', entityId: id, locationId: null,
    facts, dedupeKey: `pur:${id}:submitted`, actorId: auth.userId,
  });
  await queuePurchaseRow(client, auth.branchId, id);
}
