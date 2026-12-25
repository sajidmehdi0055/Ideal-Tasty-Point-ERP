import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import type { Item } from '../domain/item.js';
import type { KitchenLevelAudit } from './kitchen-levels.js';

export async function appendItemAudit(
  client: PoolClient,
  auth: AuthContext,
  action: 'CREATE' | 'UPDATE',
  before: Item | null,
  after: Item,
  /** Mahir 6.9: the kitchen levels before and after, when the change set them. */
  kitchens?: { before: KitchenLevelAudit[]; after: KitchenLevelAudit[] },
): Promise<void> {
  const data = (item: Item, levels: KitchenLevelAudit[] | undefined) => JSON.stringify(levels ? { ...item, kitchen_levels: levels } : item);
  await client.query(
    `INSERT INTO inventory_audit
       (id, item_id, branch_id, actor_id, actor_role, action, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [randomUUID(), after.id, auth.branchId, auth.userId, auth.role, action,
      before === null ? null : data(before, kitchens?.before), data(after, kitchens?.after)],
  );
}
