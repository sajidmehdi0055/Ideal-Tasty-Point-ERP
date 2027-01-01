import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key } from './helpers/pos3-fixtures.js';

/**
 * Mahir 11.1 after 10.4a, CRM-3 and CRM-4 (docs/engineering/mahir-11.1-activity-contract.md 3, 5), on real PostgreSQL,
 * every row written through the API: the cheque of a payment in parts and of a purchase, and the birthday, the special
 * days and "do not contact" of a customer; with migration 202612310870 (what activity_hide() hides), Down and Up over
 * these rows. The cheques of before 10.4a: mahir-10.4a-db-postgres; the restored backup: mahir-11.1-activity-restore.
 */
const h = createHarness('mahir111later');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const URL_DB = process.env.TEST_DATABASE_URL!;
const PAY = '/api/inventory/supplier-payments';
const post = async (who: string, url: string, body: unknown, status = 201): Promise<Json> => (await h.ok(who, 'POST', url, body, status, { 'idempotency-key': key() })).json();
const log = async (query = 'section=all', who = 'Owner'): Promise<Json[]> => (await h.ok(who, 'GET', `/api/activity?${query}&limit=100`)).json();
const csv = async () => (await h.ok('Owner', 'GET', '/api/activity/export.csv?section=all')).body;
const changes = (row: Json | undefined) => row?.changes.map((c: Json) => [c.label, c.before, c.after]);
/** The rows a piece of work adds, newest first. */
async function newRows(work: () => Promise<unknown>): Promise<Json[]> {
  const known = new Set((await log()).map(row => row.id));
  await work();
  return (await log()).filter(row => !known.has(row.id));
}
/** What the database function gives, before the API chooses its fields. */
const page = async () => (await h.admin.query(`SELECT entity_type, action, before_data, after_data FROM activity_log_page('branch-main', now() - interval '1 day', now() + interval '1 minute',
  ARRAY['ORDERS', 'SHIFTS', 'MENU', 'STOCK', 'PURCHASES', 'CUSTOMERS', 'ACCOUNTING', 'USERS'], NULL, NULL, false, NULL, NULL, NULL, NULL, 501)`)).rows as Json[];
const SECRET = ['02-29', '07-19', '11-23', '1988-08-27', 'Shaadi Raaz', 'Dukaan Raaz'];
const leaked = (text: string) => SECRET.filter(value => text.includes(value));

let [store, bank, supplier] = ['', '', ''];
let line: Json = {};

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  store = (await post('Owner', '/api/inventory/locations', { name: uniq('Store'), location_type: 'STORE' })).id;
  const item = await post('Owner', '/api/inventory/items', { item_name: uniq('Rice'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
  const brand = await post('Owner', '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post('Owner', '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: 'a0000000-0000-4000-8000-000000000009', conversion_factor: '1' });
  line = { item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id };
  bank = (await post('Owner', '/api/pos/payment-methods', { name: 'Test Bank', kind: 'BANK', reference_required: true, account_no: '0123-4567890-01', sort_order: 5 })).id;
  supplier = (await post('Owner', '/api/inventory/suppliers', { name: 'Al-Rehman Traders', type: 'CREDIT' })).id;
}, 240_000);
afterAll(async () => { await h.tearDown(); });

