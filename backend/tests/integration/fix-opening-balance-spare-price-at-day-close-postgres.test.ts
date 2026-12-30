import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CURSOR, dayCloseRace } from './helpers/day-close-race.js';
import { createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * Fix "a customer's opening balance and a menu price written while the business day closes"
 * (docs/engineering/fix-opening-balance-spare-price-at-day-close-contract.md; PKQ-359) on real PostgreSQL through the API as
 * the runtime role; the sister of fix-cancel-at-day-close-postgres.test.ts.
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Answer = Awaited<ReturnType<typeof h.call>>;
type Request = () => Promise<Answer>;

const h = createHarness('spareclose');
const f = pos3(h);
const { answers, waiterOf, gate, openGates, deadlocks } = dayCloseRace(h);
let m: Menu;
let dayId: string;
/** What the price paths write to: a deal of its own, a price group, the add-on group and the code of the pizza. */
let extra: { deal: Json; group: string; addonGroup: string; category: string };

const post = (who: string, url: string, body: unknown) => h.call(who, 'POST', url, body, { 'idempotency-key': key() });
const get = async (url: string): Promise<Json> => (await h.ok('Manager', 'GET', url)).json();
const close = () => h.call('Manager', 'POST', `/api/pos/days/${dayId}/close`, {});
const start = async () => { dayId = (await h.ok('Owner', 'POST', '/api/pos/days/start', {})).json().id; };

/* ---------- the two writes ---------- */

const priceOf = async (size: string) => (await h.admin.query('SELECT price::text AS price FROM menu_item_size WHERE id = $1', [size])).rows[0].price as string;
let step = 0;
/** A price not used before. */
const next = () => `${1300 + (step += 1)}.00`;
const change = (size: string, expected: string, price: string) =>
  h.call('Owner', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: size, price, expected_price: expected }] });

type Path = [string, boolean, () => Promise<Request>];
/** Every path that writes menu_price_history: [what, does it move the price of the spare's size, the request]. */
const PATHS: Path[] = [
  ['the price page', true, async () => {
    const now = await priceOf(m.pizza.medium);
    return () => change(m.pizza.medium, now, next());
  }],
  ['undo of a price', true, async () => {
    expect((await change(m.pizza.medium, await priceOf(m.pizza.medium), next())).statusCode).toBe(200);
    const id = (await h.admin.query('SELECT id FROM menu_price_history WHERE menu_item_size_id = $1 ORDER BY changed_at DESC LIMIT 1', [m.pizza.medium])).rows[0].id;
    return () => h.call('Owner', 'POST', `/api/pos/menu/changes/price/${id}/undo`, {});
  }],
  ['the bulk change', true, async () => {
    const now = await priceOf(m.pizza.medium);
    return () => h.call('Owner', 'POST', '/api/pos/menu/bulk', { cells: [{ target: 'SIZE', id: m.pizza.medium, field: 'price', expected: now, value: next() }] });
  }],
  ['the import', true, async () => {
    const file = { kind: 'menu_prices', file_name: 'prices.csv', csv: `code,size,price\nPZ1,Medium,${next()}\n` };
    const { checksum } = (await h.ok('Owner', 'POST', '/api/admin/imports/preview', file, 200)).json();
    return () => h.call('Owner', 'POST', '/api/admin/imports/commit', { ...file, checksum });
  }],
  ['the item form: a new item', false, async () => () => h.call('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Naan'),
    category_id: extra.category, department_id: m.pizzaDept, sizes: [{ name: 'Regular', price: '40' }] })],
  ['the item form: a new size', false, async () => () => h.call('Owner', 'POST', `/api/pos/menu/items/${m.mango.id}/sizes`, { name: uniq('Size'), price: '70' })],
  ['the deal form: an extra amount', false, async () => () => h.call('Owner', 'PUT', `/api/pos/menu/items/${extra.deal.id}/deal-parts`, { parts: [
    { id: extra.deal.deal_parts[0].id, label: 'Drink', quantity: 1, kind: 'CHOICE', options: [{ size_id: m.pepsi.size, extra_price: next() }, { size_id: m.sevenUp.size, extra_price: '0' }] }] })],
  ['a new add-on group', false, async () => () => h.call('Owner', 'POST', '/api/pos/menu/addon-groups', { name: uniq('Dips'), addons: [{ name: 'Garlic', price: '50' }] })],
  ['a new add-on', false, async () => () => h.call('Owner', 'POST', `/api/pos/menu/addon-groups/${extra.addonGroup}/addons`, { name: uniq('Dip'), price: '60' })],
  ['a price group', false, async () => {
    const now = (await h.admin.query('SELECT price::text AS price FROM menu_price_group_price WHERE menu_item_size_id = $1', [m.pizza.large])).rows[0]?.price ?? null;
    return () => h.call('Owner', 'PUT', '/api/pos/menu/price-groups/prices', { changes: [{ group_id: extra.group, size_id: m.pizza.large, price: next(), expected_price: now }] });
  }],
];
const opening = (customer: string, amount = '500') => post('Manager', `/api/pos/customers/${customer}/opening-balance`, { amount, note: 'From the old book' });

