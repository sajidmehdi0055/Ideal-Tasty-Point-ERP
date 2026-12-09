import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';

interface SharedTransaction { pool: Pool; client: PoolClient }

/**
 * The transaction opened by runInSharedTransaction for the current async call
 * chain. Repository calls made inside it (through withTransaction on the same
 * pool) join it instead of opening their own, so a whole import file is
 * written in ONE transaction through the normal services (ADR-0017 D-01).
 */
const shared = new AsyncLocalStorage<SharedTransaction>();

export async function withTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const current = shared.getStore();
  if (current) {
    // A repository on another pool would commit on its own and break the
    // all-or-nothing guarantee: refuse instead of silently escaping.
    if (current.pool !== pool) throw new Error('A shared transaction is open on a different connection pool');
    return work(current.client);
  }
  const client = await pool.connect();
  let rollbackFailed = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      rollbackFailed = true;
      throw new AggregateError([error, rollbackError], 'Transaction and rollback failed');
    }
    throw error;
  } finally {
    client.release(rollbackFailed);
  }
}

/**
 * Opens one transaction and runs `work` so that every withTransaction call on
 * the same pool inside it (any depth of awaits) uses this transaction. Any
 * error rolls everything back. Not nestable.
 */
export async function runInSharedTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  if (shared.getStore()) throw new Error('A shared transaction is already open');
  return withTransaction(pool, client => shared.run({ pool, client }, () => work(client)));
}
