import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIELD_MAP } from '../../src/activity/domain/field-map.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 13) on real PostgreSQL. Every row that is looked for was
 * written by a real action through the API; nothing is put into an audit table by hand, except the many rows of the
 * paging and the export test.
 */
const h = createHarness('mahir111');
const f = pos3(h);
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let m: Menu;
const TIN = 'a0000000-0000-4000-8000-000000000009';
const URL_DB = process.env.TEST_DATABASE_URL!;
const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);

const post = async (who: string, url: string, body: unknown, status = 201): Promise<Json> => (await h.ok(who, 'POST', url, body, status, { 'idempotency-key': key() })).json();
const get = async (url: string, who = 'Owner'): Promise<any> => (await h.ok(who, 'GET', url)).json(); // eslint-disable-line @typescript-eslint/no-explicit-any
/** Today's rows, all pages. */
async function log(query = 'section=all', who = 'Owner', limit = 100): Promise<Json[]> {
  const rows: Json[] = [];
  let cursor = '';
  do {
    const response = await h.ok(who, 'GET', `/api/activity?${query}&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
    rows.push(...response.json());
    cursor = String(response.headers['x-next-cursor'] ?? '');
  } while (cursor);
  return rows;
}
const csv = async (query = 'section=all', who = 'Owner') => (await h.ok(who, 'GET', `/api/activity/export.csv?${query}`)).body;
const texts = (rows: Json[]) => rows.map(row => row.text as string);
const changes = (row: Json | undefined) => row?.changes.map((c: Json) => [c.label, c.before, c.after]);

/** What must never be found in an answer (contract 5). */
const SECRETS = {
  phone: '03217778881', altPhone: '03217778882', email: 'raaz@example.pk', address: 'Makan 77 Raaz Gali', landmark: 'Neeli tanki ke paas', account: '0123-4567890-77',
  reference: 'REFRAAZ1', typedPassword: 'mypassw0rd.raaz', supplierPhone: '0300-7654377',
};
const secretsIn = (body: string) => Object.entries(SECRETS).filter(([, value]) => body.includes(value) || body.includes(value.slice(-7))).map(([name]) => name);

const ids: Record<string, string> = {};
const numbers: Record<string, number> = {};
let itemName = '';

async function partOf(bill: string) {
  return (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1 ORDER BY part_no LIMIT 1', [bill])).rows[0].id as string;
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Keeper', 'STORE_KEEPER');
  await h.addUser('Accountant', 'ACCOUNTANT');
  await h.addUser('Clumsy', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });

  /* ----- customers, payment method: the hidden values ----- */
  const customer = await post('Manager', '/api/pos/customers', {
    name: 'Ahmed Raza', phone: SECRETS.phone, alt_phone: SECRETS.altPhone, email: SECRETS.email, credit_allowed: true, credit_limit: '1000',
  });
  ids.customer = customer.id;
  await h.ok('Manager', 'PATCH', `/api/pos/customers/${customer.id}`, { phone: '03217778883', credit_limit: '2000' }, 200);
  await h.ok('Manager', 'PATCH', `/api/pos/customers/${customer.id}`, { phone: SECRETS.phone }, 200);
  await post('Cashier', `/api/pos/customers/${customer.id}/addresses`, { label: 'GHAR', address_text: SECRETS.address, landmark: SECRETS.landmark });
  await post('Owner', '/api/pos/payment-methods', { name: uniq('Meezan'), kind: 'BANK', reference_required: true, account_no: SECRETS.account, sort_order: 5 });

  /* ----- the shift and the orders ----- */
  await f.openShift('Cashier', m.counter, '5000');
  const order = await f.send('Cashier', f.dineIn([ITEM(m.burger, 2, '1700.00'), ITEM(m.pepsi.size, 1, '100.00')], '1800.00'));
  ids.order = order.id;
  numbers.order = order.order_number;
  const burger = order.lines.find((l: Json) => l.menu_item_size_id === m.burger);
  const cancelBody = { scope: 'LINES', lines: [{ line_id: burger.id, quantity: 1 }], reason: 'Customer ne mana kiya', expected_amount: '850' };
  // Asked by the Cashier, approved by the Manager: one row, the cancellation.
  const asked = await post('Cashier', `/api/pos/orders/${order.id}/cancellations`, cancelBody, 202);
  await h.ok('Manager', 'POST', `/api/pos/approval-requests/${asked.approval_request.id}/decision`, { decision: 'APPROVE' }, 200);
  await post('Manager', `/api/pos/orders/${order.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '50', reason: 'Regular customer', expected_amount: '50' });
  // Department: Ready, taken back, Ready again; a second batch.
  const ticket = order.tickets.find((t: Json) => t.department_id === m.pizzaDept).id as string;
  await h.ok('Screen', 'POST', `/api/kds/tickets/${ticket}/ready`, {}, 200);
  await h.ok('Screen', 'POST', `/api/kds/tickets/${ticket}/recall`, {}, 200);
  await h.ok('Screen', 'POST', `/api/kds/tickets/${ticket}/ready`, {}, 200);
  await post('Cashier', `/api/pos/orders/${order.id}/lines`, { menu_version: '1', expected_batch_total: '300.00', lines: [ITEM(m.mango.size, 1, '300.00')] });
  await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/unpaid-bill/print`, {}, 200);
  const due = (await get(`/api/pos/orders/${order.id}`)).grand_total as string;
  const paid = await f.payLater('Cashier', order.id, f.payment(due, [f.card(due, SECRETS.reference)]));
  if (paid.statusCode !== 201) throw new Error(`pay: ${paid.body}`);
  ids.bill = paid.json().bill.id;
  numbers.bill = paid.json().bill.bill_number;
  await h.ok('Manager', 'POST', `/api/pos/bills/${ids.bill}/reprint`, {}, 200);
  // A refund with a cancellation is one row, the refund.
  const back = await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00'), f.payment('600.00', [f.cash('600.00')]));
  ids.refunded = back.order.id;
  numbers.refunded = back.order.order_number;
  await f.openShift('Manager', m.counter2, '2000');
  await post('Manager', `/api/pos/bills/${back.bill.id}/refunds`, { parts: [{ payment_id: await partOf(back.bill.id), amount: '300' }], reason: 'Meetha nahi tha',
    expected_refundable: '600', cancel: { scope: 'LINES', lines: [{ line_id: back.order.lines[0].id, quantity: 1 }] } });

  /* ----- menu prices ----- */
  await h.ok('Owner', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: m.burger, price: '900', expected_price: '850' }] }, 200);

  /* ----- stock and purchases ----- */
  const store = (await post('Owner', '/api/inventory/locations', { name: 'Main store', location_type: 'STORE' })).id as string;
  itemName = uniq('Chicken');
  const item = await post('Owner', '/api/inventory/items', { item_name: itemName, primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', default_price: '777' });
  ids.item = item.id;
  await post('Owner', '/api/inventory/stock/opening', { item_id: item.id, location_id: store, quantity: '42' });
  const reasons = await get('/api/inventory/stock-adjustments/reasons') as Json[];
  const line = (quantity: string) => ({ item_id: item.id, direction: 'DOWN', quantity, reason_id: reasons.find(r => r.name === 'Ginti mein kam nikla')!.id });
  await post('Manager', '/api/inventory/stock-adjustments', { location_id: store, lines: [line('1.5')] });
  const waiting = await post('Keeper', '/api/inventory/stock-adjustments', { location_id: store, lines: [line('0.5')] });
  await h.ok('Manager', 'POST', `/api/inventory/stock-adjustments/${waiting.id ?? waiting.adjustment?.id}/approve`, {}, 200, { 'idempotency-key': key() });
  const count = await post('Keeper', '/api/inventory/counts', { location_id: store, count_type: 'SURPRISE', item_ids: [item.id] });
  await h.ok('Keeper', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: count.lines[0].id, counted_quantity: '39' }] }, 200);
  await h.ok('Keeper', 'POST', `/api/inventory/counts/${count.id}/submit`, {}, 200);
  const countReasons = await get('/api/inventory/counts/reasons') as Json[];
  await h.ok('Manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1, reasons: [{ line_id: count.lines[0].id, reason_id: countReasons.find(r => r.name === 'Ginti ki ghalti')!.id }] }, 200);

  const supplier = await post('Owner', '/api/inventory/suppliers', { name: 'Al-Rehman Traders', contact: SECRETS.supplierPhone, type: 'CREDIT' });
  ids.supplier = supplier.id;
  const brand = await post('Owner', '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post('Owner', '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: '1' });
  const product = { item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id };
  const po = await post('Owner', '/api/inventory/purchase-orders', { supplier_id: supplier.id, order_date: today, lines: [{ ...product, ordered_quantity: '10' }] });
  ids.po = po.po_number;
  await post('Owner', '/api/inventory/receipts', {
    supplier_id: supplier.id, location_id: store, receipt_date: today, purchase_order_id: po.id,
    lines: [{ ...product, purchase_order_line_id: po.lines[0].id, pack_quantity: '10', rate: '100' }],
    bill: { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0' },
  });
  const agreed = (rate: string, expected_version: number) => ({ supplier_id: supplier.id, pack_variant_id: pack.id, rate, start_date: today, expected_version });
  await post('Owner', '/api/inventory/supplier-prices', agreed('100', 0));
  await post('Owner', '/api/inventory/supplier-prices', agreed('110', 1));
  // The Owner's own payment, approved by himself: one row.
  const own = await post('Owner', '/api/inventory/supplier-payments', { direction: 'TO_SUPPLIER', supplier_id: supplier.id, amount: '500', parts: [{ amount: '500', method: 'CASH', cash_from: 'OFFICE' }] });
  await h.call('Owner', 'POST', `/api/inventory/supplier-payments/${own.id}/decision`, { decision: 'APPROVE' }, { 'idempotency-key': key() });

  /* ----- users and logins ----- */
  const cashierCodes = (await get('/api/permissions')).roles.CASHIER as string[];
  await h.ok('Owner', 'PUT', '/api/permissions/roles/CASHIER', { permissions: [...cashierCodes, 'pos.report.view'] }, 200);
  const promoted = await h.addUser('Promoted', 'CASHIER');
  await h.ok('Owner', 'PATCH', `/api/users/${promoted.id}`, { role: 'STORE_KEEPER' }, 200);
  const login = (username: string, password: string) => h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  for (let i = 0; i < 5; i += 1) await login(h.users.Clumsy!.username, 'wrong-password-1');
  await login(SECRETS.typedPassword, 'whatever-1');
  await login('Has A Space Raaz', 'whatever-1');
}, 240_000);
afterAll(async () => { await h.tearDown(); });

describe('Khaas kaam from real actions (contract 4, acceptance 2)', () => {
  it('every kind of important work is there once, with its sentence', async () => {
    const rows = await log('section=important');
    expect(rows.every(row => row.important)).toBe(true);
    const all = texts(rows);
    const once = (text: string | RegExp) => expect({ text, n: all.filter(t => (typeof text === 'string' ? t === text : text.test(t))).length }).toEqual({ text, n: 1 });
    const burger = (await h.admin.query('SELECT i.name || \' \' || s.name AS name FROM menu_item_size s JOIN menu_item i ON i.id = s.menu_item_id WHERE s.id = $1', [m.burger])).rows[0].name as string;
    once(`ne order #${numbers.order} se 1 × ${burger} cancel kiya`);
    once(`ne order #${numbers.order} par Rs 50 ka discount diya`);
    once(`ne order #${numbers.refunded} ke Rs 300 wapas kiye`);
    once(`ne ${burger} ki qeemat badli`);
    once(`ne ${itemName} ka supplier rate badla`);
    once(`ne ${itemName} ka stock adjust kiya`);
    once(`ne ${itemName} ki stock adjustment manzoor ki`);
    once(/^ne ginti CNT-\d+ final ki$/);
    once('ne Cashier role ki ijazat badli');
    once('ne Promoted Person ka role badla');
    once('ka login ghalat password se band hua');
    expect(all.filter(t => t === 'ka password ghalat dala gaya')).toHaveLength(5);
    expect(all.filter(t => t === 'Na-maloom naam se login ki koshish')).toHaveLength(2);
    expect(rows.filter(row => row.who === null).map(row => row.text)).toEqual(['Na-maloom naam se login ki koshish', 'Na-maloom naam se login ki koshish']);
    // Nothing else: the ones above, no more.
    expect(rows).toHaveLength(18);
  });

  it('the fields of the drawing, from what is recorded', async () => {
    const rows = await log('section=important');
    const find = (part: string) => rows.find(row => (row.text as string).includes(part));
    const cancel = find('cancel kiya')!;
    expect(cancel).toMatchObject({ section: 'ORDERS', kind: 'CANCEL', who: { name: 'Manager Person', role: 'MANAGER' }, where: 'Cashier Person ne manga', order_number: String(numbers.order) });
    expect(changes(cancel)!.slice(1)).toEqual([['Wajah', null, 'Customer ne mana kiya'], ['Cancel ki raqam', null, 'Rs 850']]);
    expect(changes(find('ki qeemat badli'))).toEqual([['Qeemat', 'Rs 850', 'Rs 900']]);
    expect(changes(find('supplier rate badla'))![0]).toEqual(['Rate', 'Rs 100', 'Rs 110']);
    expect(find('ka stock adjust kiya')).toMatchObject({ kind: 'CHANGE', where: 'Main store' });
    expect(changes(find('ka stock adjust kiya'))).toEqual([[itemName, '42 KG', '40.5 KG'], ['Wajah', null, 'Ginti mein kam nikla']]);
    expect(find('ki stock adjustment manzoor')).toMatchObject({ kind: 'DECIDE', where: 'Main store, Keeper Person ne likha' });
    expect(changes(find('final ki'))!.at(-1)).toEqual([itemName, null, '1 KG kam']);
    expect(changes(find('Cashier role ki ijazat'))).toEqual([['See and print the day-close report (sales, payments and cash, discounts / cancels / refunds, items, outstanding)', 'Nahi', 'Haan']]);
    expect(changes(find('ka role badla'))![0]).toEqual(['Role', 'Cashier', 'Store Keeper']);
    expect(find('se band hua')).toMatchObject({ who: { name: 'Clumsy Person' }, ip: '127.0.0.1' });
    expect(rows.filter(row => row.section !== 'USERS').every(row => !('ip' in row))).toBe(true);
  });

  it('a row that repeats another row of the same action is left out (contract 3)', async () => {
    const rows = await log();
    const all = texts(rows);
    expect(all.filter(t => t.startsWith('ne purchase PO-') && t.endsWith(' receive ki'))).toHaveLength(1);
    expect(all.filter(t => /ki kharidari likhi/.test(t))).toHaveLength(0);
    expect(all.filter(t => /supplier ko Rs 500/.test(t))).toHaveLength(1);
    expect(all.filter(t => /^ne supplier payment SP-\d+ manzoor ki$/.test(t))).toHaveLength(0);
    // The approval of the cancellation has no row of its own; the asking has.
    expect(all.filter(t => /cancel ki darkhwast/.test(t))).toHaveLength(0);
    expect(all.filter(t => /se cancel karne ki ijazat mangi/.test(t))).toHaveLength(1);
    // The refund's cancellation and the Manager's own adjustment document are not second rows.
    expect(all.filter(t => t.includes(`#${numbers.refunded} se`))).toHaveLength(0);
    expect(all.filter(t => /manzoori baqi/.test(t))).toHaveLength(1);
    expect(all).not.toContain('ne ek kaam kiya');
    expect(all.filter(t => t.includes('naam nahi mila'))).toEqual([]);
  });
});

