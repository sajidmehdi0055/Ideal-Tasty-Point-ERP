import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { connectionBudget, lanes } from '../../src/platform/db/pg-lanes.js';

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

describe('connectionBudget', () => {
  it('lets only so many through, in turn; a try takes nothing while someone waits', async () => {
    const budget = connectionBudget(2);
    const first = await budget.acquire();
    const second = budget.tryAcquire()!;
    expect(budget.tryAcquire()).toBeNull();
    const order: number[] = [];
    const third = budget.acquire().then(release => { order.push(3); return release; });
    const fourth = budget.acquire().then(release => { order.push(4); return release; });
    first();
    first(); // a second call frees nothing more
    const releaseThird = await third;
    await tick();
    expect(order).toEqual([3]);
    expect(budget.tryAcquire()).toBeNull();
    second();
    (await fourth)();
    releaseThird();
    expect([budget.tryAcquire(), budget.tryAcquire()].every(Boolean)).toBe(true);
    expect(budget.tryAcquire()).toBeNull();
  });
});
