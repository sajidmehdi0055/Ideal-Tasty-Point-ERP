import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { hasPermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  activeSupplierNames, assignedOpenOrders, assignedOrderDetail, lastReceiptRates, lockOrderForPurchaser, openAssignedCounts,
  orderLinesForReview, purchaseOrderLabels, receiptForLink, searchOrderAndSupplierIds, storeStockOfAssignedItems,
} from '../../inventory/contracts/purchaser-reads.js';
import { readerFor, withTransaction } from '../../inventory/persistence/transaction.js';
import { fromMicro, money, qty, toMicro } from '../domain/decimal.js';
import { requestHash, searchPattern, type ListQuery, type PurchaseCreateBody, type PurchaseFields, type PurchaseSaveBody } from '../domain/schemas.js';
import type {
  AssignedOrder, AssignedOrderRow, LinePrices, LineStock, PoPurchases, Purchase, PurchaseListSummary, PurchaseRow, PurchaserOption,
  ReceivablePurchases, ShopOption,
} from '../domain/types.js';
import { auditSnapshot, boughtByPack, currentContent, matchingLine, orderLine, purchaseDetails, purchaseRows } from './purchase-read.js';
import {
  appendPurchaseAudit, checkContent, detailOf, lockAssignedOpenOrder, lockPurchase, OPEN, poNotFound, purchaseHead, purchaseNotFound,
  queuePurchaseRow, submitStored, writeContent,
} from './purchase-write.js';
import { inReadSnapshot } from './read-snapshot.js';
import { writePurchaseEntry } from './account-sql.js';
import { notifyMatchDifferences } from './pg-purchaser-money-repository.js';

export interface WriteResult { purchase: Purchase; replay: boolean }

/**
 * Persistence of PUR-1 (docs/engineering/pur-1-contract.md). Every method is
 * scoped to auth.branchId; permissions and request shapes are checked by the
 * service before any call, except the optional parts that depend on a
 * permission (prices, stock), which are decided here from the context.
 */
export class PgPurchaserRepository {
  constructor(readonly pool: Pool) {}

  /** 8.3: contract 1 + his draft count per PO. */
  async myOrders(auth: AuthContext): Promise<AssignedOrderRow[]> {
    const rows = await assignedOpenOrders(this.pool, auth.branchId, auth.userId);
    const drafts = rows.length === 0 ? new Map<string, number>() : new Map((await this.pool.query<{ po: string; n: number }>(
      `SELECT purchase_order_id AS po, count(*)::int AS n FROM purchaser_purchase
       WHERE purchaser_id = $1 AND branch_id = $2 AND status = 'DRAFT' AND purchase_order_id = ANY($3::uuid[])
       GROUP BY purchase_order_id`,
      [auth.userId, auth.branchId, rows.map(r => r.purchase_order_id)],
    )).rows.map(r => [r.po, r.n]));
    return rows.map(row => ({
      purchase_order_id: row.purchase_order_id, po_number: row.po_number, supplier_name: row.supplier_name, order_date: row.order_date,
      status: row.status, assigned_at: row.assigned_at.toISOString(), line_count: row.line_count, open_line_count: row.open_line_count,
      my_draft_count: drafts.get(row.purchase_order_id) ?? 0, live_version: row.live_version,
    }));
  }