describe('who sees what (contract 6, acceptance 1)', () => {
  const PATHS = ['/api/activity', '/api/activity/counts', '/api/activity/people', '/api/activity/export.csv', '/api/activity/order-trail?number=1'];
  it('Owner yes; every other role no, on all five; no login 401; Kitchen also with the code', async () => {
    const kitchen = (await post('Owner', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).id as string;
    await h.addUser('Cook', 'KITCHEN', { kitchen, overrides: [['activity.view', 'GRANT'], ['stock.view', 'GRANT'], ['pos.order.view', 'GRANT']] });
    // The database itself gives a department screen no other code than kds.*.
    await expect(h.admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'activity.view', 'GRANT', $1)`, [h.users.Screen!.id])).rejects.toThrow(/STATION/);
    for (const path of PATHS) {
      expect([path, (await h.call('Owner', 'GET', path)).statusCode]).toEqual([path, 200]);
      expect([path, (await h.app.inject({ method: 'GET', url: path })).statusCode]).toEqual([path, 401]);
      for (const who of ['Manager', 'Cashier', 'Keeper', 'Accountant', 'Cook', 'Screen']) expect([path, who, (await h.call(who, 'GET', path)).statusCode]).toEqual([path, who, 403]);
    }
    expect((await h.call('Owner', 'GET', '/api/activity')).headers['cache-control']).toBe('no-store');
  });

  it('a Manager given the code sees the sections of his own codes, never logins; one Block takes one section away everywhere', async () => {
    await h.addUser('Seer', 'MANAGER', { overrides: [['activity.view', 'GRANT']] });
    await h.addUser('NoStock', 'MANAGER', { overrides: [['activity.view', 'GRANT'], ['stock.view', 'DENY'], ['pos.order.view', 'DENY']] });
    const sections = async (who: string) => (await get('/api/activity/counts', who)).sections.map((x: Json) => x.section);
    expect(await sections('Owner')).toEqual(['ORDERS', 'SHIFTS', 'MENU', 'STOCK', 'PURCHASES', 'CUSTOMERS', 'ACCOUNTING', 'USERS']);
    expect(await sections('Seer')).toEqual(['ORDERS', 'SHIFTS', 'MENU', 'STOCK', 'PURCHASES', 'CUSTOMERS']);
    const seen = await log('section=all', 'Seer');
    expect(seen.length).toBeGreaterThan(20);
    expect(seen.some(row => row.section === 'USERS')).toBe(false);
    expect((await csv('section=all', 'Seer')).split('\r\n')[0]).not.toContain('IP');
    expect((await h.call('Seer', 'GET', '/api/activity?section=USERS')).statusCode).toBe(403);
    const without = await sections('NoStock');
    expect(without).not.toContain('STOCK');
    expect(without).not.toContain('ORDERS');
    expect((await log('section=all', 'NoStock')).filter(row => ['STOCK', 'ORDERS'].includes(row.section))).toEqual([]);
    expect((await h.call('NoStock', 'GET', '/api/activity?section=STOCK')).statusCode).toBe(403);
    expect(await csv('section=all', 'NoStock')).not.toMatch(/,Stock,|,Orders and bills,/);
    expect((await h.call('NoStock', 'GET', `/api/activity/order-trail?number=${numbers.order}`)).statusCode).toBe(403);
    await h.addUser('Empty', 'STORE_KEEPER', { overrides: [['activity.view', 'GRANT']] });
    expect((await h.call('Empty', 'GET', '/api/activity')).statusCode).toBe(403);
  });

  it('people: the names of the branch, no username', async () => {
    const people = await get('/api/activity/people') as Json[];
    expect(people.map(p => p.name)).toContain('Cashier Person');
    expect(Object.keys(people[0]!).sort()).toEqual(['active', 'id', 'name']);
  });
});

describe('filters, search, paging and counts (contract 7, acceptance 6)', () => {
  it('kind and person; the counts equal the rows of every section, and zero is included', async () => {
    const all = await log();
    const counts = await get('/api/activity/counts');
    // Reading writes no audit row, so both see the same rows.
    expect(counts.all).toBe(all.length);
    expect(counts.important).toBe(all.filter(row => row.important).length);
    for (const { section, count } of counts.sections as Json[]) expect([section, count]).toEqual([section, all.filter(row => row.section === section).length]);
    expect(counts.sections.find((x: Json) => x.section === 'ACCOUNTING')).toBeDefined();
    const cancels = await log('section=all&kind=CANCEL');
    expect(cancels.length).toBeGreaterThan(0);
    expect(cancels.every(row => row.kind === 'CANCEL')).toBe(true);
    const cashier = h.users.Cashier!.id;
    expect(await log(`section=all&person=${cashier}`)).toEqual(all.filter(row => row.who?.id === cashier));
    expect((await get(`/api/activity/counts?person=${cashier}`)).all).toBe(all.filter(row => row.who?.id === cashier).length);
  });

  it('pages of 7 give every row once, also when many have the same time', async () => {
    const at = new Date(Date.now() - 1000).toISOString();
    const role = (await h.admin.query('SELECT id FROM app_user WHERE id = $1', [h.users.Owner!.id])).rows[0].id as string;
    await h.admin.query(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, before_data, after_data, occurred_at)
      SELECT gen_random_uuid(), 'branch-main', 'COUNTER', gen_random_uuid(), 'CREATE', $1, 'OWNER', NULL, '{"name":"=Same time","active":true}'::jsonb, $2 FROM generate_series(1, 30)`, [role, at]);
    const [byPage, whole] = [await log('section=MENU', 'Owner', 7), await log('section=MENU')];
    expect(new Set(byPage.map(row => row.id)).size).toBe(byPage.length);
    expect(byPage.map(row => row.id)).toEqual(whole.map(row => row.id));
    expect(whole.filter(row => row.text === 'ne naya counter =Same time banaya')).toHaveLength(30);
  });

  it('search: a number exactly, a name by part (7 days), a phone never; the typed text reaches no audit row', async () => {
    const order = await log(`section=all&search=${numbers.order}`);
    expect(texts(order)).toEqual(expect.arrayContaining([
      `ne order #${numbers.order} banaya, Rs 1,800`, `ne bill #${numbers.bill} dobara print kiya`, `ne order #${numbers.order} ka bill print kiya`,
    ]));
    expect(order.every(row => row.section !== 'MENU')).toBe(true);
    expect(texts(await log(`section=PURCHASES&search=${ids.po}`)).sort()).toEqual([`ne purchase ${ids.po} receive ki`, `ne purchase order ${ids.po} banaya`]);
    expect(texts(await log('section=all&search=ahmed%20raz'))).toContain('ne naya customer Ahmed Raza banaya');
    expect((await log(`section=STOCK&search=${encodeURIComponent(itemName.slice(0, 9))}`)).length).toBeGreaterThanOrEqual(4);
    for (const nothing of [SECRETS.phone, SECRETS.phone.slice(1), '%25', SECRETS.typedPassword, SECRETS.account, encodeURIComponent(SECRETS.address), SECRETS.reference, 'Regular customer', '999999']) {
      expect([nothing, (await log(`section=all&search=${nothing}`)).length]).toEqual([nothing, 0]);
    }
    const long = `from=2026-01-01T00:00:00Z&to=2026-01-20T00:00:00Z`;
    const refused = await h.call('Owner', 'GET', `/api/activity?${long}&search=Ahmed`);
    expect([refused.statusCode, refused.json().error, refused.json().message]).toEqual([400, 'VALIDATION_ERROR', 'Naam se talash 7 din tak']);
    expect((await h.call('Owner', 'GET', `/api/activity?${long}&search=12`)).statusCode).toBe(200);
  });

  it('bad queries are 400, never 500', async () => {
    const from = 'from=2026-12-01T00:00:00Z';
    for (const query of ['x=1', from, `${from}&to=2027-12-30T00:00:00Z`, 'limit=0', 'limit=101', 'cursor=abc', 'section=x', 'kind=OTHER', 'person=1', 'search=%00', 'branch_id=branch-two']) {
      expect([query, (await h.call('Owner', 'GET', `/api/activity?${query}`)).statusCode]).toEqual([query, 400]);
    }
    expect((await h.call('Owner', 'GET', '/api/activity?from=0000-01-01T00:00:00Z&to=0000-01-02T00:00:00Z')).statusCode).toBe(200);
    for (const number of ['', 'x', '1234567890123456']) expect((await h.call('Owner', 'GET', `/api/activity/order-trail?number=${number}`)).statusCode).toBe(400);
  });
});