/** A deal whose cooked pizza came back: the open day keeps the deal part as a spare, the close wastes it at the menu price. */
const DEAL = () => ({ kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2000.00',
  parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }] });
async function dealSpare() {
  const order = await f.send('Cashier', f.takeaway([DEAL()], '2000.00'));
  const part = order.lines.find((l: Json) => l.kind === 'DEAL_PART' && l.menu_item_size_id === m.pizza.medium);
  await h.ok('Owner', 'POST', `/api/kds/tickets/${part.ticket_id}/ready`, { line_ids: [part.id] }, 200);
  const cancelled = await post('Manager', `/api/pos/orders/${order.id}/cancellations`, { reason: 'Customer refused', scope: 'ORDER', expected_amount: '2000' });
  expect(cancelled.statusCode).toBe(201);
}

/* ---------- moments, by PostgreSQL to the microsecond ---------- */

const PRICE_STAMP = `(SELECT max(changed_at) FROM menu_price_history)`;
const OPENING_STAMP = `(SELECT max(created_at) FROM pos_customer_ledger WHERE kind = 'OPENING')`;
const moment = async (stamp: string, day = dayId): Promise<string> => (await h.admin.query(
  `SELECT CASE WHEN ${stamp} <= closed_at THEN 'BEFORE THE CLOSE' ELSE 'AFTER THE CLOSE' END AS moment FROM pos_business_day WHERE id = $1`, [day])).rows[0].moment;
const wasted = (x: { report: Json }) => x.report.actions.totals.unused_spares as string;
const owed = (x: { report: Json }) => x.report.outstanding.credit.outstanding as string;

/** Where a write has stamped its row, is not committed and holds nothing the close needs. */
const PRICE_AUDIT = 'LOCK TABLE menu_audit IN SHARE MODE';
const MONEY_AUDIT = 'LOCK TABLE pos_money_audit IN SHARE MODE';
/** The close here: closed_at stamped, not committed. */
const DAY_AUDIT = 'LOCK TABLE pos_order_audit IN SHARE MODE';

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  for (const who of ['Cashier', 'Cashier2']) await h.addUser(who, 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.ok('Owner', 'PATCH', `/api/pos/menu/items/${m.pizza.id}`, { code: 'PZ1' });
  const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Extra') })).json().id as string;
  const deal = (await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('Drinks deal'), category_id: category, price: '150',
    parts: [{ label: 'Drink', quantity: 1, kind: 'CHOICE', option_size_ids: [m.pepsi.size, m.sevenUp.size] }] })).json();
  const group = (await h.ok('Owner', 'POST', '/api/pos/menu/price-groups', { name: uniq('Dine in'), order_types: ['DINE_IN'] })).json().id as string;
  const addonGroup = (await h.ok('Owner', 'POST', '/api/pos/menu/addon-groups', { name: uniq('Sauces'), addons: [{ name: 'Chilli', price: '20' }] })).json().id as string;
  extra = { deal, group, addonGroup, category };
  dayId = (await get('/api/pos/start')).day.id;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

afterEach(openGates);
/** Every test starts in an open day of its own, with nothing left of the one before. */
beforeEach(async () => {
  if ((await get('/api/pos/start')).day) expect((await close()).statusCode).toBe(200);
  await start();
});

