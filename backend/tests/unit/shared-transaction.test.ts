import type { Pool, PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { runInSharedTransaction, withTransaction } from '../../src/inventory/persistence/transaction.js';

function fakePool() {
  const statements: string[] = [];
  const client = { query: vi.fn(async (sql: string) => { statements.push(sql); return { rows: [] }; }), release: vi.fn(), on: () => client, off: () => client };
  const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
  return { pool, client: client as unknown as PoolClient, statements };
}

describe('shared transaction (ADR-0017 import: one transaction through the services)', () => {
  it('repository transactions on the same pool join the shared one: one BEGIN, one COMMIT', async () => {
    const { pool, client, statements } = fakePool();
    await runInSharedTransaction(pool, async (outer) => {
      await withTransaction(pool, async (inner) => { expect(inner).toBe(outer); await inner.query('INSERT 1'); });
      await Promise.all([1, 2].map(n => withTransaction(pool, inner => inner.query(`INSERT ${n + 1}`))));
    });
    expect(statements).toEqual(['BEGIN', 'INSERT 1', 'INSERT 2', 'INSERT 3', 'COMMIT']);
    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('an error in any joined call rolls the whole transaction back', async () => {
    const { pool, statements } = fakePool();
    await expect(runInSharedTransaction(pool, async () => {
      await withTransaction(pool, inner => inner.query('INSERT 1'));
      await withTransaction(pool, async () => { throw new Error('row failed'); });
    })).rejects.toThrow('row failed');
    expect(statements).toEqual(['BEGIN', 'INSERT 1', 'ROLLBACK']);
  });

  it('refuses a repository on another pool inside the shared transaction, and nesting', async () => {
    const first = fakePool();
    const second = fakePool();
    await expect(runInSharedTransaction(first.pool, () => withTransaction(second.pool, async () => 1))).rejects.toThrow(/different connection pool/);
    await expect(runInSharedTransaction(first.pool, () => runInSharedTransaction(first.pool, async () => 1))).rejects.toThrow(/already open/);
    expect(second.pool.connect).not.toHaveBeenCalled();
  });

  it('outside a shared transaction each call has its own transaction, as before', async () => {
    const { pool, statements } = fakePool();
    await withTransaction(pool, inner => inner.query('A'));
    await withTransaction(pool, inner => inner.query('B'));
    expect(statements).toEqual(['BEGIN', 'A', 'COMMIT', 'BEGIN', 'B', 'COMMIT']);
  });
});