  /** 8.4: one REPEATABLE READ snapshot; prices / stock only with their permission (key absent otherwise). */
  async order(auth: AuthContext, poId: string): Promise<AssignedOrder | null> {
    return inReadSnapshot(this.pool, async client => {
      const detail = await assignedOrderDetail(client, auth.branchId, auth.userId, poId);
      if (!detail || !detail.assigned_at) return null;
      const readAt = (await client.query<{ now: Date }>('SELECT now() AS now')).rows[0]!.now;
      const bought = await boughtByPack(client, poId);
      const withPrices = hasPermission(auth, 'purchaser.price.view');
      const withStock = hasPermission(auth, 'purchaser.stock.view');
      const rates = withPrices ? await lastReceiptRates(client, detail.lines.map(l => l.pack_variant_id)) : [];
      const stock = withStock ? await storeStockOfAssignedItems(client, auth.branchId, auth.userId, poId) : [];
      const mine = await client.query<{ id: string }>(
        `SELECT id FROM purchaser_purchase WHERE purchase_order_id = $1 AND purchaser_id = $2 AND branch_id = $3 AND status <> 'CANCELLED'
         ORDER BY created_at DESC, id DESC`,
        [poId, auth.userId, auth.branchId],
      );
      return {
        purchase_order_id: detail.purchase_order_id, po_number: detail.po_number, supplier_id: detail.supplier_id,
        supplier_name: detail.supplier_name, order_date: detail.order_date, status: detail.status as AssignedOrder['status'],
        assigned_at: detail.assigned_at.toISOString(), revision: detail.revision, live_version: detail.live_version,
        read_at: readAt.toISOString(),
        lines: detail.lines.map(line => {
          const base = orderLine(line, bought.get(line.pack_variant_id)?.bought ?? 0n);
          const extra: { prices?: LinePrices; stock?: LineStock } = {};
          if (withPrices) {
            extra.prices = {
              po_rate: line.po_rate === null ? null : money(line.po_rate),
              last: rates.filter(r => r.pack_variant_id === line.pack_variant_id).slice(0, 2)
                .map(r => ({ rate: money(r.rate), date: r.purchase_date, supplier_name: r.supplier_name })),
            };
          }
          if (withStock) {
            const stores = stock.filter(s => s.item_id === line.item_id);
            extra.stock = {
              base_uom: line.base_uom,
              total: fromMicro(stores.reduce((sum, s) => sum + toMicro(s.quantity), 0n)),
              stores: stores.map(s => ({ location_id: s.store_id, name: s.store_name, quantity: fromMicro(toMicro(s.quantity)) })),
            };
          }
          return { ...base, ...extra };
        }),
        my_purchases: await purchaseRows(client, auth.branchId, mine.rows.map(r => r.id)),
      };
    });
  }

  /** 8.5: contract 3, names only. */
  async shops(search: string, limit: number): Promise<ShopOption[]> {
    return activeSupplierNames(this.pool, search, limit);
  }

  /** 8.14: active PURCHASER users of the branch, name order, with their open assigned PO count. */
  async purchasers(auth: AuthContext): Promise<PurchaserOption[]> {
    const users = await this.pool.query<{ id: string; display_name: string }>(
      `SELECT id, display_name FROM app_user WHERE branch_id = $1 AND role = 'PURCHASER' AND active ORDER BY display_name, id`,
      [auth.branchId],
    );
    const counts = await openAssignedCounts(this.pool, auth.branchId);
    return users.rows.map(u => ({ id: u.id, display_name: u.display_name, open_po_count: counts.get(u.id) ?? 0 }));
  }

  /* ---------- writes (6, 8.8 – 8.11) ---------- */

