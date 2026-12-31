import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';
import { holdClient } from '../../platform/db/held-client.js';
import { flushPendingLiveChanges } from '../../platform/outbox/live-flush.js';
import { clearRecordLocks, setBulkMode } from '../../platform/outbox/record-locks.js';
import { applyKitchenLevelAlerts } from './kitchen-levels.js';
import { applyStockLevelAlerts } from './store-levels.js';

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
  const held = await holdClient(pool);
  const { client } = held;
  let rollbackFailed = false;
  try {
    await client.query('BEGIN');
    // Live data (design 4.1): what this transaction locked starts empty.
    clearRecordLocks(client);
    const result = await work(client);
    // Mahir 4.1 (D-11): the stock-low state of the moved store items, before the moved pairs are taken.
    await applyStockLevelAlerts(client);
    // Live data (design 4.2, 4.3): positions of stock moved without a writer call, or an import's BULK rows.
    await flushPendingLiveChanges(client);
    // Mahir 6.9 (4a): the stock-low state of the kitchens; must stay after the flush (the branch cursor is then held).
    await applyKitchenLevelAlerts(client);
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
    held.release(rollbackFailed);
  }
}

/** SQLSTATEs after which PostgreSQL has rolled the whole transaction back and a new attempt may succeed. */
const RETRYABLE_SQLSTATES = new Set(['40P01', '40001']); // deadlock_detected, serialization_failure
/** Retries after the first attempt (pos-5-contract.md 21, QA F4). */
export const TRANSACTION_RETRIES = 3;

export function isRetryableTransactionError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && RETRYABLE_SQLSTATES.has(String((error as { code: unknown }).code));
}

/**
 * withTransaction, run again (up to TRANSACTION_RETRIES times, after a short
 * random pause) when PostgreSQL aborts it with a deadlock (40P01) or a
 * serialization failure (40001). Safe because such an error rolls the WHOLE
 * transaction back (nothing of the attempt is kept, the record-lock state is
 * cleared) and `work` is re-run from its first statement: the POS write
 * routes are idempotent by Idempotency-Key, and a replay finds the stored
 * answer only if an attempt committed. Inside a shared transaction (an import,
 * the lock-screen Approve) there is no retry here: the outer runner owns the
 * transaction. Other errors and the last failure are thrown unchanged.
 */
export async function withRetriedTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  if (shared.getStore()) return withTransaction(pool, work);
  for (let retry = 0; ; retry += 1) {
    try {
      return await withTransaction(pool, work);
    } catch (error) {
      if (retry >= TRANSACTION_RETRIES || !isRetryableTransactionError(error)) throw error;
      // A small jitter so two victims of the same cycle do not meet again at once.
      await new Promise(resolve => setTimeout(resolve, 5 + Math.floor(Math.random() * 20) * (retry + 1)));
    }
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
