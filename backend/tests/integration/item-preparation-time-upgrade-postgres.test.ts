import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { BRANCH, createHarness, sleep } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * docs/engineering/item-preparation-time-contract.md 2, migration 202612310710_menu_item_preparation_time on real
 * PostgreSQL: Down / Up over a menu and tickets that exist, the checks and grants as the runtime role, what a ticket is
 * stamped with on every way it becomes Ready, and the Down that refuses. The times are written with SQL here; the menu
 * API writes them in its own tests.
 */
const h = createHarness('itemprep');
const f = pos3(h);
const MIGRATION = '202612310710_menu_item_preparation_time';
const URL = process.env.TEST_DATABASE_URL!;
let m: Menu;
let burger: string;
let before: string;

const columns = async () => (await h.admin.query(`SELECT table_name || '.' || column_name || ' ' || is_nullable AS c FROM information_schema.columns
  WHERE table_schema = $1 AND column_name IN ('prep_minutes', 'prep_general') ORDER BY 1`, [h.schema])).rows.map(row => row.c as string);
const ADDED = ['kds_ticket.prep_general NO', 'kds_ticket.prep_minutes YES', 'menu_item.prep_minutes YES'];
const applied = () => h.count('SELECT count(*) AS n FROM pgmigrations');
const ticketRow = async (id: string) => (await h.admin.query('SELECT status, prep_minutes, prep_general FROM kds_ticket WHERE id = $1', [id])).rows[0];
const ready = (id: string, lineIds?: string[]) => h.ok('Manager', 'POST', `/api/kds/tickets/${id}/ready`, lineIds ? { line_ids: lineIds } : {}, 200);

/** One menu write as the runtime role; the error's text, or null. */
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
const setTime = (id: string, minutes: number | null) => asRuntime(c => c.query('UPDATE menu_item SET prep_minutes = $2 WHERE id = $1', [id, minutes]));

/** A takeaway with a pizza and a burger: one ticket of one department with two different items. */
async function twoItems(): Promise<{ order: string; ticket: string; pizzaLine: string; burgerLine: string }> {
  const order = await f.send('Cashier', { ...f.takeaway([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.burger, 1, '850.00')], '2050.00'), menu_version: await h.menuVersion() });
  const line = (size: string) => order.lines.find((x: { menu_item_size_id: string }) => x.menu_item_size_id === size).id as string;
  return { order: order.id, ticket: order.tickets[0].id, pizzaLine: line(m.pizza.medium), burgerLine: line(m.burger) };
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '0');
  burger = (await h.admin.query('SELECT menu_item_id FROM menu_item_size WHERE id = $1', [m.burger])).rows[0].menu_item_id as string;
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('Up over data', () => {
  it('a menu and a Ready ticket from before: no time, the general limit; a second run is a no-op; the grants apply twice', async () => {
    // Sent and made before the Down: this backend reads the new column, so it does not run on the old schema (contract 2).
    before = (await twoItems()).ticket;
    await ready(before);
    await runAuthoritativeMigrateDownTo(URL, h.schema, MIGRATION);
    await runAuthoritativeMigrateDown(URL, h.schema);
    expect(await columns()).toEqual([]);
    const items = (await h.admin.query('SELECT id, updated_at FROM menu_item ORDER BY id')).rows;
    const ticket = (await h.admin.query('SELECT ready_at, updated_at, live_version FROM kds_ticket WHERE id = $1', [before])).rows[0];

    await runAuthoritativeMigrate(URL, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await columns()).toEqual(ADDED);
    expect(await h.count('SELECT count(*) AS n FROM menu_item WHERE prep_minutes IS NOT NULL')).toBe(0);
    expect(await ticketRow(before)).toEqual({ status: 'READY', prep_minutes: null, prep_general: true });
    // No row was rewritten.
    expect((await h.admin.query('SELECT id, updated_at FROM menu_item ORDER BY id')).rows).toEqual(items);
    expect((await h.admin.query('SELECT ready_at, updated_at, live_version FROM kds_ticket WHERE id = $1', [before])).rows[0]).toEqual(ticket);
    const count = await applied();
    await runAuthoritativeMigrate(URL, h.schema);
    expect(await applied()).toBe(count);
  }, 180_000);
});

describe('the checks and the grants (runtime role)', () => {
  it('1 to 240 or none on an item; never on a deal; the stamped columns are not writable', async () => {
    for (const good of [1, 240, null]) expect(await setTime(m.pizza.id, good)).toBeNull();
    for (const bad of [0, -5, 241]) expect(await setTime(m.pizza.id, bad)).toMatch(/menu_item_prep_minutes/);
    expect(await setTime(m.deal.id, 20)).toMatch(/menu_item_prep_minutes_not_deal/);
    expect(await setTime(m.deal.id, null)).toBeNull();
    for (const column of ['prep_minutes = 5', 'prep_general = false']) {
      expect(await asRuntime(c => c.query(`UPDATE kds_ticket SET ${column} WHERE id = $1`, [before]))).toMatch(/permission denied/);
    }
  });

  it('a write that does not raise the menu version is refused, as for every other column', async () => {
    await expect(h.runtime.query('UPDATE menu_item SET prep_minutes = 9 WHERE id = $1', [m.pizza.id])).rejects.toThrow(/menu version/i);
  });
});