describe('cheques of a payment in parts (10.4a)', () => {
  const cash = (amount: string) => ({ amount, method: 'CASH', cash_from: 'OFFICE' });
  const cheque = (amount: string, reference: string) => ({ amount, method: 'CHEQUE', account_id: bank, reference });
  const pay = (who: string, amount: string, parts: Json[]) => post(who, PAY, { direction: 'TO_SUPPLIER', supplier_id: supplier, amount, parts });

  it('a payment: each cheque by the payment, its number and its amount; every other row of the payment is a whole sentence', async () => {
    let paid: Json = {};
    const rows = await newRows(async () => {
      paid = await pay('Manager', '3500', [cash('500'), cheque('2000', 'CHQ-7001'), cheque('1000', 'CHQ-7002')]);
      await post('Owner', `${PAY}/${paid.id}/decision`, { decision: 'APPROVE' }, 200);
      await post('Manager', `${PAY}/${paid.id}/cheque`, { outcome: 'CLEARED', part_id: paid.parts[1].id }, 200);
      await post('Manager', `${PAY}/${paid.id}/cheque`, { outcome: 'BOUNCED', reason: 'Paise nahi thay', part_id: paid.parts[2].id }, 200);
      await post('Manager', `${PAY}/${paid.id}/reversal`, { reason: 'Ghalti se' });
    });
    const no = paid.number;
    expect(no).toMatch(/^SP-\d+$/);
    expect(rows.map(row => row.text)).toEqual([
      `ne supplier payment ${no} ulat karne ko kaha`,
      `ne supplier payment ${no} ka cheque CHQ-7002 (Rs 1,000) bounce likha`,
      `ne supplier payment ${no} ka cheque CHQ-7001 (Rs 2,000) clear likha`,
      `ne supplier payment ${no} manzoor ki`,
      'ne supplier ko Rs 3,500 ki payment likhi',
    ]);
    expect(rows.every(row => row.where === 'Al-Rehman Traders')).toBe(true);
    expect(changes(rows[1])).toEqual([['Wajah', null, 'Paise nahi thay']]);
    // The number stands in the sentence, but the search is still not a search of references.
    expect(await log('section=all&search=CHQ-7001')).toEqual([]);
    const second = await newRows(async () => {
      const refused = await pay('Manager', '10', [cash('10')]);
      await post('Owner', `${PAY}/${refused.id}/decision`, { decision: 'REJECT', reason: 'Nahi' }, 200);
      const [reversal] = (await h.admin.query('SELECT id FROM supplier_payment_reversal WHERE payment_id = $1', [paid.id])).rows;
      await post('Owner', `${PAY}/${paid.id}/reversal/${reversal.id}/decision`, { decision: 'REJECT', reason: 'Theek thi' }, 200);
    });
    expect(second.map(row => row.text)).toEqual([`ne supplier payment ${no} ka ulat radd kiya`, expect.stringMatching(/^ne supplier payment SP-\d+ radd ki$/), 'ne supplier ko Rs 10 ki payment likhi']);
  });

  it('a cheque given at receiving: by the purchase, also when it bounced', async () => {
    let receipt: Json = {};
    const rows = await newRows(async () => {
      receipt = await post('Owner', '/api/inventory/receipts', {
        supplier_id: supplier, location_id: store, receipt_date: new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10), lines: [{ ...line, pack_quantity: '10', rate: '100' }],
        bill: { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '900', payments: [cash('200'), cheque('400', 'CHQ-8001'), cheque('300', 'CHQ-8002')] },
      });
      for (const [part, body] of [[1, { outcome: 'CLEARED' }], [2, { outcome: 'BOUNCED', reason: 'Dastakhat ghalat' }]] as const) {
        await post('Manager', `${PAY}/receiving/${receipt.bill.id}/cheque`, { ...body, part_id: receipt.bill.payments[part].id }, 200);
      }
    });
    const no = receipt.bill.gr_number;
    expect(rows.map(row => row.text)).toEqual([`ne purchase ${no} ka cheque CHQ-8002 (Rs 300) bounce likha`, `ne purchase ${no} ka cheque CHQ-8001 (Rs 400) clear likha`, `ne ${no} receive ki`]);
  });

  it('no row of the log names nothing, on the screen or in the CSV', async () => {
    const rows = await log('section=PURCHASES');
    expect(rows.length).toBeGreaterThan(8);
    for (const text of [...rows.flatMap(row => [row.text, row.where ?? '']), await csv()]) expect(text).not.toMatch(/\bnull\b|undefined|naam nahi mila|Rs \?/);
  });
});

