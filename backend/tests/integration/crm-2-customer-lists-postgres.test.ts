import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * CRM-2, the automatic customer lists, their limits, allergy and preference, on real PostgreSQL
 * (docs/engineering/crm-2-customer-lists-contract.md, AC-1 to AC-10 and AC-12). Orders, bills, refunds and cancellations go through the
 * real routes; only the time of an order is moved by the schema owner. No other customer exists in the branch.
 */
const h = createHarness('crm2');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Well clear of the edge, whatever the run takes. */
const MARGIN = 10 * 60_000;
const LISTS = '/api/pos/customer-lists';
const SETTINGS = '/api/pos/customer-list-settings';
const START = { crm_new_days: 30, crm_regular_days: 30, crm_regular_orders: 4, crm_not_seen_days: 30, crm_lost_days: 60, crm_top_days: 90, crm_top_count: 50, crm_complaint_days: 90 };
const CODES = ['NEW', 'REGULAR', 'NOT_SEEN', 'LOST', 'TOP', 'CREDIT', 'COMPLAINT'] as const;

const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const status = async (who: string, method: 'GET' | 'PATCH' | 'POST', url: string, body?: unknown) => {
  const response = await h.call(who, method, url, body);
  return [response.statusCode, response.json().error];
};
const customer = (name: string, extra: Json = {}) => f.customer({ credit_allowed: false, credit_limit: '0', name, ...extra }) as Promise<Json>;
const idem = () => ({ 'idempotency-key': key() });
const setLimits = async (body: Json) => (await h.ok('Manager', 'PATCH', SETTINGS, body)).json();
const audits = async (table: string, entity: string, id: string | null) => (await h.admin.query(
  `SELECT action, before_data, after_data FROM ${table} WHERE entity_type = $1 AND entity_id IS NOT DISTINCT FROM $2 ORDER BY occurred_at, id`, [entity, id])).rows as Json[];

/** The names on a list over all its pages, two rows a page. */
async function names(code: string, query = '', who = 'Manager'): Promise<string[]> {
  const found: string[] = [];
  let cursor: string | undefined;
  do {
    const response = await h.ok(who, 'GET', `/api/pos/customers?list=${code}&figures=true&limit=2${query}${cursor ? `&cursor=${cursor}` : ''}`);
    found.push(...(response.json() as Json[]).map(row => row.name));
    cursor = response.headers['x-next-cursor'] as string | undefined;
  } while (cursor);
  return found;
}
const counts = async (who = 'Manager') => (await get(who, LISTS) as Json).counts as Record<string, number | null>;

async function move(order: Json, ago: number) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query('UPDATE pos_order SET created_at = $2 WHERE id = $1', [order.id, new Date(Date.now() - ago)]);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}
const cart = (id: string) => f.takeaway(f.burger(), '850.00', m.counter2, { customer_id: id });
/** An unpaid order written `ago`. */
async function order(who: Json, ago: number): Promise<Json> {
  const made = await f.send('Manager', cart(who.id));
  await move(made, ago);
  return made;
}
/** A paid order (850) written `ago`; the bill itself is always paid now. */
async function bill(who: Json, ago = HOUR): Promise<Json> {
  const made = await f.paid('Manager', cart(who.id), f.payment('850.00', [f.cash('850.00')]));
  await move(made.order, ago);
  return made.bill;
}
const refund = (paid: Json, amount: string) => h.ok('Manager', 'POST', `/api/pos/bills/${paid.id}/refunds`,
  { parts: [{ payment_id: paid.payments[0].id, amount, payout_kind: 'CASH' }], reason: 'Returned', expected_refundable: '850' }, 201, idem());
const complain = async (phone: string) => (await h.ok('Cashier', 'POST', '/api/pos/complaints',
  { category: 'OTHER', priority: 'LOW', received_via: 'PHONE', subject: 'Late order', contact_phone: phone }, 201, idem())).json() as Json;
