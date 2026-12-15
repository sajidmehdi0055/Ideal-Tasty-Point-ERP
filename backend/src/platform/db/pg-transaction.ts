import type { Pool, PoolClient } from 'pg';

/**
 * Runs `work` on one pooled connection inside a transaction opened by `begin`
 * (for example 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' for one
 * consistent snapshot) and commits. On an error it rolls back; when the
 * ROLLBACK itself fails, both errors are thrown together and the connection
 * is released as broken (release(true)), so the pool destroys it instead of
 * handing a connection in an unknown state to the next caller.
 */
export async function inTransaction<T>(
  pool: Pool, begin: string, work: (client: PoolClient) => Promise<T>, failureMessage = 'Transaction and rollback failed',
): Promise<T> {
  const client = await pool.connect();
  let rollbackFailed = false;
  try {
    await client.query(begin);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      rollbackFailed = true;
      throw new AggregateError([error, rollbackError], failureMessage);
    }
    throw error;
  } finally {
    client.release(rollbackFailed);
  }
}
