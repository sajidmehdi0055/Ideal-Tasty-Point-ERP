import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 3.2 on real PostgreSQL (docs/engineering/mahir-3.2-deal-wizard-contract.md D-3, D-4, D-6, 3, 4):
 * a deal choice option's extra amount on create / edit (choice only, menu.price, price history, audit, menu version,
 * the old option_size_ids shape), the deal read and the selling menu, the prices page (list, change, history), the
 * database guards and grants; the order: cart price of a deal part (quantity, several choices, MENU_CHANGED), the bill,
 * a discount on the deal, a cancellation (direct and asked for approval), a refund with its cancellation, the day
 * report sums, a held draft and the customer's last orders ("Dobara order"); and the Down. Real login, the shipped
 * runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir32');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const LAST_32 = '202612310010_deal_option_extra';
let category: string;
/** Deal 2000: Pizza (FIXED, Medium) + 2 × Drink (CHOICE: Pepsi +0, 7up +50). */
let deal: Json;
let drinkPart: string;
let pizzaPart: string;

const ITEM = (size: string, quantity: number, total: string) => ({ kind: 'ITEM', size_id: size, quantity, expected_line_total: total });
const DEAL = (quantity: number, drinks: [string, number][], total: string, dealId = deal.id) => ({
  kind: 'DEAL', item_id: dealId, quantity, expected_line_total: total,
  parts: [{ part_id: pizzaPart, size_id: m.pizza.medium, quantity }, ...drinks.map(([size, n]) => ({ part_id: drinkPart, size_id: size, quantity: n }))],
});
const post = (who: string, url: string, body: unknown, k = key()) => h.call(who, 'POST', url, body, { 'idempotency-key': k });
const history = async (optionId: string) => (await h.admin.query(`SELECT old_price::text AS old_price, new_price::text AS new_price, source
  FROM menu_price_history WHERE menu_deal_part_option_id = $1 ORDER BY changed_at, id`, [optionId])).rows;
const version = async () => (await h.admin.query(`SELECT version::text AS v FROM pos_menu_version WHERE branch_id = $1`, [BRANCH])).rows[0].v as string;
const optionOf = (item: Json, label: string, size: string) =>
  item.deal_parts.find((p: Json) => p.label === label).options.find((o: Json) => o.size_id === size);
const partsBody = (sevenUpExtra: string, extra: Json = {}) => ({ parts: [
  { id: pizzaPart, label: 'Pizza', quantity: 1, kind: 'FIXED', options: [{ size_id: m.pizza.medium, extra_price: '0' }] },
  { id: drinkPart, label: 'Drink', quantity: 2, kind: 'CHOICE', options: [{ size_id: m.pepsi.size, extra_price: '0' }, { size_id: m.sevenUp.size, extra_price: sevenUpExtra }] },
], ...extra });
const setExtra = (who: string, extra: string, dealId = deal.id) => h.call(who, 'PUT', `/api/pos/menu/items/${dealId}/deal-parts`, partsBody(extra));