describe('what leaves the server (contract 5, acceptance 4)', () => {
  it('no phone, email, address, account number, payment reference, typed username or session id in any JSON or CSV', async () => {
    const bodies = [JSON.stringify(await log()), await csv(), JSON.stringify(await get(`/api/activity/order-trail?number=${numbers.order}`))];
    const sessions = (await h.admin.query('SELECT id FROM user_session')).rows.map(r => r.id as string);
    for (const body of bodies) {
      expect(secretsIn(body)).toEqual([]);
      expect(sessions.filter(id => body.includes(id))).toEqual([]);
      expect(body).not.toMatch(/\(hidden\)|Has A Space|raaz|Rs 777/i);
    }
    const phones = (await log('section=CUSTOMERS')).filter(row => row.changes.some((c: Json) => c.label === 'Phone'));
    expect(phones).toHaveLength(2);
    expect(phones[0]!.changes.find((c: Json) => c.label === 'Phone')).toEqual({ label: 'Phone', kind: 'hidden', before: null, after: 'Badla gaya' });
  });

  it('the runtime role reads neither the view nor an insert-only audit table, and changes none; a TEMP table shadows nothing', async () => {
    const client = await h.runtime.connect();
    try {
      const denied = async (sql: string) => {
        await client.query('SAVEPOINT s');
        const code = await client.query(sql).then(() => 'ok', (error: { code: string }) => error.code);
        await client.query('ROLLBACK TO SAVEPOINT s');
        return code;
      };
      await client.query('BEGIN');
      const insertOnly = (await h.admin.query(`SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND relkind IN ('r', 'v')
        AND (relname ~ '_audit$' OR relname = 'activity_log') AND NOT has_table_privilege($2, c.oid, 'SELECT') ORDER BY 1`, [h.schema, h.role])).rows.map(r => r.relname as string);
      expect(insertOnly).toEqual(expect.arrayContaining(['activity_log', 'pos_money_audit', 'pos_order_audit', 'identity_audit', 'stock_movement_audit', 'inventory_audit']));
      for (const table of insertOnly) {
        expect([table, await denied(`SELECT * FROM ${table} LIMIT 1`)]).toEqual([table, '42501']);
        if (table !== 'activity_log') expect([table, await denied(`DELETE FROM ${table}`)]).toEqual([table, '42501']);
      }
      expect(await denied('UPDATE pos_money_audit SET action = action')).toBe('42501');
      for (const fn of [`activity_hide('{}'::jsonb)`, `activity_deal_extras('b', NULL, now(), '{}'::jsonb, '{}'::jsonb)`, `activity_check_range('b', now() - interval '1 day', now(), ARRAY['MENU'])`]) expect(await denied(`SELECT ${fn}`)).toBe('42501');
      const count = async () => (await client.query(`SELECT count(*)::int AS n FROM activity_log_page('branch-main', now() - interval '1 day', now(), ARRAY['MENU'], NULL, NULL, false, NULL, NULL, NULL, NULL, 501)`)).rows[0].n as number;
      const before = await count();
      expect(before).toBeGreaterThan(0);
      await client.query('CREATE TEMP TABLE activity_log (source text) ON COMMIT DROP');
      await client.query('CREATE TEMP TABLE app_user (id uuid, branch_id text) ON COMMIT DROP');
      expect(await count()).toBe(before);
      expect(await denied(`SELECT * FROM activity_log_page('branch-main', now() - interval '40 days', now(), ARRAY['MENU'], NULL, NULL, false, NULL, NULL, NULL, NULL, 10)`)).toBe('22023');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('Order trail (contract 8, acceptance 8)', () => {
  const trail = (number: number | string, who = 'Owner') => get(`/api/activity/order-trail?number=${number}`, who);
  it('one order from start to end: Ready taken back, cancel with approver, discount, unpaid print, payment, reprint', async () => {
    const answer = await trail(numbers.order!);
    expect(answer).toMatchObject({ matched_by: 'ORDER', order: { id: ids.order, order_number: numbers.order, order_type: 'DINE_IN', payment_state: 'PAID' } });
    const kinds = answer.events.map((e: Json) => e.kind) as string[];
    expect(kinds[0]).toBe('ORDER_CREATED');
    for (const kind of ['APPROVAL_REQUESTED', 'CANCELLED', 'DISCOUNT_APPLIED', 'READY_TAKEN_BACK', 'TICKET_READY', 'UNPAID_BILL_PRINTED', 'PAID', 'BILL_REPRINTED']) expect(kinds).toContain(kind);
    expect(kinds.indexOf('READY_TAKEN_BACK')).toBeLessThan(kinds.indexOf('TICKET_READY'));
    expect(kinds.at(-1)).toBe('BILL_REPRINTED');
    const times = answer.events.map((e: Json) => e.at) as string[];
    expect(times).toEqual([...times].sort());
    expect(answer.events.at(-1)).toMatchObject({ by_name: 'Manager Person', details: { copy_no: 1 } });
    expect(answer.events.find((e: Json) => e.kind === 'READY_TAKEN_BACK')).toMatchObject({ by_name: 'Screen Person', department_name: expect.stringMatching(/^Pizza/) });
    const paid = answer.events.find((e: Json) => e.kind === 'PAID');
    expect(answer.order.total).toBe(paid.details.total);
    // The history the POS shows is unchanged and is the same, but for the three kinds.
    const history = await get(`/api/pos/orders/${ids.order}/history`);
    expect(answer.events.filter((e: Json) => !['BILL_REPRINTED', 'READY_BEFORE_TAKE_BACK', 'READY_TAKEN_BACK'].includes(e.kind))).toEqual(history.events);
  });

  it('the order number wins over another order\'s bill number, which is offered; a bill number alone finds its order; unknown is 404', async () => {
    const bills = (await h.admin.query('SELECT b.bill_number::int AS bill, o.order_number::int AS number FROM pos_bill b JOIN pos_order o ON o.id = b.order_id ORDER BY 1')).rows as { bill: number; number: number }[];
    const crossed = bills.find(b => b.bill !== b.number);
    if (crossed) {
      expect(await trail(crossed.bill)).toMatchObject({ matched_by: 'ORDER', bill_match: { order_number: crossed.number }, order: { order_number: crossed.bill } });
    }
    // A bill number no order has: give the bill of the refunded order the number 900.
    await h.admin.query(`ALTER TABLE pos_bill DISABLE TRIGGER USER`);
    await h.admin.query('UPDATE pos_bill SET bill_number = 900 WHERE order_id = $1', [ids.refunded]);
    await h.admin.query(`ALTER TABLE pos_bill ENABLE TRIGGER USER`);
    const answer = await trail('00900');
    expect(answer).toMatchObject({ matched_by: 'BILL', order: { order_number: numbers.refunded } });
    expect(answer.bill_match).toBeUndefined();
    expect(answer.events.map((e: Json) => e.kind)).toEqual(expect.arrayContaining(['REFUNDED', 'CANCELLED']));
    const missing = await h.call('Owner', 'GET', '/api/activity/order-trail?number=999999');
    expect([missing.statusCode, missing.json().error]).toEqual([404, 'POS_ORDER_NOT_FOUND']);
  });

  it('a delivery: charge change, hand-over and Delivered are in it', async () => {
    const area = await h.deliveryAreaFixture('150');
    const order = await f.send('Cashier', { ...f.delivery([ITEM(m.mango.size, 1, '300.00')], '300.00'), ...area.fields });
    await h.ok('Cashier', 'PUT', `/api/pos/orders/${order.id}/delivery-charge`, { delivery_charge: '100', expected_delivery_charge: '150', reason: 'Regular' }, 200);
    const rider = (await post('Manager', '/api/pos/riders', { name: 'Imran Rider', phone: '0300 1112223' })).id as string;
    await post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [order.id], change_amount: '0', confirm_not_ready: true });
    const answer = await trail(order.order_number);
    expect(answer.events.map((e: Json) => e.kind)).toEqual(expect.arrayContaining(['ORDER_CREATED', 'DELIVERY_CHARGE_CHANGED', 'RIDER_HANDOVER']));
    expect(texts(await log(`section=ORDERS&search=${order.order_number}`))).toEqual(expect.arrayContaining([
      `ne order #${order.order_number} ka delivery charge badla`, `ne rider Imran Rider ko order #${order.order_number} diya`,
    ]));
  });
});

describe('after the first review: true words, whole numbers, own rights (contract 4, 5, 6, 8)', () => {
  const newRows = async (work: () => Promise<unknown>, query = 'section=all') => {
    const seen = new Set((await log(query)).map(row => row.id));
    await work();
    return (await log(query)).filter(row => !seen.has(row.id));
  };

  it('a cancel with an order discount: the cancelled amount, never called the change of the bill', async () => {
    const order = await f.send('Cashier', f.dineIn([ITEM(m.burger, 2, '1800.00'), ITEM(m.pepsi.size, 1, '100.00')], '1900.00'));
    await post('Manager', `/api/pos/orders/${order.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Dost', expected_amount: '190' });
    const before = Number((await get(`/api/pos/orders/${order.id}`)).grand_total);
    const [row] = await newRows(() => post('Manager', `/api/pos/orders/${order.id}/cancellations`,
      { scope: 'LINES', lines: [{ line_id: order.lines.find((l: Json) => l.menu_item_size_id === m.burger).id, quantity: 1 }], reason: 'Nahi chahiye', expected_amount: '900' }), 'section=ORDERS&kind=CANCEL');
    expect(before - Number((await get(`/api/pos/orders/${order.id}`)).grand_total)).toBe(810);
    expect(changes(row)!.at(-1)).toEqual(['Cancel ki raqam', null, 'Rs 900']);
    expect(JSON.stringify(row)).not.toContain('Bill');
    const due = (await get(`/api/pos/orders/${order.id}`)).grand_total as string;
    expect((await f.payLater('Cashier', order.id, f.payment(due, [f.cash(due)]))).statusCode).toBe(201);
  });

  it('a refund with a cancel names the cancelled items', async () => {
    const [refund] = (await log('section=important')).filter(row => row.text === `ne order #${numbers.refunded} ke Rs 300 wapas kiye`);
    expect(changes(refund)).toContainEqual(['Cancel', null, expect.stringMatching(/^1 × Mango/)]);
  });

  it('the extra price of a deal choice: one row in Khaas kaam with old and new; without a new price it is an ordinary row', async () => {
    const parts = (extra: string, label = 'Drink') => ({ parts: [
      { id: m.deal.pizzaPart, label: 'Pizza', quantity: 1, kind: 'FIXED', options: [{ size_id: m.pizza.medium, extra_price: '0' }] },
      { id: m.deal.drinkPart, label, quantity: 2, kind: 'CHOICE', options: [{ size_id: m.pepsi.size, extra_price: extra }, { size_id: m.sevenUp.size, extra_price: '0' }] }] });
    const save = (body: Json) => () => h.ok('Owner', 'PUT', `/api/pos/menu/items/${m.deal.id}/deal-parts`, body, 200);
    const priced = await newRows(save(parts('75')));
    expect(priced).toHaveLength(1);
    expect(priced[0]).toMatchObject({ section: 'MENU', kind: 'CHANGE', important: true, text: expect.stringMatching(/^ne deal .* ke extra ki qeemat badli$/) });
    expect(changes(priced[0])).toEqual([[expect.stringMatching(/^Drink: Pepsi.* · Extra$/), 'Rs 0', 'Rs 75']]);
    expect((await log('section=important')).filter(row => row.id === priced[0]!.id)).toHaveLength(1);
    const renamed = await newRows(save(parts('75', 'Cold drink')));
    expect(renamed).toHaveLength(1);
    expect(renamed[0]).toMatchObject({ important: false, text: expect.stringMatching(/ke hisse badle$/) });
    // The same amount written differently is no new price.
    const same = await newRows(save(parts('75.00', 'Drink')));
    expect(same.filter(row => row.important)).toEqual([]);
  });

  it('a deal extra is followed by product, not by row: a part sent without its id, a choice taken out and put back; an extra that comes or goes is told', async () => {
    const pizza = { id: m.deal.pizzaPart, label: 'Pizza', quantity: 1, kind: 'FIXED', options: [{ size_id: m.pizza.medium, extra_price: '0' }] };
    const url = `/api/pos/menu/items/${m.deal.id}`;
    let drink: string | undefined;
    const save = async (pepsi: string | null) => {
      const options = [...(pepsi === null ? [] : [{ size_id: m.pepsi.size, extra_price: pepsi }]), { size_id: m.sevenUp.size, extra_price: '0' }, { size_id: m.mango.size, extra_price: '0' }];
      const rows = await newRows(() => h.ok('Owner', 'PUT', `${url}/deal-parts`, { parts: [pizza, { ...(drink ? { id: drink } : {}), label: 'Drink', quantity: 2, kind: 'CHOICE', options }] }, 200));
      drink = (await get(url)).deal_parts.find((part: Json) => part.label === 'Drink').id;
      expect(rows).toHaveLength(1);
      return rows[0]!;
    };
    const extra = (row: Json) => row.changes.filter((c: Json) => /Extra$/.test(c.label)).map((c: Json) => [c.before, c.after]);
    // The part has no id: its rows are all new, the price of Pepsi went from 75 to 10.
    const anew = await save('10');
    expect(anew).toMatchObject({ important: true, text: expect.stringMatching(/ke extra ki qeemat badli$/) });
    expect(extra(anew)).toEqual([['Rs 75', 'Rs 10']]);
    const out = await save(null);
    expect(out).toMatchObject({ important: false, text: expect.stringMatching(/ke hisse badle$/) });
    expect(extra(out)).toEqual([['Rs 10', 'Nikal diya']]);
    const back = await save('90');
    expect(back.important).toBe(true);
    expect(extra(back)).toEqual([['Rs 10', 'Rs 90']]);
    await save(null);
    const again = await save('90');
    expect(again.important).toBe(false);
    expect(extra(again)).toEqual([[null, 'Rs 90']]);
  });

  it('an allergy and a preference never leave the server, only that they changed; the limits of the customer lists have their words', async () => {
    const secret = { allergy: 'Moongphali khatarnak', preference: 'Mirch bilkul nahi' };
    let id = '';
    const made = await newRows(async () => { id = (await post('Manager', '/api/pos/customers', { name: 'Nasreen', phone: '0321 4440001', credit_allowed: false, credit_limit: '0', ...secret })).id; });
    expect(made).toHaveLength(1);
    const [changed] = await newRows(() => h.ok('Manager', 'PATCH', `/api/pos/customers/${id}`, { allergy: 'Doodh khatarnak', preference: null, credit_allowed: true, credit_limit: '700' }, 200));
    expect(changes(changed)).toEqual(expect.arrayContaining([['Allergy', null, 'Badla gaya'], ['Pasand', null, 'Badla gaya'], ['Udhaar ki had', 'Rs 0', 'Rs 700']]));
    const body = JSON.stringify(await log()) + await csv();
    for (const word of ['Moongphali', 'khatarnak', 'Mirch bilkul', 'Doodh']) {
      expect([word, body.includes(word)]).toEqual([word, false]);
      expect([word, (await log(`section=all&search=${encodeURIComponent(word)}`)).length]).toEqual([word, 0]);
    }
    const raw = await h.admin.query(`SELECT l.before_data::text || l.after_data::text AS t FROM activity_log_page('branch-main', now() - interval '1 day', now() + interval '1 minute', ARRAY['CUSTOMERS'], NULL, NULL, false, NULL, NULL, NULL, NULL, 501) l`);
    expect(raw.rows.some(row => /khatarnak|Mirch/.test(row.t ?? ''))).toBe(false);
    const [limits] = await newRows(() => h.ok('Owner', 'PATCH', '/api/pos/customer-list-settings', { crm_new_days: 45, crm_top_count: 30 }, 200));
    expect(limits).toMatchObject({ section: 'ORDERS', text: 'ne POS ki setting badli' });
    expect(changes(limits)).toEqual([['Naye customer, din', '30', '45'], ['Zyada khareedne wale, tadaad', expect.any(String), '30']]);
  });

  it('the preparation time of an item: on its own, in a bulk edit, and taken away', async () => {
    const item = (await h.admin.query('SELECT menu_item_id AS id FROM menu_item_size WHERE id = $1', [m.mango.size])).rows[0].id as string;
    const label = 'Tayyari ka waqt (minute)';
    const [own] = await newRows(() => h.ok('Manager', 'PATCH', `/api/pos/menu/items/${item}`, { prep_minutes: 12 }, 200));
    expect(changes(own)).toEqual([[label, null, '12']]);
    const bulk = (value: number | null, expected: number | null, price: [string, string]) => newRows(() => h.ok('Manager', 'POST', '/api/pos/menu/bulk', { cells: [
      { target: 'ITEM', id: item, field: 'prep_minutes', value, expected }, { target: 'SIZE', id: m.mango.size, field: 'price', value: price[0], expected: price[1] }] }, 200));
    const both = await bulk(15, 12, ['310', '300.00']);
    expect(both).toHaveLength(2);
    expect(changes(both.find(row => !row.important))).toEqual([[expect.stringContaining(label), '12', '15']]);
    const gone = await bulk(null, 15, ['300', '310.00']);
    expect(changes(gone.find(row => !row.important))).toEqual([[expect.stringContaining(label), '15', 'Khali']]);
  });

  it('a name search takes no place for records the login may not see', async () => {
    const name = 'Zafran';
    const item = await post('Owner', '/api/inventory/items', { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
    await h.admin.query(`INSERT INTO pos_customer (id, branch_id, name, phone, credit_allowed, credit_limit, created_by, updated_by)
      SELECT gen_random_uuid(), 'branch-main', $1 || g, '0345' || lpad(g::text, 7, '0'), false, 0, $2, $2 FROM generate_series(1, 60) g`, [name, h.users.Owner!.id]);
    await h.addUser('NoCustomers', 'MANAGER', { overrides: [['activity.view', 'GRANT'], ['customer.view', 'DENY']] });
    expect(texts(await log(`section=all&search=${name}`, 'NoCustomers'))).toEqual([expect.stringContaining(item.item_name)]);
  });

  it('a bulk edit of prices only is one row; with another field the second row has only that field', async () => {
    const cell = (field: string, value: unknown, expected: unknown, target = 'SIZE', id = m.mango.size) => ({ target, id, field, value, expected });
    const bulk = (cells: Json[]) => () => h.ok('Manager', 'POST', '/api/pos/menu/bulk', { cells }, 200);
    const priced = await newRows(bulk([cell('price', '333', '300.00')]));
    expect(priced.map(row => [row.important, row.changes.length])).toEqual([[true, 1]]);
    const mango = (await h.admin.query('SELECT i.id, i.name FROM menu_item i JOIN menu_item_size s ON s.menu_item_id = i.id WHERE s.id = $1', [m.mango.size])).rows[0] as { id: string; name: string };
    const both = await newRows(bulk([cell('price', '300', '333.00'), cell('name', `${mango.name} x`, mango.name, 'ITEM', mango.id)]));
    expect(both.map(row => row.important).sort()).toEqual([false, true]);
    expect(both.find(row => !row.important)).toMatchObject({ text: 'ne menu mein 1 cheezein ek saath badli', changes: [{ before: mango.name, after: `${mango.name} x` }], more_changes: 0 });
  });

  it('25 lines: an adjustment shows 10 items and says 15 more, a count 20 differences and 5 more, also in the CSV', async () => {
    const store = (await post('Owner', '/api/inventory/locations', { name: uniq('Bara store'), location_type: 'STORE' })).id as string;
    const items: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      const item = await post('Owner', '/api/inventory/items', { item_name: uniq(`Cheez ${i}`), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
      items.push(item.id);
      await post('Owner', '/api/inventory/stock/opening', { item_id: item.id, location_id: store, quantity: '10' });
    }
    const reason = (await get('/api/inventory/stock-adjustments/reasons') as Json[]).find(r => r.name === 'Ginti mein kam nikla')!.id;
    const [adjusted] = await newRows(() => post('Manager', '/api/inventory/stock-adjustments', { location_id: store, lines: items.map(id => ({ item_id: id, direction: 'DOWN', quantity: '1', reason_id: reason })) }));
    expect(adjusted).toMatchObject({ text: 'ne 25 items ka stock adjust kiya', more_changes: 15 });
    expect(adjusted!.changes).toHaveLength(20);
    const count = await post('Keeper', '/api/inventory/counts', { location_id: store, count_type: 'SURPRISE', item_ids: items });
    await h.ok('Keeper', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: count.lines.map((l: Json) => ({ line_id: l.id, counted_quantity: '5' })) }, 200);
    await h.ok('Keeper', 'POST', `/api/inventory/counts/${count.id}/submit`, {}, 200);
    const why = (await get('/api/inventory/counts/reasons') as Json[]).find(r => r.name === 'Ginti ki ghalti')!.id;
    const [posted] = await newRows(() => h.ok('Manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1, reasons: count.lines.map((l: Json) => ({ line_id: l.id, reason_id: why })) }, 200));
    expect(posted!.changes.filter((c: Json) => c.after === '4 KG kam')).toHaveLength(20);
    expect(posted!.more_changes).toBe(5);
    const file = await csv('section=STOCK');
    expect(file.split('\r\n').find(line => line.includes('ne 25 items ka stock adjust kiya'))).toMatch(/aur 15/);
    expect(file.split('\r\n').find(line => line.includes(posted!.text))).toMatch(/aur 5/);
  });

  it('the trail shows the Ready that was taken back, with its time, then the take-back, then the Ready that stands', async () => {
    const answer = await get(`/api/activity/order-trail?number=${numbers.order}`);
    const kitchen = answer.events.filter((e: Json) => ['READY_BEFORE_TAKE_BACK', 'READY_TAKEN_BACK', 'TICKET_READY'].includes(e.kind)) as Json[];
    expect(kitchen.map(e => e.kind)).toEqual(['READY_BEFORE_TAKE_BACK', 'READY_TAKEN_BACK', 'TICKET_READY']);
    expect(kitchen[0]).toMatchObject({ by_name: 'Screen Person', department_name: expect.stringMatching(/^Pizza/), details: { batch_no: 1, lines: [{ item_name: expect.stringMatching(/^Burger/) }] } });
    expect(kitchen[1]!.details.lines).toEqual(kitchen[0]!.details.lines);
    const recorded = (await h.admin.query(`SELECT to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM kds_ticket_audit WHERE order_id = $1 AND action = 'READY' ORDER BY occurred_at LIMIT 1`, [ids.order])).rows[0].at;
    expect(kitchen[0]!.at).toBe(recorded);
  });

  it('every view code blocked: the rows it guards are nowhere (list, counts, search, CSV), all others stay', async () => {
    // One real action of each kind that the first actions did not do.
    const tomorrow = new Date(Date.now() + 29 * 3_600_000).toISOString().slice(0, 10);
    await post('Manager', '/api/pos/complaints', { order_id: ids.order, category: 'FOOD_QUALITY', priority: 'HIGH', received_via: 'PHONE', subject: 'Thanda tha' });
    await post('Manager', '/api/pos/bookings', { date: tomorrow, time: '20:00', stay_minutes: 60, guests: 4, guest_name: 'Bilal', guest_phone: '0300 9998887', kind: 'REGULAR', table_ids: [] });
    await post('Manager', '/api/pos/riders', { name: 'Kashif Rider', phone: '0300 1112224' });
    await post('Owner', `/api/inventory/supplier-balances/${ids.supplier}/opening`, { side: 'WE_OWE', amount: '1000', as_of_date: today, expected_version: 0 });
    await post('Owner', '/api/inventory/recipe-groups', { name: uniq('Gravy') });
    const place = async (location_type: string) => (await post('Owner', '/api/inventory/locations', { name: uniq(location_type), location_type })).id as string;
    const [a, b, kitchen] = [await place('STORE'), await place('STORE'), await place('KITCHEN')];
    await post('Owner', '/api/inventory/stock/opening', { item_id: ids.item, location_id: a, quantity: '9' });
    await post('Manager', '/api/inventory/transfers', { from_location_id: a, to_location_id: b, lines: [{ item_id: ids.item, quantity: '1' }] });
    await post('Owner', '/api/inventory/requisitions', { kitchen_location_id: kitchen, lines: [{ item_id: ids.item, quantity: '1' }] });
    await post('Manager', '/api/inventory/wastage', { kind: 'RAW', location_id: a, item_id: ids.item, quantity: '1', reason: 'SPOILED', note: 'Kharab' });
    const all = await log();
    // code -> the rows that must go with it.
    const GUARDED: [string, (row: Json) => boolean][] = [
      ['count.view', row => /ginti/.test(row.text)],
      ['count.finalise', row => /^ne ginti .* final ki$/.test(row.text)],
      ['supplier.price.view', row => /supplier rate/.test(row.text)],
      ['po.view', row => /purchase order/.test(row.text)],
      ['receipt.view', row => /receive ki$/.test(row.text) && row.section === 'PURCHASES'],
      ['supplier.payment.view', row => row.section === 'PURCHASES'],
      ['purchase.view', row => row.section === 'PURCHASES'],
      ['menu.price', row => /ki qeemat badli$/.test(row.text)],
      ['pos.rider.view', row => /rider/.test(row.text) && row.section === 'ORDERS'],
      ['pos.refund.approve', row => /ijazat mangi|darkhwast/.test(row.text) && row.section === 'ORDERS'],
      ['complaint.view', row => /shikayat/.test(row.text)],
      ['booking.view', row => /booking/.test(row.text)],
      ['supplier.balance.view', row => /purana hisaab/.test(row.text)],
      ['recipe.view', row => /recipe/.test(row.text)],
      ['transfer.view', row => /transfer/.test(row.text)],
      ['requisition.view', row => /kitchen demand/.test(row.text)],
      ['wastage.view', row => /wastage/.test(row.text)],
      ['brand.view', row => /brand/.test(row.text)],
      ['stock.view', row => row.section === 'STOCK'],
      ['customer.view', row => row.section === 'CUSTOMERS' || (/ijazat mangi|darkhwast/.test(row.text) && row.section === 'ORDERS')],
      ['pos.shift.manage', row => row.section === 'SHIFTS'],
      ['menu.view', row => row.section === 'MENU'],
      ['pos.order.view', row => row.section === 'ORDERS'],
    ];
    await h.addUser('Full', 'MANAGER', { overrides: [['activity.view', 'GRANT']] });
    const full = await log('section=all', 'Full');
    for (const [index, [code, gone]] of GUARDED.entries()) {
      const who = `Blocked${index}`;
      await h.addUser(who, 'MANAGER', { overrides: [['activity.view', 'GRANT'], [code, 'DENY']] });
      const rows = await log('section=all', who);
      expect([code, full.filter(gone).length]).not.toEqual([code, 0]);
      expect([code, rows.filter(gone).map(row => row.text)]).toEqual([code, []]);
      const counts = await get('/api/activity/counts', who);
      expect([code, counts.all, counts.important]).toEqual([code, rows.length, rows.filter(row => row.important).length]);
      for (const { section, count } of counts.sections as Json[]) expect([code, section, count]).toEqual([code, section, rows.filter(row => row.section === section).length]);
      const lost = full.find(gone)!;
      expect([code, (await csv('section=all', who)).includes(`,${lost.text},`)]).toEqual([code, false]);
    }
    // Only what the code guards is gone, not the section around it.
    const texts4 = (await log('section=STOCK', 'Blocked1')).map(row => row.text);
    expect(texts4).toEqual(full.filter(row => row.section === 'STOCK' && !/final ki$/.test(row.text)).map(row => row.text));
    expect(await log(`section=PURCHASES&search=${ids.po}`, 'Blocked3')).toHaveLength(1);
    expect(all.length).toBeGreaterThan(full.length);
  });

  it('a menu viewer without a right on menu changes has no Menu section', async () => {
    await h.addUser('Viewer', 'CASHIER', { overrides: [['activity.view', 'GRANT']] });
    expect((await get('/api/activity/counts', 'Viewer')).sections.map((x: Json) => x.section)).not.toContain('MENU');
    expect((await h.call('Viewer', 'GET', '/api/activity?section=MENU')).statusCode).toBe(403);
  });
});

describe('another branch (acceptance 3)', () => {
  it('its rows, names, people, orders and searches never cross', async () => {
    const branch = 'branch-two';
    await h.addUser('Other', 'OWNER', { branch });
    const secret = uniq('Doosri branch');
    const customer = await post('Other', '/api/pos/customers', { name: secret, phone: '0333 5556667', credit_allowed: false, credit_limit: '0' });
    const mine = JSON.stringify([await log(), await get('/api/activity/people'), await get('/api/activity/counts')]) + await csv();
    expect(mine).not.toContain(secret);
    expect(mine).not.toContain('Other Person');
    expect(await log(`section=all&search=${encodeURIComponent(secret)}`)).toEqual([]);
    const theirs = await log('section=all', 'Other');
    expect(theirs.length).toBeGreaterThan(0);
    expect(new Set(theirs.map(row => row.who?.name))).toEqual(new Set(['Other Person']));
    expect(theirs.map(row => row.text)).toContain(`ne naya customer ${secret} banaya`);
    expect(await get('/api/activity/people', 'Other')).toEqual([{ id: h.users.Other!.id, name: 'Other Person', active: true }]);
    expect((await h.call('Other', 'GET', `/api/activity/order-trail?number=${numbers.order}`)).statusCode).toBe(404);
    expect(await log(`section=all&search=${numbers.order}`, 'Other')).toEqual([]);
    expect(await log(`section=all&search=Ahmed`, 'Other')).toEqual([]);
    expect(customer.id).toBeTruthy();
    // With a second branch, a login that names nobody belongs to no one (contract 6).
    expect(texts(await log('section=USERS'))).not.toContain('Na-maloom naam se login ki koshish');
  });
});

describe('the day close and the CSV (acceptance 2, 7)', () => {
  it('the day close is Khaas kaam, with the shifts and the cash of the day; the approval of an own payment is no row', async () => {
    for (const { id } of (await h.admin.query(`SELECT id FROM pos_order WHERE branch_id = 'branch-main' AND kitchen_status <> 'DONE'`)).rows) {
      await h.ok('Owner', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    }
    await f.closeOwnShift('Manager');
    const shift = await f.currentShift('Cashier');
    const expected = shift.figures.expected_cash as string;
    await h.ok('Cashier', 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: String(Number(expected) - 150), expected_cash: expected, note: 'Kam nikla' }, 200);
    const day = (await get('/api/pos/start')).day.id as string;
    const first = await h.call('Manager', 'POST', `/api/pos/days/${day}/close`, {});
    if (first.statusCode !== 200) await h.ok('Manager', 'POST', `/api/pos/days/${day}/close`, { riders_out_confirm: first.json().blockers?.riders_out?.confirm }, 200);
    const [row] = await log('section=SHIFTS&kind=DECIDE');
    expect(row).toMatchObject({ important: true, where: '2 shift, Rs 150 cash kam', who: { name: 'Manager Person' } });
    expect(row!.text).toMatch(/^ne din band kiya, \d+ \w{3} \d{4}$/);
    expect(changes(row)!.map((c: string[]) => c[0]).slice(0, 3)).toEqual(['Cash hona chahiye', 'Cash mila', 'Farq']);
    expect(changes(row)![2]).toEqual(['Farq', null, 'Rs 150 kam']);
  });

  it('CSV: the same sentences as the screen in the same order, guarded, at most 5,000 rows', async () => {
    const rows = await log();
    const body = (await csv()).replace('\ufeff', '');
    const lines = body.split('\r\n');
    expect(lines[0]).toBe('Time,Who,Role,Section,Kind,What,Where,Details,IP');
    let at = 0;
    for (const text of texts(rows)) {
      const found = body.indexOf(text.replaceAll('"', '""'), at);
      expect({ text, found: found >= at }).toEqual({ text, found: true });
      at = found + 1;
    }
    expect((await h.ok('Owner', 'GET', '/api/activity/export.csv?section=MENU')).headers['content-type']).toContain('text/csv');
    const from = '2026-03-01T00:00:00Z';
    const fill = (n: number) => h.admin.query(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, before_data, after_data, occurred_at)
      SELECT gen_random_uuid(), 'branch-main', 'COUNTER', gen_random_uuid(), 'CREATE', $1, 'OWNER', NULL, '{"name":"X","active":true}'::jsonb, $2::timestamptz + make_interval(secs => (g / 3)) FROM generate_series(1, $3::int) g`,
    [h.users.Owner!.id, from, n]);
    await fill(5000);
    const range = `section=MENU&from=${from}&to=2026-03-10T00:00:00Z`;
    expect((await csv(range)).split('\r\n')).toHaveLength(5002);
    await fill(1);
    const refused = await h.call('Owner', 'GET', `/api/activity/export.csv?${range}`);
    expect([refused.statusCode, refused.json().error, refused.json().max_rows]).toEqual([400, 'ACTIVITY_EXPORT_TOO_LARGE', 5000]);
    expect((await h.call('Owner', 'GET', '/api/activity/export.csv?limit=5')).statusCode).toBe(400);
  });
});

describe('the sources and the field map (contract 3, acceptance 5)', () => {
  /** Every audit-like table of the ERP: read by the view, or left out for the reason in the contract. */
  const IN_VIEW = ['acc_audit', 'brand_audit', 'goods_receipt_audit', 'identity_audit', 'inventory_audit', 'inventory_setting_audit', 'item_category_audit', 'menu_audit',
    'menu_recipe_audit', 'pack_variant_audit', 'pos_booking_event', 'pos_complaint_event', 'pos_follow_up_event', 'pos_money_audit', 'pos_order_audit', 'production_audit', 'purchase_demand_audit',
    'purchase_order_audit', 'purchase_record_audit', 'purchase_return_audit', 'recipe_group_audit', 'repeat_order_audit', 'staff_audit', 'stock_adjustment_reason_audit', 'stock_count_audit',
    'stock_count_setup_audit', 'stock_location_audit', 'stock_movement_audit', 'stock_requisition_audit', 'stock_transfer_audit', 'supplier_audit', 'supplier_ledger_audit',
    'supplier_price_audit', 'uom_audit', 'wastage_audit'];
  const LEFT_OUT = ['data_change', 'item_cost_history', 'kds_ticket_audit', 'menu_price_history', 'outbox_event', 'pos_delivery_charge_change', 'role_permission_change',
    'supplier_cheque_event', 'user_session_refresh_history'];

  it('no audit, event, change or history table is unknown to the activity log', async () => {
    const tables = (await h.admin.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE'
      AND table_name ~ '(_audit|_event|_change|_history)$' ORDER BY 1`, [h.schema])).rows.map(r => r.table_name as string);
    expect(tables).toEqual([...IN_VIEW, ...LEFT_OUT].sort());
    const definition = (await h.admin.query(`SELECT pg_get_viewdef(format('%I.activity_log', $1::text)::regclass) AS sql`, [h.schema])).rows[0].sql as string;
    for (const table of IN_VIEW) expect([table, new RegExp(`\\b${table}\\b`).test(definition)]).toEqual([table, true]);
    for (const table of LEFT_OUT) expect([table, new RegExp(`\\b${table}\\b`).test(definition)]).toEqual([table, false]);
  });

  it('the field map has exactly the actions the database accepts and the view shows', async () => {
    const constraint = async (table: string) => (await h.admin.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype = 'c' AND conrelid = format('%I.%I', $1::text, $2::text)::regclass`,
      [h.schema, table])).rows.map(r => r.def as string);
    /** The values of the simple list check on a column. */
    const listOf = async (table: string, column: string) => {
      const def = (await constraint(table)).find(d => new RegExp(`^CHECK \\(\\(${column} = (ANY \\(ARRAY\\[[^\\]]*\\]\\)|'[^']*'(::text)?)\\)\\)$`).test(d));
      if (!def) throw new Error(`${table}.${column}: no list check`);
      return [...def.matchAll(/'([A-Z_]+)'/g)].map(x => x[1]!);
    };
    const accepted = new Set<string>();
    const add = (entity: string, actions: string[], out: string[] = []) => { for (const action of actions) if (!out.includes(action)) accepted.add(`${entity} ${action}`); };
    // One entity per table: the name the view gives it, and the actions it leaves out (contract 3).
    const SINGLE: [string, string, string[]][] = [['acc_audit', 'ACCOUNTS', []], ['brand_audit', 'BRAND', []], ['goods_receipt_audit', 'GOODS_RECEIPT', []], ['inventory_audit', 'STOCK_ITEM', []],
      ['item_category_audit', 'ITEM_CATEGORY', []], ['menu_recipe_audit', 'RECIPE', []], ['pack_variant_audit', 'PACK', []], ['pos_booking_event', 'BOOKING', []], ['pos_follow_up_event', 'FOLLOW_UP_CALL', []], ['production_audit', 'PRODUCTION', []],
      ['purchase_demand_audit', 'PURCHASE_DEMAND', []], ['purchase_order_audit', 'PURCHASE_ORDER', ['RECEIPT']], ['purchase_record_audit', 'PURCHASE', []], ['purchase_return_audit', 'PURCHASE_RETURN', []],
      ['recipe_group_audit', 'RECIPE_GROUP', []], ['repeat_order_audit', 'REPEATING_ORDER', []], ['stock_adjustment_reason_audit', 'ADJUSTMENT_REASON', ['SEED']],
      ['stock_count_audit', 'STOCK_COUNT', ['ADD_LINES', 'SAVE', 'SET_REASONS']], ['stock_location_audit', 'LOCATION', []], ['stock_requisition_audit', 'KITCHEN_DEMAND', ['SEND', 'TRANSFER_CANCELLED']],
      ['stock_transfer_audit', 'STOCK_TRANSFER', []], ['supplier_audit', 'SUPPLIER', []], ['supplier_ledger_audit', 'SUPPLIER_LEDGER', ['PAYMENT_PART']], ['supplier_price_audit', 'SUPPLIER_PRICE', []],
      ['uom_audit', 'UOM', []], ['wastage_audit', 'WASTAGE', []]];
    for (const [table, entity, out] of SINGLE) add(entity, await listOf(table, 'action'), out);
    add('LOGIN', await listOf('identity_audit', 'event_type'), ['REFRESH_GRACE_USED', 'STATION_ACCESS_REFUSED', 'APPROVER_VERIFIED']);
    for (const entity of await listOf('stock_count_setup_audit', 'entity_type')) add(`COUNT_${entity}`, ['CREATE', 'UPDATE']);
    for (const entity of await listOf('menu_audit', 'entity_type')) {
      add(entity, entity === 'PRICES' ? ['PRICE_CHANGE'] : entity === 'IMPORT' ? ['IMPORT'] : ['SIZE_LINK', 'CATEGORY_ORDER', 'BULK_EDIT'].includes(entity) ? ['UPDATE'] : ['CREATE', 'UPDATE']);
    }
    // pos_money_audit and pos_order_audit check the actions of each entity in one CASE.
    const cases = async (table: string) => {
      const def = (await constraint(table)).find(d => d.includes('CASE entity_type'))!;
      const named = new Map([...def.matchAll(/WHEN '([A-Z_]+)'(?:::text)? THEN \(action = (ANY \(ARRAY\[[^\]]*\]\)|'[A-Z_]+')/g)].map(x => [x[1]!, [...x[2]!.matchAll(/'([A-Z_]+)'/g)].map(y => y[1]!)]));
      const rest = [...(/ELSE (.*)/s.exec(def)![1]!).matchAll(/'([A-Z_]+)'/g)].map(x => x[1]!);
      return new Map((await listOf(table, 'entity_type')).map(entity => [entity, named.get(entity) ?? rest]));
    };
    for (const [entity, actions] of await cases('pos_order_audit')) add(entity, actions, ['DONE']);
    for (const [entity, actions] of await cases('pos_money_audit')) {
      add(entity, actions, ['STALE', 'RIDER_PLAN', 'CLOSE_RIDERS_OUT', ...(entity === 'APPROVAL_REQUEST' ? ['APPROVE'] : [])]);
    }
    // Mahir 11.5: a position is only created and changed.
    for (const entity of await listOf('staff_audit', 'entity_type')) add(entity, entity === 'STAFF' ? await listOf('staff_audit', 'action') : ['CREATE', 'UPDATE']);
    // Entities and actions the view makes itself.
    add('ITEM', ['DEAL_PRICE']);
    add('COMPLAINT', ['CREATE', 'UPDATE']); add('STOCK_ADJUSTMENT', ['CREATE', 'APPROVED', 'REJECTED']); add('STOCK_MOVEMENT', ['OPENING', 'ADJUSTMENT']); add('STOCK_SETTING', ['UPDATE']);
    expect([...FIELD_MAP.keys()].sort()).toEqual([...accepted].sort());
  });
});

describe('the migration (acceptance 9)', () => {
  const MIGRATION = '202612310790_activity_log_read';
  const functions = () => h.count(`SELECT count(*) AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname LIKE 'activity\\_%'`, [h.schema]);
  it('a second run is a no-op; the Down is refused while the code is held; Down and Up bring the same rows back', async () => {
    const applied = () => h.count('SELECT count(*) AS n FROM pgmigrations');
    const before = await applied();
    await runAuthoritativeMigrate(URL_DB, h.schema);
    expect(await applied()).toBe(before);
    const rows = await log('section=important');
    // 202612310860 rightly refuses its own Down once lines are priced at the average or default rate; this test is about 11.1's Down, so
    // the test's own lines get an old source first (no row is removed: the log must come back the same).
    await h.admin.query(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE wastage_line SET rate_source = 'PURCHASE' WHERE rate_source IN ('AVERAGE', 'DEFAULT');
      UPDATE production_batch_line SET rate_source = 'PURCHASE' WHERE rate_source IN ('AVERAGE', 'DEFAULT'); COMMIT`);
    await runAuthoritativeMigrateDownTo(URL_DB, h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(URL_DB, h.schema)).rejects.toThrow(/Rollback of slice 11\.1 refused/);
    expect(await functions()).toBe(6);
    await h.admin.query(`DELETE FROM user_permission_override WHERE permission_code = 'activity.view'`);
    await runAuthoritativeMigrateDown(URL_DB, h.schema);
    expect(await functions()).toBe(0);
    await runAuthoritativeMigrate(URL_DB, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await functions()).toBe(6);
    expect(await log('section=important')).toEqual(rows);
  });
});
