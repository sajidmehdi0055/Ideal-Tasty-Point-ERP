import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * docs/engineering/item-preparation-time-contract.md 3, 4 and 8 (AC-2 to AC-6) on real PostgreSQL through the API: the
 * time of an item (form, audit, undo), many at once (bulk), the kitchen card's lines, the live row, and the timing
 * report's late tickets against the card as it was just before Ready. Migration and stamps: the upgrade test.
 */
const h = createHarness('itempreptime');
const f = pos3(h);
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let m: Menu;
let burger: string;
let otherItem: string;
const GENERAL = 15;

const errorOf = (r: { statusCode: number; json: () => Json }) => [r.statusCode, r.json().error];
const item = async (id: string, who = 'Manager') => (await h.ok(who, 'GET', `/api/pos/menu/items/${id}`)).json() as Json;
const patch = (id: string, body: unknown, who = 'Manager') => h.call(who, 'PATCH', `/api/pos/menu/items/${id}`, body);
const setTime = (id: string, minutes: number | null) => h.ok('Manager', 'PATCH', `/api/pos/menu/items/${id}`, { prep_minutes: minutes }, 200);
const bulk = (cells: Json[], who = 'Manager') => h.call(who, 'POST', '/api/pos/menu/bulk', { cells });
const time = (id: string, expected: number | null, value: unknown) => ({ target: 'ITEM', id, field: 'prep_minutes', expected, value });
const audits = async (type: string) => (await h.admin.query(
  `SELECT id, entity_id, menu_version::text AS version, before_data, after_data, undo_of FROM menu_audit WHERE entity_type = $1 AND action = 'UPDATE' ORDER BY menu_version DESC`, [type])).rows as Json[];
