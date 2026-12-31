import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 1.2 on real PostgreSQL (docs/engineering/mahir-1.2-customer-address-contract.md 2, 3, 9):
 * the customer profile, the address book, the order's customer, the Counter routes, the runtime grants and the
 * migration's Down. Real login, the shipped runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir12');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const HASH = 'scrypt$16384$8$1$c2FsdHNhbHRzYWx0c2FsdA==$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g=';
const CREDIT_KEYS = ['credit_allowed', 'credit_limit', 'outstanding', 'advance', 'available_credit', 'has_opening_balance', 'opening_balance_allowed'];
const noCredit = (value: unknown) => {
  const keys: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); }
  };
  walk(value);
  expect(keys.filter(k => CREDIT_KEYS.includes(k))).toEqual([]);
};
let phoneSeq = 5_000_000;
const nextPhone = () => { phoneSeq += 1; return `0333${String(phoneSeq).padStart(7, '0')}`; };
const counterAdd = (who: string, body: Json) => h.call(who, 'POST', '/api/pos/customers/counter', body);
async function counterCustomer(body: Json = {}, who = 'Cashier'): Promise<Json> {
  const response = await counterAdd(who, { name: uniq('Ali'), phone: nextPhone(), ...body });
  if (response.statusCode !== 201) throw new Error(`counter add: ${response.statusCode} ${response.body}`);
  return response.json();
}
const lookup = async (who: string, q: string, limit?: number) =>
  (await h.ok(who, 'GET', `/api/pos/customers/lookup?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ''}`)).json().items as Json[];
const order = (extra: Json, lines = [ITEM(m.mango.size, 1, '300.00')], total = '300.00') =>
  ({ pos_counter_id: m.counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: total, lines, ...extra });
let area: { delivery_area_id: string; expected_delivery_charge: string };
const deliveryOf = (customerId: string | undefined, extra: Json = {}) =>
  order({ order_type: 'DELIVERY', delivery_address: 'House 9, Street 4', ...area, ...(customerId ? { customer_id: customerId } : {}), ...extra });
