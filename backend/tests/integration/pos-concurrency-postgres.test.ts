import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { ITEM, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * QA F4 of the POS-5 build review (pos-5-contract.md 21): six POS clients
 * send orders (10 % dine-in) and mark them Done at the same time. Before the
 * fix a dine-in Send and a Done deadlocked in the live-data writer (one
 * waiting on data_change_cursor) and answered 500. Every request must
 * succeed.
 */
const h = createHarness('pos5conc');
const f = pos3(h);
let m: Menu;

beforeAll(async () => {
  await h.setUp();
  for (const who of ['Cashier1', 'Cashier2', 'Cashier3', 'Cashier4', 'Cashier5', 'Cashier6']) await h.addUser(who, 'CASHIER');
  ({ m } = await f.setUpMenu());
}, 120_000);
afterAll(async () => { await h.tearDown(); });

async function round(orders: number): Promise<{ failures: string[]; sent: number; done: number }> {
  const failures: string[] = [];
  let next = 0;
  let sent = 0;
  let done = 0;
  const client = async (n: number) => {
    const who = `Cashier${n}`;
    for (;;) {
      const i = next;
      next += 1;
      if (i >= orders) return;
      const lines = i % 2 === 0 ? [ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.pepsi.size, 2, '200.00')] : [ITEM(m.mango.size, 1, '300.00')];
      const total = i % 2 === 0 ? '1400.00' : '300.00';
      const body = i % 10 === 3 ? f.dineIn(lines, total) : f.takeaway(lines, total);
      const created = await h.call(who, 'POST', '/api/pos/orders', body, { 'idempotency-key': `conc-${randomUUID()}` });
      if (created.statusCode !== 201) { failures.push(`send ${created.statusCode} ${created.body.slice(0, 200)}`); continue; }
      sent += 1;
      const finished = await h.call(who, 'POST', `/api/pos/orders/${created.json().id}/done`, { confirm_not_ready: true });
      if (finished.statusCode !== 200) { failures.push(`done ${finished.statusCode} ${finished.body.slice(0, 200)}`); continue; }
      done += 1;
    }
  };
  await Promise.all([1, 2, 3, 4, 5, 6].map(client));
  return { failures, sent, done };
}

describe('concurrent Send and Done (QA F4)', () => {
  it('6 clients, 100 orders each round (10 % dine-in), send + done at once: no failure, three rounds', async () => {
    for (let r = 0; r < 3; r += 1) {
      const result = await round(100);
      expect(result).toEqual({ failures: [], sent: 100, done: 100 });
    }
  }, 180_000);
});