describe('the customer fields of CRM-3 and CRM-4', () => {
  let id = '';
  const patch = (body: Json) => newRows(() => h.ok('Manager', 'PATCH', `/api/pos/customers/${id}`, body, 200));

  it('birthday and special days: only that they changed, in every answer; the values stay in the audit', async () => {
    const [made] = await newRows(async () => {
      id = (await post('Manager', '/api/pos/customers', { name: 'Nasreen', phone: '0321 4440001', credit_allowed: false, credit_limit: '0', birthday: '02-29', special_days: [{ name: 'Shaadi Raaz', day: '07-19' }] })).id;
    });
    expect(made).toMatchObject({ text: 'ne naya customer Nasreen banaya' });
    expect(leaked(JSON.stringify(made))).toEqual([]);
    const only = async (body: Json) => { const rows = await patch(body); expect(rows).toHaveLength(1); return changes(rows[0]); };
    const [birthday, days] = [['Salgirah', null, 'Badla gaya'], ['Khaas din', null, 'Badla gaya']];
    expect(await only({ special_days: [{ name: 'Shaadi Raaz', day: '07-19' }, { name: 'Dukaan Raaz', day: '11-23' }] })).toEqual([days]);
    // With its year it stands in the other field: still one line.
    expect(await only({ date_of_birth: '1988-08-27' })).toEqual([birthday]);
    expect(await only({ birthday: '02-29', special_days: [] })).toEqual([birthday, days]);
    expect(await only({ birthday: null })).toEqual([birthday]);
    expect(await only({ birthday: '02-29' })).toEqual([birthday]);
    expect(await only({ city: 'Lahore' })).toEqual([['Shehar', null, 'Lahore']]);

    // The audit row has them (that is its work); the function, the JSON, the CSV and the search do not.
    const raw = JSON.stringify((await h.admin.query('SELECT before_data, after_data FROM pos_money_audit WHERE entity_id = $1', [id])).rows);
    expect(leaked(raw)).toEqual(SECRET);
    expect(leaked(JSON.stringify(await page()))).toEqual([]);
    expect(leaked(JSON.stringify(await log()) + await csv())).toEqual([]);
    for (const value of SECRET) {
      const found = await h.call('Owner', 'GET', `/api/activity?section=all&search=${encodeURIComponent(value)}`);
      expect([value, found.statusCode, found.json()]).toEqual([value, 200, []]);
    }
  });

  it('"Rabta na karein": Haan and Nahi, and nothing of who or how beside the row itself', async () => {
    const mark = (no_contact: boolean) => newRows(() => h.ok('Manager', 'PUT', `/api/pos/customers/${id}/no-contact`, { no_contact }, 200));
    const [on] = await mark(true);
    expect(on).toMatchObject({ section: 'CUSTOMERS', text: 'ne customer Nasreen badla', who: { name: 'Manager Person' }, changes: [{ label: 'Rabta na karein', kind: 'yes_no', before: 'Nahi', after: 'Haan' }] });
    expect(changes((await mark(false))[0])).toEqual([['Rabta na karein', 'Haan', 'Nahi']]);
    // Said on a follow-up call: the customer's row beside the steps of the call (PKQ-390), which never have the note.
    const rows = await newRows(async () => {
      const due_date = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
      const { calls } = await post('Manager', '/api/pos/follow-up-calls', { customer_ids: [id], kind: 'OTHER', subject: 'Raaz ki baat', assigned_to: h.users.Manager!.id, due_date });
      await h.ok('Manager', 'POST', `/api/pos/follow-up-calls/${calls[0].id}/answer`, { expected_version: 1, answer: 'NO_CONTACT', note: 'Raaz: phone na karein' }, 200);
    });
    expect(rows.filter(row => !/follow-up call/.test(row.text)).map(changes)).toEqual([[['Rabta na karein', 'Nahi', 'Haan']]]);
    expect(JSON.stringify([await page(), await log()]) + await csv()).not.toMatch(/Raaz ki baat|Raaz: phone/);
  });
});

describe('the migration 202612310870', () => {
  const MIGRATION = '202612310870_activity_hide_customer_days';
  /** Everything of the function but its place: body, volatility, settings, rights, owner. */
  const hide = async () => (await h.admin.query(`SELECT p.oid::text AS oid, p.prosrc, p.provolatile, p.proparallel, p.prosecdef, p.proconfig, p.proacl::text AS acl, p.proowner::text AS owner
    FROM pg_proc p WHERE p.oid = format('%I.activity_hide(jsonb)', $1::text)::regprocedure`, [h.schema])).rows[0] as Json;
  const broken = async () => (await h.admin.query(`SELECT indexrelid::regclass::text AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid WHERE c.relnamespace = $1::regnamespace AND NOT i.indisvalid`, [h.schema])).rows;

  it('from 0820 with these rows: before it the days leave the function, after it not; only the text of the function changes; nothing depends on it', async () => {
    const rows = await log();
    const now = await hide();
    expect(now.proconfig).toEqual([`search_path=${h.schema}, pg_temp`]);
    // No index, view or default is built on the function, so none can go stale.
    expect((await h.admin.query(`SELECT classid::regclass::text AS what, objid FROM pg_depend WHERE refclassid = 'pg_proc'::regclass AND refobjid = $1::oid`, [now.oid])).rows).toEqual([]);

    await runAuthoritativeMigrateDownTo(URL_DB, h.schema, MIGRATION);
    await runAuthoritativeMigrateDown(URL_DB, h.schema);
    const main = await hide();
    expect(main).toEqual({ ...now, prosrc: main.prosrc });
    expect(main.prosrc).toBe(/FUNCTION activity_hide\(p_data jsonb\).*?AS \$\$(.*?)\$\$;/s.exec(readFileSync('migrations/202612310790_activity_log_read.sql', 'utf8'))![1]);
    expect(leaked(JSON.stringify(await page()))).toEqual(['02-29', '07-19', '11-23', 'Shaadi Raaz', 'Dukaan Raaz']);

    await runAuthoritativeMigrate(URL_DB, h.schema);
    const applied = () => h.count('SELECT count(*) AS n FROM pgmigrations');
    const n = await applied();
    await runAuthoritativeMigrate(URL_DB, h.schema);
    expect(await applied()).toBe(n);
    expect(await hide()).toEqual(now);
    expect(leaked(JSON.stringify(await page()))).toEqual([]);
    expect(await broken()).toEqual([]);
    expect(await log()).toEqual(rows);
    const denied = await h.runtime.query(`SELECT activity_hide('{}'::jsonb)`).then(() => 'ok', (error: { code: string }) => error.code);
    expect(denied).toBe('42501');
  });
});
