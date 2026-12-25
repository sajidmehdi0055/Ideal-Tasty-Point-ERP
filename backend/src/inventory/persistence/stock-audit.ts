import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import type { StockLocation } from '../domain/stock-location.js';
import type { StockMovement } from '../domain/stock.js';
import { markPairMoved } from '../../platform/outbox/record-locks.js';

export async function appendStockLocationAudit(
  client: PoolClient,
  auth: AuthContext,
  action: 'CREATE' | 'UPDATE',
  before: StockLocation | null,
  after: StockLocation,
): Promise<void> {
  await client.query(
    `INSERT INTO stock_location_audit
       (id, location_id, branch_id, actor_id, actor_role, action, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [randomUUID(), after.id, auth.branchId, auth.userId, auth.role, action,
      before === null ? null : JSON.stringify(before), JSON.stringify(after)],
  );
}

/**
 * Stock movements are append-only, so this only ever records action 'CREATE'.
 * Every movement writer calls it: it also marks the pair as moved, so the
 * transaction writes one STOCK_POSITION for it at its end (live data design 4.2).
 */
export async function appendStockMovementAudit(client: PoolClient, auth: AuthContext, after: StockMovement): Promise<void> {
  markPairMoved(client, auth.branchId, after.item_id, after.location_id);
  await client.query(
    `INSERT INTO stock_movement_audit
       (id, stock_movement_id, branch_id, actor_id, actor_role, action, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, 'CREATE', NULL, $6::jsonb)`,
    [randomUUID(), after.id, auth.branchId, auth.userId, auth.role, JSON.stringify(after)],
  );
}

/**
 * One ledger row and its audit (moved from PRD-0's pg-production-repository.ts by Mahir 5.5; used by batches, production,
 * wastage, purchase returns and, since Mahir 4.6, opening stock and adjustments, the only types with a `reason`): the
 * caller holds the pair lock; `auth.role` is the role read from the user row.
 */
export async function appendMovement(client: PoolClient, auth: AuthContext, itemId: string, locationId: string,
  type: 'OPENING' | 'ADJUSTMENT' | 'PRODUCTION_OUTPUT' | 'PRODUCTION_REVERSAL' | 'PRODUCTION_INPUT' | 'PRODUCTION_INPUT_REVERSAL' | 'WASTAGE'
    | 'PURCHASE_RETURN', delta: string, reason: string | null = null): Promise<StockMovement> {
  const row = (await client.query<Omit<StockMovement, 'created_at'> & { created_at: Date }>(
    `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, item_id, location_id, movement_type, quantity_delta::text AS quantity_delta, reason, created_at`,
    [randomUUID(), itemId, locationId, type, delta, reason],
  )).rows[0]!;
  const movement: StockMovement = { ...row, created_at: row.created_at.toISOString() };
  // Marks the pair moved: the transaction writes its live STOCK_POSITION at the end (existing hook).
  await appendStockMovementAudit(client, auth, movement);
  return movement;
}
