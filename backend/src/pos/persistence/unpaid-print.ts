import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import type { Receipt } from '../domain/pay-types.js';
import { appendMoneyAudit } from './money-audit.js';
import { orderAlreadyPaid, orderCancelled, orderNotFound, orderWrittenOff } from './pos5-common.js';
import { newestUnpaidPrint, readOrderFigures } from './pos5-sql.js';
import { unpaidReceipt } from './receipt-sql.js';

export { newestUnpaidPrint };

/**
 * 6.15 POST /api/pos/orders/:id/unpaid-bill/print (2.4 "Unpaid-bill print",
 * Security review M-3): every unpaid-bill print is recorded with the total
 * printed (the bill of this moment, 5.1) and audited ORDER / PRINT_UNPAID, so
 * that a discount, a cancellation or a delivery-charge decrease after it is
 * shown to the approver, confirmed by a direct actor and flagged in the report.
 */
export async function printUnpaidBill(pool: Pool, auth: AuthContext, orderId: string): Promise<{ receipt: Receipt }> {
  return withRetriedTransaction(pool, async client => {
    const order = (await client.query<{ order_number: number; paid: boolean; cancelled: boolean; written_off: boolean }>({
      name: 'pos5-share-order-print-v2',
      text: `SELECT o.order_number::int AS order_number, o.paid_at IS NOT NULL AS paid,
                    EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER') AS cancelled,
                    EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = o.id AND h.status = 'WRITTEN_OFF') AS written_off
             FROM pos_order o WHERE o.id = $1 AND o.branch_id = $2 FOR SHARE OF o`,
      values: [orderId, auth.branchId],
    })).rows[0];
    if (!order) throw orderNotFound();
    if (order.paid) throw await orderAlreadyPaid(client, orderId, 'This order is paid: print the receipt instead');
    if (order.cancelled) throw orderCancelled();
    // Build review nit (pos-5-contract.md 21.7): nothing is billed of an order written off with its rider.
    if (order.written_off) throw orderWrittenOff();
    // The total of this moment, read after the lock (the database checks it is the bill rule's).
    const figures = await readOrderFigures(client, orderId);
    const receipt = await unpaidReceipt(client, orderId);
    const id = randomUUID();
    await client.query({
      name: 'pos5-insert-unpaid-print',
      text: 'INSERT INTO pos_unpaid_print (id, branch_id, order_id, printed_total, printed_by) VALUES ($1, $2, $3, $4, $5)',
      values: [id, auth.branchId, orderId, figures.bill_total, auth.userId],
    });
    await appendMoneyAudit(client, auth, {
      entityType: 'ORDER', entityId: orderId, action: 'PRINT_UNPAID', before: null,
      after: { print_id: id, order_number: order.order_number, printed_total: figures.bill_total, printed_by: auth.userId },
    });
    return { receipt };
  });
}
