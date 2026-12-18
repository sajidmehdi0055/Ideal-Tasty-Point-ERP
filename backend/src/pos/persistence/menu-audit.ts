import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';

export type MenuAuditEntity = 'DEPARTMENT' | 'COUNTER' | 'TABLE' | 'WAITER' | 'READY_NOTE' | 'CATEGORY' | 'ITEM' | 'SIZE' | 'ADDON_GROUP' | 'ADDON' | 'PRICES' | 'IMPORT'
  /** Mahir 3.1: a variant; the one-row bulk writes "link sizes by name" and the category drag order (no entity id). */
  | 'VARIANT' | 'SIZE_LINK' | 'CATEGORY_ORDER';
export type MenuAuditAction = 'CREATE' | 'UPDATE' | 'PRICE_CHANGE' | 'IMPORT';

/**
 * Append-only audit of every POS-1 setup change (contract section 7), written
 * in the same transaction as the change. `menuVersion` is the version the
 * change raised; null only for counters, tables, waiters and ready notes. No API reads it.
 */
export async function appendMenuAudit(client: PoolClient, auth: AuthContext, entry: {
  entityType: MenuAuditEntity; entityId: string | null; action: MenuAuditAction; menuVersion: string | null;
  before: unknown; after: unknown; importBatchId?: string | null;
}): Promise<void> {
  await client.query({
    name: 'pos-append-menu-audit',
    text: `INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version, import_batch_id, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, $9, $10::jsonb, $11::jsonb)`,
    values: [randomUUID(), auth.branchId, entry.entityType, entry.entityId, entry.action, auth.userId, auth.role, entry.menuVersion,
      entry.importBatchId ?? null, entry.before === null ? null : JSON.stringify(entry.before), JSON.stringify(entry.after)],
  });
}
