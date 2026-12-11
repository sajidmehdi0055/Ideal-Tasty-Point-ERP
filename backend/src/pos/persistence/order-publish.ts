import type { PoolClient } from 'pg';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { posOrderFields } from '../domain/order-live.js';
import type { PosOrderRow } from '../domain/order-types.js';
import { readOrderRow } from './order-sql.js';

/**
 * Publishes the POS_ORDER live row of an order whose payment state changed
 * (pos-3-contract.md 11): pay later, request, approve, reject, withdraw,
 * cancel by payment. The caller holds the order's row lock (markRecordLocked).
 * Always the last write of the transaction.
 */
export async function publishOrderRow(client: PoolClient, branchId: string, orderId: string): Promise<PosOrderRow> {
  const row = await readOrderRow(client, orderId);
  const versions = await appendPosChanges(client, branchId, { orders: [{ id: row.id, fields: posOrderFields(row) }], tickets: [] });
  return { ...row, live_version: versions.get(row.id) ?? row.live_version };
}
