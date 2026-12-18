import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 3.3a on real PostgreSQL (docs/engineering/mahir-3.3a-deal-cancel-addons-contract.md; owner
 * decision PKQ-115): a deal's value includes its parts' add-ons (extra cheese on the deal's pizza) as well as the deal
 * price and the parts' choice extras — the amount a cancellation of the deal takes off the bill (direct, asked for
 * approval, with a refund), and the base of a discount on the deal; the database guards hold the same rule; the Down.
 */
const h = createHarness('mahir33a');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const LAST = '202612310060_deal_cancel_addons';
/** Deal 2000: Pizza (FIXED, Medium; add-on Extra cheese 150) + 2 × Drink (CHOICE: Pepsi +0, 7up +50). */
let deal: Json;
let drinkPart: string;
let pizzaPart: string;

const ITEM = (size: string, quantity: number, total: string) => ({ kind: 'ITEM', size_id: size, quantity, expected_line_total: total });
/** One deal: pizza with extra cheese, 2 × 7up — 2000 + 150 + 2 × 50 = 2250. */
const DEAL_CHEESE = () => ({
  kind: 'DEAL', item_id: deal.id, quantity: 1, expected_line_total: '2250.00',
  parts: [{ part_id: pizzaPart, size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese] }, { part_id: drinkPart, size_id: m.sevenUp.size, quantity: 2 }],
});
const post = (who: string, url: string, body: unknown, k = key()) => h.call(who, 'POST', url, body, { 'idempotency-key': k });
/** An unpaid order: the deal (2250) + a mango (300) = 2550. */
async function dealOrder(): Promise<{ order: Json; dealLine: Json; parts: Json[] }> {
  const order = await f.send('Cashier', f.takeaway([DEAL_CHEESE(), ITEM(m.mango.size, 1, '300.00')], '2550.00'));
  const dealLine = order.lines.find((l: Json) => l.kind === 'DEAL');
  return { order, dealLine, parts: order.lines.filter((l: Json) => l.kind === 'DEAL_PART') };
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Deals') })).json().id;
  deal = (await h.ok('Manager', 'POST', '/api/pos/menu/items', {
    kind: 'DEAL', name: uniq('Cheese deal'), category_id: category, price: '2000',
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

describe('a deal\'s value includes its parts\' add-ons (PKQ-115)', () => {
  it('the order: the pizza part carries its cheese (150), the 7up its extra (2 × 50); items 2550', async () => {
    const { order, parts } = await dealOrder();
    expect(parts.map((l: Json) => [l.menu_item_size_id, l.quantity, l.unit_price, l.addons_unit_total, l.line_total])).toEqual([
      [m.pizza.medium, 1, '0.00', '150.00', '150.00'], [m.sevenUp.size, 2, '50.00', '0.00', '100.00']]);
    expect(order.items_total).toBe('2550.00');
  });

  it('cancel the deal (direct): 2000 + cheese 150 + 7up 100 = 2250 leaves the bill; the old amount (2100) -> 409 CANCEL_CHANGED', async () => {
    const { order, dealLine } = await dealOrder();
    const body = (expected: string) => ({ scope: 'LINES', lines: [{ line_id: dealLine.id, quantity: 1 }], reason: 'Customer changed mind', expected_amount: expected });
    const stale = await post('Manager', `/api/pos/orders/${order.id}/cancellations`, body('2100'));
    expect([stale.statusCode, stale.json().error]).toEqual([409, 'CANCEL_CHANGED']);
    const r = await post('Manager', `/api/pos/orders/${order.id}/cancellations`, body('2250'));
    expect(r.statusCode).toBe(201);
    const c = r.json().cancellation;
    expect(c.amount).toBe('2250.00');
    expect(c.lines.map((l: Json) => [l.kind, l.amount])).toEqual([['DEAL', '2000.00'], ['DEAL_PART', '150.00'], ['DEAL_PART', '100.00']]);
    expect(r.json().order.figures).toMatchObject({ cancelled_total: '2250.00', bill_total: '300.00' });
    const stored = (await h.admin.query(`SELECT amount::text AS amount FROM pos_cancellation WHERE order_id = $1`, [order.id])).rows;
    expect(stored).toEqual([{ amount: '2250.00' }]);
  });

  it('cancel asked by a Cashier: the request carries 2250 (bill after 300) and the approval carries it out', async () => {
    const { order, dealLine } = await dealOrder();
    const asked = await post('Cashier', `/api/pos/orders/${order.id}/cancellations`,
      { scope: 'LINES', lines: [{ line_id: dealLine.id, quantity: 1 }], reason: 'Customer changed mind', expected_amount: '2250' });
    expect(asked.statusCode).toBe(202);
    expect(asked.json().approval_request).toMatchObject({ kind: 'CANCEL', amount: '2250.00', bill_total_after: '300.00' });
    const approved = await h.call('Manager', 'POST', `/api/pos/approval-requests/${asked.json().approval_request.id}/decision`, { decision: 'APPROVE' });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().cancellation).toMatchObject({ amount: '2250.00' });
    expect(approved.json().order.figures).toMatchObject({ cancelled_total: '2250.00', bill_total: '300.00' });
  });

  it('cancel the whole order: 2550, the bill 0', async () => {
    const { order } = await dealOrder();
    const r = await post('Manager', `/api/pos/orders/${order.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '2550' });
    expect(r.statusCode).toBe(201);
    expect(r.json().cancellation.amount).toBe('2550.00');
    expect(r.json().order.figures).toMatchObject({ cancelled_total: '2550.00', bill_total: '0.00' });
  });

  it('a discount on the deal line: base 2250 (the database agrees); 2251 -> DISCOUNT_TOO_LARGE; 100 % leaves the mango', async () => {
    const { order, dealLine } = await dealOrder();
    const discount = (body: Json) => post('Manager', `/api/pos/orders/${order.id}/discounts`, { reason: 'Staff meal', ...body });
    expect((await discount({ line_id: dealLine.id, kind: 'AMOUNT', value: '2251', expected_amount: '2251' })).json())
      .toMatchObject({ error: 'DISCOUNT_TOO_LARGE', base_amount: '2250.00' });
    const free = await discount({ line_id: dealLine.id, kind: 'PERCENT', value: '100', expected_amount: '2250' });
    expect(free.statusCode).toBe(201);
    expect(free.json().discount).toMatchObject({ base_amount: '2250.00', amount: '2250.00' });
    expect(free.json().order.figures).toMatchObject({ discount_total: '2250.00', bill_total: '300.00' });
  });

  it('a refund of a paid order with the deal cancelled: the cancellation is valued 2250 (deal + extras + add-ons)', async () => {
    const paid = await f.paid('Manager', f.takeaway([DEAL_CHEESE()], '2250.00', m.counter2), f.payment('2250.00', [f.cash('2250.00')]));
    const dealLine = paid.order.lines.find((l: Json) => l.kind === 'DEAL');
    const cashPart = (await h.admin.query(`SELECT p.id FROM pos_payment p WHERE p.bill_id = $1`, [paid.bill.id])).rows[0].id;
    const r = await post('Manager', `/api/pos/bills/${paid.bill.id}/refunds`, { parts: [{ payment_id: cashPart, amount: '2250' }], reason: 'Returned',
      expected_refundable: '2250', cancel: { scope: 'LINES', lines: [{ line_id: dealLine.id, quantity: 1 }] } });
    expect(r.statusCode).toBe(201);
    const cancellation = (await h.admin.query(`SELECT c.amount::text AS amount FROM pos_cancellation c WHERE c.refund_id = $1`, [r.json().refund.id])).rows[0];
    expect(cancellation.amount).toBe('2250.00');
  });

  it('the day report: cancelled = the cancellations\' sum (add-ons included)', async () => {
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id;
    const cancelled = (await h.admin.query(`SELECT COALESCE(sum(cl.amount), 0)::text AS c FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
      JOIN pos_order o ON o.id = c.order_id WHERE o.business_day_id = $1 AND c.refund_id IS NULL`, [day])).rows[0];
    const report = (await h.ok('Manager', 'GET', `/api/pos/reports/day?day_id=${day}`)).json();
    expect(report.sales.total.cancelled).toBe(cancelled.c);
    expect(Number(report.sales.total.cancelled)).toBeGreaterThanOrEqual(2250 + 2250 + 2550);
  });

  it('database: a deal part cancelled without its add-ons, and a deal discount on the old base, are refused', async () => {
    const { order, dealLine, parts } = await dealOrder();
    const pizza = parts.find((l: Json) => l.menu_item_size_id === m.pizza.medium) as Json;
    const manager = h.users.Manager!.id;
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      // The header alone (its own guard is not under test here); the line guard checks the amount.
      await client.query('ALTER TABLE pos_cancellation DISABLE TRIGGER pos_cancellation_guard');
      const cancellation = randomUUID();
      await client.query(`INSERT INTO pos_cancellation (id, branch_id, order_id, scope, reason, requested_by, amount)
        SELECT $1, branch_id, id, 'LINES', 'Test only', $2, 2250 FROM pos_order WHERE id = $3`, [cancellation, manager, order.id]);
      const line = (lineId: string, amount: string) => client.query(`INSERT INTO pos_cancellation_line (id, branch_id, cancellation_id, line_id, quantity, amount, stage, ready_seq, ticket_id)
        SELECT $1, branch_id, $2, id, quantity, $3::numeric, 'BEFORE_READY', ready_seq, ticket_id FROM pos_order_line WHERE id = $4`,
        [randomUUID(), cancellation, amount, lineId]);
      await line(dealLine.id, '2000');
      await client.query('SAVEPOINT s');
      await expect(line(pizza.id, '0')).rejects.toThrow(/valued at its selling price/);   // the 3.2 value (extra 0, no add-ons)
      await client.query('ROLLBACK TO SAVEPOINT s');
      await line(pizza.id, '150');   // extra 0 + cheese 150: accepted
      await client.query('ROLLBACK');

      await client.query('BEGIN');
      const give = (base: string) => client.query(`INSERT INTO pos_discount (id, branch_id, order_id, line_id, discount_kind, value, base_amount, amount, reason, requested_by)
        SELECT $1, branch_id, id, $2, 'AMOUNT', 10, $3::numeric, 10, 'Test only', $4 FROM pos_order WHERE id = $5`,
        [randomUUID(), dealLine.id, base, manager, order.id]);
      await client.query('SAVEPOINT s');
      await expect(give('2100')).rejects.toThrow(/computed on its base of this moment \(2250\.00\)/);
      await client.query('ROLLBACK TO SAVEPOINT s');
      await give('2250');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('migration 202612310060 Down', () => {
  it('up → down → up on a fresh schema: the Down restores the 3.2 guard bodies exactly, the Up the 3.3a ones', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir33adown_${randomUUID().replaceAll('-', '')}`;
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
    const body = async (name: string) => (await admin.query(`SELECT pg_get_functiondef(p.oid) AS d FROM pg_proc p
      WHERE p.pronamespace = $1::text::regnamespace AND p.proname = $2`, [schema, name])).rows[0].d as string;
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir33a-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612310060')) copyFileSync(join('migrations', file), join(mainDir, file));
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema, undefined, mainDir);
      const before = await shape();
      expect(await body('pos_guard_discount')).toContain('sum(p.unit_price * p.quantity)');
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST);
      const full = await shape();
      expect(full).not.toEqual(before);
      expect(await body('pos_guard_discount')).toContain('sum((p.unit_price + p.addons_unit_total) * p.quantity)');
      expect(await body('pos_guard_cancellation_line')).toContain(`WHEN 'DEAL' THEN l.line_total ELSE (l.unit_price + l.addons_unit_total) * NEW.quantity END`);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, LAST);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 240_000);
});
