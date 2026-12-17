import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * POS-2 database backstops (docs/engineering/pos-2-contract.md 2.2, 13.1):
 * the trigger and constraint refusals the service never lets happen, written
 * directly as the runtime role (grants) and as the schema owner (triggers),
 * and the migration's Down. The API keeps these rows consistent; this proves
 * the database does too.
 */
const h = createHarness('pos2db');
type Menu = Awaited<ReturnType<typeof h.menuFixtures>>;
let m: Menu;
let order: { id: string; business_day_id: string; lines: { id: string; kind: string; ticket_id: string | null; menu_item_id: string; menu_item_size_id: string }[]; tickets: { id: string; department_id: string }[] };

async function refused(pool: Pool, statements: [string, unknown[]?][]): Promise<string | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [sql, params] of statements) await client.query(sql, params ?? []);
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return (error as Error).message;
  } finally {
    client.release();
  }
}
const asOwner = (sql: string, params: unknown[] = []) => refused(h.admin, [[sql, params]]);
const asRuntime = (sql: string, params: unknown[] = []) => refused(h.runtime, [[sql, params]]);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Cashier', 'CASHIER');
  m = await h.menuFixtures();
  await h.ok('Cashier', 'POST', '/api/pos/days/start', {});
  order = (await h.ok('Cashier', 'POST', '/api/pos/orders', {
    pos_counter_id: m.counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '3500.00',
    lines: [{ kind: 'ITEM', size_id: m.pizza.medium, quantity: 1, expected_line_total: '1200.00' },
      { kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2000.00', parts: [
        { part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }] },
      { kind: 'ITEM', size_id: m.mango.size, quantity: 1, expected_line_total: '300.00' }],
  }, 201, { 'idempotency-key': `k-${randomUUID()}` })).json();
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('order, line and ticket guards (2.2 parts 7 – 12)', () => {
  it('the header keeps what was sold; the total moves only with a batch; status machine; bump-only live_version', async () => {
    const cases: [string, unknown[], RegExp][] = [
      ['UPDATE pos_order SET customer_name = $2 WHERE id = $1', [order.id, 'Other'], /keeps its number, day, token/],
      ['UPDATE pos_order SET items_total = items_total + 1 WHERE id = $1', [order.id], /changes only with a new batch/],
      ['UPDATE pos_order SET last_batch_no = 3 WHERE id = $1', [order.id], /changes only with a new batch|batches are numbered/],
      [`UPDATE pos_order SET kitchen_status = 'READY', ready_at = now() WHERE id = $1`, [order.id], /tickets say otherwise/],
      ['UPDATE pos_order SET live_version = live_version + 1, customer_name = $2 WHERE id = $1', [order.id, 'X'], /bump changes nothing else/],
      ['UPDATE pos_order SET live_version = 0 WHERE id = $1 AND live_version > 0', [order.id], /only grows/],
      ['DELETE FROM pos_order WHERE id = $1', [order.id], /.+/],
      ['TRUNCATE pos_order_line CASCADE', [], /.+/],
    ];
    for (const [sql, params, message] of cases) expect({ sql, error: await asOwner(sql, params) }).toEqual({ sql, error: expect.stringMatching(message) });
    // The runtime role has no grant on fixed columns.
    expect(await asRuntime('UPDATE pos_order SET customer_name = $2 WHERE id = $1', [order.id, 'Other'])).toMatch(/permission denied/);
    expect(await asRuntime('UPDATE pos_order SET pos_counter_id = pos_counter_id WHERE id = $1', [order.id])).toMatch(/permission denied/);
  });

  it('lines: only the kitchen status changes; Ready raises ready_seq by one; no CANCELLED in POS-2; a ticket READY with a NEW line fails at COMMIT', async () => {
    const line = order.lines.find(l => l.kind === 'ITEM')!;
    const cases: [string, unknown[], RegExp][] = [
      ['UPDATE pos_order_line SET quantity = 2 WHERE id = $1', [line.id], /keeps what was sold/],
      ['UPDATE pos_order_line SET unit_price = 1 WHERE id = $1', [line.id], /keeps what was sold|pos_order_line_total/],
      [`UPDATE pos_order_line SET status = 'READY', ready_at = now(), ready_by = $2 WHERE id = $1`, [line.id, h.users.Owner!.id], /ready_seq by one/],
      // POS-5 (pos-5-contract.md 2.2): CANCELLED only with a cancellation of this transaction.
      [`UPDATE pos_order_line SET status = 'CANCELLED' WHERE id = $1`, [line.id], /CANCELLED only when a cancellation of this transaction/],
      [`UPDATE pos_order_line SET status = 'READY', ready_seq = 1 WHERE id = $1`, [line.id], /pos_order_line_ready/],
      [`UPDATE kds_ticket SET status = 'READY', ready_at = now(), ready_by = $2 WHERE id = $1`, [line.ticket_id, h.users.Owner!.id], /lines say otherwise/],
      ['DELETE FROM pos_order_line WHERE id = $1', [line.id], /.+/],
      ['TRUNCATE pos_order_line_addon', [], /.+/],
    ];
    for (const [sql, params, message] of cases) expect({ sql, error: await asOwner(sql, params) }).toEqual({ sql, error: expect.stringMatching(message) });
  });

  it('a line or ticket written later, outside its batch transaction, is refused; a deal without parts or with wrong part sums fails at COMMIT', async () => {
    const pizzaTicket = order.tickets.find(t => t.department_id === m.pizzaDept)!.id;
    expect(await asOwner(`INSERT INTO kds_ticket (id, branch_id, order_id, department_id, batch_no) VALUES ($1, $2, $3, $4, 1)`,
      [randomUUID(), BRANCH, order.id, m.juiceDept])).toMatch(/newest batch, in the same transaction/);
    expect(await asOwner(`INSERT INTO pos_order_line (id, branch_id, order_id, batch_no, line_no, line_kind, menu_item_id, menu_item_size_id, department_id, ticket_id,
      item_name, size_name, quantity, unit_price, line_total, status) VALUES ($1, $2, $3, 1, 50, 'ITEM', $4, $5, $6, $7, 'P', 'M', 1, 1200, 1200, 'NEW')`,
    [randomUUID(), BRANCH, order.id, m.pizza.id, m.pizza.medium, m.pizzaDept, pizzaTicket])).toMatch(/newest batch, in the same transaction/);
    // A new order with a deal whose drink part is short by one, forced past the service: refused at COMMIT.
    const fresh = randomUUID();
    const ticket = randomUUID();
    const drinkTicket = randomUUID();
    const dealLine = randomUUID();
    const counter = m.counter;
    const day = order.business_day_id;
    const base = `INSERT INTO pos_order_line (id, branch_id, order_id, batch_no, line_no, line_kind, parent_line_id, menu_item_id, menu_item_size_id, deal_part_id,
      department_id, ticket_id, item_name, size_name, part_label, quantity, unit_price, line_total, status) VALUES `;
    const error = await refused(h.admin, [
      [`UPDATE pos_order_counter SET last_order_number = last_order_number + 1 WHERE branch_id = $1`, [BRANCH]],
      // Mahir 1.4: with its table (a dine-in order without one has a token), so the deal check at COMMIT is what refuses.
      [`INSERT INTO pos_order (id, branch_id, order_number, business_day_id, order_type, pos_table_id, pos_counter_id, taken_by, items_total, token_no)
        VALUES ($1, $2, (SELECT last_order_number FROM pos_order_counter WHERE branch_id = $2), $3, 'DINE_IN', $6, $4, $5, 2000, NULL)`,
      [fresh, BRANCH, day, counter, h.users.Owner!.id, m.table]],
      [`INSERT INTO kds_ticket (id, branch_id, order_id, department_id, batch_no) VALUES ($1, $2, $3, $4, 1), ($5, $2, $3, $6, 1)`,
        [ticket, BRANCH, fresh, m.pizzaDept, drinkTicket, m.drinksDept]],
      [`${base} ($1, $2, $3, 1, 1, 'DEAL', NULL, $4, $5, NULL, NULL, NULL, 'Deal', 'Regular', NULL, 1, 2000, 2000, NULL)`, [dealLine, BRANCH, fresh, m.deal.id, m.deal.size]],
      [`${base} ($1, $2, $3, 1, 2, 'DEAL_PART', $4, $5, $6, $7, $8, $9, 'Pizza', 'Medium', 'Pizza', 1, 0, 0, 'NEW')`,
        [randomUUID(), BRANCH, fresh, dealLine, m.pizza.id, m.pizza.medium, m.deal.pizzaPart, m.pizzaDept, ticket]],
      [`${base} ($1, $2, $3, 1, 3, 'DEAL_PART', $4, $5, $6, $7, $8, $9, 'Pepsi', 'Regular', 'Drink', 1, 0, 0, 'NEW')`,
        [randomUUID(), BRANCH, fresh, dealLine, m.pepsi.id, m.pepsi.size, m.deal.drinkPart, m.drinksDept, drinkTicket]],
    ]);
    expect(error).toMatch(/table|pos_order_type_fields|deal whose parts are missing or of the wrong quantity/);
  });

  it('the menu backstop at insert: a price other than the menu price, an unavailable item, another department, a size of another item', async () => {
    const insertOrder = (id: string, total: string) => [
      [`UPDATE pos_order_counter SET last_order_number = last_order_number + 1 WHERE branch_id = $1`, [BRANCH]],
      [`INSERT INTO pos_order (id, branch_id, order_number, business_day_id, order_type, pos_table_id, pos_counter_id, taken_by, items_total, token_no)
        VALUES ($1, $2, (SELECT last_order_number FROM pos_order_counter WHERE branch_id = $2), $3, 'DINE_IN', $6, $4, $5, $7, NULL)`,
      [id, BRANCH, order.business_day_id, m.counter, h.users.Owner!.id, m.table, total]],
    ] as [string, unknown[]][];
    const line = (id: string, ticket: string, size: string, item: string, dept: string, price: string) => [
      [`INSERT INTO kds_ticket (id, branch_id, order_id, department_id, batch_no) VALUES ($1, $2, $3, $4, 1)`, [ticket, BRANCH, id, dept]],
      [`INSERT INTO pos_order_line (id, branch_id, order_id, batch_no, line_no, line_kind, menu_item_id, menu_item_size_id, department_id, ticket_id,
        item_name, size_name, quantity, unit_price, line_total, status) VALUES ($1, $2, $3, 1, 1, 'ITEM', $4, $5, $6, $7, 'X', 'Y', 1, $8, $8, 'NEW')`,
      [randomUUID(), BRANCH, id, item, size, dept, ticket, price]],
    ] as [string, unknown[]][];
    const attempt = async (size: string, item: string, dept: string, price: string) => {
      const id = randomUUID();
      return refused(h.admin, [...insertOrder(id, price), ...line(id, randomUUID(), size, item, dept, price)]);
    };
    expect(await attempt(m.pizza.medium, m.pizza.id, m.pizzaDept, '1100.00')).toMatch(/menu price/);
    expect(await attempt(m.pizza.medium, m.pizza.id, m.drinksDept, '1200.00')).toMatch(/menu item's department/);
    expect(await attempt(m.pepsi.size, m.pizza.id, m.pizzaDept, '100.00')).toMatch(/active size of its menu item/);
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE pos_menu_version SET version = version + 1 WHERE branch_id = $1', [BRANCH]);
      await client.query('UPDATE menu_item SET available = false WHERE id = $1', [m.mango.id]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    expect(await attempt(m.mango.size, m.mango.id, m.juiceDept, '300.00')).toMatch(/active, available menu item/);
    // Without lines at all: refused at COMMIT.
    expect(await refused(h.admin, insertOrder(randomUUID(), '0'))).toMatch(/has no lines|has no ticket/);
  });

  it('counters and the day: a token or number drawn but unused fails at COMMIT; +2 is refused; a second open day; a closed day never changes', async () => {
    expect(await refused(h.admin, [[`UPDATE pos_business_day SET last_token = last_token + 1 WHERE status = 'OPEN'`]])).toMatch(/Token \d+ was drawn but no order has it/);
    expect(await refused(h.admin, [[`UPDATE pos_business_day SET last_token = last_token + 2 WHERE status = 'OPEN'`]])).toMatch(/grows by one/);
    expect(await refused(h.admin, [[`UPDATE pos_order_counter SET last_order_number = last_order_number + 1`]])).toMatch(/was drawn but no order has it/);
    expect(await refused(h.admin, [[`UPDATE pos_order_counter SET last_order_number = last_order_number + 2`]])).toMatch(/grows by one/);
    expect(await asOwner(`INSERT INTO pos_business_day (id, branch_id, business_date, opened_by) VALUES ($1, $2, (now() AT TIME ZONE 'Asia/Karachi')::date, $3)`,
      [randomUUID(), BRANCH, h.users.Owner!.id])).toMatch(/pos_business_day_one_open/);
    expect(await asOwner(`UPDATE pos_business_day SET status = 'CLOSED', closed_by = $1 WHERE status = 'OPEN'`, [h.users.Owner!.id])).toMatch(/not Done cannot be closed/);
    expect(await asRuntime(`INSERT INTO pos_business_day (id, branch_id, business_date, opened_by, status) VALUES ($1, $2, (now() AT TIME ZONE 'Asia/Karachi')::date, $3, 'CLOSED')`,
      [randomUUID(), 'other-branch', h.users.Owner!.id])).toMatch(/permission denied/);
    expect(await asOwner('DELETE FROM pos_business_day')).toMatch(/.+/);
    expect(await asOwner(`DELETE FROM pos_order_audit`)).toMatch(/.+/);
    expect(await asOwner('TRUNCATE kds_ticket_audit')).toMatch(/.+/);
  });

  it('the identity side: a STATION user needs a department of its branch, an active one; other roles have none', async () => {
    const insert = (role: string, dept: string | null, branch = BRANCH) => asOwner(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, pos_department_id, password_hash)
       VALUES ($1, $2, 'X', $3, $4, $5, (SELECT password_hash FROM app_user LIMIT 1))`,
      [randomUUID(), `u${randomUUID().slice(0, 8)}`, role, branch, dept]);
    expect(await insert('STATION', null)).toMatch(/app_user_station_link_check/);
    expect(await insert('CASHIER', m.pizzaDept)).toMatch(/app_user_station_link_check/);
    expect(await insert('STATION', m.pizzaDept, 'branch-two')).toMatch(/app_user_pos_department_same_branch/);
    const off = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: `Off ${randomUUID().slice(0, 6)}` })).json().id as string;
    await h.ok('Owner', 'PATCH', `/api/pos/departments/${off}`, { active: false }, 200);
    expect(await insert('STATION', off)).toMatch(/active department/);
    expect(await asRuntime(`UPDATE app_user SET role = 'STATION' WHERE id = $1`, [h.users.Cashier!.id])).toMatch(/app_user_station_link_check|permission denied/);
  });
});

describe('Down (2.2)', () => {
  it('refuses while POS-2 data exists and changes nothing; on a schema without POS-2 data it removes POS-2; Up applies again', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    // Later migrations (202612130020 name key) hold no data of their own: roll them back first.
    await runAuthoritativeMigrateDownTo(connectionString, h.schema, '202612130010_pos_orders_kds');
    await expect(runAuthoritativeMigrateDown(connectionString, h.schema)).rejects.toThrow(/Rollback of POS-2 refused/);
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBeGreaterThan(0);
    const schema = `pos2down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema);
      expect((await admin.query(`SELECT to_regclass('pos_order') AS t`)).rows[0].t).not.toBeNull();
      await runAuthoritativeMigrateDownTo(connectionString, schema, '202612130010_pos_orders_kds');
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect((await admin.query(`SELECT to_regclass('pos_order') AS t`)).rows[0].t).toBeNull();
      expect((await admin.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'pos_department_id'`, [schema])).rows[0].n).toBe(0);
      await runAuthoritativeMigrate(connectionString, schema);
      expect((await admin.query(`SELECT to_regclass('kds_ticket') AS t`)).rows[0].t).not.toBeNull();
    } finally {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }, 120_000);
});