const createOrder = (who: string, body: Json) => h.call(who, 'POST', '/api/pos/orders', body, { 'idempotency-key': key() });

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Viewer', 'CASHIER', { overrides: [['pos.order.create', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  ({ m } = await f.setUpMenu());
  area = (await h.deliveryAreaFixture()).fields as typeof area;
  await f.openShift('Cashier', m.counter, '0');
  await f.openShift('Manager', m.counter2, '0');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('A2 / A8 / A7: customer record with the profile fields', () => {
  it('a Cashier adds a customer at the Counter, with and without a first address; never credit; audit row', async () => {
    const plain = await counterCustomer({ customer_type: 'BUSINESS', alt_phone: '0321 7000001', email: 'shop@example.pk', date_of_birth: '1985-05-01',
      city: 'Karachi', ntn: '1234567-8', note: 'Rings twice', blacklisted: true, blacklist_reason: 'Fake orders' });
    // Mahir 1.11 Amendment 1 (E-5): a Cashier's Blacklist tick raises a request; the customer is added not blacklisted.
    expect(plain).toMatchObject({ blacklist_reason: null, blacklisted_by_name: null, blacklisted_at: null,
      blacklist_request: { kind: 'BLACKLIST', status: 'PENDING', request_number: expect.any(Number) } });
    expect(plain).toMatchObject({ customer_type: 'BUSINESS', alt_phone: '0321 7000001', landline: null, email: 'shop@example.pk', date_of_birth: '1985-05-01',
      city: 'Karachi', ntn: '1234567-8', note: 'Rings twice', blacklisted: false, active: true, addresses: [],
      stats: { first_order_at: null, last_order_at: null, order_count: 0 } });
    noCredit(plain);
    const stored = (await h.admin.query('SELECT credit_allowed, credit_limit::text AS l, created_by FROM pos_customer WHERE id = $1', [plain.id])).rows[0];
    expect(stored).toEqual({ credit_allowed: false, l: '0.00', created_by: h.users.Cashier!.id });
    const audit = (await h.admin.query(`SELECT action, actor_id, after_data FROM pos_money_audit WHERE entity_type = 'CUSTOMER' AND entity_id = $1`, [plain.id])).rows;
    // Mahir 1.11 Amendment 1 (A2, E-5): added only; the blacklist waits for a Manager / Owner (no UPDATE row).
    expect(audit).toEqual([
      { action: 'CREATE', actor_id: h.users.Cashier!.id, after_data: expect.objectContaining({ credit_allowed: false, blacklisted: false, city: 'Karachi' }) },
    ]);

    const withAddress = await counterCustomer({ address: { label: 'GHAR', address_text: 'House 1, Block 2', landmark: 'Near mosque', delivery_area_id: area.delivery_area_id } });
    expect(withAddress.addresses).toEqual([expect.objectContaining({ label: 'GHAR', address_text: 'House 1, Block 2', landmark: 'Near mosque',
      delivery_area_id: area.delivery_area_id, delivery_area_active: true, active: true })]);
    expect(await h.count(`SELECT count(*) AS n FROM pos_money_audit WHERE entity_type = 'CUSTOMER_ADDRESS' AND entity_id = $1 AND action = 'CREATE'`,
      [withAddress.addresses[0].id])).toBe(1);
  });

  it('credit keys 400; duplicate phone 409 with the existing customer (no credit fields); no right -> 403', async () => {
    expect((await counterAdd('Cashier', { name: 'X', phone: nextPhone(), credit_allowed: true })).statusCode).toBe(400);
    const existing = await counterCustomer();
    const dup = await counterAdd('Cashier', { name: 'Someone else', phone: existing.phone.replace(/^0/, '+92 ') });
    expect([dup.statusCode, dup.json().error, dup.json().customer.id]).toEqual([409, 'DUPLICATE_CUSTOMER_PHONE', existing.id]);
    noCredit(dup.json());
    expect((await counterAdd('Viewer', { name: 'X', phone: nextPhone() })).statusCode).toBe(403);
    // A bad address rolls the whole add back: no customer is left behind.
    const phone = nextPhone();
    expect((await counterAdd('Cashier', { name: 'X', phone, address: { label: 'GHAR', address_text: 'x', delivery_area_id: randomUUID() } })).statusCode).toBe(404);
    expect(await h.count('SELECT count(*) AS n FROM pos_customer WHERE phone = $1', [phone])).toBe(0);
  });

  it('A8 / A7: the Customers screen sets and clears the new fields; credit behaviour unchanged', async () => {
    const created = (await h.ok('Manager', 'POST', '/api/pos/customers', { name: uniq('Biz'), phone: nextPhone(), credit_allowed: true, credit_limit: '500',
      customer_type: 'BUSINESS', landline: '021 3456789' })).json();
    expect(created).toMatchObject({ credit_allowed: true, credit_limit: '500.00', available_credit: '500.00', customer_type: 'BUSINESS', landline: '021 3456789',
      blacklisted: false, city: null });
    const patched = (await h.ok('Manager', 'PATCH', `/api/pos/customers/${created.id}`, { landline: null, blacklisted: true, blacklist_reason: 'Fake orders',
      city: 'Lahore', date_of_birth: '2000-01-31' })).json();
    expect(patched).toMatchObject({ landline: null, blacklisted: true, blacklist_reason: 'Fake orders', blacklisted_by: h.users.Manager!.id, city: 'Lahore',
      date_of_birth: '2000-01-31', credit_limit: '500.00' });
    // Mahir 1.11 (A7): the blacklist goes through the one blacklist write (its own audit row); the rest in the edit's row.
    const audit = (await h.admin.query(`SELECT before_data, after_data FROM pos_money_audit WHERE entity_type = 'CUSTOMER' AND entity_id = $1 AND action = 'UPDATE'
      ORDER BY occurred_at, id`, [created.id])).rows;
    expect(audit.map(row => row.before_data)).toEqual(expect.arrayContaining([{ landline: '021 3456789', city: null, date_of_birth: null },
      { blacklisted: false, blacklist_reason: null, blacklisted_by: null }]));
    expect((await h.call('Cashier', 'PATCH', `/api/pos/customers/${created.id}`, { blacklisted: false })).statusCode).toBe(403);
    // Same values: nothing written.
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${created.id}`, { city: 'Lahore' });
    expect(await h.count(`SELECT count(*) AS n FROM pos_money_audit WHERE entity_type = 'CUSTOMER' AND entity_id = $1`, [created.id])).toBe(3);
  });
});

describe('A1: Counter search', () => {
  it('by phone (+92 / 0092 / spaces), alternate phone, name; inactive and other branch hidden; exact phone first; limit', async () => {
    const name = `Zubair ${randomUUID().slice(0, 6)}`;
    const a = await counterCustomer({ name, phone: '0345 1112233' });
    const b = await counterCustomer({ name: `${name} B`, phone: nextPhone(), alt_phone: '0345-1112233' });
    for (const q of ['03451112233', '+92 345 1112233', '0092 345 1112233', '0345 111', '2233']) {
      expect({ q, ids: (await lookup('Cashier', q)).map(c => c.id).sort() }).toEqual({ q, ids: [a.id, b.id].sort() });
    }
    expect((await lookup('Cashier', '+92 345 1112233'))[0]!.id).toBe(a.id);
    expect((await lookup('Cashier', name.toLowerCase())).map(c => c.id)).toEqual([a.id, b.id]);
    noCredit(await lookup('Cashier', name));
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${b.id}`, { active: false });
    expect((await lookup('Cashier', name)).map(c => c.id)).toEqual([a.id]);
    expect(await lookup('Other', name)).toEqual([]);
    const many = `Many ${randomUUID().slice(0, 6)}`;
    for (let i = 0; i < 11; i += 1) await counterCustomer({ name: `${many} ${i}` });
    expect(await lookup('Cashier', many)).toHaveLength(8);
    expect(await lookup('Cashier', many, 10)).toHaveLength(10);
    // The Customers screen list shares the search (alternate phone too).
    const list = (await h.ok('Manager', 'GET', `/api/pos/customers?search=${encodeURIComponent('0345-1112233')}&active=false`)).json();
    expect(list.map((c: Json) => c.id)).toEqual([b.id]);
  });
});

