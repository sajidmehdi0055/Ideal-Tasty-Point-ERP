import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';

export type StockCountAuditAction = 'START' | 'ADD_LINES' | 'SAVE' | 'SUBMIT' | 'SEND_BACK' | 'FINALISE' | 'CANCEL' | 'SET_REASONS';

/**
 * Append-only count history (design 1.1 / 5.4): before/after snapshots of the
 * stored values, book values included, so every earlier entry (also lines
 * emptied for recount) is kept. No API reads this table.
 */
export async function appendStockCountAudit(
  client: PoolClient, auth: AuthContext, action: StockCountAuditAction, countId: string, before: unknown, after: unknown,
): Promise<void> {
  await client.query(
    `INSERT INTO stock_count_audit (id, stock_count_id, branch_id, actor_id, actor_role, action, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [randomUUID(), countId, auth.branchId, auth.userId, auth.role, action,
      before === null ? null : JSON.stringify(before), JSON.stringify(after)],
  );
}
