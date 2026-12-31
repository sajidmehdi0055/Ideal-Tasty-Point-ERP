import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrateDown } from './helpers/migrate-cli.js';

/**
 * CRM-6 (docs/engineering/crm-6-counter-kitchen-contract.md 3): what the database itself holds, as the runtime role
 * with the shipped grants and without the CRM-6 service code: the allergy kept on an order, a dine-in order's
 * customer set, changed and removed, what stays refused, the audit action and the Down. Orders are made through the
 * routes that exist before CRM-6 (a dine-in order without a customer, a takeaway order with one).
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const url = process.env.TEST_DATABASE_URL!;
const h = createHarness('crm6db');
const f = pos3(h);
let m: Menu;
let nuts: Json;
let plain: Json;

const mango = () => [ITEM(m.mango.size, 1, '300.00')];
const orderRow = async (id: string) => (await h.admin.query(
  `SELECT customer_id, customer_name, customer_phone, customer_allergy FROM pos_order WHERE id = $1`, [id])).rows[0] as Json;
const dineIn = async () => (await f.send('Cashier', f.dineIn(mango(), '300.00'))).id as string;
const takeaway = async (customer?: Json) => (await f.send('Cashier', f.takeaway(mango(), '300.00', m.counter, customer ? { customer_id: customer.id } : {}))).id as string;
const setCustomer = (orderId: string, customerId: string | null) => h.runtime.query('UPDATE pos_order SET customer_id = $2 WHERE id = $1', [orderId, customerId]);
const customer = (name: string, extra: Json = {}) => f.customer({ credit_allowed: false, credit_limit: '0', name, ...extra }) as Promise<Json>;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '0');
  nuts = await customer('Nuts', { allergy: 'Mungphali (peanut)' });
  plain = await customer('Plain');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('the allergy kept on an order (R-3)', () => {
  it('is written at insert from the record, null without a customer or an allergy', async () => {
    expect(await orderRow(await takeaway(nuts))).toMatchObject({ customer_id: nuts.id, customer_allergy: 'Mungphali (peanut)' });
    expect((await orderRow(await takeaway(plain))).customer_allergy).toBeNull();
    expect(await orderRow(await takeaway())).toMatchObject({ customer_id: null, customer_allergy: null });
    expect(await orderRow(await dineIn())).toEqual({ customer_id: null, customer_name: null, customer_phone: null, customer_allergy: null });
  });

  it('is never written by a statement: no grant for the runtime role, and the guard refuses the schema owner', async () => {
    const id = await takeaway(nuts);
    await expect(h.runtime.query(`UPDATE pos_order SET customer_allergy = 'Doodh' WHERE id = $1`, [id])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query(`UPDATE pos_order SET customer_name = 'X' WHERE id = $1`, [id])).rejects.toThrow(/permission denied/);
    await expect(h.admin.query(`UPDATE pos_order SET customer_allergy = 'Doodh' WHERE id = $1`, [id])).rejects.toThrow(/written by the database only/);
    await expect(h.admin.query(`UPDATE pos_order SET customer_allergy = NULL WHERE id = $1`, [id])).rejects.toThrow(/written by the database only/);
    expect((await orderRow(id)).customer_allergy).toBe('Mungphali (peanut)');
  });

  it('a later change of the record leaves the order; "Add items" takes the allergy of that moment', async () => {
    const person = await customer('Changes', { allergy: 'Anda' });
    const id = await takeaway(person);
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${person.id}`, { allergy: 'Machhli', name: 'Changed name' });
    expect(await orderRow(id)).toMatchObject({ customer_allergy: 'Anda', customer_name: person.name });
    const added = await h.call('Cashier', 'POST', `/api/pos/orders/${id}/lines`,
      { menu_version: '1', expected_batch_total: '300.00', lines: mango() }, { 'idempotency-key': key() });
    expect(added.statusCode).toBe(201);
    // The allergy is of now; the name and phone stay those of the day the order was sent.
    expect(await orderRow(id)).toMatchObject({ customer_allergy: 'Machhli', customer_name: person.name });
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${person.id}`, { allergy: null });
    await h.call('Cashier', 'POST', `/api/pos/orders/${id}/lines`, { menu_version: '1', expected_batch_total: '300.00', lines: mango() }, { 'idempotency-key': key() });
    expect((await orderRow(id)).customer_allergy).toBeNull();
  });
});

describe('the customer of a dine-in order (R-1, R-2)', () => {
  it('is set, changed and removed; the guard writes the name, phone and allergy', async () => {
    const id = await dineIn();
    await setCustomer(id, nuts.id);
    expect(await orderRow(id)).toEqual({ customer_id: nuts.id, customer_name: nuts.name, customer_phone: nuts.phone, customer_allergy: 'Mungphali (peanut)' });
    await setCustomer(id, plain.id);
    expect(await orderRow(id)).toEqual({ customer_id: plain.id, customer_name: plain.name, customer_phone: plain.phone, customer_allergy: null });
    await setCustomer(id, null);
    expect(await orderRow(id)).toEqual({ customer_id: null, customer_name: null, customer_phone: null, customer_allergy: null });
    // The total, the batch and the kitchen state are as they were.
    expect((await h.admin.query(`SELECT items_total::text AS t, last_batch_no AS b, kitchen_status AS k, paid_at FROM pos_order WHERE id = $1`, [id])).rows[0])
      .toEqual({ t: '300.00', b: 1, k: 'IN_KITCHEN', paid_at: null });
  });

  it('a name or phone without a customer is refused, also for the schema owner', async () => {
    const id = await dineIn();
    await expect(h.admin.query(`UPDATE pos_order SET customer_name = 'X', customer_phone = '0300 1234567' WHERE id = $1`, [id])).rejects.toThrow(/keeps its number/);
    await setCustomer(id, nuts.id);
    await expect(h.admin.query(`UPDATE pos_order SET customer_name = 'X' WHERE id = $1`, [id])).rejects.toThrow(/keeps its number/);
  });

  it('another branch\'s, an unknown and a switched-off customer are refused', async () => {
    const id = await dineIn();
    const other = randomUUID();
    await h.admin.query(`INSERT INTO pos_customer (id, branch_id, name, phone, created_by) VALUES ($1, 'branch-other', 'Other', '0311 5550001', $2)`, [other, h.users.Owner!.id]);
    await expect(setCustomer(id, other)).rejects.toThrow(/CUSTOMER_INACTIVE/);
    await expect(setCustomer(id, randomUUID())).rejects.toThrow(/CUSTOMER_INACTIVE/);
    const off = await customer('Off');
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${off.id}`, { active: false });
    await expect(setCustomer(id, off.id)).rejects.toThrow(/CUSTOMER_INACTIVE/);
    expect((await orderRow(id)).customer_id).toBeNull();
  });

  it('a TEMP table named pos_customer does not stand in front of the record', async () => {
    const id = await dineIn();
    const off = await customer('Off 2', { allergy: 'Asli' });
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${off.id}`, { active: false });
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`CREATE TEMP TABLE pos_customer ON COMMIT DROP AS SELECT * FROM ${h.schema}.pos_customer`);
      await client.query(`UPDATE pg_temp.pos_customer SET active = true, name = 'Forged', allergy = 'FORGED'`);
      await expect(client.query('UPDATE pos_order SET customer_id = $2 WHERE id = $1', [id, off.id])).rejects.toThrow(/CUSTOMER_INACTIVE/);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query(`CREATE TEMP TABLE pos_customer ON COMMIT DROP AS SELECT * FROM ${h.schema}.pos_customer`);
      await client.query(`UPDATE pg_temp.pos_customer SET name = 'Forged', allergy = 'FORGED'`);
      await client.query('UPDATE pos_order SET customer_id = $2 WHERE id = $1', [id, nuts.id]);
      await client.query('COMMIT');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    expect(await orderRow(id)).toMatchObject({ customer_id: nuts.id, customer_name: 'Nuts', customer_allergy: 'Mungphali (peanut)' });
    const pinned = (await h.admin.query(`SELECT proconfig FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname = 'pos_guard_order_customer'`, [h.schema])).rows[0] as Json;
    expect(pinned.proconfig).toEqual([`search_path=${h.schema}, pg_temp`]);
  });

  it('a paid order and a Done order keep their customer; any other order type always does', async () => {
    const paid = await dineIn();
    await setCustomer(paid, nuts.id);
    const total = (await h.ok('Cashier', 'GET', `/api/pos/orders/${paid}`)).json().grand_total as string;
    expect((await f.payLater('Cashier', paid, f.payment(total, [f.cash(total)]))).statusCode).toBe(201);
    await expect(setCustomer(paid, null)).rejects.toThrow(/ORDER_CUSTOMER_FIXED/);
    await expect(setCustomer(paid, plain.id)).rejects.toThrow(/ORDER_CUSTOMER_FIXED/);
    expect((await orderRow(paid)).customer_id).toBe(nuts.id);

    const done = await dineIn();
    await h.ok('Manager', 'POST', `/api/pos/orders/${done}/done`, { confirm_not_ready: true }, 200);
    await expect(setCustomer(done, nuts.id)).rejects.toThrow(/ORDER_CUSTOMER_FIXED/);

    const away = await takeaway(nuts);
    await expect(setCustomer(away, plain.id)).rejects.toThrow(/An order keeps its customer/);
    await expect(setCustomer(away, null)).rejects.toThrow(/An order keeps its customer/);
    const loose = await takeaway();
    await expect(setCustomer(loose, nuts.id)).rejects.toThrow(/An order keeps its customer/);
  });
});

describe('audit and Down', () => {
  it('the order audit takes SET_CUSTOMER for an order only', async () => {
    const id = await dineIn();
    const insert = (entity: string, entityId: string) => h.runtime.query(
      `INSERT INTO pos_order_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, before_data, after_data)
       VALUES ($1, 'branch-main', $2, $3, 'SET_CUSTOMER', $4, 'CASHIER', '{"customer_id": null}', $5)`,
      [randomUUID(), entity, entityId, h.users.Cashier!.id, JSON.stringify({ customer_id: nuts.id })]);
    await expect(insert('DAY', id)).rejects.toThrow(/pos_order_audit_action/);
    await insert('ORDER', id);
  });

  it('Down refuses while CRM-6 data exists and changes nothing', async () => {
    await expect(runAuthoritativeMigrateDown(url, h.schema)).rejects.toThrow(/Rollback of CRM-6 refused/);
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = 'pos_order' AND column_name = 'customer_allergy'`, [h.schema])).rows[0].n).toBe(1);
  });
});