/** The request held just before its commit; the day closed meanwhile. `first`: what the close did while it was held. */
async function heldAcrossClose(stopAt: string, request: Request) {
  const held = await gate(stopAt);
  const asking = request();
  const pid = (await waiterOf(held.pid, asking))!;
  expect(pid).not.toBeNull();
  const closing = close().then(async answer => ({ answer, atClose: await answers(dayId) }));
  const first = await waiterOf(pid, closing) === null ? 'ANSWERED' : 'WAITED';
  await held.open();
  const [asked, { answer, atClose }] = await Promise.all([asking, closing]);
  expect(answer.statusCode).toBe(200);
  return { first, asked, atClose, after: await answers(dayId) };
}
/** The close held at `stopAt`; the request comes; the gate opens once it waits for the close or has answered. */
async function comesDuringClose(stopAt: string, request: Request) {
  const held = await gate(stopAt);
  const closing = close();
  const pid = (await waiterOf(held.pid, closing))!;
  expect(pid).not.toBeNull();
  const asking = request();
  const first = await waiterOf(pid, asking) === null ? 'ANSWERED' : 'WAITED';
  await held.open();
  const [closed, asked] = await Promise.all([closing, asking]);
  expect(closed.statusCode).toBe(200);
  return { first, asked };
}

describe('AC-1: a write held open across the day close: it commits first and the close counts it', () => {
  it('a customer\'s opening balance: the credit outstanding of the closed day', async () => {
    const customer = await f.customer();
    const before = owed(await answers(dayId));
    const x = await heldAcrossClose(MONEY_AUDIT, () => opening(customer.id));
    expect(x.asked.statusCode).toBe(201);
    expect(x.after).toEqual(x.atClose);
    expect([Number(owed(x.after)) - Number(before), await moment(OPENING_STAMP), x.first]).toEqual([500, 'BEFORE THE CLOSE', 'WAITED']);
  });

  it.each(PATHS)('a price through %s: the value of the wasted deal part', async (_, moves, prepare) => {
    await dealSpare();
    const request = await prepare();
    const before = await priceOf(m.pizza.medium);
    const x = await heldAcrossClose(PRICE_AUDIT, request);
    expect(x.asked.statusCode).toBeLessThan(300);
    expect(x.after).toEqual(x.atClose);
    const now = await priceOf(m.pizza.medium);
    expect([wasted(x.after), now !== before, await moment(PRICE_STAMP), x.first]).toEqual([now, moves, 'BEFORE THE CLOSE', 'WAITED']);
  });
});

describe('AC-2: the close is first, the write comes while it is open: it is after the close', () => {
  it.each([['has not stamped closed_at yet', CURSOR], ['has stamped closed_at and is not committed', DAY_AUDIT]])('an opening balance; the close %s', async (_, stopAt) => {
    await dealSpare();
    const customer = await f.customer();
    const before = owed(await answers(dayId));
    const x = await comesDuringClose(stopAt, () => opening(customer.id));
    expect([x.asked.statusCode, await moment(OPENING_STAMP), owed(await answers(dayId)), x.first]).toEqual([201, 'AFTER THE CLOSE', before, 'WAITED']);
  });

  it.each(PATHS)('a price through %s; the close has not stamped closed_at yet', async (_, moves, prepare) => {
    await dealSpare();
    const request = await prepare();
    const before = await priceOf(m.pizza.medium);
    const x = await comesDuringClose(CURSOR, request);
    expect(x.asked.statusCode).toBeLessThan(300);
    expect([await moment(PRICE_STAMP), wasted(await answers(dayId)), x.first]).toEqual(['AFTER THE CLOSE', before, 'WAITED']);
    expect(await priceOf(m.pizza.medium) !== before).toBe(moves);
  });
});

describe('AC-4: no day is open', () => {
  it('an opening balance and every price path are saved as before; the closed day stays as it was', async () => {
    await dealSpare();
    const customer = await f.customer();
    expect((await close()).statusCode).toBe(200);
    const before = await answers(dayId);
    expect((await opening(customer.id)).statusCode).toBe(201);
    for (const [, , prepare] of PATHS) expect((await (await prepare())()).statusCode).toBeLessThan(300);
    expect(await answers(dayId)).toEqual(before);
  });
});

