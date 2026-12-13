import type { Pool, PoolClient } from 'pg';

/**
 * One read-only REPEATABLE READ snapshot (pur-1-contract.md 8.4, like the PO
 * detail today): every query of `work` sees the same committed state.
 */
export async function inReadSnapshot<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let rollbackFailed = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      rollbackFailed = true;
      throw new AggregateError([error, rollbackError], 'Read and rollback failed');
    }
    throw error;
  } finally {
    client.release(rollbackFailed);
  }
}
