import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { TRANSACTION_RETRIES, withRetriedTransaction } from '../../src/inventory/persistence/transaction.js';

/** pos-5-contract.md 21 (QA F4): the POS transaction runner re-runs a transaction PostgreSQL aborted as a deadlock or serialization failure. */
function fakePool() {
  const statements: string[] = [];
  const client = {
    query: async (text: string) => { statements.push(text); return { rows: [] }; },
    release: () => { statements.push('RELEASE'); },
    on: () => client,
    off: () => client,
  };
  return { pool: { connect: async () => client } as unknown as Pool, statements };
}
const pgError = (code: string) => Object.assign(new Error(code), { code });

describe('withRetriedTransaction', () => {
  it('re-runs the whole transaction after 40P01 and 40001, then answers', async () => {
    const { pool, statements } = fakePool();
    let attempts = 0;
    const result = await withRetriedTransaction(pool, async () => {
      attempts += 1;
      if (attempts === 1) throw pgError('40P01');
      if (attempts === 2) throw pgError('40001');
      return 'ok';
    });
    expect([result, attempts]).toEqual(['ok', 3]);
    expect(statements.filter(s => s === 'ROLLBACK')).toHaveLength(2);
    expect(statements.filter(s => s === 'COMMIT')).toHaveLength(1);
  });

  it('is bounded: after the last retry the deadlock is thrown unchanged', async () => {
    const { pool } = fakePool();
    let attempts = 0;
    await expect(withRetriedTransaction(pool, async () => { attempts += 1; throw pgError('40P01'); })).rejects.toMatchObject({ code: '40P01' });
    expect(attempts).toBe(TRANSACTION_RETRIES + 1);
  });

  it('never re-runs any other error', async () => {
    const { pool } = fakePool();
    let attempts = 0;
    await expect(withRetriedTransaction(pool, async () => { attempts += 1; throw pgError('23505'); })).rejects.toMatchObject({ code: '23505' });
    expect(attempts).toBe(1);
  });
});