describe('the lock order (POS-5 2.4)', () => {
  const dayLock = () => h.admin.query('SELECT 1 FROM pos_business_day WHERE id = $1 FOR NO KEY UPDATE NOWAIT', [dayId]).then(() => 'FREE', (error: { code?: string }) => error.code);
  /** The close's side of the price lock, asked without waiting. */
  const priceLock = async () => (await h.admin.query(`SELECT pg_try_advisory_xact_lock(hashtextextended('pos-prices:branch-main', 0)) AS free`)).rows[0].free as boolean;
  /** Stopped at its first row lock: what the request already holds. */
  async function stoppedAt(sql: string, params: unknown[], request: Request) {
    const held = await gate(sql, params);
    const asking = request();
    const waits = await waiterOf(held.pid, asking);
    const holds = { waits: waits !== null, day: await dayLock(), priceLockFree: await priceLock() };
    await held.open();
    expect((await asking).statusCode).toBeLessThan(300);
    return holds;
  }

  it('an opening balance that waits for its customer already holds the day', async () => {
    const customer = await f.customer();
    expect(await stoppedAt('SELECT 1 FROM pos_customer WHERE id = $1 FOR UPDATE', [customer.id], () => opening(customer.id)))
      .toEqual({ waits: true, day: '55P03', priceLockFree: true });
  });

  it.each(PATHS)('a price through %s that waits for the menu version already holds the price lock, and never the day', async (_, __, prepare) => {
    expect(await stoppedAt('SELECT 1 FROM pos_menu_version FOR UPDATE', [], await prepare())).toEqual({ waits: true, day: 'FREE', priceLockFree: false });
  });

  it('the close waits for a price write before it takes the day', async () => {
    const held = await gate(PRICE_AUDIT);
    const asking = (await PATHS[0]![2]())();
    const writer = (await waiterOf(held.pid, asking))!;
    const closing = close();
    expect(await waiterOf(writer, closing)).not.toBeNull();
    expect(await dayLock()).toBe('FREE');
    await held.open();
    expect([(await asking).statusCode, (await closing).statusCode]).toEqual([200, 200]);
  });

  it.each(PATHS)('an order of another item is not held by an open price write through %s', async (_, __, prepare) => {
    const request = await prepare();
    const held = await gate(PRICE_AUDIT);
    const asking = request();
    expect(await waiterOf(held.pid, asking)).not.toBeNull();
    const order = await f.send('Cashier', f.takeaway(f.burger(), '850.00'));
    // The write is still open: the order was saved beside it, not after it.
    expect(await waiterOf(held.pid, asking)).not.toBeNull();
    await held.open();
    expect((await asking).statusCode).toBeLessThan(300);
    expect((await post('Manager', `/api/pos/orders/${order.id}/cancellations`, { reason: 'Customer refused', scope: 'ORDER', expected_amount: '850' })).statusCode).toBe(201);
  });

  it('price writes that keep coming do not hold off the close: the next one queues behind it', async () => {
    await dealSpare();
    const held = await gate(PRICE_AUDIT);
    const first = (await PATHS[0]![2]())();
    const writer = (await waiterOf(held.pid, first))!;
    const closing = close();
    const closer = (await waiterOf(writer, closing))!;
    expect(closer).not.toBeNull();
    const rowsBefore = await h.count('SELECT count(*)::int AS n FROM menu_price_history');
    const second = h.call('Owner', 'POST', '/api/pos/menu/addon-groups', { name: uniq('Late'), addons: [{ name: 'Mint', price: '10' }] });
    expect(await waiterOf(closer, second)).not.toBeNull();
    await held.open();
    expect([(await first).statusCode, (await closing).statusCode, (await second).statusCode]).toEqual([200, 200, 201]);
    expect([await moment(PRICE_STAMP), await h.count('SELECT count(*)::int AS n FROM menu_price_history')]).toEqual(['AFTER THE CLOSE', rowsBefore + 2]);
  });

  it('a save that changes nothing, a refused save and a refused close leave no lock behind', async () => {
    const now = await priceOf(m.pizza.medium);
    expect((await change(m.pizza.medium, now, now)).statusCode).toBe(200);
    expect(await priceLock()).toBe(true);
    expect((await change(m.pizza.medium, '1.00', '2.00')).json().error).toBe('PRICE_CHANGED');
    expect(await priceLock()).toBe(true);
    const order = await f.send('Cashier', f.takeaway(f.burger(), '850.00'));
    expect((await close()).json().error).toBe('DAY_HAS_OPEN_ORDERS');
    expect(await priceLock()).toBe(true);
    expect((await post('Manager', `/api/pos/orders/${order.id}/cancellations`, { reason: 'Customer refused', scope: 'ORDER', expected_amount: '850' })).statusCode).toBe(201);
  });
});

