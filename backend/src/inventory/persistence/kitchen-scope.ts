import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';

/**
 * Kitchen scoping (ADR-0019 D-02, design 1.3): the locations a caller may see
 * and act on in the location-scoped areas (transfers, stock views).
 *
 * - `null` = no limit, only for roles other than KITCHEN (they stay limited to
 *   their branch by every query, as before);
 * - a Kitchen user: their **kitchen set** = the linked KITCHEN location plus the
 *   FREEZER locations whose parent is that kitchen (active or not, so history
 *   stays visible), in the caller's branch;
 * - fail closed: a Kitchen context without a kitchen link gets an empty set.
 *
 * Anything outside the set answers 404, the same as another branch.
 */
export async function allowedLocationIds(db: Pool | PoolClient, auth: AuthContext): Promise<string[] | null> {
  if (auth.role !== 'KITCHEN') return null;
  if (!auth.kitchenLocationId) return [];
  const result = await db.query<{ id: string }>(
    `SELECT id FROM stock_location
     WHERE branch_id = $2 AND (id = $1 OR (parent_id = $1 AND location_type = 'FREEZER'))
     ORDER BY id`,
    [auth.kitchenLocationId, auth.branchId],
  );
  return result.rows.map(row => row.id);
}