/** As the runtime role in one transaction that raises the menu version first; the error text or null. */
async function asRuntime(work: (client: PoolClient) => Promise<unknown>): Promise<string | null> {
  const client = await h.runtime.connect();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO pos_menu_version (branch_id, version) VALUES ($1, 1)
      ON CONFLICT (branch_id) DO UPDATE SET version = pos_menu_version.version + 1`, [BRANCH]);
    await work(client);
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK');
    return (error as Error).message;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('NoPrice', 'MANAGER', { overrides: [['menu.price', 'DENY']] });
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Deals') })).json().id;
  deal = (await h.ok('Manager', 'POST', '/api/pos/menu/items', {
    kind: 'DEAL', name: uniq('Extra deal'), category_id: category, price: '2000',
    parts: [
      { label: 'Pizza', quantity: 1, kind: 'FIXED', options: [{ size_id: m.pizza.medium, extra_price: '0' }] },
      { label: 'Drink', quantity: 2, kind: 'CHOICE', options: [{ size_id: m.pepsi.size, extra_price: '0' }, { size_id: m.sevenUp.size, extra_price: '50' }] },
    ],
  })).json();
  pizzaPart = deal.deal_parts.find((p: Json) => p.label === 'Pizza').id;
  drinkPart = deal.deal_parts.find((p: Json) => p.label === 'Drink').id;
  await f.openShift('Cashier', m.counter, '5000');
  await f.openShift('Manager', m.counter2, '5000');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('setup: the extra amount of a choice option (D-3)', () => {
  it('create: the deal read shows each option\'s extra; one history row (null -> 50, SCREEN) for the option above 0; the create audit holds it', async () => {
    expect(optionOf(deal, 'Pizza', m.pizza.medium).extra_price).toBe('0.00');
    expect(optionOf(deal, 'Drink', m.pepsi.size).extra_price).toBe('0.00');
    const sevenUp = optionOf(deal, 'Drink', m.sevenUp.size);
    expect(sevenUp.extra_price).toBe('50.00');
    expect(await history(sevenUp.id)).toEqual([{ old_price: null, new_price: '50.00', source: 'SCREEN' }]);
    expect(await history(optionOf(deal, 'Drink', m.pepsi.size).id)).toEqual([]);
    const audit = (await h.admin.query(`SELECT after_data FROM menu_audit WHERE entity_type = 'ITEM' AND entity_id = $1 AND action = 'CREATE'`, [deal.id])).rows[0];
    expect(JSON.stringify(audit.after_data)).toContain('"extra_price": "50.00"'.replace(': ', ':'));
    const got = (await h.ok('Cashier', 'GET', `/api/pos/menu/items/${deal.id}`)).json();
    expect(optionOf(got, 'Drink', m.sevenUp.size).extra_price).toBe('50.00');
  });

  it('the selling menu gives extra_price per option', async () => {
    const menu = (await h.ok('Cashier', 'GET', '/api/pos/menu')).json();
    const item = menu.categories.flatMap((c: Json) => c.items).find((i: Json) => i.id === deal.id);
    const drink = item.deal_parts.find((p: Json) => p.id === drinkPart);
    expect(drink.options.map((o: Json) => [o.size_id, o.extra_price])).toEqual([[m.pepsi.size, '0.00'], [m.sevenUp.size, '50.00']]);
    expect(item.deal_parts.find((p: Json) => p.id === pizzaPart).options[0].extra_price).toBe('0.00');
  });

  it('refusals: an extra on a FIXED part, both or neither option shapes, above 999999 -> 400 VALIDATION_ERROR; old option_size_ids -> extra 0', async () => {
    const create = (parts: Json[]) => h.call('Manager', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('D'), category_id: category, price: '900', parts });
    const errorOf = async (parts: Json[]) => { const r = await create(parts); return [r.statusCode, r.json().error]; };
    expect(await errorOf([{ label: 'P', quantity: 1, kind: 'FIXED', options: [{ size_id: m.pizza.medium, extra_price: '10' }] }])).toEqual([400, 'VALIDATION_ERROR']);
    expect(await errorOf([{ label: 'P', quantity: 1, kind: 'FIXED' }])).toEqual([400, 'VALIDATION_ERROR']);
    expect(await errorOf([{ label: 'P', quantity: 1, kind: 'FIXED', option_size_ids: [m.pizza.medium], options: [{ size_id: m.pizza.medium, extra_price: '0' }] }]))
      .toEqual([400, 'VALIDATION_ERROR']);
    expect(await errorOf([{ label: 'D', quantity: 1, kind: 'CHOICE', options: [{ size_id: m.pepsi.size, extra_price: '1000000' }, { size_id: m.sevenUp.size, extra_price: '0' }] }]))
      .toEqual([400, 'VALIDATION_ERROR']);
    const old = (await create([{ label: 'D', quantity: 1, kind: 'CHOICE', option_size_ids: [m.pepsi.size, m.sevenUp.size] }])).json();
    expect(old.deal_parts[0].options.map((o: Json) => o.extra_price)).toEqual(['0.00', '0.00']);
    expect((await setExtra('Manager', '0', old.id)).statusCode).toBe(400);   // its parts are other parts (ids of this deal)
  });

  it('edit: menu.price needed to change an extra (403, nothing changed); old shape keeps extras; a change writes history, audit and a version', async () => {
    const before = await version();
    const denied = await setExtra('NoPrice', '75');
    expect([denied.statusCode, denied.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(await version()).toBe(before);
    // The same extras (no price change) and the old shape (option_size_ids) need only menu.manage and keep the extra.
    expect((await setExtra('NoPrice', '50')).statusCode).toBe(200);
    const reordered = await h.call('NoPrice', 'PUT', `/api/pos/menu/items/${deal.id}/deal-parts`, { parts: [
      { id: pizzaPart, label: 'Pizza', quantity: 1, kind: 'FIXED', option_size_ids: [m.pizza.medium] },
      { id: drinkPart, label: 'Drink', quantity: 2, kind: 'CHOICE', option_size_ids: [m.sevenUp.size, m.pepsi.size] },
    ] });
    expect(reordered.statusCode).toBe(200);
    expect(reordered.json().deal_parts[1].options.map((o: Json) => [o.size_id, o.extra_price])).toEqual([[m.sevenUp.size, '50.00'], [m.pepsi.size, '0.00']]);
    const sevenUp = optionOf(deal, 'Drink', m.sevenUp.size).id;
    expect(await history(sevenUp)).toHaveLength(1);
    const v = await version();
    const changed = await setExtra('Manager', '75');
    expect(changed.statusCode).toBe(200);
    expect(changed.headers['x-menu-version']).toBe(String(BigInt(v) + 1n));
    expect(optionOf(changed.json(), 'Drink', m.sevenUp.size).extra_price).toBe('75.00');
    expect(await history(sevenUp)).toEqual([{ old_price: null, new_price: '50.00', source: 'SCREEN' }, { old_price: '50.00', new_price: '75.00', source: 'SCREEN' }]);
    const audit = (await h.admin.query(`SELECT menu_version::text AS v, before_data, after_data FROM menu_audit WHERE entity_type = 'ITEM' AND entity_id = $1
      ORDER BY occurred_at DESC, id DESC LIMIT 1`, [deal.id])).rows[0];
    expect(audit.v).toBe(String(BigInt(v) + 1n));
    const extraOf = (data: Json) => data.deal_parts[1].options.find((o: Json) => o.size_id === m.sevenUp.size).extra_price;
    expect([extraOf(audit.before_data), extraOf(audit.after_data)]).toEqual(['50.00', '75.00']);
    // A FIXED part's extra by PUT: 400, nothing changed.
    const fixed = await h.call('Manager', 'PUT', `/api/pos/menu/items/${deal.id}/deal-parts`, { parts: [
      { id: pizzaPart, label: 'Pizza', quantity: 1, kind: 'FIXED', options: [{ size_id: m.pizza.medium, extra_price: '5' }] }, partsBody('75').parts[1],
    ] });
    expect([fixed.statusCode, fixed.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect((await setExtra('Manager', '50')).statusCode).toBe(200);
  });

  it('prices page: DEAL_OPTION lists choice options only; a change with expected_price (history, PRICES audit); FIXED -> 400; history by deal', async () => {
    const rows = (await h.ok('Cashier', 'GET', `/api/pos/menu/prices?target=DEAL_OPTION&search=${encodeURIComponent(deal.name)}`)).json() as Json[];
    expect(rows.map(r => [r.target, r.parent_id, r.item_kind, r.price, r.active])).toEqual([
      ['DEAL_OPTION', deal.id, 'DEAL', '0.00', true], ['DEAL_OPTION', deal.id, 'DEAL', '50.00', true]]);
    expect(rows[1]!.name).toMatch(/^Drink: 7up .* Regular$/);
    expect(rows.every(r => r.last_changed_by_name === null)).toBe(true);   // menu.view only: who / when hidden (O-4)
    const sevenUp = rows[1]!.id;
    const stale = await h.call('Manager', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'DEAL_OPTION', id: sevenUp, price: '60', expected_price: '40' }] });
    expect([stale.statusCode, stale.json().error]).toEqual([409, 'PRICE_CHANGED']);
    const done = await h.call('Manager', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'DEAL_OPTION', id: sevenUp, price: '60', expected_price: '50' }] });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ changed: [{ target: 'DEAL_OPTION', id: sevenUp, old_price: '50.00', new_price: '60.00' }], rows: [{ id: sevenUp, price: '60.00' }] });
    expect((await h.call('Cashier', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'DEAL_OPTION', id: sevenUp, price: '1', expected_price: '60' }] })).statusCode).toBe(403);
    const fixedOption = optionOf(deal, 'Pizza', m.pizza.medium).id;
    const fixed = await h.call('Manager', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'DEAL_OPTION', id: fixedOption, price: '5', expected_price: '0' }] });
    expect([fixed.statusCode, fixed.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    const unknown = await h.call('Manager', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'DEAL_OPTION', id: randomUUID(), price: '5', expected_price: '0' }] });
    expect([unknown.statusCode, unknown.json().error]).toEqual([404, 'PRICE_TARGET_NOT_FOUND']);
    const list = (await h.ok('Manager', 'GET', `/api/pos/menu/price-history?item_id=${deal.id}`)).json() as Json[];
    expect(list.filter(r => r.target === 'DEAL_OPTION').map(r => [r.target_id, r.parent_name, r.old_price, r.new_price])).toEqual([
      [sevenUp, deal.name, '50.00', '60.00'], [sevenUp, deal.name, '75.00', '50.00'], [sevenUp, deal.name, '50.00', '75.00'], [sevenUp, deal.name, null, '50.00']]);
    expect(list.find(r => r.target === 'SIZE')).toMatchObject({ parent_name: deal.name, new_price: '2000.00' });
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM menu_audit WHERE entity_type = 'PRICES' AND after_data::text LIKE $1`, [`%${sevenUp}%`])).rows[0].n).toBe(1);
    expect((await setExtra('Manager', '50')).statusCode).toBe(200);
  });

  it('switching a priced option back on needs menu.price (403, nothing changed); with it the old extra comes back', async () => {
    const drink = (opts: string[]) => ({ parts: [
      { id: pizzaPart, label: 'Pizza', quantity: 1, kind: 'FIXED', option_size_ids: [m.pizza.medium] },
      { id: drinkPart, label: 'Drink', quantity: 2, kind: 'CHOICE', option_size_ids: opts },
    ] });
    expect((await h.call('Manager', 'PUT', `/api/pos/menu/items/${deal.id}/deal-parts`, drink([m.pepsi.size, m.pizza.medium]))).statusCode).toBe(200);
    const before = await version();
    const denied = await h.call('NoPrice', 'PUT', `/api/pos/menu/items/${deal.id}/deal-parts`, drink([m.pepsi.size, m.sevenUp.size]));
    expect([denied.statusCode, denied.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(await version()).toBe(before);
    const back = await h.call('Manager', 'PUT', `/api/pos/menu/items/${deal.id}/deal-parts`, drink([m.pepsi.size, m.sevenUp.size]));
    expect(back.statusCode).toBe(200);
    expect(optionOf(back.json(), 'Drink', m.sevenUp.size).extra_price).toBe('50.00');
  });

  it('database: an extra changed without history refused at COMMIT; an extra on a FIXED option refused; the runtime grants allow the columns', async () => {
    const sevenUp = optionOf(deal, 'Drink', m.sevenUp.size).id;
    const fixedOption = optionOf(deal, 'Pizza', m.pizza.medium).id;
    expect(await asRuntime(c => c.query('UPDATE menu_deal_part_option SET extra_price = 80 WHERE id = $1', [sevenUp])))
      .toMatch(/must be recorded in menu_price_history/);
    const withHistory = (id: string, from: string, to: string) => asRuntime(async c => {
      await c.query('UPDATE menu_deal_part_option SET extra_price = $2 WHERE id = $1', [id, to]);
      await c.query(`INSERT INTO menu_price_history (id, branch_id, menu_deal_part_option_id, old_price, new_price, source, actor_id, actor_role)
        VALUES ($1, $2, $3, $4, $5, 'SCREEN', 'u', 'OWNER')`, [randomUUID(), BRANCH, id, from, to]);
    });
    expect(await withHistory(fixedOption, '0', '5')).toMatch(/Only an option of a choice deal part has an extra amount/);
    expect(await withHistory(sevenUp, '50', '1000000')).toMatch(/menu_deal_part_option_extra_price/);
    expect(await asRuntime(c => c.query(`INSERT INTO menu_price_history (id, branch_id, menu_item_size_id, menu_deal_part_option_id, old_price, new_price,
      source, actor_id, actor_role) VALUES ($1, $2, $3, $4, 1, 2, 'SCREEN', 'u', 'OWNER')`, [randomUUID(), BRANCH, m.pepsi.size, sevenUp]))).toMatch(/one_target/);
    expect(await withHistory(sevenUp, '50', '55')).toBeNull();
    expect(await withHistory(sevenUp, '55', '50')).toBeNull();
  });
});

