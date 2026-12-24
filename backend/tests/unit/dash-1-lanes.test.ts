import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { lanes } from '../../src/platform/db/pg-lanes.js';

/** DASH-1 (contract 7): the reads of one overview share a few connections, each running one piece at a time. */
const tick = () => new Promise(resolve => setTimeout(resolve, 2));

describe('lanes', () => {
  it('gives each connection one piece of work at a time and runs them all', async () => {
    const busy = new Set<PoolClient>();
    let most = 0;
    const { run } = lanes([{} as PoolClient, {} as PoolClient]);
    const results = await Promise.all([1, 2, 3, 4, 5].map(n => run(async client => {
      expect(busy.has(client)).toBe(false);
      busy.add(client);
      most = Math.max(most, busy.size);
      await tick();
      busy.delete(client);
      return n;
    })));
    expect([results, most]).toEqual([[1, 2, 3, 4, 5], 2]);
  });
  it('after a failure, settle waits for what is still running, also work that was waiting', async () => {
    const done: number[] = [];
    const { run, settle } = lanes([{} as PoolClient]);
    const failed = run(async () => { throw new Error('no'); });
    const later = run(async () => { await tick(); done.push(1); });
    await expect(failed).rejects.toThrow('no');
    await settle();
    expect(done).toEqual([1]);
    await later;
  });
});