const times = async () => (await h.admin.query('SELECT id, prep_minutes FROM menu_item WHERE id = ANY($1::uuid[])', [[m.pizza.id, burger, m.pepsi.id, m.mango.id]]))
  .rows.reduce((all: Json, row) => ({ ...all, [row.id]: row.prep_minutes }), {}) as Json;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoMenu', 'MANAGER', { overrides: [['menu.manage', 'DENY']] });
  await h.addUser('NoPrice', 'MANAGER', { overrides: [['menu.price', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  ({ m } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  await f.openShift('Cashier', m.counter, '0');
  burger = (await h.admin.query('SELECT menu_item_id FROM menu_item_size WHERE id = $1', [m.burger])).rows[0].menu_item_id as string;
  const category = (await h.ok('Other', 'POST', '/api/pos/menu/categories', { name: uniq('Two') })).json().id;
  const department = (await h.ok('Other', 'POST', '/api/pos/departments', { name: uniq('Two') })).json().id;
  otherItem = (await h.ok('Other', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Two'), category_id: category, department_id: department, price: '10', prep_minutes: 7 })).json().id;
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('AC-3: the item API', () => {
  it('a new item with 1, 240, null or without the key; the detail shows it', async () => {
    const { category_id, department_id } = await item(m.pepsi.id);
    const create = (extra: Json) => h.call('Manager', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('New'), category_id, department_id, price: '10', ...extra });
    for (const [extra, saved] of [[{ prep_minutes: 1 }, 1], [{ prep_minutes: 240 }, 240], [{ prep_minutes: null }, null], [{}, null]] as const) {
      const made = await create(extra);
      expect([made.statusCode, made.json().prep_minutes]).toEqual([201, saved]);
      expect((await item(made.json().id)).prep_minutes).toBe(saved);
    }
    for (const bad of [0, 241, 2.5, '20']) expect([bad, ...errorOf(await create({ prep_minutes: bad }))]).toEqual([bad, 400, 'VALIDATION_ERROR']);
  });

  it('an edit: one menu version and one audit row with old and new; equal = no write; without the key it stays; null removes it', async () => {
    const before = BigInt(await h.menuVersion());
    expect((await setTime(m.pizza.id, 20)).json().prep_minutes).toBe(20);
    expect(BigInt(await h.menuVersion())).toBe(before + 1n);
    const [row] = await audits('ITEM');
    expect(row).toMatchObject({ entity_id: m.pizza.id, version: String(before + 1n), before_data: { prep_minutes: null }, after_data: { prep_minutes: 20 } });
    await setTime(m.pizza.id, 20);
    expect(BigInt(await h.menuVersion())).toBe(before + 1n);
    expect((await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.pizza.id}`, { sort_order: 3 }, 200)).json()).toMatchObject({ sort_order: 3, prep_minutes: 20 });
    for (const bad of [0, 241, 2.5, '20']) expect([bad, ...errorOf(await patch(m.pizza.id, { prep_minutes: bad }))]).toEqual([bad, 400, 'VALIDATION_ERROR']);
    expect((await setTime(m.pizza.id, 240)).json().prep_minutes).toBe(240);
    expect((await setTime(m.pizza.id, 1)).json().prep_minutes).toBe(1);
    expect((await setTime(m.pizza.id, null)).json().prep_minutes).toBeNull();
  });

  it('a deal has none: refused on create and edit, also null; its other fields are saved as before', async () => {
    for (const value of [20, null]) expect([value, ...errorOf(await patch(m.deal.id, { prep_minutes: value }))]).toEqual([value, 400, 'VALIDATION_ERROR']);
    expect((await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.deal.id}`, { sort_order: 4 }, 200)).json()).toMatchObject({ sort_order: 4, prep_minutes: null });
  });

  it('the change is in "Menu changes" and undo restores the old time; changed again since: refused', async () => {
    await setTime(m.pizza.id, 20);
    await setTime(m.pizza.id, 25);
    const [newest, older] = await audits('ITEM');
    const listed = (await h.ok('Manager', 'GET', '/api/pos/menu/changes?type=ITEM')).json() as Json[];
    expect(listed.find(x => x.id === newest!.id)).toMatchObject({ undo_state: 'AVAILABLE', changes: [{ field: 'prep_minutes', old: 20, new: 25 }] });
    expect(errorOf(await h.call('Manager', 'POST', `/api/pos/menu/changes/audit/${older!.id}/undo`, {}))).toEqual([409, 'MENU_CHANGED_SINCE']);
    await h.ok('Manager', 'POST', `/api/pos/menu/changes/audit/${newest!.id}/undo`, {}, 200);
    expect((await item(m.pizza.id)).prep_minutes).toBe(20);
    expect((await audits('ITEM'))[0]).toMatchObject({ undo_of: newest!.id, before_data: { prep_minutes: 25 }, after_data: { prep_minutes: 20 } });
    // A bulk save of the time after it: the older change is no longer undoable.
    await setTime(m.pizza.id, 30);
    const [mine] = await audits('ITEM');
    expect((await bulk([time(m.pizza.id, 30, 20)])).statusCode).toBe(200);
    expect(errorOf(await h.call('Manager', 'POST', `/api/pos/menu/changes/audit/${mine!.id}/undo`, {}))).toEqual([409, 'MENU_CHANGED_SINCE']);
    await setTime(m.pizza.id, null);
  });
});

describe('AC-4: many at once', () => {
  it('the grid has the times; one save = one menu version and one audit row with old and new; equal = no write', async () => {
    await setTime(m.mango.id, 8);
    const rows = (await h.ok('Manager', 'GET', '/api/pos/menu/bulk?kind=ITEM')).json().rows as Json[];
    expect(rows.find(x => x.id === m.mango.id)!.prep_minutes).toBe(8);
    expect(rows.find(x => x.id === burger)!.prep_minutes).toBeNull();
    const before = BigInt(await h.menuVersion());
    const count = (await audits('BULK_EDIT')).length;
    const itemRows = (await audits('ITEM')).length;
    const saved = await bulk([time(m.pizza.id, null, 20), time(burger, null, 5), time(m.mango.id, 8, null), time(m.pepsi.id, null, null)]);
    expect([saved.statusCode, saved.json()]).toEqual([200, { menu_version: String(before + 1n), changed: 3, summary: { prices: 0, names: 0, urdu_names: 0, codes: 0, categories: 0, departments: 0, on_off: 0, prep_times: 3 } }]);
    expect(await times()).toEqual({ [m.pizza.id]: 20, [burger]: 5, [m.mango.id]: null, [m.pepsi.id]: null });
    const list = await audits('BULK_EDIT');
    expect([list.length, (await audits('ITEM')).length]).toEqual([count + 1, itemRows]);
    const cells = (values: [string, number | null][]) => values.map(([id, value]) => ({ target: 'ITEM', id, field: 'prep_minutes', value }));
    expect(list[0]).toMatchObject({ version: String(before + 1n), before_data: { cells: cells([[m.pizza.id, null], [burger, null], [m.mango.id, 8]]) },
      after_data: { cells: cells([[m.pizza.id, 20], [burger, 5], [m.mango.id, null]]) } });
    expect((await bulk([time(m.pizza.id, 20, 20), time(burger, 5, 5)])).json()).toMatchObject({ changed: 0, summary: { prep_times: 0 } });
    expect([BigInt(await h.menuVersion()), (await audits('BULK_EDIT')).length]).toEqual([before + 1n, count + 1]);
  });

  it('one bad, stale or unknown cell, or a deal: nothing is saved', async () => {
    const was = await times();
    const version = await h.menuVersion();
    const good = time(m.pizza.id, 20, 21);
    expect(errorOf(await bulk([good, time(burger, 5, 241)]))).toEqual([400, 'VALIDATION_ERROR']);
    expect(errorOf(await bulk([good, time(m.deal.id, null, 5)]))).toEqual([400, 'VALIDATION_ERROR']);
    const stale = await bulk([good, time(burger, 6, 7), time(m.mango.id, 3, 4)]);
    expect(errorOf(stale)).toEqual([409, 'MENU_BULK_CHANGED']);
    expect(stale.json().rows).toMatchObject([{ id: burger, field: 'prep_minutes', expected: 6, current: 5 }, { id: m.mango.id, expected: 3, current: null }]);
    for (const id of [otherItem, randomUUID()]) expect(errorOf(await bulk([good, { ...time(id, 7, 9) }]))).toEqual([404, 'MENU_BULK_TARGET_NOT_FOUND']);
    expect([await times(), await h.menuVersion()]).toEqual([was, version]);
  });

  it('two savers at once: one is saved, the other gets 409', async () => {
    const answers = await Promise.all([bulk([time(m.pizza.id, 20, 22), time(burger, 5, 6)]), bulk([time(burger, 5, 7), time(m.pizza.id, 20, 23)])]);
    expect(answers.map(x => x.statusCode).sort()).toEqual([200, 409]);
    expect(answers.find(x => x.statusCode === 409)!.json().error).toBe('MENU_BULK_CHANGED');
    const won = answers[0]!.statusCode === 200 ? [22, 6] : [23, 7];
    const now = await times();
    expect([now[m.pizza.id], now[burger]]).toEqual(won);
    await setTime(m.pizza.id, 20);
    await setTime(burger, 5);
  });

  it('times need menu.manage only; a price cell in the same save still needs menu.price', async () => {
    expect((await bulk([time(m.mango.id, null, 9)], 'NoPrice')).statusCode).toBe(200);
    expect(errorOf(await bulk([time(m.mango.id, 9, 10), { target: 'SIZE', id: m.mango.size, field: 'price', expected: '300.00', value: '310' }], 'NoPrice'))).toEqual([403, 'FORBIDDEN']);
    expect((await times())[m.mango.id]).toBe(9);
    await setTime(m.mango.id, null);
  });
});

describe('AC-5: who, and which branch', () => {
  it('401 without a login; 403 without menu.manage', async () => {
    const routes = [['PATCH', `/api/pos/menu/items/${m.pizza.id}`, { prep_minutes: 9 }], ['GET', '/api/pos/menu/bulk?kind=ITEM', undefined], ['POST', '/api/pos/menu/bulk', { cells: [time(m.pizza.id, 20, 9)] }]] as const;
    for (const [method, url, payload] of routes) {
      expect([url, (await h.app.inject({ method, url, ...(payload ? { payload: payload as object } : {}) })).statusCode]).toEqual([url, 401]);
      for (const who of ['NoMenu', 'Cashier']) expect([url, who, ...errorOf(await h.call(who, method, url, payload))]).toEqual([url, who, 403, 'FORBIDDEN']);
    }
    expect((await times())[m.pizza.id]).toBe(20);
  });

  it('another branch\'s item is not read or written', async () => {
    expect((await item(otherItem, 'Other')).prep_minutes).toBe(7);
    expect((await h.call('Manager', 'GET', `/api/pos/menu/items/${otherItem}`)).statusCode).toBe(404);
    expect(errorOf(await patch(otherItem, { prep_minutes: 9 }))).toEqual([404, 'MENU_ITEM_NOT_FOUND']);
    expect((await h.ok('Manager', 'GET', '/api/pos/menu/bulk?kind=ITEM')).json().rows.map((x: Json) => x.id)).not.toContain(otherItem);
    expect((await h.ok('Other', 'GET', '/api/pos/menu/bulk?kind=ITEM')).json().rows.map((x: Json) => [x.id, x.prep_minutes])).toEqual([[otherItem, 7]]);
    expect((await item(otherItem, 'Other')).prep_minutes).toBe(7);
  });
});

/* ---------- the kitchen card and the report ---------- */

async function send(lines: unknown[], total: string): Promise<Json> {
  return f.send('Cashier', { ...f.takeaway(lines, total), menu_version: await h.menuVersion() });
}
const twoItems = async () => {
  const order = await send([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.burger, 1, '850.00')], '2050.00');
  const line = (size: string) => order.lines.find((x: Json) => x.menu_item_size_id === size).id as string;
  return { order: order.id as string, ticket: order.tickets[0].id as string, pizzaLine: line(m.pizza.medium), burgerLine: line(m.burger) };
};
const card = async (ticket: string, who = 'Manager') => (await h.ok(who, 'GET', `/api/kds/tickets/${ticket}`)).json() as Json;
const ready = async (ticket: string, lines?: string[]) => (await h.ok('Manager', 'POST', `/api/kds/tickets/${ticket}/ready`, lines ? { line_ids: lines } : {}, 200)).json() as Json;

describe('the card\'s lines (4) and AC-6', () => {
  it('board, one ticket, Ready and take back carry the item\'s own time, a deal part its item\'s; a change shows at the next read', async () => {
    const pizzaOf = (x: Json) => x.lines.map((l: Json) => l.prep_minutes);
    const { ticket, burgerLine } = await twoItems();
    expect(pizzaOf(await card(ticket))).toEqual([20, 5]);
    const board = (await h.ok('PizzaScreen', 'GET', '/api/kds/board')).json();
    expect(pizzaOf(board.open.find((x: Json) => x.id === ticket))).toEqual([20, 5]);
    await setTime(burger, 6);
    expect(pizzaOf(await ready(ticket, [burgerLine]))).toEqual([20, 6]);
    await setTime(burger, null);
    expect(pizzaOf((await h.ok('Manager', 'POST', `/api/kds/tickets/${ticket}/recall`, { line_ids: [burgerLine] }, 200)).json())).toEqual([20, null]);
    await setTime(burger, 5);
    const deal = await send([{ kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2000.00',
      parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }] }], '2000.00');
    const lines = (await Promise.all(deal.tickets.map((t: Json) => card(t.id)))).flatMap(x => x.lines);
    expect(lines.map((l: Json) => [l.kind, l.item_name.split(' ')[0], l.prep_minutes]).sort()).toEqual([['DEAL_PART', 'Pepsi', null], ['DEAL_PART', 'Pizza', 20]]);
  });

  it('an open department screen gets a new ticket with the time as it is now, without a read', async () => {
    const stream = await h.openStream(h.users.PizzaScreen!.token, 'KDS_TICKET');
    await stream.waitFor(e => e.event === 'hello');
    await setTime(burger, 11);
    const { ticket } = await twoItems();
    const event = await stream.waitFor(e => e.event === 'data' && e.data.id === ticket);
    stream.close();
    expect((event.data.fields as Json).lines.map((l: Json) => l.prep_minutes)).toEqual([20, 11]);
    await setTime(burger, 5);
  });
});

const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
const groups = async (who = 'Manager') => (await h.ok(who, 'GET', `/api/pos/reports/timing?view=groups&from=${today}&to=${today}`)).json() as Json;
/** The schema owner, past the guards: the ticket took exactly `seconds`; its stamp stays as the application left it. */
async function took(ticket: string, seconds: number) {
  const client = await h.admin.connect();
  try {
    await client.query('SET session_replication_role = replica');
    await client.query('UPDATE kds_ticket SET created_at = ready_at - make_interval(secs => $2) WHERE id = $1', [ticket, seconds]);
  } finally {
    await client.query('SET session_replication_role = origin');
    client.release();
  }
}
/** Whether the report counts the ticket late when it took `seconds`: against the same ticket at 0 seconds. */
async function reportLate(ticket: string, seconds: number): Promise<boolean> {
  await took(ticket, 0);
  const without = (await groups()).departments_total.over;
  await took(ticket, seconds);
  const over = (await groups()).departments_total.over - without;
  await took(ticket, 0);
  expect([0, 1]).toContain(over);
  return over === 1;
}
/** R-1 and R-2 on a card as the screen has it: every line still to be made has reached its limit. */
const cardRed = (x: Json, seconds: number, general = GENERAL) => {
  const open = x.lines.filter((l: Json) => l.status === 'NEW');
  return open.length > 0 && open.every((l: Json) => seconds >= (l.prep_minutes ?? general) * 60);
};
/** The first second at which the ticket is late: exactly the limit, not one second (or one minute) before. */
async function expectLimit(ticket: string, before: Json, minutes: number) {
  for (const seconds of [(minutes - 1) * 60, minutes * 60 - 1, minutes * 60, (minutes + 1) * 60]) {
    const late = await reportLate(ticket, seconds);
    expect([minutes, seconds, late]).toEqual([minutes, seconds, seconds >= minutes * 60]);
    expect([seconds, late]).toEqual([seconds, cardRed(before, seconds)]);
  }
}

describe('AC-2: the report\'s late tickets are the cards that were red when they were finished', () => {
  it('one tap: the longest time; line by line: the item made last; taken back and made again: again the last', async () => {
    const one = await twoItems();
    const before = await card(one.ticket);
    await ready(one.ticket);
    await expectLimit(one.ticket, before, 20);

    const two = await twoItems();
    await ready(two.ticket, [two.pizzaLine]);
    await sleep(1100);
    const last = await card(two.ticket);
    await ready(two.ticket, [two.burgerLine]);
    await expectLimit(two.ticket, last, 5);
    await h.ok('Manager', 'POST', `/api/kds/tickets/${two.ticket}/recall`, { line_ids: [two.pizzaLine] }, 200);
    await sleep(1100);
    const again = await card(two.ticket);
    await ready(two.ticket);
    await expectLimit(two.ticket, again, 20);
  }, 60_000);

  it('an item without a time: the general limit counts too; none with a time: the general limit alone; a changed general limit moves only those', async () => {
    await setTime(burger, null);
    const mixed = await twoItems();
    const mixedBefore = await card(mixed.ticket);
    await ready(mixed.ticket);
    await expectLimit(mixed.ticket, mixedBefore, 20);
    await setTime(m.pizza.id, null);
    const none = await twoItems();
    const noneBefore = await card(none.ticket);
    await ready(none.ticket);
    await expectLimit(none.ticket, noneBefore, GENERAL);
    await setTime(m.pizza.id, 20);
    await setTime(burger, 5);
    const own = await twoItems();
    await ready(own.ticket);
    const limit = (minutes: number) => h.ok('Manager', 'PATCH', '/api/pos/settings', { late_after_minutes: minutes }, 200);
    await limit(25);
    for (const [ticket, minutes] of [[none.ticket, 25], [mixed.ticket, 25], [own.ticket, 20]] as const) {
      expect([minutes, await reportLate(ticket, minutes * 60 - 1), await reportLate(ticket, minutes * 60)]).toEqual([minutes, false, true]);
    }
    await limit(GENERAL);
    expect([await reportLate(none.ticket, GENERAL * 60 - 1), await reportLate(none.ticket, GENERAL * 60)]).toEqual([false, true]);
  }, 60_000);

  it('a later menu change moves nothing', async () => {
    const { ticket } = await twoItems();
    const before = await card(ticket);
    await ready(ticket);
    await setTime(m.pizza.id, 90);
    await setTime(burger, 90);
    await expectLimit(ticket, before, 20);
    await setTime(m.pizza.id, 20);
    await setTime(burger, 5);
  });

  it('the hand-over makes what is left Ready: as the card was then', async () => {
    const { order, ticket, burgerLine } = await twoItems();
    await ready(ticket, [burgerLine]);
    await sleep(1100);
    const before = await card(ticket);
    await h.ok('Owner', 'POST', `/api/pos/orders/${order}/done`, { confirm_not_ready: true }, 200);
    await expectLimit(ticket, before, 20);
  });

  /** Lines of an order cancelled: at once by a Manager, or asked by the Cashier and approved by the Manager. */
  async function cancel(order: string, lines: [string, number][], amount: string, by: 'direct' | 'approval' = 'direct') {
    const body = { scope: 'LINES', lines: lines.map(([line_id, quantity]) => ({ line_id, quantity })), reason: 'Customer changed', expected_amount: amount };
    const answer = await h.call(by === 'direct' ? 'Manager' : 'Cashier', 'POST', `/api/pos/orders/${order}/cancellations`, body, { 'idempotency-key': key() });
    if (by === 'direct') return void expect(answer.statusCode).toBe(201);
    expect(answer.statusCode).toBe(202);
    await sleep(1100);
    await h.ok('Manager', 'POST', `/api/pos/approval-requests/${answer.json().approval_request.id}/decision`, { decision: 'APPROVE' }, 200, { 'idempotency-key': key() });
  }

  it.each(['direct', 'approval'] as const)('the last open item cancelled (%s): judged by that item, as the card was then', async by => {
    // The burger (5) is made, the pizza (20) is cancelled: not late before 20 minutes. And the other way round: late from 5.
    for (const [first, minutes, amount] of [['burgerLine', 20, '1200'], ['pizzaLine', 5, '850']] as const) {
      const made = await twoItems();
      await ready(made.ticket, [made[first]]);
      await sleep(1100);
      const before = await card(made.ticket);
      await cancel(made.order, [[first === 'burgerLine' ? made.pizzaLine : made.burgerLine, 1]], amount, by);
      expect((await card(made.ticket)).status).toBe('READY');
      await expectLimit(made.ticket, before, minutes);
    }
  }, 60_000);

  it('several lines cancelled in one go, one of them already Ready: only those still to be made then', async () => {
    const order = await send([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.pizza.large, 1, '1600.00'), ITEM(m.burger, 1, '850.00'), ITEM(m.burger, 1, '850.00')], '4500.00');
    const ticket = order.tickets[0].id as string;
    const [medium, large, one, two] = (await card(ticket)).lines.map((l: Json) => l.id) as [string, string, string, string];
    await ready(ticket, [medium, large]);
    await sleep(1100);
    const before = await card(ticket);
    await cancel(order.id, [[large, 1], [one, 1], [two, 1]], '3300');
    expect((await card(ticket)).status).toBe('READY');
    await expectLimit(ticket, before, 5);
  }, 60_000);

  it('cancelled earlier, then the rest made; partly cancelled and made; taken back and then cancelled', async () => {
    const earlier = await twoItems();
    await cancel(earlier.order, [[earlier.pizzaLine, 1]], '1200');
    await sleep(1100);
    const rest = await card(earlier.ticket);
    await ready(earlier.ticket);
    await expectLimit(earlier.ticket, rest, 5);

    const order = await send([ITEM(m.pizza.medium, 2, '2400.00'), ITEM(m.burger, 1, '850.00')], '3250.00');
    const ticket = order.tickets[0].id as string;
    const [pizza, burgerOne] = (await card(ticket)).lines.map((l: Json) => l.id) as [string, string];
    await cancel(order.id, [[pizza, 1]], '1200');
    await ready(ticket, [burgerOne]);
    await sleep(1100);
    const partly = await card(ticket);
    await ready(ticket, [pizza]);
    await expectLimit(ticket, partly, 20);

    const back = await twoItems();
    await ready(back.ticket);
    await h.ok('Manager', 'POST', `/api/kds/tickets/${back.ticket}/recall`, { line_ids: [back.pizzaLine] }, 200);
    await sleep(1100);
    const open = await card(back.ticket);
    await cancel(back.order, [[back.pizzaLine, 1]], '1200');
    await expectLimit(back.ticket, open, 20);
  }, 60_000);

  it('the whole order cancelled: its ticket is in no figure; an item cancelled after the ticket was Ready moves nothing', async () => {
    const whole = await twoItems();
    await ready(whole.ticket, [whole.pizzaLine]);
    const count = (await groups()).departments_total.tickets;
    await h.ok('Manager', 'POST', `/api/pos/orders/${whole.order}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '2050' }, 201, { 'idempotency-key': key() });
    expect((await groups()).departments_total.tickets).toBe(count - 1);
    const after = await twoItems();
    const before = await card(after.ticket);
    await ready(after.ticket);
    await cancel(after.order, [[after.pizzaLine, 1]], '1200');
    await expectLimit(after.ticket, before, 20);
  }, 60_000);

  it('the share is of the timed tickets, the CSV keeps its columns, another branch sees nothing of it', async () => {
    const { ticket } = await twoItems();
    await ready(ticket);
    await took(ticket, 20 * 60);
    const r = await groups();
    const all = r.departments_total;
    expect(all.over).toBe(1);
    expect(all.share).toBe((Math.round((all.over * 1000) / all.timed) / 10).toFixed(1));
    const csv = (await h.ok('Manager', 'GET', `/api/pos/reports/timing.csv?view=groups&from=${today}&to=${today}`)).body;
    expect(csv.replace(/^\ufeff/, '').split(/\r?\n/)[0]).toBe('line,name,orders,of,delivered,kitchen,wait,road,door,within_limit,within_percent,timed_tickets,average,longest,over_limit,over_percent');
    expect((await groups('Other')).departments).toEqual([]);
  });
});
