import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../../src/auth/context.js';
import { inTransaction } from '../../src/platform/db/pg-transaction.js';
import { dayReport } from '../../src/pos/persistence/report-store.js';
import { readSellingMenu } from '../../src/pos/persistence/selling-menu-sql.js';

/**
 * platform/db/pg-transaction.ts: a connection whose ROLLBACK failed is
 * released as broken (release(true)) so the pool destroys it; before, the
 * day report and the selling menu swallowed the failed ROLLBACK and returned
 * the connection to the pool as healthy.
 */
function fakePool(fail: { work?: boolean; rollback?: boolean }) {
  const statements: string[] = [];
  const client = {
    query: vi.fn(async (statement: string | { text: string }) => {
      const sql = typeof statement === 'string' ? statement : statement.text;
      statements.push(sql);
      if (sql === 'ROLLBACK' && fail.rollback) throw new Error('connection lost');
      if (!sql.startsWith('BEGIN') && sql !== 'COMMIT' && sql !== 'ROLLBACK' && fail.work) throw new Error('statement failed');
      return { rows: [{ menu_version: '1', menu: '{}' }] };
    }),
    release: vi.fn(),
    on: () => client,
    off: () => client,
  };
  const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
  return { pool, client, statements };
}

const AUTH = { userId: 'u', branchId: 'b', role: 'OWNER', permissions: new Set<string>() } as unknown as AuthContext;

describe('inTransaction (platform/db)', () => {
  it('commits and releases the connection as healthy', async () => {
    const { pool, client, statements } = fakePool({});
    await expect(inTransaction(pool, 'BEGIN READ ONLY', async c => { await c.query('SELECT 1'); return 7; })).resolves.toBe(7);
    expect(statements).toEqual(['BEGIN READ ONLY', 'SELECT 1', 'COMMIT']);
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('rolls back, throws the original error and releases as healthy when ROLLBACK works', async () => {
    const { pool, client, statements } = fakePool({ work: true });
    await expect(inTransaction(pool, 'BEGIN', c => c.query('SELECT 1'))).rejects.toThrow('statement failed');
    expect(statements).toEqual(['BEGIN', 'SELECT 1', 'ROLLBACK']);
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('releases the connection as broken (release(true)) and throws both errors when ROLLBACK fails', async () => {
    const { pool, client } = fakePool({ work: true, rollback: true });
    const error = await inTransaction(pool, 'BEGIN', c => c.query('SELECT 1'), 'Read and rollback failed').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).message).toBe('Read and rollback failed');
    expect((error as AggregateError).errors.map((e: Error) => e.message)).toEqual(['statement failed', 'connection lost']);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(client.release).toHaveBeenCalledWith(true);
  });
});

describe('keepOriginalError', () => {
  it('throws only the original error when ROLLBACK fails, still releasing as broken', async () => {
    const { pool, client } = fakePool({ work: true, rollback: true });
    const error = await inTransaction(pool, 'BEGIN', c => c.query('SELECT 1'), 'x', true).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(AggregateError);
    expect((error as Error).message).toBe('statement failed');
    expect(client.release).toHaveBeenCalledWith(true);
  });
});

describe('read snapshots of POS release a connection whose ROLLBACK failed as broken', () => {
  it('selling menu', async () => {
    const { pool, client } = fakePool({ work: true, rollback: true });
    await expect(readSellingMenu(pool, 'b')).rejects.toThrow('statement failed');
    expect(client.release).toHaveBeenCalledWith(true);
  });

  it('day report', async () => {
    const { pool, client } = fakePool({ work: true, rollback: true });
    await expect(dayReport(pool, AUTH, undefined)).rejects.toThrow('statement failed');
    expect(client.release).toHaveBeenCalledWith(true);
  });

  it('selling menu still answers normally', async () => {
    const { pool, client } = fakePool({});
    await expect(readSellingMenu(pool, 'b')).resolves.toEqual({ version: '1', body: '{"menu_version":"1",}' });
    expect(client.release).toHaveBeenCalledWith(false);
  });
});
