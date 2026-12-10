import type { PoolClient } from 'pg';

/**
 * Raises the branch's menu version (docs/engineering/pos-1-contract.md 2.4,
 * exact statement): once per transaction; a second call in the same
 * transaction returns the same number and raises nothing. Always the FIRST
 * write of a menu transaction: the version row is the lock that orders all
 * menu writes of a branch (so they never deadlock). Returns the version as
 * a decimal string.
 */
export async function raiseMenuVersion(client: PoolClient, branchId: string): Promise<string> {
  const result = await client.query<{ version: string }>({
    name: 'pos-raise-menu-version',
    text: `WITH raised AS (
  INSERT INTO pos_menu_version AS v (branch_id, version) VALUES ($1, 1)
  ON CONFLICT (branch_id) DO UPDATE SET version = v.version + 1 WHERE v.raised_tx <> pg_current_xact_id()
  RETURNING version)
SELECT version::text FROM raised UNION ALL
SELECT version::text FROM pos_menu_version WHERE branch_id = $1 AND NOT EXISTS (SELECT 1 FROM raised)`,
    values: [branchId],
  });
  const version = result.rows[0]?.version;
  if (!version) throw new Error('The menu version was not raised');
  return version;
}

/** The branch's current menu version ("0" before the first menu change); a primary-key lookup. */
export async function currentMenuVersion(db: Pick<PoolClient, 'query'>, branchId: string): Promise<string> {
  const result = await db.query<{ version: string }>({
    name: 'pos-current-menu-version',
    text: 'SELECT version::text AS version FROM pos_menu_version WHERE branch_id = $1',
    values: [branchId],
  });
  return result.rows[0]?.version ?? '0';
}
