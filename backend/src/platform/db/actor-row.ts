import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';

type Db = Pick<PoolClient, 'query'>;

/**
 * Moved unchanged from inventory/persistence/actor-row.ts (Mahir 10.1 Security review MINOR-2; Inventory re-exports it).
 * The acting user's row (docs/engineering/rcp-1-prd-0-contract.md 8.1, B-3,
 * review M-1): role, branch, active, main kitchen and name, read in the
 * route's own transaction. Every recipe and batch write decides with this
 * role, never with the session's label; the database stamps the same role
 * from the same row (inventory_actor_role). A write reads it FOR SHARE (2.4:
 * a concurrent role change or switch-off commits first or waits).
 */
export interface ActorRow {
  id: string;
  role: string;
  branch_id: string;
  kitchen_location_id: string | null;
  display_name: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readActor(db: Db, auth: AuthContext, options: { lock: boolean }): Promise<ActorRow> {
  const result = UUID.test(auth.userId) ? await db.query<ActorRow & { active: boolean }>(
    `SELECT id, role, branch_id, active, kitchen_location_id, display_name FROM app_user
     WHERE id = $1${options.lock ? ' FOR SHARE' : ''}`,
    [auth.userId],
  ) : { rows: [] };
  const row = result.rows[0];
  // ACTOR_INVALID of the database, answered as a plain 403 (8.3 mapping).
  if (!row || !row.active || row.branch_id !== auth.branchId || row.role === 'STATION') {
    throw new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again');
  }
  return { id: row.id, role: row.role, branch_id: row.branch_id, kitchen_location_id: row.kitchen_location_id, display_name: row.display_name };
}

/** The context with the role read from the user row (for audits that store the caller's role, e.g. stock_movement_audit). */
export const withActorRole = (auth: AuthContext, actor: ActorRow): AuthContext => ({ ...auth, role: actor.role });