describe('AC-3: real parallel load with a close in the middle', () => {
  const ROUNDS = Number(process.env.SPARE_CLOSE_ROUNDS ?? 6);
  const REFUSALS = new Set(['DAY_HAS_OPEN_ORDERS', 'DAY_HAS_UNPAID_ORDERS', 'DAY_HAS_OPEN_SHIFTS']);
  const soon = (ms: number) => sleep(Math.random() * ms);

  it('prices, opening balances, orders, payments, collections and cancellations: no deadlock, no failure, no changed day', async () => {
    const seen = { imports: 0, prices: 0, pricesBefore: 0, openings: 0, openingsBefore: 0, crossing: 0, refusedCloses: 0 };
    deadlocks.count = 0;
    const cashMethod = f.methods().cash;
    for (let round = 0; round < ROUNDS; round += 1) {
      const failures: string[] = [];
      const must = async (what: string, status: number, asking: Promise<Answer>) => {
        const answer = await asking;
        if (answer.statusCode !== status) failures.push(`${what}: ${answer.statusCode} ${answer.body.slice(0, 200)}`);
        return answer;
      };
      const counters: Record<string, string> = { Cashier: m.counter, Cashier2: m.counter2 };
      const cashiers = Object.keys(counters);
      const debtors = await Promise.all(cashiers.map(() => f.customer()));
      for (const debtor of debtors) await must('opening', 201, opening(debtor.id));
      const day = dayId;
      const fresh = await Promise.all(Array.from({ length: 16 }, () => f.customer()));
      await dealSpare();
      await Promise.all(cashiers.map(who => f.openShift(who, counters[who]!, '0')));
      const done = (id: string) => must('done', 200, h.call('Owner', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }));

      const spans: [number, number][] = [];
      let closed: [number, number] | null = null;
      const until = () => closed !== null && performance.now() > closed[1] + 40;
      // One price writer (each save names the price before it), one of openings; both go on over the close.
      const prices = (async () => {
        for (let i = 0; !until(); i += 1) {
          const from = performance.now();
          // In turn: the price page (with the mango: orders of it need the row locked here), the bulk change, the import.
          const [pizza, price] = [await priceOf(m.pizza.medium), next()];
          if (i % 3 === 0) {
            await must('price', 200, h.call('Owner', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: m.pizza.medium, expected_price: pizza, price },
              { target: 'SIZE', id: m.mango.size, expected_price: '300', price: '300' }] }));
          } else if (i % 3 === 1) {
            await must('bulk', 200, h.call('Owner', 'POST', '/api/pos/menu/bulk', { cells: [{ target: 'SIZE', id: m.pizza.medium, field: 'price', expected: pizza, value: price }] }));
          } else {
            const file = { kind: 'menu_prices', file_name: 'prices.csv', csv: `code,size,price\nPZ1,Medium,${price}\n` };
            const { checksum } = (await h.ok('Owner', 'POST', '/api/admin/imports/preview', file, 200)).json();
            const answer = await h.call('Owner', 'POST', '/api/admin/imports/commit', { ...file, checksum });
            // Another menu write since the preview: today's answer of an import, nothing is written.
            if (answer.statusCode === 201) seen.imports += 1;
            else if (answer.json().error !== 'IMPORT_PREVIEW_STALE') failures.push(`import: ${answer.statusCode} ${answer.body.slice(0, 200)}`);
          }
          spans.push([from, performance.now()]);
          await soon(8);
        }
      })();
      // The same row locks through a write that does not take the day (its place: the menu version only).
      const switching = (async () => {
        for (let i = 0; !until(); i += 1) { await must('availability', 200, h.call('Owner', 'PATCH', `/api/pos/menu/items/${m.sevenUp.id}/availability`, { available: i % 2 === 1 })); await soon(15); }
        await must('availability', 200, h.call('Owner', 'PATCH', `/api/pos/menu/items/${m.sevenUp.id}/availability`, { available: true }));
      })();
      const openings = fresh.map(async (customer, i) => {
        await soon(100);
        if (i >= 4) while (closed === null && !lastOnes) await sleep(2);
        await soon(60);
        const from = performance.now();
        await must('opening', 201, opening(customer.id, '100'));
        spans.push([from, performance.now()]);
      });
      let lastOnes = false;
      const closer = (async () => {
        for (;;) {
          const from = performance.now();
          const answer = await h.call('Manager', 'POST', `/api/pos/days/${day}/close`, {});
          if (answer.statusCode === 200) {
            closed = [from, performance.now()];
            const [atClose] = await Promise.all([answers(day), must('start', 201, h.call('Owner', 'POST', '/api/pos/days/start', {}))]);
            return atClose;
          }
          if (!REFUSALS.has(answer.json().error)) { failures.push(`close: ${answer.statusCode} ${answer.body.slice(0, 200)}`); return null; }
          seen.refusedCloses += 1;
          await soon(6);
        }
      })();
      await Promise.all(cashiers.flatMap((who, i) => [0, 1, 2, 3].map(async n => {
        await soon(120);
        const order = f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00', counters[who]);
        if (n === 0) {
          const sent = (await must('send', 201, post(who, '/api/pos/orders', order))).json();
          await must('cancel', 201, post('Manager', `/api/pos/orders/${sent.id}/cancellations`, { reason: 'Customer refused', scope: 'ORDER', expected_amount: '300' }));
        } else if (n === 1) {
          await must('collection', 201, post(who, `/api/pos/customers/${debtors[i]!.id}/collections`, { method_id: cashMethod, amount: '100', tendered: '100' }));
        } else {
          const paid = await must('pay', 201, f.payAndSend(who, order, f.payment('300.00', [n === 2 ? f.cash('300.00') : f.credit('300.00', debtors[1 - i]!.id)])));
          if (paid.statusCode === 201) await done(paid.json().order.id);
        }
      })));
      await Promise.all(cashiers.map(who => f.closeOwnShift(who)));
      lastOnes = true;
      const atClose = await closer;
      await Promise.all([prices, switching, ...openings]);
      expect(failures).toEqual([]);
      expect(await answers(day)).toEqual(atClose);
      const span = closed! as [number, number];
      seen.crossing += spans.filter(([from, to]) => from < span[1] && to > span[0]).length;
      const split = (await h.admin.query(`SELECT count(*)::int AS prices, count(*) FILTER (WHERE x.at <= d.closed_at)::int AS before FROM pos_business_day d,
        LATERAL (SELECT changed_at AS at FROM menu_price_history WHERE menu_item_size_id = $2 AND changed_at > d.opened_at) x WHERE d.id = $1`, [day, m.pizza.medium])).rows[0];
      const books = (await h.admin.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE l.created_at <= d.closed_at)::int AS before FROM pos_business_day d, pos_customer_ledger l
        WHERE d.id = $1 AND l.kind = 'OPENING' AND l.customer_id = ANY($2::uuid[])`, [day, fresh.map(c => c.id)])).rows[0];
      seen.prices += split.prices; seen.pricesBefore += split.before; seen.openings += books.n; seen.openingsBefore += books.before;
      dayId = (await get('/api/pos/start')).day.id;
    }
    console.info('AC-3', { rounds: ROUNDS, deadlocks: deadlocks.count, ...seen });
    expect(deadlocks.count).toBe(0);
    expect(seen.openings).toBe(ROUNDS * 16);
    expect(seen.imports).toBeGreaterThan(0);
    expect(seen.crossing).toBeGreaterThan(0);
  }, 600_000);
});
