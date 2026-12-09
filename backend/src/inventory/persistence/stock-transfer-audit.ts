import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import type { NegativeStockLine, StockTransfer } from '../domain/stock-transfer.js';

export type StockTransferAuditAction = 'CREATE' | 'RECEIVE' | 'CANCEL';

/** ADR-0018 D-02: who confirmed going below zero, and for which lines (balances before and after). */
export interface NegativeStockConfirmation {
  confirmed_by: string;
  confirmed_role: string;
  lines: NegativeStockLine[];
}

/**
 * Append-only transfer history (ADR-0011): full before/after snapshots incl.
 * lines and settlements. When the user confirmed a balance below zero
 * (ADR-0018 D-02), after_data also carries `negative_stock_confirmation`.
 */
export async function appendStockTransferAudit(
  client: PoolClient,
  auth: AuthContext,
  action: StockTransferAuditAction,
  before: StockTransfer | null,
  after: StockTransfer,
  negativeConfirmation: NegativeStockConfirmation | null = null,
): Promise<void> {
  const afterData = negativeConfirmation ? { ...after, negative_stock_confirmation: negativeConfirmation } : after;
  await client.query(
    `INSERT INTO stock_transfer_audit
       (id, stock_transfer_id, branch_id, actor_id, actor_role, action, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [randomUUID(), after.id, auth.branchId, auth.userId, auth.role, action,
      before === null ? null : JSON.stringify(before), JSON.stringify(afterData)],
  );
}
