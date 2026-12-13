import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * POS-5 build review fixes (docs/engineering/pos-5-contract.md 21) against a
 * real PostgreSQL schema as the runtime role, through the real routes. The
 * day close runs last (the file has its own schema).
 */
const h = createHarness('pos5fix');
const f = pos3(h);
let m: Menu;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const post = (who: string, url: string, body: unknown, k?: string) => h.call(who, 'POST', url, body, k ? { 'idempotency-key': k } : {});
const cancel = (who: string, orderId: string, body: Json) => post(who, `/api/pos/orders/${orderId}/cancellations`, body, key());
const URDU = 'ابپتٹثجچحخدڈذرڑزژسشصضطظعغفقکگلمنوہیے';
const urdu = (n: number) => URDU.repeat(Math.ceil(n / URDU.length)).slice(0, n);
const liveBytes = async (type: string, id: string) => (await h.admin.query(
  `SELECT octet_length(fields::text) AS n, fields FROM data_change WHERE entity_type = $1 AND entity_key = $2`, [type, id])).rows[0] as { n: number; fields: Json };

/** The long-named item (120-character Urdu name, 40-character Urdu size, 500). */
let longSize: string;
const LONG = (quantity = 1) => [ITEM(longSize, quantity, `${500 * quantity}.00`)];

/** A spare of the long item: an order Ready, cancelled whole by the Manager (the spare's id). */
async function longSpare(): Promise<string> {
  const order = await f.send('Cashier', f.takeaway(LONG(), '500.00'));
  await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${order.tickets[0].id}/ready`, {}, 200);
  const cancelled = await cancel('Manager', order.id, { scope: 'ORDER', reason: urdu(200), expected_amount: '500' });
  expect(cancelled.statusCode).toBe(201);
  return cancelled.json().cancellation.lines[0].spare_id as string;
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  // 100-character Urdu names for the Manager and the screen (display_name ≤ 100).
  await h.admin.query(`UPDATE app_user SET display_name = $2 WHERE id = $1`, [h.users.Manager!.id, urdu(100)]);
  await h.admin.query(`UPDATE app_user SET display_name = $2 WHERE id = $1`, [h.users.PizzaScreen!.id, urdu(99)]);
  const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Long') })).json().id as string;
  const item = (await h.ok('Owner', 'POST', '/api/pos/menu/items', {
    kind: 'ITEM', name: urdu(120), category_id: category, department_id: m.pizzaDept, sizes: [{ name: urdu(40), price: '500' }],
  })).json();
  longSize = item.sizes[0].id as string;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('21.1 QA F1: the KDS_SPARE live row never fails the write', () => {
  it('Mark wasted by the long-named Manager with a 200-character Urdu reason: 200, the live row ≤ 1 024 bytes with names_omitted', async () => {
    const spareId = await longSpare();
    const wasted = await post('Manager', `/api/pos/spares/${spareId}/waste`, { reason: urdu(200) });
    expect(wasted.statusCode).toBe(200);
    // The answer keeps every text; only the live row is shortened.
    expect(wasted.json().spare).toMatchObject({ status: 'WASTED', close_reason: urdu(200), closed_by_name: urdu(100), item_name: urdu(120) });
    const row = await liveBytes('KDS_SPARE', spareId);
    expect(row.n).toBeLessThanOrEqual(1024);
    expect(row.fields).toMatchObject({ names_omitted: true, close_reason: null, status: 'WASTED' });
  });

  it('Use spare by the long-named screen: 200, the live row ≤ 1 024 bytes', async () => {
    const spareId = await longSpare();
    const next = await f.send('Cashier', f.takeaway(LONG(), '500.00'));
    const used = await post('PizzaScreen', `/api/kds/spares/${spareId}/use`, { line_id: next.lines[0].id });
    expect(used.statusCode).toBe(200);
    expect(used.json().spare).toMatchObject({ status: 'USED', closed_by_name: urdu(99) });
    expect((await liveBytes('KDS_SPARE', spareId)).n).toBeLessThanOrEqual(1024);
    // The order of the used spare is cancelled too (its Ready line becomes one more OPEN spare for the day close).
    expect((await cancel('Manager', next.id, { scope: 'ORDER', reason: urdu(200), expected_amount: '500' })).statusCode).toBe(201);
  });
});

describe('the day close (last)', () => {
  it('21.1 QA F1: the long-named Manager closes the day with 3 long OPEN spares: 200, each live row ≤ 1 024 bytes', async () => {
    await longSpare();
    await longSpare();
    const open = (await h.ok('Manager', 'GET', '/api/pos/spares?status=OPEN')).json() as Json[];
    expect(open.length).toBeGreaterThanOrEqual(3);
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id as string;
    const closed = await post('Manager', `/api/pos/days/${day}/close`, {});
    expect([closed.statusCode, closed.json().error]).toEqual([200, undefined]);
    for (const spare of open) {
      const row = await liveBytes('KDS_SPARE', spare.id);
      expect(row.n).toBeLessThanOrEqual(1024);
      expect(row.fields).toMatchObject({ status: 'WASTED', names_omitted: true });
    }
  });
});