describe('orders: a deal part is sold at its option\'s extra (D-4, D-6)', () => {
  it('2 deals, 3 × Pepsi + 1 × 7up: the 7up line 50 a unit; total 4050; a screen with the old total -> 409 MENU_CHANGED; the bill takes it', async () => {
    const wrong = await post('Cashier', '/api/pos/orders', f.takeaway([DEAL(2, [[m.pepsi.size, 3], [m.sevenUp.size, 1]], '4000.00')], '4000.00'));
    expect([wrong.statusCode, wrong.json().error, wrong.json().total]).toEqual([409, 'MENU_CHANGED', '4050.00']);
    const order = await f.send('Cashier', f.takeaway([DEAL(2, [[m.pepsi.size, 3], [m.sevenUp.size, 1]], '4050.00')], '4050.00'));
    const parts = order.lines.filter((l: Json) => l.kind === 'DEAL_PART');
    expect(parts.map((l: Json) => [l.menu_item_size_id, l.quantity, l.unit_price, l.line_total])).toEqual([
      [m.pizza.medium, 2, '0.00', '0.00'], [m.pepsi.size, 3, '0.00', '0.00'], [m.sevenUp.size, 1, '50.00', '50.00']]);
    expect(order.items_total).toBe('4050.00');
    const detail = (await h.ok('Owner', 'GET', `/api/pos/orders/${order.id}`)).json();
    expect(detail.lines.find((l: Json) => l.menu_item_size_id === m.sevenUp.size).unit_price).toBe('50.00');
    const paid = await f.payLater('Cashier', order.id, f.payment('4050.00', [f.cash('4050.00')]));
    expect(paid.statusCode).toBe(201);
    expect(paid.json().bill).toMatchObject({ subtotal: '4050.00', total: '4050.00' });
  });

  it('the extra changed after the screen read the menu: 409 MENU_CHANGED; the old order keeps the extra of its moment', async () => {
    const before = await f.send('Cashier', f.takeaway([DEAL(1, [[m.sevenUp.size, 2]], '2100.00')], '2100.00'));
    expect((await setExtra('Manager', '70')).statusCode).toBe(200);
    const stale = await post('Cashier', '/api/pos/orders', f.takeaway([DEAL(1, [[m.sevenUp.size, 2]], '2100.00')], '2100.00'));
    expect([stale.statusCode, stale.json().error, stale.json().lines[0].line_total]).toEqual([409, 'MENU_CHANGED', '2140.00']);
    const kept = (await h.ok('Owner', 'GET', `/api/pos/orders/${before.id}`)).json();
    expect(kept.lines.find((l: Json) => l.menu_item_size_id === m.sevenUp.size)).toMatchObject({ unit_price: '50.00', line_total: '100.00' });
    expect(kept.items_total).toBe('2100.00');
    expect((await setExtra('Manager', '50')).statusCode).toBe(200);
  });

  it('database: a DEAL_PART line at another price than its option\'s extra is refused', async () => {
    const order = await f.send('Cashier', f.takeaway([DEAL(1, [[m.sevenUp.size, 2]], '2100.00')], '2100.00'));
    const part = order.lines.find((l: Json) => l.menu_item_size_id === m.sevenUp.size);
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE pos_order_line DISABLE TRIGGER pos_order_line_guard');
      const copy = (price: string) => client.query(`INSERT INTO pos_order_line (id, branch_id, order_id, batch_no, line_no, line_kind, parent_line_id, menu_item_id,
          menu_item_size_id, deal_part_id, department_id, ticket_id, item_name, size_name, part_label, quantity, unit_price, line_total, status)
        SELECT $2, branch_id, order_id, batch_no, 900, line_kind, parent_line_id, menu_item_id, menu_item_size_id, deal_part_id, department_id, ticket_id,
          item_name, size_name, part_label, 1, $3::numeric, $3::numeric, 'NEW' FROM pos_order_line WHERE id = $1`, [part.id, randomUUID(), price]);
      await client.query('SAVEPOINT s');
      await expect(copy('49')).rejects.toThrow(/sold at its option's extra amount/);
      await client.query('ROLLBACK TO SAVEPOINT s');
      await copy('50');   // at its extra: this check passes
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('a discount on the deal line: base = deal 2000 + 7up 2 × 50 = 2100 (the database agrees); an order discount takes everything', async () => {
    const order = await f.send('Cashier', f.takeaway([DEAL(1, [[m.sevenUp.size, 2]], '2100.00'), ITEM(m.mango.size, 1, '300.00')], '2400.00'));
    const dealLine = order.lines.find((l: Json) => l.kind === 'DEAL');
    const discount = (body: Json) => post('Manager', `/api/pos/orders/${order.id}/discounts`, { reason: 'Staff meal', ...body });
    expect((await discount({ line_id: dealLine.id, kind: 'AMOUNT', value: '2101', expected_amount: '2101' })).json())
      .toMatchObject({ error: 'DISCOUNT_TOO_LARGE', base_amount: '2100.00' });
    const free = await discount({ line_id: dealLine.id, kind: 'PERCENT', value: '100', expected_amount: '2100' });
    expect(free.statusCode).toBe(201);
    expect(free.json().discount).toMatchObject({ base_amount: '2100.00', amount: '2100.00' });
    expect(free.json().order.figures).toMatchObject({ discount_total: '2100.00', bill_total: '300.00' });
  });

  it('cancel the deal (direct): its parts take their extras: 2000 + 100 = 2100; the bill keeps the rest', async () => {
    const order = await f.send('Cashier', f.takeaway([DEAL(1, [[m.sevenUp.size, 2]], '2100.00'), ITEM(m.mango.size, 1, '300.00')], '2400.00'));
    const dealLine = order.lines.find((l: Json) => l.kind === 'DEAL');
    const r = await post('Manager', `/api/pos/orders/${order.id}/cancellations`,
      { scope: 'LINES', lines: [{ line_id: dealLine.id, quantity: 1 }], reason: 'Customer changed mind', expected_amount: '2100' });
    expect(r.statusCode).toBe(201);
    const c = r.json().cancellation;
    expect(c.amount).toBe('2100.00');
    expect(c.lines.map((l: Json) => [l.kind, l.amount])).toEqual([['DEAL', '2000.00'], ['DEAL_PART', '0.00'], ['DEAL_PART', '100.00']]);
    expect(r.json().order.figures).toMatchObject({ cancelled_total: '2100.00', bill_total: '300.00' });
  });

  it('cancel asked by a Cashier: the request carries 2100 and the approval carries it out', async () => {
    const order = await f.send('Cashier', f.takeaway([DEAL(1, [[m.sevenUp.size, 2]], '2100.00'), ITEM(m.mango.size, 1, '300.00')], '2400.00'));
    const dealLine = order.lines.find((l: Json) => l.kind === 'DEAL');
    const wrong = await post('Cashier', `/api/pos/orders/${order.id}/cancellations`,
      { scope: 'LINES', lines: [{ line_id: dealLine.id, quantity: 1 }], reason: 'Customer changed mind', expected_amount: '2000' });
    expect([wrong.statusCode, wrong.json().error]).toEqual([409, 'CANCEL_CHANGED']);
    const asked = await post('Cashier', `/api/pos/orders/${order.id}/cancellations`,
      { scope: 'LINES', lines: [{ line_id: dealLine.id, quantity: 1 }], reason: 'Customer changed mind', expected_amount: '2100' });
    expect(asked.statusCode).toBe(202);
    expect(asked.json().approval_request).toMatchObject({ kind: 'CANCEL', amount: '2100.00', bill_total_after: '300.00' });
    const approved = await h.call('Manager', 'POST', `/api/pos/approval-requests/${asked.json().approval_request.id}/decision`, { decision: 'APPROVE' });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().cancellation).toMatchObject({ amount: '2100.00' });
  });

  it('a refund of a paid order with the deal cancelled: the cancellation is valued 2100 (deal + extras)', async () => {
    const paid = await f.paid('Manager', f.takeaway([DEAL(1, [[m.sevenUp.size, 2]], '2100.00')], '2100.00', m.counter2), f.payment('2100.00', [f.cash('2100.00')]));
    const dealLine = paid.order.lines.find((l: Json) => l.kind === 'DEAL');
    const cashPart = (await h.admin.query(`SELECT p.id FROM pos_payment p WHERE p.bill_id = $1`, [paid.bill.id])).rows[0].id;
    const r = await post('Manager', `/api/pos/bills/${paid.bill.id}/refunds`, { parts: [{ payment_id: cashPart, amount: '2100' }], reason: 'Returned',
      expected_refundable: '2100', cancel: { scope: 'LINES', lines: [{ line_id: dealLine.id, quantity: 1 }] } });
    expect(r.statusCode).toBe(201);
    const cancellation = (await h.admin.query(`SELECT c.amount::text AS amount FROM pos_cancellation c WHERE c.refund_id = $1`, [r.json().refund.id])).rows[0];
    expect(cancellation.amount).toBe('2100.00');
  });

  it('the day report: gross items and cancelled include the extras; a deal part keeps "quantities only"', async () => {
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id;
    const sums = (await h.admin.query(`SELECT sum(o.items_total)::text AS gross FROM pos_order o WHERE o.business_day_id = $1`, [day])).rows[0];
    const cancelled = (await h.admin.query(`SELECT COALESCE(sum(cl.amount), 0)::text AS c FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
      JOIN pos_order o ON o.id = c.order_id WHERE o.business_day_id = $1 AND c.refund_id IS NULL`, [day])).rows[0];
    const report = (await h.ok('Manager', 'GET', `/api/pos/reports/day?day_id=${day}`)).json();
    expect(report.sales.total.gross_items).toBe(sums.gross);
    expect(report.sales.total.cancelled).toBe(cancelled.c);
    expect(Number(report.sales.total.cancelled)).toBeGreaterThanOrEqual(4200);   // the two deal cancellations above, 2100 each
    const sevenUpLines = report.items.lines.filter((l: Json) => l.menu_item_size_id === m.sevenUp.size && l.kind === 'DEAL_PART');
    expect(sevenUpLines.every((l: Json) => l.net_value === '0.00')).toBe(true);
  });

  it('a held draft keeps the shown part price; the customer\'s last orders show it for "Dobara order"', async () => {
    const line = (extra: Json) => ({ menu_item_size_id: null, deal_part_id: null, size_name: null, addons: [], instruction: null, ...extra });
    const draft = await post('Cashier', '/api/pos/drafts', { pos_counter_id: m.counter, order_type: 'TAKEAWAY', lines: [
      line({ line_kind: 'DEAL', menu_item_id: deal.id, item_name: 'Extra deal', quantity: 1, unit_price: '2000' }),
      line({ line_kind: 'DEAL_PART', menu_item_id: m.sevenUp.id, menu_item_size_id: m.sevenUp.size, deal_part_id: drinkPart, item_name: '7up', quantity: 2, unit_price: '50' }),
    ] });
    expect(draft.statusCode).toBe(201);
    const resumed = await h.call('Cashier', 'POST', `/api/pos/drafts/${draft.json().id}/resume`, { pos_counter_id: m.counter });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().snapshot.lines[1]).toMatchObject({ line_kind: 'DEAL_PART', unit_price: '50.00' });

    const customer = await f.customer();
    await f.send('Cashier', f.takeaway([DEAL(1, [[m.sevenUp.size, 2]], '2100.00')], '2100.00', m.counter, { customer_id: customer.id }));
    const past = (await h.ok('Cashier', 'GET', `/api/pos/customers/${customer.id}/history`)).json();
    expect(past.last_orders[0].lines.find((l: Json) => l.line_kind === 'DEAL_PART' && l.menu_item_size_id === m.sevenUp.size).unit_price).toBe('50.00');
  });
});

describe('migration 202612310010 Down', () => {
  it('up → down → up on a fresh schema restores 3.1 exactly; refuses with an extra, an option history row or a priced deal part line', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir32down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE conrelid IN (SELECT oid FROM pg_class WHERE relnamespace = $1::text::regnamespace)
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
      UNION ALL SELECT 'T ' || t.tgname || ' ' || md5(pg_get_triggerdef(t.oid)) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      UNION ALL SELECT 'A ' || table_name || '.' || column_name FROM information_schema.columns WHERE table_schema = $1::text
      UNION ALL SELECT 'I ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = $1::text
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const refused = /Rollback of slice 3\.2 refused/;
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir32-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612310010')) copyFileSync(join('migrations', file), join(mainDir, file));
    /** As the owner with every trigger and foreign key off (a fixture row only). */
    const raw = async (sql: string, params: unknown[] = []) => {
      const client = await admin.connect();
      try {
        await client.query('SET session_replication_role = replica');
        await client.query(sql, params);
      } finally {
        await client.query('SET session_replication_role = origin');
        client.release();
      }
    };
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema, undefined, mainDir);
      const before = await shape();
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_32);
      const full = await shape();
      expect(full).toContain('A menu_deal_part_option.extra_price');
      expect(full).toContain('A menu_price_history.menu_deal_part_option_id');
      expect(full.some(d => d.startsWith('T pos_order_line_part_price'))).toBe(true);

      const option = randomUUID();
      const kinds: { label: string; add: () => Promise<void>; remove: () => Promise<void> }[] = [
        {
          label: 'option with an extra',
          add: () => raw(`INSERT INTO menu_deal_part_option (id, branch_id, deal_part_id, menu_item_size_id, extra_price) VALUES ($1, 'b1', $2, $3, 50)`,
            [option, randomUUID(), randomUUID()]),
          remove: () => raw('DELETE FROM menu_deal_part_option'),
        },
        {
          label: 'option history row',
          add: () => raw(`INSERT INTO menu_price_history (id, branch_id, menu_deal_part_option_id, old_price, new_price, source, actor_id, actor_role)
            VALUES ($1, 'b1', $2, 0, 0.5, 'SCREEN', 'u', 'OWNER')`, [randomUUID(), option]),
          remove: () => raw('DELETE FROM menu_price_history'),
        },
        {
          label: 'priced deal part line',
          add: () => raw(`INSERT INTO pos_order_line (id, branch_id, order_id, batch_no, line_no, line_kind, parent_line_id, menu_item_id, menu_item_size_id,
            deal_part_id, department_id, ticket_id, item_name, size_name, part_label, quantity, unit_price, line_total, status)
            VALUES ($1, 'b1', $2, 1, 2, 'DEAL_PART', $3, $4, $5, $6, $7, $8, 'x', 'y', 'p', 1, 50, 50, 'NEW')`,
            [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()]),
          remove: () => raw('DELETE FROM pos_order_line'),
        },
      ];
      for (const kind of kinds) {
        await kind.add();
        const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
        expect({ kind: kind.label, refused: refused.test(error ?? '') }).toEqual({ kind: kind.label, refused: true });
        expect(await shape()).toEqual(full);
        await kind.remove();
      }
      // An option with extra 0 and a DEAL_PART line at 0 (today's rows) do not block it.
      await raw(`INSERT INTO menu_deal_part_option (id, branch_id, deal_part_id, menu_item_size_id) VALUES ($1, 'b1', $2, $3)`, [option, randomUUID(), randomUUID()]);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, LAST_32);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 240_000);

  it('refuses while the harness schema holds deal extras', async () => {
    // Later slices (e.g. Mahir 3.3, no data of their own here) are rolled back first so the Down targets 3.2 itself.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, LAST_32);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 3\.2 refused/);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'extra_price'`, [h.schema])).toBe(1);
  }, 60_000);
});
