import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { PoReceiptLinkPort } from '../../inventory/application/po-receipt-link-port.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { auditSnapshots } from './purchase-read.js';
import { appendPurchaseAudits, queuePurchaseRows } from './purchase-write.js';
import { notifyMatchDifferences } from './pg-purchaser-money-repository.js';

/**
 * The Purchaser implementation of Inventory's receipt link port
 * (pur-1-contract.md 5.2). Writes only Purchaser tables, inside the goods
 * receipt transaction (the PO row is already locked FOR UPDATE).
 */
export class PurchaserReceiptLinks implements PoReceiptLinkPort {
  async linkPurchases(client: PoolClient, auth: AuthContext, input: {
    goodsReceiptId: string; purchaseOrderId: string; purchaseIds: readonly string[];
  }): Promise<void> {
    const ids = [...new Set(input.purchaseIds.map(id => id.toLowerCase()))].sort();
    if (ids.length === 0) return;
    // 2.4 point 3: every purchase of the receipt in one statement, id order.
    const locked = await client.query<{ id: string; purchase_number: string; status: string; purchase_order_id: string; branch_id: string }>(
      `SELECT id, purchase_number, status, purchase_order_id, branch_id FROM purchaser_purchase WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [ids],
    );
    const byId = new Map(locked.rows.map(row => [row.id, row]));
    const refused = ids.filter(id => {
      const row = byId.get(id);
      return !row || row.branch_id !== auth.branchId || row.purchase_order_id !== input.purchaseOrderId || row.status !== 'SUBMITTED';
    });
    if (refused.length > 0) {
      throw new AppError(409, 'PURCHASE_NOT_RECEIVABLE', 'Only submitted purchaser entries of this purchase order can be received with it', {
        purchases: refused.map(id => {
          const row = byId.get(id);
          const visible = row && row.branch_id === auth.branchId;
          return { id, purchase_number: visible ? row.purchase_number : null, status: visible ? row.status : null };
        }),
      });
    }
    // One statement each for the snapshots, the status change, the audit rows and the live rows.
    for (const id of ids) markRecordLocked(client, 'PURCHASER_PURCHASE', id);
    const before = await auditSnapshots(client, ids);
    await client.query(
      `UPDATE purchaser_purchase SET status = 'RECEIVED', received_goods_receipt_id = $2, received_by = $3, receive_source = 'RECEIPT' WHERE id = ANY($1::uuid[])`,
      [ids, input.goodsReceiptId, auth.userId],
    );
    const after = await auditSnapshots(client, ids);
    await appendPurchaseAudits(client, auth, ids.map(id => ({
      purchaseId: id, action: 'RECEIVE' as const, before: before.get(id)!, after: after.get(id)!, goodsReceiptId: input.goodsReceiptId,
    })));
    await queuePurchaseRows(client, auth.branchId, ids);
    // PUR-2 (pur-2-contract.md 5.3): a line whose matching now needs review tells the reviewers (no figures).
    await notifyMatchDifferences(client, auth, { purchaseOrderId: input.purchaseOrderId, goodsReceiptId: input.goodsReceiptId, purchaseIds: ids });
  }

  async hasSubmittedPurchases(client: PoolClient, branchId: string, purchaseOrderId: string): Promise<boolean> {
    const result = await client.query<{ found: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM purchaser_purchase WHERE purchase_order_id = $1 AND branch_id = $2 AND status IN ('SUBMITTED', 'RECEIVED')) AS found`,
      [purchaseOrderId, branchId],
    );
    return result.rows[0]?.found ?? false;
  }
}
