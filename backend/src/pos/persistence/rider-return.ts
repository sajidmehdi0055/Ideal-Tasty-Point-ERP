import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { posRiderFields } from '../domain/rider-live.js';
import type { RiderRow } from '../domain/rider-types.js';
import { resolveRiderLate } from './cancel-write.js';
import { appendMoneyAudit } from './money-audit.js';
import { awayHandoversOfRider, brief, readRiderRow } from './rider-sql.js';
import { riderNotFound } from './rider-store.js';
import { ts } from './sql-time.js';

/**
 * UI Counter 8, "Rider wapas" (docs/engineering/ui-counter-8-rider-return-contract.md; owner PKQ-379): when a rider came back,
 * without his money. No bill, drawer, status or amount changes: what he owes stays until each bill is received.
 */

/**
 * Every hand-over he has out without a return gets one and the same time (the guard stamps it, one statement). For a caller that
 * holds the rider's lock: the press below, and a new hand-over (`slipId`) before it writes its own rows. Nothing out: nothing written.
 */
export async function writeRiderReturn(client: PoolClient, auth: AuthContext, riderId: string, slipId: string | null): Promise<void> {
  const rows = (await client.query<{ handover_id: string; order_id: string; order_number: number; returned_at: string }>({
    name: 'uic8-write-return',
    text: `UPDATE pos_rider_handover h SET returned_by = $3 FROM pos_order o
           WHERE o.id = h.order_id AND h.rider_id = $1 AND h.branch_id = $2 AND h.status = 'OUT' AND h.returned_by IS NULL
           RETURNING h.id AS handover_id, h.order_id, o.order_number::int AS order_number, ${ts('h.returned_at')} AS returned_at`,
    values: [riderId, auth.branchId, auth.userId],
  })).rows.sort((a, b) => a.order_number - b.order_number);
  if (rows.length === 0) return;
  const at = rows[0]!.returned_at;
  for (const row of rows) await resolveRiderLate(client, auth, row.handover_id, 'RETURNED', at);
  await appendMoneyAudit(client, auth, {
    entityType: 'RIDER', entityId: riderId, action: 'UPDATE', before: null,
    after: { returned_at: at, slip_id: slipId, orders: rows.map(({ handover_id, order_id, order_number }) => ({ handover_id, order_id, order_number })) },
  });
}

/**
 * The button. `handoverIds` = the orders its window showed: when he left again with another one since, nothing is written and the
 * window asks again. No Idempotency-Key: a repeat finds nothing out and answers the same, and cannot mark a newer trip.
 */
export async function returnRider(pool: Pool, auth: AuthContext, riderId: string, handoverIds: readonly string[]): Promise<RiderRow> {
  return withRetriedTransaction(pool, async client => {
    const known = await client.query({
      name: 'uic8-lock-rider', text: 'SELECT id FROM pos_rider WHERE id = $1 AND branch_id = $2 FOR UPDATE', values: [riderId, auth.branchId],
    });
    if (known.rowCount === 0) throw riderNotFound();
    markRecordLocked(client, 'POS_RIDER', riderId);
    const away = await awayHandoversOfRider(client, riderId);
    if (away.length === 0) return (await readRiderRow(client, auth.branchId, riderId))!;
    if (away.some(handover => !handoverIds.includes(handover.id))) {
      throw new AppError(409, 'RIDER_OUT_CHANGED', 'The rider left with another order meanwhile; look again', { handovers: away.map(brief) });
    }
    await writeRiderReturn(client, auth, riderId, null);
    // LAST: his live row. The screens with his orders read them again on it.
    const rider = (await readRiderRow(client, auth.branchId, riderId))!;
    const versions = await appendPosChanges(client, auth.branchId, { orders: [], tickets: [], riders: [{ id: riderId, fields: posRiderFields(rider) }] });
    return { ...rider, live_version: versions.get(riderId) ?? rider.live_version };
  });
}