describe('A3 / A4 / A5: address book', () => {
  it('add, list (first first), duplicate 409, cap 409, inactive customer 409, inactive area 409, other branch 404', async () => {
    const c = await counterCustomer();
    const add = (body: Json, who = 'Cashier', id = c.id) => h.call(who, 'POST', `/api/pos/customers/${id}/addresses`, body);
    const first = (await add({ label: 'GHAR', address_text: 'House 1' })).json();
    const second = (await add({ label: 'DAFTAR', address_text: 'Office 7', delivery_area_id: area.delivery_area_id })).json();
    expect(second).toMatchObject({ label: 'DAFTAR', delivery_area_id: area.delivery_area_id, delivery_area_active: true });
    expect((await h.ok('Cashier', 'GET', `/api/pos/customers/${c.id}/addresses`)).json().items.map((a: Json) => a.id)).toEqual([first.id, second.id]);
    const dup = await add({ label: 'DOOSRA', address_text: 'HOUSE 1' });
    expect([dup.statusCode, dup.json().error]).toEqual([409, 'DUPLICATE_ADDRESS']);
    for (let i = 2; i < 20; i += 1) expect((await add({ label: 'DOOSRA', address_text: `Flat ${i}` })).statusCode).toBe(201);
    const full = await add({ label: 'DOOSRA', address_text: 'Flat 99' });
    expect([full.statusCode, full.json().error]).toEqual([409, 'ADDRESS_LIMIT']);
    const off = (await h.ok('Owner', 'POST', '/api/pos/delivery-areas', { name: uniq('Off'), delivery_charge: '0', return_minutes: 30 })).json();
    await h.ok('Owner', 'PATCH', `/api/pos/delivery-areas/${off.id}`, { active: false });
    const c2 = await counterCustomer();
    expect((await add({ label: 'GHAR', address_text: 'x', delivery_area_id: off.id }, 'Cashier', c2.id)).json().error).toBe('DELIVERY_AREA_INACTIVE');
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${c2.id}`, { active: false });
    expect((await add({ label: 'GHAR', address_text: 'x' }, 'Cashier', c2.id)).json().error).toBe('CUSTOMER_INACTIVE');
    expect((await h.call('Other', 'GET', `/api/pos/customers/${c.id}/addresses`)).json().error).toBe('CUSTOMER_NOT_FOUND');
    expect((await add({ label: 'GHAR', address_text: 'y' }, 'Other')).json().error).toBe('CUSTOMER_NOT_FOUND');
  });

  it('A5: Manager edits / deactivates (audit); a Cashier cannot; reactivating a duplicate 409; same text allowed after deactivation', async () => {
    const c = await counterCustomer({ address: { label: 'GHAR', address_text: 'House 5' } });
    const address = c.addresses[0];
    const url = `/api/pos/customers/${c.id}/addresses/${address.id}`;
    expect((await h.call('Cashier', 'PATCH', url, { active: false })).statusCode).toBe(403);
    const edited = (await h.ok('Manager', 'PATCH', url, { landmark: 'Blue gate', delivery_area_id: area.delivery_area_id })).json();
    expect(edited).toMatchObject({ landmark: 'Blue gate', delivery_area_id: area.delivery_area_id });
    const off = (await h.ok('Manager', 'PATCH', url, { active: false })).json();
    expect(off.active).toBe(false);
    expect((await h.ok('Cashier', 'GET', `/api/pos/customers/${c.id}/addresses`)).json().items).toEqual([]);
    const again = (await h.ok('Cashier', 'POST', `/api/pos/customers/${c.id}/addresses`, { label: 'GHAR', address_text: 'House 5' })).json();
    const back = await h.call('Manager', 'PATCH', url, { active: true });
    expect([back.statusCode, back.json().error]).toEqual([409, 'DUPLICATE_ADDRESS']);
    const audit = (await h.admin.query(`SELECT action, before_data, after_data FROM pos_money_audit WHERE entity_type = 'CUSTOMER_ADDRESS' AND entity_id = $1
      ORDER BY occurred_at`, [address.id])).rows;
    expect(audit.map(r => r.action)).toEqual(['CREATE', 'UPDATE', 'UPDATE']);
    expect(audit[2]).toMatchObject({ before_data: { active: true }, after_data: { active: false, customer_id: c.id } });
    expect((await h.call('Manager', 'PATCH', `/api/pos/customers/${c.id}/addresses/${randomUUID()}`, { active: false })).json().error).toBe('ADDRESS_NOT_FOUND');
    expect((await h.call('Other', 'PATCH', url, { active: false })).json().error).toBe('CUSTOMER_NOT_FOUND');
    expect(again.id).not.toBe(address.id);
  });
});

describe('A9: the order customer', () => {
  // Mahir 1.11 (D-4, PKQ-62 (b)): a blacklisted customer's DELIVERY is sent paid; his takeaway as before.
  it('delivery without customer 422; dine-in with one 201, with a typed name 400; name / phone copied; blacklisted allowed (paid delivery); inactive 409; other branch 404', async () => {
    const response = await createOrder('Cashier', deliveryOf(undefined, { customer_name: 'Sara', customer_phone: '0300 1234567' }));
    expect([response.statusCode, response.json().error]).toEqual([422, 'CUSTOMER_REQUIRED']);
    const paySend = await f.payAndSend('Cashier', deliveryOf(undefined, { customer_name: 'Sara', customer_phone: '0300 1234567' }), f.payment('300.00', [f.cash('300.00')]));
    expect(paySend.statusCode).toBe(422);
    const c = await counterCustomer({ blacklisted: true, blacklist_reason: 'Argues', note: 'Argues' }, 'Manager');
    // CRM-6 (R-1): a dine-in order may name a saved customer (a blacklisted one too, as on takeaway); never a typed name.
    const dineIn = await createOrder('Cashier', order({ order_type: 'DINE_IN', pos_table_id: m.table, customer_id: c.id }));
    expect([dineIn.statusCode, dineIn.json().customer_name, dineIn.json().customer_phone]).toEqual([201, c.name, c.phone]);
    expect((await createOrder('Cashier', order({ order_type: 'DINE_IN', pos_table_id: m.table, customer_name: 'Sara' }))).statusCode).toBe(400);
    const unpaid = await createOrder('Cashier', deliveryOf(c.id));
    expect([unpaid.statusCode, unpaid.json().error, unpaid.json().rule]).toEqual([409, 'CUSTOMER_BLACKLISTED', 'PAY_FIRST']);
    const sent = (await f.paid('Cashier', deliveryOf(c.id), f.payment('300.00', [f.cash('300.00')]))).order;
    expect([sent.customer_name, sent.customer_phone]).toEqual([c.name, c.phone]);
    expect((await h.admin.query('SELECT customer_id FROM pos_order WHERE id = $1', [sent.id])).rows[0].customer_id).toBe(c.id);
    const takeaway = await f.paid('Cashier', order({ customer_id: c.id }), f.payment('300.00', [f.cash('300.00')]));
    expect(takeaway.order.customer_name).toBe(c.name);
    const far = (await h.ok('Other', 'POST', '/api/pos/customers/counter', { name: 'Far', phone: nextPhone() })).json();
    expect((await createOrder('Cashier', deliveryOf(far.id))).json().error).toBe('CUSTOMER_NOT_FOUND');
    const off = await counterCustomer();
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${off.id}`, { active: false });
    const inactive = await createOrder('Cashier', deliveryOf(off.id));
    expect([inactive.statusCode, inactive.json().error]).toEqual([409, 'CUSTOMER_INACTIVE']);
    expect((await createOrder('Cashier', deliveryOf(randomUUID()))).json().error).toBe('CUSTOMER_NOT_FOUND');
  });
});