  /** 8.8: record (submit) or start a draft; retry identity by Idempotency-Key. */
  async create(auth: AuthContext, input: PurchaseCreateBody, key: string): Promise<WriteResult> {
    const hash = requestHash(input);
    return withTransaction(this.pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [JSON.stringify(['purchase', auth.branchId, auth.userId, key])]);
      const previous = await client.query<{ request_hash: string; purchase_id: string }>(
        'SELECT request_hash, purchase_id FROM purchaser_purchase_request WHERE branch_id = $1 AND actor_id = $2 AND request_key = $3',
        [auth.branchId, auth.userId, key],
      );
      const saved = previous.rows[0];
      if (saved) {
        if (saved.request_hash !== hash) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used with a different purchase');
        return { purchase: await detailOf(client, auth.branchId, saved.purchase_id), replay: true };
      }
      const po = await lockAssignedOpenOrder(client, auth, input.purchase_order_id);
      const { submit } = input;
      const fields: PurchaseFields = {
        shop: input.shop, bill_no: input.bill_no, purchased_on: input.purchased_on, payment: input.payment, no_bill: input.no_bill,
        no_bill_reason: input.no_bill_reason, note: input.note, lines: input.lines, photo_ids: input.photo_ids,
      };
      const content = await checkContent(client, auth, po, fields, null, submit);
      const id = randomUUID();
      await client.query(
        `INSERT INTO purchaser_purchase (id, branch_id, purchase_order_id, purchaser_id, supplier_id, shop_name, bill_no, purchased_on, payment,
           no_bill, no_bill_reason, note, total)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11, $12, $13)`,
        [id, auth.branchId, po.purchase_order_id, auth.userId, content.supplierId, content.shopName, fields.bill_no, fields.purchased_on,
          fields.payment, fields.no_bill, fields.no_bill_reason, fields.note, content.total],
      );
      await lockPurchase(client, auth.branchId, id);
      await writeContent(client, id, 1, content);
      await appendPurchaseAudit(client, auth, id, 'CREATE', null, await auditSnapshot(client, id));
      if (submit) await submitStored(client, auth, id);
      await client.query(
        'INSERT INTO purchaser_purchase_request (branch_id, actor_id, request_key, request_hash, purchase_id) VALUES ($1, $2, $3, $4, $5)',
        [auth.branchId, auth.userId, key, hash, id],
      );
      return { purchase: await detailOf(client, auth.branchId, id), replay: false };
    });
  }

  /** 8.9: save his draft with the next revision and a complete new line and photo set. */
  async save(auth: AuthContext, id: string, input: PurchaseSaveBody): Promise<Purchase> {
    return withTransaction(this.pool, async client => {
      const head = await purchaseHead(client, auth.branchId, id);
      if (!head || head.purchaser_id !== auth.userId) throw purchaseNotFound();
      const po = await lockOrderForPurchaser(client, auth.branchId, head.purchase_order_id);
      const row = await lockPurchase(client, auth.branchId, id);
      if (!row || !po) throw purchaseNotFound();
      if (row.status !== 'DRAFT') throw new AppError(409, 'PURCHASE_NOT_DRAFT', `Purchase ${row.purchase_number} is ${row.status} and cannot be changed`);
      if (row.revision !== input.revision) {
        throw new AppError(409, 'PURCHASE_STALE', 'This draft was saved on another device; open it again', { current_revision: row.revision });
      }
      if (po.assigned_purchaser_id !== auth.userId) throw poNotFound();
      if (!OPEN.has(po.status)) throw new AppError(409, 'PO_NOT_OPEN', `Purchase order ${po.po_number} is ${po.status}; the draft can only be discarded`);
      const fields: PurchaseFields = {
        shop: input.shop, bill_no: input.bill_no, purchased_on: input.purchased_on, payment: input.payment, no_bill: input.no_bill,
        no_bill_reason: input.no_bill_reason, note: input.note, lines: input.lines, photo_ids: input.photo_ids,
      };
      const content = await checkContent(client, auth, po, fields, id, false);
      const before = await auditSnapshot(client, id);
      const updated = await client.query<{ revision: number }>(
        `UPDATE purchaser_purchase SET revision = revision + 1, supplier_id = $2, shop_name = $3, bill_no = $4, purchased_on = $5::date, payment = $6,
           no_bill = $7, no_bill_reason = $8, note = $9, total = $10
         WHERE id = $1 RETURNING revision`,
        [id, content.supplierId, content.shopName, fields.bill_no, fields.purchased_on, fields.payment, fields.no_bill, fields.no_bill_reason,
          fields.note, content.total],
      );
      await writeContent(client, id, updated.rows[0]!.revision, content);
      await appendPurchaseAudit(client, auth, id, 'SAVE', before, await auditSnapshot(client, id));
      return detailOf(client, auth.branchId, id);
    });
  }

  /** 8.10: submit his stored draft (6.2 on the stored content); already SUBMITTED at that revision answers it. */
  async submit(auth: AuthContext, id: string, revision: number): Promise<Purchase> {
    return withTransaction(this.pool, async client => {
      const head = await purchaseHead(client, auth.branchId, id);
      if (!head || head.purchaser_id !== auth.userId) throw purchaseNotFound();
      const po = await lockOrderForPurchaser(client, auth.branchId, head.purchase_order_id);
      const row = await lockPurchase(client, auth.branchId, id);
      if (!row || !po) throw purchaseNotFound();
      if (row.status === 'SUBMITTED' && row.revision === revision) return detailOf(client, auth.branchId, id);
      if (row.status !== 'DRAFT') throw new AppError(409, 'PURCHASE_NOT_DRAFT', `Purchase ${row.purchase_number} is ${row.status}`);
      if (row.revision !== revision) {
        throw new AppError(409, 'PURCHASE_STALE', 'This draft was saved on another device; open it again', { current_revision: row.revision });
      }
      if (po.assigned_purchaser_id !== auth.userId) throw poNotFound();
      if (!OPEN.has(po.status)) throw new AppError(409, 'PO_NOT_OPEN', `Purchase order ${po.po_number} is ${po.status}; the draft can only be discarded`);
      await checkContent(client, auth, po, await this.storedFields(client, id, row.revision), id, true);
      await submitStored(client, auth, id);
      return detailOf(client, auth.branchId, id);
    });
  }

  private async storedFields(client: Pick<PoolClient, 'query'>, id: string, revision: number): Promise<PurchaseFields> {
    const header = (await client.query<{
      supplier_id: string | null; shop_name: string | null; bill_no: string | null; purchased_on: string; payment: 'CASH' | 'CREDIT';
      no_bill: boolean; no_bill_reason: string | null; note: string | null;
    }>(
      `SELECT supplier_id, shop_name, bill_no, to_char(purchased_on, 'YYYY-MM-DD') AS purchased_on, payment, no_bill, no_bill_reason, note
       FROM purchaser_purchase WHERE id = $1`, [id],
    )).rows[0]!;
    const content = await currentContent(client, id, revision);
    return {
      shop: header.supplier_id ? { supplier_id: header.supplier_id } : header.shop_name ? { name: header.shop_name } : null,
      bill_no: header.bill_no, purchased_on: header.purchased_on, payment: header.payment, no_bill: header.no_bill,
      no_bill_reason: header.no_bill_reason, note: header.note,
      lines: content.lines.map(l => ({ purchase_order_line_id: l.purchase_order_line_id, quantity: qty(l.quantity), rate: l.rate })),
      photo_ids: content.photos.map(p => p.id),
    };
  }

  /** 8.11 / 6.3: own DRAFT (discard) or SUBMITTED (reason); `purchaser.purchase.manage`: any SUBMITTED of the branch. */
  async cancel(auth: AuthContext, id: string, reason: string | null): Promise<Purchase> {
    return withTransaction(this.pool, async client => {
      const head = await purchaseHead(client, auth.branchId, id);
      const own = head !== null && head.purchaser_id === auth.userId && hasPermission(auth, 'purchaser.purchase.record');
      const manager = head !== null && hasPermission(auth, 'purchaser.purchase.manage') && head.status !== 'DRAFT';
      if (!head || (!own && !manager)) throw purchaseNotFound();
      await lockOrderForPurchaser(client, auth.branchId, head.purchase_order_id);
      const row = await lockPurchase(client, auth.branchId, id);
      if (!row) throw purchaseNotFound();
      if (row.status === 'DRAFT' && !own) throw purchaseNotFound();
      if (row.status === 'RECEIVED') throw new AppError(409, 'PURCHASE_ALREADY_RECEIVED', `Purchase ${row.purchase_number} was received and cannot be cancelled`);
      if (row.status === 'CANCELLED') throw new AppError(409, 'PURCHASE_ALREADY_CANCELLED', `Purchase ${row.purchase_number} is already cancelled`);
      const submitted = row.status === 'SUBMITTED';
      if (submitted && (reason === null || reason.length < 3)) {
        throw new AppError(400, 'CANCEL_REASON_REQUIRED', 'Write why the purchase is cancelled (at least 3 characters)');
      }
      const storedReason = reason !== null && reason.length >= 3 ? reason : null;
      const before = await auditSnapshot(client, id);
      await client.query(`UPDATE purchaser_purchase SET status = 'CANCELLED', cancelled_by = $2, cancel_reason = $3 WHERE id = $1`,
        [id, auth.userId, storedReason]);
      await appendPurchaseAudit(client, auth, id, 'CANCEL', before, await auditSnapshot(client, id));
      // PUR-2 (pur-2-contract.md 6.1): cancelling a submitted CASH purchase gives its total back to the account.
      if (submitted) await writePurchaseEntry(client, auth, id, 'PURCHASE_CANCELLED');
      if (submitted) await queuePurchaseRow(client, auth.branchId, id);
      return detailOf(client, auth.branchId, id);
    });
  }

  /** 8.11 / 6.5: Manager link to a receipt of the same PO or a direct receipt (purchaser.purchase.manage). */
  async linkReceipt(auth: AuthContext, id: string, receiptId: string): Promise<Purchase> {
    return withTransaction(this.pool, async client => {
      const head = await purchaseHead(client, auth.branchId, id);
      if (!head || head.status === 'DRAFT') throw purchaseNotFound();
      await lockOrderForPurchaser(client, auth.branchId, head.purchase_order_id);
      const row = await lockPurchase(client, auth.branchId, id);
      if (!row) throw purchaseNotFound();
      if (row.status === 'RECEIVED' && row.received_goods_receipt_id === receiptId) return detailOf(client, auth.branchId, id);
      if (row.status !== 'SUBMITTED') {
        throw new AppError(409, 'PURCHASE_NOT_RECEIVABLE', `Purchase ${row.purchase_number} is ${row.status}; only a submitted purchase can be linked`,
          { purchases: [{ id: row.id, purchase_number: row.purchase_number, status: row.status }] });
      }
      const receipt = await receiptForLink(client, auth.branchId, receiptId);
      if (!receipt) throw new AppError(404, 'RECEIPT_NOT_FOUND', 'Goods receipt not found');
      if (receipt.purchase_order_id !== null && receipt.purchase_order_id !== row.purchase_order_id) {
        throw new AppError(409, 'RECEIPT_NOT_LINKABLE', 'Link a receipt of the same purchase order, or a direct receipt');
      }
      const before = await auditSnapshot(client, id);
      await client.query(
        `UPDATE purchaser_purchase SET status = 'RECEIVED', received_goods_receipt_id = $2, received_by = $3, receive_source = 'MANAGER_LINK' WHERE id = $1`,
        [id, receiptId, auth.userId],
      );
      await appendPurchaseAudit(client, auth, id, 'LINK', before, await auditSnapshot(client, id), receiptId);
      await queuePurchaseRow(client, auth.branchId, id);
      // PUR-2 (pur-2-contract.md 5.3): the Manager link tells the reviewers of a difference too.
      await notifyMatchDifferences(client, auth, { purchaseOrderId: row.purchase_order_id, goodsReceiptId: receiptId, purchaseIds: [id] });
      return detailOf(client, auth.branchId, id);
    });
  }

  /* ---------- lists and detail (8.12, 8.13) ---------- */

  /** 8.12 list: `mine` newest created first (drafts included); `all` newest submitted first (no drafts). */
  async list(auth: AuthContext, query: ListQuery): Promise<{ rows: PurchaseRow[]; next_cursor: string | null; summary: PurchaseListSummary | null }> {
    const reader = readerFor(this.pool);
    const all = query.scope === 'all';
    let poIds: string[] = [];
    let supplierIds: string[] = [];
    const pattern = query.search ? searchPattern(query.search) : null;
    if (pattern) ({ poIds, supplierIds } = await searchOrderAndSupplierIds(reader, auth.branchId, pattern));
    const orderColumn = all ? 'p.submitted_at' : 'p.created_at';
    const result = await reader.query<{ id: string; sort_text: string }>(
      `SELECT p.id, ${orderColumn}::text AS sort_text FROM purchaser_purchase p
       WHERE p.branch_id = $1
         AND (${all ? 'p.submitted_at IS NOT NULL' : 'true'}) AND ($2::uuid IS NULL OR p.purchaser_id = $2)
         AND ($3::text[] IS NULL OR p.status = ANY($3::text[]))
         AND ($4::uuid IS NULL OR p.purchase_order_id = $4) AND ($5::uuid IS NULL OR p.purchaser_id = $5)
         AND (NOT $6::boolean OR p.no_bill) AND (NOT $7::boolean OR (p.supplier_id IS NULL AND p.shop_name IS NOT NULL))
         AND ($8::date IS NULL OR p.purchased_on >= $8::date) AND ($9::date IS NULL OR p.purchased_on <= $9::date)
         AND ($10::text IS NULL OR p.purchase_number ILIKE $10 OR p.shop_name ILIKE $10 OR p.purchase_order_id = ANY($11::uuid[])
              OR p.supplier_id = ANY($12::uuid[]))
         AND ($13::timestamptz IS NULL OR (${orderColumn}, p.id) < ($13::timestamptz, $14::uuid))
       ORDER BY ${orderColumn} DESC, p.id DESC
       LIMIT $15`,
      [auth.branchId, all ? null : auth.userId, query.status ?? null, query.purchase_order_id ?? null, query.purchaser_id ?? null,
        query.no_bill ?? false, query.typed_shop ?? false, query.date_from ?? null, query.date_to ?? null, pattern, poIds, supplierIds,
        query.cursor?.[0] ?? null, query.cursor?.[1] ?? null, query.limit + 1],
    );
    const more = result.rows.length > query.limit;
    const kept = more ? result.rows.slice(0, query.limit) : result.rows;
    const last = kept.at(-1);
    const next = more && last ? Buffer.from(JSON.stringify([last.sort_text, last.id]), 'utf8').toString('base64url') : null;
    const rows = await purchaseRows(reader, auth.branchId, kept.map(r => r.id));
    let summary: PurchaseListSummary | null = null;
    if (all && query.summary) {
      const counts = await reader.query<PurchaseListSummary>(
        `SELECT count(*) FILTER (WHERE status = 'SUBMITTED')::int AS submitted,
                count(*) FILTER (WHERE no_bill AND submitted_at > now() - interval '30 days')::int AS no_bill_30d,
                count(*) FILTER (WHERE supplier_id IS NULL AND shop_name IS NOT NULL AND submitted_at > now() - interval '30 days')::int AS typed_shop_30d
         FROM purchaser_purchase WHERE branch_id = $1 AND submitted_at IS NOT NULL`,
        [auth.branchId],
      );
      summary = counts.rows[0]!;
    }
    return { rows, next_cursor: next, summary };
  }

  /** 8.12 detail: own (any state) or view_all (submitted ones); null otherwise. */
  async get(auth: AuthContext, id: string): Promise<Purchase | null> {
    return inReadSnapshot(this.pool, async client => {
      const head = await purchaseHead(client, auth.branchId, id);
      if (!head) return null;
      const own = head.purchaser_id === auth.userId && hasPermission(auth, 'purchaser.po.view');
      const all = hasPermission(auth, 'purchaser.purchase.view_all') && head.status !== 'DRAFT';
      if (!own && !all) return null;
      const [detail] = await purchaseDetails(client, auth.branchId, [id], {
        orderLines: async poId => (await orderLinesForReview(client, auth.branchId, poId))?.lines ?? [],
      });
      return detail ?? null;
    });
  }

  /** 8.12: the PO page Purchases tab (contract 1c + purchases + matching 6.6). */
  async poPurchases(auth: AuthContext, poId: string): Promise<PoPurchases | null> {
    return inReadSnapshot(this.pool, async client => {
      const order = await orderLinesForReview(client, auth.branchId, poId);
      if (!order) return null;
      const bought = await boughtByPack(client, poId);
      const ids = await client.query<{ id: string }>(
        `SELECT id FROM purchaser_purchase WHERE purchase_order_id = $1 AND branch_id = $2 AND submitted_at IS NOT NULL
         ORDER BY submitted_at DESC, id DESC`,
        [poId, auth.branchId],
      );
      const purchases = await purchaseDetails(client, auth.branchId, ids.rows.map(r => r.id), { orderLines: async () => order.lines });
      return {
        purchase_order_id: order.purchase_order_id, po_number: order.po_number, po_status: order.status,
        assigned_purchaser_id: order.assigned_purchaser_id, assigned_purchaser_name: order.assigned_purchaser_name,
        lines: order.lines.map(line => matchingLine(line, bought.get(line.pack_variant_id))),
        purchases,
        not_on_po: purchases.filter(p => p.status !== 'CANCELLED').flatMap(p => p.lines.filter(l => !l.on_current_po)),
      };
    });
  }

  /** 8.13: the PO's SUBMITTED purchases for the receive dialog (oldest first); a final PO answers an empty list. */
  async receivable(auth: AuthContext, poId: string): Promise<ReceivablePurchases | null> {
    return inReadSnapshot(this.pool, async client => {
      const label = (await purchaseOrderLabels(client, auth.branchId, [poId])).get(poId);
      if (!label) return null;
      if (!OPEN.has(label.status)) return { purchase_order_id: poId, purchases: [] };
      const ids = await client.query<{ id: string }>(
        `SELECT id FROM purchaser_purchase WHERE purchase_order_id = $1 AND branch_id = $2 AND status = 'SUBMITTED' ORDER BY submitted_at, id`,
        [poId, auth.branchId],
      );
      const rows = await purchaseRows(client, auth.branchId, ids.rows.map(r => r.id));
      const photos = await client.query<{ purchase_id: string; id: string; position: 1 | 2 | 3 | 4 }>(
        `SELECT pp.purchase_id, pp.photo_id AS id, pp.position FROM purchaser_purchase p
         JOIN purchaser_purchase_photo pp ON pp.purchase_id = p.id AND pp.revision = p.revision
         WHERE p.purchase_order_id = $1 AND p.branch_id = $2 AND p.status = 'SUBMITTED'
         ORDER BY p.submitted_at, p.id, pp.position`,
        [poId, auth.branchId],
      );
      const lines = await client.query<{ purchase_id: string; purchase_order_line_id: string; pack_variant_id: string; quantity: string; rate: string }>(
        `SELECT l.purchase_id, l.purchase_order_line_id, l.pack_variant_id, l.quantity::text AS quantity, l.rate::text AS rate
         FROM purchaser_purchase p JOIN purchaser_purchase_line l ON l.purchase_id = p.id AND l.revision = p.revision
         WHERE p.purchase_order_id = $1 AND p.branch_id = $2 AND p.status = 'SUBMITTED' ORDER BY p.submitted_at, p.id, l.line_no`,
        [poId, auth.branchId],
      );
      return {
        purchase_order_id: poId,
        purchases: rows.map(row => ({
          id: row.id, purchase_number: row.purchase_number, purchaser_name: row.purchaser_name, shop_name: row.shop_name ?? '',
          shop_typed: row.shop_typed, purchased_on: row.purchased_on, back_dated: row.back_dated, no_bill: row.no_bill,
          photo_count: row.photo_count, submitted_at: row.submitted_at!,
          photos: photos.rows.filter(p => p.purchase_id === row.id).map(p => ({ id: p.id, position: p.position })),
          lines: lines.rows.filter(l => l.purchase_id === row.id).map(l => ({
            purchase_order_line_id: l.purchase_order_line_id, pack_variant_id: l.pack_variant_id, quantity: qty(l.quantity), rate: money(l.rate),
          })),
        })),
      };
    });
  }
}