describe('what a Ready ticket is stamped with', () => {
  beforeAll(async () => {
    expect(await setTime(m.pizza.id, 20)).toBeNull();
    expect(await setTime(burger, 5)).toBeNull();
  });

  it('the whole ticket at once: the longer time; later menu changes do not move it', async () => {
    const { ticket } = await twoItems();
    expect(await ticketRow(ticket)).toEqual({ status: 'NEW', prep_minutes: null, prep_general: true });
    await ready(ticket);
    expect(await ticketRow(ticket)).toEqual({ status: 'READY', prep_minutes: 20, prep_general: false });
    expect(await setTime(m.pizza.id, 30)).toBeNull();
    expect(await ticketRow(ticket)).toEqual({ status: 'READY', prep_minutes: 20, prep_general: false });
    expect(await setTime(m.pizza.id, 20)).toBeNull();
  });

  it('one after the other: only the item made last counts; taken back clears it, Ready again stamps again', async () => {
    const { ticket, pizzaLine, burgerLine } = await twoItems();
    await ready(ticket, [pizzaLine]);
    expect(await ticketRow(ticket)).toEqual({ status: 'NEW', prep_minutes: null, prep_general: true });
    await sleep(1100);
    await ready(ticket, [burgerLine]);
    expect(await ticketRow(ticket)).toEqual({ status: 'READY', prep_minutes: 5, prep_general: false });
    await h.ok('Manager', 'POST', `/api/kds/tickets/${ticket}/recall`, { line_ids: [pizzaLine] }, 200);
    expect(await ticketRow(ticket)).toEqual({ status: 'NEW', prep_minutes: null, prep_general: true });
    await sleep(1100);
    await ready(ticket, [pizzaLine]);
    expect(await ticketRow(ticket)).toEqual({ status: 'READY', prep_minutes: 20, prep_general: false });
  });

  it('an item without a time: the general limit counts too; none with a time: the general limit alone', async () => {
    expect(await setTime(burger, null)).toBeNull();
    const mixed = await twoItems();
    await ready(mixed.ticket);
    expect(await ticketRow(mixed.ticket)).toEqual({ status: 'READY', prep_minutes: 20, prep_general: true });
    expect(await setTime(m.pizza.id, null)).toBeNull();
    const none = await twoItems();
    await ready(none.ticket);
    expect(await ticketRow(none.ticket)).toEqual({ status: 'READY', prep_minutes: null, prep_general: true });
    expect(await setTime(m.pizza.id, 20)).toBeNull();
    expect(await setTime(burger, 5)).toBeNull();
  });

  it('Ready because the last open item was cancelled: that item kept the card open to the end, so it counts', async () => {
    const { order, ticket, pizzaLine, burgerLine } = await twoItems();
    await ready(ticket, [burgerLine]);
    await sleep(1100);
    await h.ok('Manager', 'POST', `/api/pos/orders/${order}/cancellations`,
      { scope: 'LINES', lines: [{ line_id: pizzaLine, quantity: 1 }], reason: 'Customer changed', expected_amount: '1200' }, 201, { 'idempotency-key': key() });
    expect(await ticketRow(ticket)).toEqual({ status: 'READY', prep_minutes: 20, prep_general: false });
  });

  it('Ready by the hand-over; a deal part uses its own item\'s time, the deal itself none', async () => {
    const deal = {
      kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2000.00',
      parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }],
    };
    const order = await f.send('Cashier', { ...f.takeaway([deal], '2000.00'), menu_version: await h.menuVersion() });
    await h.ok('Owner', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    const rows = (await h.admin.query('SELECT department_id, status, prep_minutes, prep_general FROM kds_ticket WHERE order_id = $1', [order.id])).rows;
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual({ department_id: m.pizzaDept, status: 'READY', prep_minutes: 20, prep_general: false });
    expect(rows).toContainEqual({ department_id: m.drinksDept, status: 'READY', prep_minutes: null, prep_general: true });
  });

  it('a TEMP table of the runtime role never stands in for the menu or the lines', async () => {
    const { ticket } = await twoItems();
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE pos_order_line SET status = 'READY', ready_seq = ready_seq + 1, ready_at = clock_timestamp(), ready_by = $2 WHERE ticket_id = $1`, [ticket, h.users.Manager!.id]);
      await client.query(`CREATE TEMP TABLE menu_item AS SELECT id, 240::smallint AS prep_minutes FROM ${h.schema}.menu_item`);
      await client.query(`UPDATE kds_ticket SET status = 'READY', ready_at = clock_timestamp(), ready_by = $2 WHERE id = $1`, [ticket, h.users.Manager!.id]);
      const stamped = (await client.query('SELECT prep_minutes, prep_general FROM kds_ticket WHERE id = $1', [ticket])).rows[0];
      expect(stamped).toEqual({ prep_minutes: 20, prep_general: false });
    } finally {
      await client.query('ROLLBACK');
      client.release(true);
    }
  });

  it('a whole order cancelled after Ready keeps what its ticket had', async () => {
    const { order, ticket } = await twoItems();
    await ready(ticket);
    await h.ok('Manager', 'POST', `/api/pos/orders/${order}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '2050' }, 201, { 'idempotency-key': key() });
    expect(await ticketRow(ticket)).toEqual({ status: 'CANCELLED', prep_minutes: 20, prep_general: false });
  });
});

describe('Down', () => {
  it('refuses while an item has a time, and while a ticket was judged by one; nothing changes', async () => {
    await runAuthoritativeMigrateDownTo(URL, h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(URL, h.schema)).rejects.toThrow(/Rollback of the preparation time refused/);
    expect(await setTime(m.pizza.id, null)).toBeNull();
    expect(await setTime(burger, null)).toBeNull();
    await expect(runAuthoritativeMigrateDown(URL, h.schema)).rejects.toThrow(/Rollback of the preparation time refused/);
    expect(await columns()).toEqual(ADDED);
  }, 120_000);
});