describe('A6: history', () => {
  it('stats without orders cancelled whole; last 3 orders with lines and add-ons; other branch 404', async () => {
    const c = await counterCustomer();
    const empty = (await h.ok('Cashier', 'GET', `/api/pos/customers/${c.id}/history`)).json();
    expect(empty).toEqual({ stats: { first_order_at: null, last_order_at: null, order_count: 0 }, last_orders: [] });
    const firstOrder = (await createOrder('Cashier', deliveryOf(c.id))).json();
    const withAddon = [{ ...ITEM(m.pizza.medium, 1, '1350.00'), addon_ids: [m.cheese], instruction: 'Well done' }];
    await createOrder('Cashier', order({ customer_id: c.id }, withAddon, '1350.00'));
    await createOrder('Cashier', deliveryOf(c.id));
    const last = (await createOrder('Cashier', deliveryOf(c.id))).json();
    const cancelled = await h.call('Manager', 'POST', `/api/pos/orders/${last.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '300' },
      { 'idempotency-key': key() });
    expect(cancelled.statusCode, cancelled.body).toBeLessThan(300);
    const history = (await h.ok('Cashier', 'GET', `/api/pos/customers/${c.id}/history`)).json();
    expect(history.stats).toMatchObject({ order_count: 3, first_order_at: firstOrder.created_at });
    expect(history.stats.last_order_at < last.created_at).toBe(true);
    expect(history.last_orders.map((o: Json) => [o.order_id, o.cancelled_whole])).toEqual([[last.id, true], [expect.any(String), false], [expect.any(String), false]]);
    const pizzaOrder = history.last_orders[2];
    expect(pizzaOrder).toMatchObject({ order_type: 'TAKEAWAY', items_total: '1350.00', lines: [{ line_kind: 'ITEM', menu_item_id: m.pizza.id,
      menu_item_size_id: m.pizza.medium, quantity: 1, unit_price: '1200.00', instruction: 'Well done', addons: [{ addon_id: m.cheese, unit_price: '150.00' }] }] });
    noCredit(history);
    expect((await h.call('Other', 'GET', `/api/pos/customers/${c.id}/history`)).json().error).toBe('CUSTOMER_NOT_FOUND');
    expect((await h.call('Viewer', 'GET', `/api/pos/customers/${c.id}/history`)).statusCode).toBe(200);
  });
});

describe('database guards (contract 2, 9)', () => {
  const refused = async (sql: string, params: unknown[], pool: Pool = h.admin) => {
    let error: unknown = null;
    try { await pool.query(sql, params); } catch (e) { error = e; }
    expect({ sql, refused: error !== null }).toEqual({ sql, refused: true });
  };

  it('customer columns, addresses, the order customer: checks and triggers', async () => {
    const owner = h.users.Owner!.id;
    const insert = (extra: string, value: unknown) =>
      refused(`INSERT INTO pos_customer (id, branch_id, name, phone, created_by, ${extra}) VALUES ($1, $2, 'X', '03001234999', $3, $4)`, [randomUUID(), BRANCH, owner, value]);
    await insert('alt_phone', '12');
    await insert('email', 'no-at-sign');
    await insert('ntn', 'bad ntn!');
    await insert('date_of_birth', '1899-12-31');
    await insert('customer_type', 'SHOP');
    const c = await counterCustomer();
    await refused('DELETE FROM pos_customer WHERE id = $1', [c.id]);
    // Another branch's customer or area.
    const otherCustomer = (await h.ok('Other', 'POST', '/api/pos/customers/counter', { name: 'Far', phone: nextPhone() })).json();
    const otherArea = (await h.ok('Other', 'POST', '/api/pos/delivery-areas', { name: uniq('Far'), delivery_charge: '0', return_minutes: 30 })).json();
    const addressSql = 'INSERT INTO pos_customer_address (id, branch_id, customer_id, label, address_text, delivery_area_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)';
    await refused(addressSql, [randomUUID(), BRANCH, otherCustomer.id, 'GHAR', 'a', null, owner]);
    await refused(addressSql, [randomUUID(), BRANCH, c.id, 'GHAR', 'a', otherArea.id, owner]);
    const off = (await h.ok('Owner', 'POST', '/api/pos/delivery-areas', { name: uniq('Off'), delivery_charge: '0', return_minutes: 30 })).json();
    await h.ok('Owner', 'PATCH', `/api/pos/delivery-areas/${off.id}`, { active: false });
    await refused(addressSql, [randomUUID(), BRANCH, c.id, 'GHAR', 'a', off.id, owner]);
    const id = randomUUID();
    await h.admin.query(addressSql, [id, BRANCH, c.id, 'GHAR', 'Same', null, owner]);
    await refused(addressSql, [randomUUID(), BRANCH, c.id, 'DAFTAR', 'same', null, owner]);
    await refused('UPDATE pos_customer_address SET customer_id = $2 WHERE id = $1', [id, (await counterCustomer()).id]);
    await refused(`UPDATE pos_customer_address SET branch_id = 'x' WHERE id = $1`, [id]);
    await refused('UPDATE pos_customer_address SET delivery_area_id = $2 WHERE id = $1', [id, off.id]);
    await refused('DELETE FROM pos_customer_address WHERE id = $1', [id]);
    await refused('TRUNCATE pos_customer_address', []);
    await h.admin.query('UPDATE pos_customer_address SET active = false WHERE id = $1', [id]);
    await h.admin.query(addressSql, [randomUUID(), BRANCH, c.id, 'DAFTAR', 'same', null, owner]);

    // The order: delivery without a customer, a snapshot that differs, dine-in with a customer, a changed customer.
    const sent = (await createOrder('Cashier', deliveryOf(c.id))).json();
    const copy = `INSERT INTO pos_order (id, branch_id, order_number, business_day_id, token_no, order_type, pos_table_id, customer_name, customer_phone,
        delivery_address, pos_counter_id, taken_by, items_total, delivery_area_id, area_delivery_charge, customer_id)
      SELECT $1, branch_id, order_number + 100000, business_day_id, token_no, $2, $3, $4, $5, delivery_address, pos_counter_id, taken_by, items_total,
             $6, area_delivery_charge, $7 FROM pos_order WHERE id = $8`;
    await refused(copy, [randomUUID(), 'DELIVERY', null, c.name, c.phone, area.delivery_area_id, null, sent.id]);
    await refused(copy, [randomUUID(), 'DELIVERY', null, 'Not the name', c.phone, area.delivery_area_id, c.id, sent.id]);
    await refused(copy, [randomUUID(), 'DINE_IN', m.table, null, null, null, c.id, sent.id]);
    await refused('UPDATE pos_order SET customer_id = $2 WHERE id = $1', [sent.id, (await counterCustomer()).id]);
    await refused('UPDATE pos_order SET customer_id = NULL WHERE id = $1', [sent.id]);
  });

  it('an old delivery order without a customer (before 1.2) is still paid and done', async () => {
    const c = await counterCustomer();
    const sent = (await createOrder('Cashier', deliveryOf(c.id))).json();
    // As before this migration: the order has no customer (switched off only for this one fixture row).
    await h.admin.query('ALTER TABLE pos_order DISABLE TRIGGER pos_order_customer_guard');
    await h.admin.query('UPDATE pos_order SET customer_id = NULL WHERE id = $1', [sent.id]);
    await h.admin.query('ALTER TABLE pos_order ENABLE TRIGGER pos_order_customer_guard');
    await h.ok('Cashier', 'POST', `/api/pos/orders/${sent.id}/payments`, f.payment('300.00', [f.cash('300.00')]), 201, { 'idempotency-key': key() });
    await h.ok('Cashier', 'POST', `/api/pos/orders/${sent.id}/done`, { confirm_not_ready: true }, 200);
    const row = (await h.admin.query('SELECT customer_id, paid_at IS NOT NULL AS paid, kitchen_status, live_version::text AS v FROM pos_order WHERE id = $1', [sent.id])).rows[0];
    expect(row).toMatchObject({ customer_id: null, paid: true, kitchen_status: 'DONE' });
    expect(row.v).not.toBe('0');
  });

  it('the runtime role: no DELETE, no branch / customer change, no write of alt_phone_key or of an order customer later', async () => {
    const c = await counterCustomer({ address: { label: 'GHAR', address_text: 'House 77' } });
    const address = c.addresses[0].id;
    await refused('DELETE FROM pos_customer_address WHERE id = $1', [address], h.runtime);
    await refused(`UPDATE pos_customer_address SET branch_id = 'x' WHERE id = $1`, [address], h.runtime);
    await refused('UPDATE pos_customer_address SET customer_id = customer_id WHERE id = $1', [address], h.runtime);
    await refused(`UPDATE pos_customer SET alt_phone_key = '1' WHERE id = $1`, [c.id], h.runtime);
    await refused(`UPDATE pos_customer SET branch_id = 'x' WHERE id = $1`, [c.id], h.runtime);
    // CRM-6 (202612310880): the runtime role may now name customer_id (a dine-in order's customer); the guard keeps every other order's.
    expect((await createOrder('Cashier', order({ customer_id: c.id }))).statusCode).toBe(201);
    await refused('UPDATE pos_order SET customer_id = NULL WHERE customer_id = $1', [c.id], h.runtime);
    await h.runtime.query('UPDATE pos_customer_address SET landmark = $2 WHERE id = $1', [address, 'Gate']);
  });
});

describe('migration 202612230010 Down', () => {
  it('refuses while 1.2 data exists; otherwise removes 1.2 and Up again is clean', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir12down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const columns = async () => Number((await admin.query(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1
      AND ((table_name = 'pos_customer' AND column_name IN ('customer_type', 'alt_phone', 'blacklisted')) OR (table_name = 'pos_order' AND column_name = 'customer_id')
        OR table_name = 'pos_customer_address')`, [schema])).rows[0].n);
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema);
      // Later slices (no data of their own) step back first, so the next Down is 1.2's.
      await runAuthoritativeMigrateDownTo(connectionString, schema, '202612230010_pos_customer_address_book');
      const full = await columns();
      const user = randomUUID();
      await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
        VALUES ($1, 'down.test', 'Down', 'OWNER', 'b1', $2, false)`, [user, HASH]);
      const customer = randomUUID();
      await admin.query(`INSERT INTO pos_customer (id, branch_id, name, phone, created_by, city) VALUES ($1, 'b1', 'X', '03001234567', $2, 'Karachi')`, [customer, user]);
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of slice 1.2 refused/);
      expect(await columns()).toBe(full);
      // A customer of POS-3 shape (no 1.2 field) does not block the Down.
      await admin.query('UPDATE pos_customer SET city = NULL WHERE id = $1', [customer]);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await columns()).toBe(0);
      expect((await admin.query(`SELECT pg_get_constraintdef(c.oid) AS d FROM pg_constraint c WHERE c.conname = 'pos_money_audit_entity_type_check'
        AND c.connamespace = $1::regnamespace`, [schema])).rows[0].d).not.toContain('CUSTOMER_ADDRESS');
      await runAuthoritativeMigrate(connectionString, schema);
      expect(await columns()).toBe(full);
      expect((await admin.query('SELECT customer_type, blacklisted FROM pos_customer WHERE id = $1', [customer])).rows[0]).toEqual({ customer_type: 'INDIVIDUAL', blacklisted: false });
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 120_000);
});