const opening = (who: Json, amount: string) => h.ok('Manager', 'POST', `/api/pos/customers/${who.id}/opening-balance`, { amount, note: 'Old book' });

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  await h.addUser('Exporter', 'MANAGER', { overrides: [['customer.export', 'GRANT'], ['complaint.view', 'DENY'], ['complaint.manage', 'DENY']] });
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
  await f.openShift('Manager', m.counter2, '50000');

  await customer('Never');
  const fresh = await customer('Fresh');
  await bill(fresh);
  await order(await customer('New inside'), 30 * DAY - MARGIN);
  await order(await customer('New outside'), 30 * DAY + MARGIN);
  const four = await customer('Four in 30');
  for (const ago of [40 * DAY, 30 * DAY - MARGIN, 3 * DAY, 2 * DAY]) await order(four, ago);
  await bill(four, DAY);
  const three = await customer('Three in 30');
  for (const ago of [30 * DAY + MARGIN, 3 * DAY, 2 * DAY, DAY]) await order(three, ago);
  const cancel = async (who: Json) => {
    const made = await f.send('Manager', cart(who.id));
    await h.ok('Manager', 'POST', `/api/pos/orders/${made.id}/cancellations`, { scope: 'ORDER', expected_amount: '850', reason: 'Not wanted' }, 201, idem());
  };
  await cancel(three);
  await cancel(await customer('Only cancelled'));
  await order(await customer('Lost inside'), 60 * DAY + MARGIN);
  await order(await customer('Lost outside'), 60 * DAY - MARGIN);

  const two = await customer('Two bills');
  await bill(two);
  await bill(two, 90 * DAY - MARGIN);
  await refund(await bill(await customer('Part back')), '100');
  await refund(await bill(await customer('All back')), '850');
  await bill(await customer('Old order'), 90 * DAY + MARGIN);

  const owes = await customer('Owes', { credit_allowed: true, credit_limit: '5000' });
  await opening(owes, '500');
  const settled = await customer('Settled', { credit_allowed: true, credit_limit: '5000' });
  await opening(settled, '100');
  const methods = await get('Manager', '/api/pos/payment-methods') as Json[];
  await h.ok('Manager', 'POST', `/api/pos/customers/${settled.id}/collections`, { method_id: methods.find(row => row.kind === 'CASH')!.id, amount: '100', tendered: '100' }, 201, idem());
  const off = await customer('Switched off', { credit_allowed: true, credit_limit: '5000' });
  await opening(off, '700');
  await bill(off, 70 * DAY);
  await bill(off);
  await complain(off.phone);
  await h.ok('Manager', 'PATCH', `/api/pos/customers/${off.id}`, { active: false });

  // R-9: switched off, they would else be on NEW and REGULAR, and on NOT_SEEN and LOST.
  for (const [name, days] of [['Off fresh', [1, 2, 3, 4]], ['Off long ago', [70]]] as const) {
    const gone = await customer(name);
    for (const day of days) await order(gone, day * DAY);
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${gone.id}`, { active: false });
  }

  const angry = await customer('Complained');
  await complain(angry.phone);
  await complain(angry.phone);
  const calm = await customer('Taken back');
  const withdrawn = await complain(calm.phone);
  await h.ok('Manager', 'POST', `/api/pos/complaints/${withdrawn.id}/steps`, { expected_version: withdrawn.version, status: 'CANCELLED', note: 'By mistake' }, 200);
  await complain('0399-9999999');
}, 300_000);
afterAll(async () => { await h.tearDown(); });

const EXPECTED: Record<(typeof CODES)[number], string[]> = {
  NEW: ['All back', 'Fresh', 'New inside', 'Part back'],
  REGULAR: ['Four in 30'],
  NOT_SEEN: ['Lost inside', 'Lost outside', 'New outside', 'Old order'],
  LOST: ['Lost inside', 'Old order'],
  TOP: ['Four in 30', 'Fresh', 'Part back', 'Two bills'],
  CREDIT: ['Owes', 'Switched off'],
  COMPLAINT: ['Complained'],
};

describe('AC-2 to AC-6: who is on which list', () => {
  it.each(CODES)('%s: at its edges; the count, all pages and the file are the same', async code => {
    const expected = [...EXPECTED[code]].sort();
    expect((await names(code)).sort()).toEqual(expected);
    expect((await names(code, '&sort=last_order')).sort()).toEqual(expected);
    expect((await counts())[code]).toBe(expected.length);
    const csv = (await h.ok('Owner', 'GET', `/api/pos/customers.csv?list=${code}`)).body.trim().split(/\r?\n/);
    expect(csv.slice(1).map(line => line.split(',')[0]!.replaceAll('"', '')).sort()).toEqual(expected);
    expect(csv[0]!.includes('spend_in_period')).toBe(code === 'TOP');
  });

  it('with 30 days NOT_SEEN is the old filter without the switched-off customers', async () => {
    const old = (await get('Manager', '/api/pos/customers?who=NOT_SEEN_30&active=true') as Json[]).map(row => row.name);
    expect(old.sort()).toEqual([...EXPECTED.NOT_SEEN].sort());
  });

  it('top buyers by their spend of the days, a tie by id; the search never moves the limit', async () => {
    const rows = await get('Manager', '/api/pos/customers?list=TOP&figures=true&sort=list_spend') as Json[];
    expect(rows.map(row => row.figures.list_spend)).toEqual(['1700.00', '850.00', '850.00', '750.00']);
    expect(rows.map(row => row.id).slice(1, 3)).toEqual(rows.map(row => row.id).slice(1, 3).sort());
    expect(await names('TOP', '&sort=list_spend')).toEqual(rows.map(row => row.name));
    // The spend of all time is another figure: the bill of an order before the 90 days counts there.
    expect((await get('Manager', '/api/pos/customers?search=Old&figures=true') as Json[])[0]!.figures.spend).toBe('850.00');
    await setLimits({ crm_top_count: 2 });
    expect(await names('TOP', '&sort=list_spend')).toEqual(rows.slice(0, 2).map(row => row.name));
    expect(await names('TOP', '&search=Part')).toEqual([]);
    expect((await counts()).TOP).toBe(2);
    await setLimits({ crm_top_count: 50 });
    expect(await names('TOP', '&search=Part')).toEqual(['Part back']);
  });

  it('by last order the newest first; together with search, level and group', async () => {
    expect(await names('NOT_SEEN', '&sort=last_order')).toEqual(['New outside', 'Lost outside', 'Lost inside', 'Old order']);
    expect(await names('NOT_SEEN', '&search=Lost')).toEqual(['Lost inside', 'Lost outside']);
    expect(await names('NOT_SEEN', '&level=none&group=none')).toEqual([...EXPECTED.NOT_SEEN]);
    // Without a list: every customer, those who never ordered last.
    const all = await get('Manager', '/api/pos/customers?sort=last_order&figures=true&limit=100') as Json[];
    const times = all.map(row => row.figures.last_order_at ?? '');
    expect(times).toEqual([...times].sort().reverse());
    expect(all.map(row => row.name)).toContain('Never');
  });

  it('a list without figures answers the same customers', async () => {
    const rows = await get('Manager', '/api/pos/customers?list=LOST') as Json[];
    expect(rows.map(row => row.name)).toEqual([...EXPECTED.LOST]);
    expect(rows[0]).not.toHaveProperty('figures');
  });
});

describe('AC-9: the limits', () => {
  it('start values without a setting row, partial change, audit, nothing written for the same values', async () => {
    expect(await get('Other', SETTINGS)).toEqual(START);
    expect(await h.ok('Other', 'PATCH', SETTINGS, { crm_new_days: 30 }).then(r => r.json())).toEqual(START);
    expect((await h.admin.query(`SELECT 1 FROM pos_setting WHERE branch_id = 'branch-other'`)).rowCount).toBe(0);
    const before = (await audits('pos_order_audit', 'SETTING', null)).length;
    expect(await setLimits({ crm_new_days: 10, crm_regular_days: 30 })).toEqual({ ...START, crm_new_days: 10 });
    const rows = await audits('pos_order_audit', 'SETTING', null);
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toEqual({ action: 'UPDATE', before_data: { crm_new_days: 30 }, after_data: { crm_new_days: 10 } });
    expect((await names('NEW')).sort()).toEqual(['All back', 'Fresh', 'Part back']);
    expect((await get('Cashier', LISTS)).limits).toEqual({ ...START, crm_new_days: 10 });
    await setLimits({ crm_new_days: 10 });
    expect(await audits('pos_order_audit', 'SETTING', null)).toHaveLength(before + 1);
    await setLimits({ crm_new_days: 30 });
    // Another branch keeps its own.
    expect(await get('Other', SETTINGS)).toEqual(START);
    expect(Object.keys(await get('Manager', '/api/pos/settings')).sort()).toEqual(['car_service_enabled', 'delivery_limit_minutes', 'late_after_minutes']);
  });

  it('the second "not seen" limit stays above the first, also against the saved value and at the same moment', async () => {
    for (const bad of [{ crm_lost_days: 30 }, { crm_not_seen_days: 60 }, { crm_not_seen_days: 90, crm_lost_days: 90 }]) {
      const response = await h.call('Manager', 'PATCH', SETTINGS, bad);
      expect([bad, response.statusCode, response.json().error, response.json().issues?.[0]?.path]).toEqual([bad, 400, 'VALIDATION_ERROR', ['crm_lost_days']]);
    }
    const both = await Promise.all([h.call('Manager', 'PATCH', SETTINGS, { crm_not_seen_days: 50 }), h.call('Owner', 'PATCH', SETTINGS, { crm_lost_days: 40 })]);
    expect(both.map(response => response.statusCode).sort()).toEqual([200, 400]);
    await setLimits({ crm_not_seen_days: 30, crm_lost_days: 60 });
  });

  it('refuses out of range, unknown, empty', async () => {
    for (const bad of [{}, { crm_new_days: 0 }, { crm_new_days: 366 }, { crm_top_count: 501 }, { crm_regular_orders: 2.5 }, { crm_new_days: '30' }, { late_after_minutes: 5 }]) {
      expect([bad, await status('Manager', 'PATCH', SETTINGS, bad)]).toEqual([bad, [400, 'VALIDATION_ERROR']]);
    }
  });
});

describe('AC-7, AC-8, AC-10: rights, branches, the present list', () => {
  it('a Cashier sees who, never the spend nor its order; settings and file are not his', async () => {
    const rows = await get('Cashier', '/api/pos/customers?list=TOP&figures=true') as Json[];
    expect(rows.map(row => row.name)).toEqual([...EXPECTED.TOP]);
    for (const row of rows) expect(Object.keys(row.figures).sort()).toEqual(['last_order_at', 'order_count']);
    for (const url of ['/api/pos/customers?list=TOP&sort=list_spend', '/api/pos/customers.csv?list=NEW', SETTINGS]) {
      expect([url, await status('Cashier', 'GET', url)]).toEqual([url, [403, 'FORBIDDEN']]);
    }
    expect(await status('Cashier', 'PATCH', SETTINGS, { crm_new_days: 5 })).toEqual([403, 'FORBIDDEN']);
    expect((await counts('Cashier')).COMPLAINT).toBe(1);
  });

  it('without complaint.view no complaint list, count or file; STATION gets nothing', async () => {
    expect(await counts('Exporter')).toMatchObject({ COMPLAINT: null, LOST: 2 });
    for (const url of ['/api/pos/customers?list=COMPLAINT', '/api/pos/customers.csv?list=COMPLAINT']) expect([url, await status('Exporter', 'GET', url)]).toEqual([url, [403, 'FORBIDDEN']]);
    for (const url of [LISTS, SETTINGS, '/api/pos/customers?list=NEW']) expect([url, (await h.call('Screen', 'GET', url)).statusCode]).toEqual([url, 403]);
  });

  it('another branch sees none of these customers', async () => {
    expect(await counts('Other')).toEqual({ NEW: 0, REGULAR: 0, NOT_SEEN: 0, LOST: 0, TOP: 0, CREDIT: 0, COMPLAINT: 0 });
    for (const code of CODES) expect(await names(code, '', 'Other')).toEqual([]);
    expect(BRANCH).not.toBe('branch-other');
  });

  it('refuses list_spend without the top buyers, an unknown list and a cursor of another sort', async () => {
    const { headers } = await h.ok('Manager', 'GET', '/api/pos/customers?list=NOT_SEEN&sort=last_order&figures=true&limit=1');
    for (const url of ['/api/pos/customers?sort=list_spend', '/api/pos/customers?list=NEW&sort=list_spend', '/api/pos/customers?list=x',
      `/api/pos/customers?list=NOT_SEEN&limit=1&cursor=${String(headers['x-next-cursor'])}`]) {
      expect([url, await status('Manager', 'GET', url)]).toEqual([url, [400, 'VALIDATION_ERROR']]);
    }
    expect(await status('Owner', 'GET', '/api/pos/customers.csv?sort=list_spend')).toEqual([400, 'VALIDATION_ERROR']);
  });
});

describe('AC-1: allergy and preference', () => {
  it('write, change, clear, audit; the credit stays; the Counter answers them (CRM-6)', async () => {
    const who = await customer('Peanut', { credit_allowed: true, credit_limit: '900', allergy: '  Mungphali ', preference: 'Kam mirch' });
    expect(who).toMatchObject({ allergy: 'Mungphali', preference: 'Kam mirch' });
    const url = `/api/pos/customers/${who.id}`;
    const patched = (await h.ok('Manager', 'PATCH', url, { allergy: 'Mungphali, anda' })).json();
    expect(patched).toMatchObject({ allergy: 'Mungphali, anda', preference: 'Kam mirch', credit_allowed: true, credit_limit: '900.00' });
    expect((await h.ok('Manager', 'PATCH', url, { preference: '' })).json().preference).toBeNull();
    const rows = await audits('pos_money_audit', 'CUSTOMER', who.id);
    expect(rows[0]!.after_data).toMatchObject({ allergy: 'Mungphali', preference: 'Kam mirch' });
    expect(rows.slice(1).map(row => [row.before_data, row.after_data])).toEqual([
      [{ allergy: 'Mungphali' }, { allergy: 'Mungphali, anda', balance: expect.anything() }],
      [{ preference: 'Kam mirch' }, { preference: null, balance: expect.anything() }],
    ]);
    for (const bad of [{ allergy: 'x'.repeat(101) }, { preference: 'x'.repeat(201) }, { allergy: 'a\nb' }, { allergy: 5 }]) {
      expect([bad, await status('Manager', 'PATCH', url, bad)]).toEqual([bad, [400, 'VALIDATION_ERROR']]);
    }
    expect((await get('Cashier', url)).allergy).toBe('Mungphali, anda');
    expect(await status('Cashier', 'PATCH', url, { allergy: 'x' })).toEqual([403, 'FORBIDDEN']);
    const seen = (await get('Cashier', `/api/pos/customers/lookup?q=${encodeURIComponent(who.phone)}`)).items[0];
    expect(seen.id).toBe(who.id);
    // CRM-6 (R-5, R-6): the Counter's answers carry the two texts and its new-customer form takes them, with the same limits.
    expect(seen).toMatchObject({ allergy: 'Mungphali, anda', preference: null });
    expect(await status('Cashier', 'POST', '/api/pos/customers/counter', { name: 'Xavier', phone: '0300-7654321', allergy: 'x'.repeat(101) })).toEqual([400, 'VALIDATION_ERROR']);
  });
});

describe('AC-12: the way back (last: it changes the schema)', () => {
  it('Down refuses while an allergy exists and changes nothing; after that Down and Up, no customer lost', async () => {
    const url = process.env.TEST_DATABASE_URL!;
    const MIGRATION = '202612310740_pos_customer_lists';
    const columns = async () => (await h.admin.query(`SELECT table_name || '.' || column_name AS c FROM information_schema.columns
      WHERE table_schema = $1 AND (column_name LIKE 'crm%' OR (table_name = 'pos_customer' AND column_name IN ('allergy', 'preference'))) ORDER BY 1`, [h.schema])).rows.map(r => r.c);
    const people = async () => Number((await h.admin.query('SELECT count(*) AS n FROM pos_customer')).rows[0].n);
    const [before, n] = [await columns(), await people()];
    expect(before).toHaveLength(10);
    await runAuthoritativeMigrateDownTo(url, h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(url, h.schema)).rejects.toThrow(/Rollback of CRM-2 refused/);
    expect(await columns()).toEqual(before);
    await h.admin.query('UPDATE pos_customer SET allergy = NULL, preference = NULL');
    await runAuthoritativeMigrateDown(url, h.schema);
    expect(await columns()).toEqual([]);
    await runAuthoritativeMigrate(url, h.schema);
    expect([await columns(), await people()]).toEqual([before, n]);
  }, 120_000);
});
