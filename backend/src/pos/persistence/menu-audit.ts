import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';

export type MenuAuditEntity = 'DEPARTMENT' | 'COUNTER' | 'TABLE' | 'WAITER' | 'READY_NOTE' | 'CATEGORY' | 'ITEM' | 'SIZE' | 'ADDON_GROUP' | 'ADDON' | 'PRICES' | 'IMPORT'
  /** Mahir 3.1: a variant; the one-row bulk writes "link sizes by name" and the category drag order (no entity id). */
  | 'VARIANT' | 'SIZE_LINK' | 'CATEGORY_ORDER'
  /** Mahir 3.6a (B-4): one row per bulk edit save (no entity id). */
  | 'BULK_EDIT'
  /** Mahir 3.6b: a price group's create / update (its prices are PRICES rows). */
  | 'PRICE_GROUP'
  /** Mahir 9.2: a hall (no menu version, as TABLE). */
  | 'HALL'
  /** Mahir 9.4: the two lists of customer labels (no menu version). */
  | 'CUSTOMER_GROUP' | 'CUSTOMER_LEVEL';
export type MenuAuditAction = 'CREATE' | 'UPDATE' | 'PRICE_CHANGE' | 'IMPORT';

/**
 * Append-only audit of every POS-1 setup change (contract section 7), written
 * in the same transaction as the change. `menuVersion` is the version the
 * change raised; null only for counters, tables, waiters, halls, ready notes and customer groups / levels. Read by the "Menu changes" list (Mahir 3.5).
 * `undoOf` (Mahir 3.5 D-5): the audit row an undo wrote back; the column is named only then, so every other write
 * keeps its statement (and works on a schema rolled back before 202612310160).
 */
export async function appendMenuAudit(client: PoolClient, auth: AuthContext, entry: {
  entityType: MenuAuditEntity; entityId: string | null; action: MenuAuditAction; menuVersion: string | null;
  before: unknown; after: unknown; importBatchId?: string | null; undoOf?: string | null;
}): Promise<void> {
  const undo = entry.undoOf ? { name: '-undo', column: ', undo_of', value: ', $12::uuid' } : { name: '', column: '', value: '' };
  await client.query({
    name: `pos-append-menu-audit${undo.name}`,
    text: `INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version, import_batch_id, before_data, after_data${undo.column})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, $9, $10::jsonb, $11::jsonb${undo.value})`,
    values: [randomUUID(), auth.branchId, entry.entityType, entry.entityId, entry.action, auth.userId, auth.role, entry.menuVersion,
      entry.importBatchId ?? null, entry.before === null ? null : JSON.stringify(entry.before), JSON.stringify(entry.after),
      ...(entry.undoOf ? [entry.undoOf] : [])],
  });
}
