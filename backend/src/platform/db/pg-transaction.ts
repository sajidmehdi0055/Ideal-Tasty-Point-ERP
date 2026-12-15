import type { Pool, PoolClient } from 'pg';

/**
 * Runs `work` on one pooled connection inside a transaction opened by `begin`
 * (for example 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' for one
 * consistent snapshot) and commits. On an error it rolls back; when the
 * ROLLBACK itself fails, the connection is released as broken (release(true)),
 * so the pool destroys it instead of handing a connection in an unknown state
 * to the next caller. Then both errors are thrown together, or, with
 * `keepOriginalError`, only the original error (so an AppError such as a 404
 * keeps its status, as the POS read snapshots did before).
 */
export async function inTransaction<T>(
  pool: Pool, begin: string, work: (client: PoolClient) => Promise<T>, failureMessage = 'Transaction and rollback failed',
  keepOriginalError = false,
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
      if (keepOriginalError) throw error;
      throw new AggregateError([error, rollbackError], failureMessage);
    }
    throw error;
  } finally {
    client.release(rollbackFailed);
  }
}
