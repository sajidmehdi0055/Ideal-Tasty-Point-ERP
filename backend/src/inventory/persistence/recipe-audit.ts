import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The login (user_session id) of a request; null for a context without a stored session (tests, CLI). */
export const sessionIdOf = (auth: AuthContext): string | null => (auth.sessionId && UUID.test(auth.sessionId) ? auth.sessionId : null);

export type RecipeAuditAction = 'PROPOSE' | 'ACTIVATE' | 'APPROVE' | 'REJECT' | 'WITHDRAW';

/**
 * One menu_recipe_audit row (contract 11), in the change's transaction.
 * `actor_id` is always the session user (13.2 item 23: proposer, decider);
 * the database checks it against the version and stamps `actor_role` from
 * his user row (re-check MINOR-2): the runtime has no grant on that column.
 */
export async function appendRecipeAudit(client: Pick<PoolClient, 'query'>, auth: AuthContext, entry: {
  versionId: string; recipeId: string; action: RecipeAuditAction; before: unknown; after: Record<string, unknown>;
}): Promise<void> {
  await client.query(
    `INSERT INTO menu_recipe_audit (id, branch_id, version_id, recipe_id, action, actor_id, session_id, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb)`,
    [randomUUID(), auth.branchId, entry.versionId, entry.recipeId, entry.action, auth.userId, sessionIdOf(auth),
      entry.before === null ? null : JSON.stringify(entry.before), JSON.stringify(entry.after)],
  );
}
