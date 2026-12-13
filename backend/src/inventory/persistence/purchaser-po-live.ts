import type { PoolClient } from 'pg';
import { purchaserPoAssigneeFields, purchaserPoFormerFields } from '../domain/live-rows.js';
import { markRecordLocked, queuePurchaserChange } from '../../platform/outbox/record-locks.js';

/**
 * PUR-1 (pur-1-contract.md 9.2, 5.4 point 3): every Inventory transaction that
 * changes a PO (create with assignee, assign / unassign, edit, receipt,
 * cancel, close) queues the PURCHASER_PO rows here, after its writes, while
 * the PO row is locked FOR UPDATE (or was inserted by it): the assignee's row
 * when the PO has one, and a former assignee's row (PO id only) when the
 * assignee changed. flushPendingLiveChanges writes them right before COMMIT.
 */
export async function queuePurchaserPoRows(
  client: PoolClient, branchId: string, poId: string, previousAssignee: string | null = null,
): Promise<void> {
  const result = await client.query<{
    po_number: string; supplier_name: string; order_date: string; status: string; assigned_purchaser_id: string | null;
    assigned_at: Date | null; line_count: number; open_line_count: number;
  }>(
    `SELECT po.po_number, sm.name AS supplier_name, to_char(po.order_date, 'YYYY-MM-DD') AS order_date, po.status, po.assigned_purchaser_id,
            po.assigned_at, c.line_count, c.open_line_count
     FROM purchase_order po
     JOIN supplier_master sm ON sm.id = po.supplier_id
     CROSS JOIN LATERAL (
       SELECT count(*)::int AS line_count,
              count(*) FILTER (WHERE l.ordered_quantity > COALESCE(r.received, 0))::int AS open_line_count
       FROM purchase_order_line l
       LEFT JOIN LATERAL (SELECT sum(grl.pack_quantity) AS received FROM goods_receipt_line grl WHERE grl.purchase_order_line_id = l.id) r ON true
       WHERE l.purchase_order_id = po.id AND l.revision = po.revision) c
     WHERE po.id = $1 AND po.branch_id = $2`,
    [poId, branchId],
  );
  const po = result.rows[0];
  if (!po) throw new Error('Purchase order disappeared inside its transaction');
  if (po.assigned_purchaser_id === null && previousAssignee === null) return;
  markRecordLocked(client, 'PURCHASE_ORDER', poId);
  if (po.assigned_purchaser_id !== null && po.assigned_at !== null) {
    const fields = purchaserPoAssigneeFields.parse({
      purchase_order_id: poId, po_number: po.po_number, supplier_name: po.supplier_name, order_date: po.order_date, status: po.status,
      assigned: true, line_count: po.line_count, open_line_count: po.open_line_count, assigned_at: po.assigned_at.toISOString(),
    });
    queuePurchaserChange(client, branchId, { kind: 'order', poId, userId: po.assigned_purchaser_id, fields });
  }
  if (previousAssignee !== null && previousAssignee !== po.assigned_purchaser_id) {
    const fields = purchaserPoFormerFields.parse({ purchase_order_id: poId, assigned: false });
    queuePurchaserChange(client, branchId, { kind: 'order', poId, userId: previousAssignee, fields });
  }
}
