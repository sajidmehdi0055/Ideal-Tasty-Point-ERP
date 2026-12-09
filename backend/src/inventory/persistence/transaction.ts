import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';
import { flushPendingLiveChanges } from '../../platform/outbox/live-flush.js';
import { clearRecordLocks, setBulkMode } from '../../platform/outbox/record-locks.js';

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
    // Live data (design 4.1): what this transaction locked starts empty.
    clearRecordLocks(client);
    const result = await work(client);
    // Live data (design 4.2, 4.3): positions of stock moved without a writer call, or an import's BULK rows.
    await flushPendingLiveChanges(client);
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
    clearRecordLocks(client);
    client.release(rollbackFailed);
  }
}

/**
 * Where a repository read should run: the client of the shared transaction
 * open on `pool` in this async call chain (an import), otherwise the pool.
 * Reads made during an import therefore see the import's own uncommitted rows
 * and never need a second pool connection while the import holds one.
 */
export function readerFor(pool: Pool): Pick<PoolClient, 'query'> {
  const current = shared.getStore();
  if (!current) return pool;
  if (current.pool !== pool) throw new Error('A shared transaction is open on a different connection pool');
  return current.client;
}

/**
 * Opens one transaction and runs `work` so that every withTransaction call on
 * the same pool inside it (any depth of awaits) uses this transaction. Any
 * error rolls everything back. Not nestable.
 */
export async function runInSharedTransaction<T>(
  pool: Pool, work: (client: PoolClient) => Promise<T>, options: { liveDataBulk?: boolean } = {},
): Promise<T> {
  if (shared.getStore()) throw new Error('A shared transaction is already open');
  return withTransaction(pool, client => {
    // Live data (design 4.3): an import's changes are collected and written as one BULK row per type at its end.
    // A single business action in a shared transaction (lock-screen Approve) keeps its normal changes.
    if (options.liveDataBulk !== false) setBulkMode(client);
    return shared.run({ pool, client }, () => work(client));
  });
}
