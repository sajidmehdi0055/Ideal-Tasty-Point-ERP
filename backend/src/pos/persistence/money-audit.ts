import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { sessionOf } from './order-write.js';

type Db = Pick<PoolClient, 'query'>;

export type MoneyAuditEntity = 'SHIFT' | 'BILL' | 'CUSTOMER' | 'PAYMENT_METHOD' | 'CREDIT_REQUEST' | 'COLLECTION'
  /* POS-4 (pos-4-contract.md 12). */
  | 'DELIVERY_AREA' | 'RIDER' | 'RIDER_SLIP' | 'RIDER_RECEIPT' | 'ORDER' | 'BUSINESS_DAY'
  /* POS-5 (pos-5-contract.md 12). */
  | 'DISCOUNT' | 'CANCELLATION' | 'REFUND' | 'APPROVAL_REQUEST' | 'RIDER_WRITEOFF' | 'RIDER_DEBT_PAYMENT' | 'SPARE'
  /* Mahir parity 1.2 (mahir-1.2-customer-address-contract.md 2.4). */
  | 'CUSTOMER_ADDRESS'
  /* Mahir parity 1.10 (mahir-1.10-top-bar-contract.md 5.1). */
  | 'EXPENSE_HEAD'
  /* UI Counter 7. */
  | 'DUE_ORDER';

/** One pos_money_audit row (pos-3-contract.md 12): append-only, same transaction; actor, role, session. */
export async function appendMoneyAudit(client: Db, auth: AuthContext, entry: {
  entityType: MoneyAuditEntity; entityId: string; action: string; before: unknown; after: unknown;
}): Promise<void> {
  await client.query({
    name: 'pos3-money-audit',
    text: `INSERT INTO pos_money_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, session_id, before_data, after_data)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)`,
    values: [randomUUID(), auth.branchId, entry.entityType, entry.entityId, entry.action, auth.userId, auth.role, sessionOf(auth),
      entry.before === null ? null : JSON.stringify(entry.before), JSON.stringify(entry.after)],
  });
}

/**
 * Draws the next document number of a kind (pos_doc_counter: from 1, +1, never
 * restarts; the deferred check makes sure it is used). Always the LAST lock of
 * a transaction (2.4: ... customer -> document counter).
 */
export async function drawDocNumber(client: Db, branchId: string,
  kind: 'BILL' | 'CREDIT_REQUEST' | 'COLLECTION' | 'RIDER_SLIP' | 'RIDER_RECEIPT' | 'APPROVAL' | 'REFUND' | 'RIDER_WRITEOFF' | 'RIDER_DEBT'
    /* Mahir 9.1 */ | 'COMPLAINT'): Promise<number> {
  return Number((await client.query<{ n: string }>({
    name: 'pos3-draw-doc-number',
    text: `INSERT INTO pos_doc_counter AS c (branch_id, doc_kind, last_number) VALUES ($1, $2, 1)
           ON CONFLICT (branch_id, doc_kind) DO UPDATE SET last_number = c.last_number + 1 RETURNING last_number::text AS n`,
    values: [branchId, kind],
  })).rows[0]!.n);
}

/** The display name of a user (for answers and events). */
export async function userName(client: Db, userId: string): Promise<string> {
  return (await client.query<{ name: string }>({
    name: 'pos3-user-name', text: 'SELECT display_name AS name FROM app_user WHERE id = $1', values: [userId],
  })).rows[0]?.name ?? '';
}
