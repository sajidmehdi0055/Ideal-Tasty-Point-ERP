import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { money } from '../../src/pos/domain/bill-math.js';
import { paisa } from '../../src/pos/domain/schemas.js';
import { onTop, restOfBill, type TaxGroup } from '../../src/pos/domain/tax-split.js';
import { createHarness } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';

/**
 * Mahir 11.3 pass A (docs/engineering/mahir-11.3-tax-bill-number-contract.md 5, 8, 9) through the real login and routes on real
 * PostgreSQL: the settings, Pay & Send and pay later with two rates, credit approval, refunds, reprints, the bill number, the day
 * report and the activity log. Riders, closed days and the books: mahir-11.3-tax-riders-postgres.test.ts.
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const h = createHarness('mahir113api');
const f = pos3(h);
let m: Menu;
let methods: Methods;

const get = async (url: string, who = 'Manager'): Promise<Json> => (await h.ok(who, 'GET', url)).json();
const rows = async (sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows as Json[];
const settings = (body: Json) => ({ tax: null, receipt_header: null, receipt_footer: null, ...body });
const put = (body: Json, who = 'Owner') => h.call(who, 'PUT', '/api/pos/bill-settings', settings(body));
async function set(body: Json): Promise<Json> {
  const response = await put(body);
  if (response.statusCode !== 200) throw new Error(`settings: ${response.statusCode} ${response.body}`);
  return response.json();
}
const TAX = (mode: 'EXCLUSIVE' | 'INCLUSIVE' = 'EXCLUSIVE', rate = '15', digital_rate = '8') => ({ mode, rate, digital_rate, label: 'GST' });
const NO_INVOICE = { on: false, authority: null, registered_name: null, registration_no: null };
const INVOICE = { on: true, authority: 'PRA', registered_name: 'Ideal Tasty Point', registration_no: '1234567-8' };
const groups = (card: TaxGroup, credit: TaxGroup = 'CASH') => [{ method_id: methods.card, tax_group: card }, { method_id: methods.credit, tax_group: credit }];
/** 1,000 of food. */
const thousand = (extra: Json = {}) => f.takeaway([ITEM(m.pepsi.size, 10, '1000.00')], '1000.00', m.counter, extra);
const order = () => f.send('Cashier', thousand());
const refused = async (response: Awaited<ReturnType<typeof h.call>>) => {
  const { error, ...details } = response.json() as Json;
  return { status: response.statusCode, error, details };
};
const pay = async (total: string, parts: unknown[]) => refused(await f.payAndSend('Cashier', thousand(), f.payment(total, parts)));
const taxOf = (bill: Json) => [bill.total, bill.tax?.rate ?? null, bill.tax?.amount ?? null, bill.tax_lines.map((x: Json) => [x.tax_group, x.rate, x.base, x.amount])];
const refund = (bill: Json, parts: [Json, string, string?][], left: string, extra: Json = {}) => h.call('Manager', 'POST', `/api/pos/bills/${bill.id}/refunds`, {
  parts: parts.map(([part, amount, payout]) => ({ payment_id: part.id, amount, ...(payout ? { payout_kind: payout } : {}) })), reason: 'Not sweet', expected_refundable: left, ...extra,
}, { 'idempotency-key': key() });
const refundOk = async (...args: Parameters<typeof refund>): Promise<Json> => {
  const response = await refund(...args);
  if (response.statusCode !== 201) throw new Error(`refund: ${response.statusCode} ${response.body}`);
  return response.json().refund;
};
const part = (bill: Json, kind: string): Json => bill.payments.find((x: Json) => x.method_kind === kind);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  await h.addUser('NoSetup', 'MANAGER', { overrides: [['pos.bill.setup', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  ({ m, methods } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '20000');
  await f.openShift('Cashier2', m.counter2, '20000');
  await f.openShift('Manager', m.counter3, '20000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('settings', () => {
  it('the start: no tax, no mark, no invoice; Cash and Credit at the cash rate, Card and new methods at the digital one', async () => {
    expect(await get('/api/pos/bill-settings')).toEqual({ tax: null, receipt_header: null, receipt_footer: null, bill_mark: null, tax_invoice: NO_INVOICE, next_bill_number: 1 });
    const wallet = (await h.ok('Owner', 'POST', '/api/pos/payment-methods', { name: 'JazzCash', kind: 'ONLINE', reference_required: false })).json();
    expect(wallet.tax_group).toBe('DIGITAL');
    const list = (await h.ok('Cashier', 'GET', '/api/pos/payment-methods')).json() as Json[];
    expect(Object.fromEntries(list.map(x => [x.kind, x.tax_group]))).toEqual({ CASH: 'CASH', CREDIT: 'CASH', CARD: 'DIGITAL', ONLINE: 'DIGITAL' });
    const start = await get('/api/pos/start', 'Cashier');
    expect(start.payment_methods.every((x: Json) => x.tax_group !== undefined)).toBe(true);
    expect(start.bill_settings).toMatchObject({ tax: null, bill_mark: null, next_bill_number: 1 });
  });

  it('everything together, one audit row for the setting and one per moved method; the same again writes nothing', async () => {
    const audits = async () => [await h.count(`SELECT count(*) AS n FROM pos_order_audit WHERE entity_type = 'SETTING'`),
      await h.count(`SELECT count(*) AS n FROM pos_money_audit WHERE entity_type = 'PAYMENT_METHOD' AND action = 'UPDATE'`)];
    const before = await audits();
    const body = { tax: TAX(), receipt_header: 'Ideal', bill_mark: ' itp ', tax_invoice: INVOICE, method_groups: groups('DIGITAL', 'DIGITAL') };
    const after = await set(body);
    expect(after).toEqual({ tax: { mode: 'EXCLUSIVE', rate: '15.00', digital_rate: '8.00', label: 'GST' }, receipt_header: 'Ideal', receipt_footer: null,
      bill_mark: 'ITP', tax_invoice: INVOICE, next_bill_number: 1 });
    expect(await audits()).toEqual([before[0]! + 1, before[1]! + 1]); // Card was digital already
    const [row] = await rows(`SELECT before_data AS b, after_data AS a FROM pos_order_audit WHERE entity_type = 'SETTING' ORDER BY occurred_at DESC LIMIT 1`);
    expect(row!.b).toEqual({ tax: null, receipt_header: null, receipt_footer: null, bill_mark: null, tax_invoice: NO_INVOICE });
    expect(row!.a).toMatchObject({ tax: { digital_rate: '8.00' }, bill_mark: 'ITP', tax_invoice: INVOICE });
    expect(await rows(`SELECT before_data AS b, after_data AS a FROM pos_money_audit WHERE entity_type = 'PAYMENT_METHOD' AND action = 'UPDATE' ORDER BY occurred_at DESC LIMIT 1`))
      .toEqual([{ b: { tax_group: 'CASH' }, a: { tax_group: 'DIGITAL' } }]);
    await set(body);
    expect(await audits()).toEqual([before[0]! + 1, before[1]! + 1]);
  });

  it('the registered name and number are read only by a login that may set them, whether the invoice is on or off; the bill has its own copy', async () => {
    const texts = /Ideal Tasty Point|1234567-8|registered_name|registration_no/;
    for (const on of [true, false]) {
      await set({ tax: TAX(), tax_invoice: { ...INVOICE, on } });
      expect((await get('/api/pos/bill-settings', 'Manager')).tax_invoice).toEqual({ ...INVOICE, on });
      expect((await get('/api/pos/start', 'Manager')).bill_settings.tax_invoice).toEqual({ ...INVOICE, on });
      for (const who of ['Cashier', 'NoSetup']) {
        for (const answer of [await get('/api/pos/bill-settings', who), (await get('/api/pos/start', who)).bill_settings]) {
          expect(answer.tax_invoice).toEqual({ on, authority: 'PRA' });
          expect(JSON.stringify(answer)).not.toMatch(texts);
        }
      }
      const stale = await f.payAndSend('Cashier', thousand(), f.payment('999', [f.cash('999')]));
      expect([stale.statusCode, stale.json().error, stale.json().bill_settings.tax_invoice]).toEqual([409, 'BILL_TOTAL_CHANGED', { on, authority: 'PRA' }]);
      expect(stale.body).not.toMatch(texts);
    }
    const log = await h.ok('Owner', 'GET', '/api/activity?section=all&limit=5');
    expect(log.body).toContain('Tax invoice');
    expect(log.body).not.toMatch(/1234567-8/);
    await set({ tax: TAX(), tax_invoice: INVOICE });
  });

  it('a page opened before the slice sends three keys: nothing new is wiped, also when it changes the cash rate', async () => {
    const old = { tax: { mode: 'EXCLUSIVE', rate: '16', label: 'GST' }, receipt_header: 'Ideal', receipt_footer: null };
    expect(await set(old)).toMatchObject({ tax: { rate: '16.00', digital_rate: '8.00' }, bill_mark: 'ITP', tax_invoice: INVOICE });
    expect((await rows('SELECT tax_group FROM pos_payment_method WHERE id = $1', [methods.credit]))[0]!.tax_group).toBe('DIGITAL');
    // Only one key of the invoice: the others stay.
    expect((await set({ ...old, tax_invoice: { registration_no: '99' } })).tax_invoice).toEqual({ ...INVOICE, registration_no: '99' });
    // The old page switches the tax off while the invoice is on: refused, not half done.
    expect(await refused(await put({ tax: null }))).toMatchObject({ status: 400, error: 'VALIDATION_ERROR' });
    expect((await get('/api/pos/bill-settings')).tax.rate).toBe('16.00');
  });

  it('one rate: equal rates are stored as one; without a second rate a new rate is the rate for all', async () => {
    expect((await set({ tax: TAX('EXCLUSIVE', '16', '16'), method_groups: groups('DIGITAL') })).tax).toEqual({ mode: 'EXCLUSIVE', rate: '16.00', digital_rate: '16.00', label: 'GST' });
    expect((await rows(`SELECT digital_tax_rate FROM pos_setting WHERE branch_id = 'branch-main'`))[0]!.digital_tax_rate).toBeNull();
    expect((await set({ tax: { mode: 'EXCLUSIVE', rate: '17', label: 'GST' } })).tax).toMatchObject({ rate: '17.00', digital_rate: '17.00' });
  });

  it('refused: an invoice without a text, a wrong mark, Cash at the digital rate, an unknown method, another branch\'s, no permission', async () => {
    const tax = TAX();
    const bad = async (body: Json) => [(await put(body)).statusCode, (await put(body)).json().error];
    const invalid = [400, 'VALIDATION_ERROR'];
    for (const missing of ['authority', 'registered_name', 'registration_no']) expect(await bad({ tax, tax_invoice: { ...INVOICE, [missing]: ' ' } })).toEqual(invalid);
    for (const mark of ['1TP', 'ITP-1', 'ABCDEFGHI', 'I P']) expect(await bad({ tax, bill_mark: mark })).toEqual(invalid);
    expect(await bad({ tax: { ...tax, digital_rate: '0' } })).toEqual(invalid);
    expect(await bad({ tax, method_groups: [{ method_id: methods.cash, tax_group: 'DIGITAL' }] })).toEqual(invalid);
    expect(await bad({ tax, method_groups: [...groups('CASH'), ...groups('CASH')] })).toEqual(invalid);
    const foreign = (await h.ok('Other', 'POST', '/api/pos/payment-methods', { name: 'Card two', kind: 'CARD', reference_required: false })).json().id;
    expect(await bad({ tax, method_groups: [{ method_id: foreign, tax_group: 'CASH' }] })).toEqual([404, 'PAYMENT_METHOD_NOT_FOUND']);
    expect((await put({ tax }, 'NoSetup')).statusCode).toBe(403);
    expect((await put({ tax }, 'Cashier')).statusCode).toBe(403);
    // Nothing of a refused save stays.
    expect((await get('/api/pos/bill-settings')).tax.rate).toBe('17.00');
    // The other branch has its own setting.
    expect((await get('/api/pos/bill-settings', 'Other'))).toMatchObject({ tax: null, bill_mark: null, next_bill_number: 1 });
    await set({ tax, tax_invoice: NO_INVOICE, bill_mark: null, method_groups: groups('DIGITAL') });
  });
});

describe('paying with two rates, tax added (15 % cash, 8 % digital)', () => {
  beforeEach(async () => { await set({ tax: TAX(), method_groups: groups('DIGITAL') }); });

  it('all cash 1,150, all card 1,080; the owner\'s example: card 540 of 1,000 leaves 575 in cash, tax 40 + 75, total 1,115', async () => {
    const cash = await f.paid('Cashier', thousand(), f.payment('1150', [f.cash('1150')]));
    expect(taxOf(cash.bill)).toEqual(['1150.00', '15.00', '150.00', [['CASH', '15.00', '1000.00', '150.00']]]);
    const card = await f.paid('Cashier', thousand(), f.payment('1080', [f.card('1080')]));
    expect(taxOf(card.bill)).toEqual(['1080.00', '8.00', '80.00', [['DIGITAL', '8.00', '1000.00', '80.00']]]);
    const both = await f.paid('Cashier', thousand(), f.payment('1115', [f.card('540'), f.cash('575', '600')]));
    expect(taxOf(both.bill)).toEqual(['1115.00', '15.00', '115.00', [['CASH', '15.00', '500.00', '75.00'], ['DIGITAL', '8.00', '500.00', '40.00']]]);
    expect(both.bill.payments.map((x: Json) => [x.method_kind, x.amount, x.tax_group])).toEqual([['CARD', '540.00', 'DIGITAL'], ['CASH', '575.00', 'CASH']]);
    expect(both.receipt).toMatchObject({ total: '1115.00', change_due: '25.00', tax: both.bill.tax, tax_lines: both.bill.tax_lines, bill_label: both.bill.bill_label, tax_invoice: null,
      digital_total: null, payments: [{ tax_group: 'DIGITAL' }, { tax_group: 'CASH' }] });
    expect(both.order.figures).toMatchObject({ bill_total: '1115.00', digital_total: null, refundable: '1115.00' });
    const [audit] = await rows(`SELECT after_data AS a FROM pos_money_audit WHERE entity_type = 'BILL' AND entity_id = $1`, [both.bill.id]);
    expect(audit!.a).toMatchObject({ tax: { mode: 'EXCLUSIVE', rate: '15.00', label: 'GST', amount: '115.00' }, tax_lines: both.bill.tax_lines, bill_label: both.bill.bill_label });
    // Parts of one group are added first: two cards and their order change nothing.
    const three = await f.paid('Cashier', thousand(), f.payment('1115', [f.card('300'), f.cash('575'), f.card('240')]));
    expect(three.bill.tax_lines).toEqual(both.bill.tax_lines);
  });

  it('the cash part typed instead: 500 leaves 610.44 for the card; the smallest and the largest card part', async () => {
    const typed = await f.paid('Cashier', thousand(), f.payment('1110.44', [f.cash('500'), f.card('610.44')]));
    expect(taxOf(typed.bill)).toEqual(['1110.44', '15.00', '110.44', [['CASH', '15.00', '434.78', '65.22'], ['DIGITAL', '8.00', '565.22', '45.22']]]);
    const least = await f.paid('Cashier', thousand(), f.payment('1150', [f.card('0.01'), f.cash('1149.99')]));
    expect(least.bill.tax_lines[1]).toEqual({ tax_group: 'DIGITAL', rate: '8.00', base: '0.01', amount: '0.00' });
    const most = await f.paid('Cashier', thousand(), f.payment('1080', [f.card('1079.99'), f.cash('0.01')]));
    expect(most.bill.tax_lines).toEqual([{ tax_group: 'CASH', rate: '15.00', base: '0.01', amount: '0.00' }, { tax_group: 'DIGITAL', rate: '8.00', base: '999.99', amount: '80.00' }]);
    const over = await pay('1080.02', [f.card('1080.01'), f.cash('0.01')]);
    expect([over.status, over.error, over.details.total]).toEqual([409, 'BILL_TOTAL_CHANGED', '1080.00']);
  });

  it('a card payment at the cash total: 409 with the digital total and its tax; a wrong split: the right rest for the card amount typed', async () => {
    const card = await pay('1150', [f.card('1150')]);
    expect(card).toMatchObject({ status: 409, error: 'BILL_TOTAL_CHANGED', details: { subtotal: '1000.00', total: '1080.00', tax: { rate: '8.00', amount: '80.00', label: 'GST' },
      tax_lines: [{ tax_group: 'DIGITAL', rate: '8.00', base: '1000.00', amount: '80.00' }], bill_settings: { tax: { rate: '15.00', digital_rate: '8.00' } } } });
    const cash = await pay('1080', [f.cash('1080')]);
    expect(cash).toMatchObject({ error: 'BILL_TOTAL_CHANGED', details: { total: '1150.00', tax: { rate: '15.00' } } });
    const split = await pay('1150', [f.card('540'), f.cash('610')]);
    expect(split).toMatchObject({ error: 'BILL_TOTAL_CHANGED', details: { total: '1115.00', tax: { amount: '115.00' } } });
    // The right total with other parts.
    expect(await pay('1115', [f.card('540'), f.cash('574')])).toMatchObject({ status: 409, error: 'PAYMENT_TOTAL_MISMATCH', details: { total: '1115.00', parts_total: '1114.00' } });
    expect(await pay('1080', [f.card('1000')])).toMatchObject({ error: 'PAYMENT_TOTAL_MISMATCH', details: { total: '1080.00', parts_total: '1000.00' } });
    expect(await pay('1150', [])).toMatchObject({ error: 'PAYMENT_TOTAL_MISMATCH', details: { total: '1150.00' } });
  });

  it('an order sent first: every place shows the cash total and beside it the digital one; paid later by card', async () => {
    const sent = await order();
    expect(sent.figures).toMatchObject({ bill_total: '1150.00', digital_total: '1080.00', tax: { rate: '15.00', amount: '150.00' } });
    const { receipt } = await get(`/api/pos/orders/${sent.id}/bill`);
    expect(receipt).toMatchObject({ kind: 'UNPAID_BILL', total: '1150.00', digital_total: '1080.00', digital_rate: '8.00', bill_label: null, tax_invoice: null,
      tax: { mode: 'EXCLUSIVE', rate: '15.00', label: 'GST', amount: '150.00' }, tax_lines: [{ tax_group: 'CASH', rate: '15.00', base: '1000.00', amount: '150.00' }] });
    const day = (await get('/api/pos/start')).day.id;
    const list = async () => (await h.ok('Manager', 'GET', `/api/pos/orders?state=IN_KITCHEN&day_id=${day}&view=full`)).json().find((x: Json) => x.id === sent.id);
    expect(await list()).toMatchObject({ grand_total: '1150.00', due: '1150.00', digital_total: '1080.00', bill_label: null, tax_amount: '150.00' });
    expect((await f.payLater('Cashier', sent.id, f.payment('1150', [f.card('1150')]))).json()).toMatchObject({ error: 'BILL_TOTAL_CHANGED', total: '1080.00' });
    const paid = (await f.payLater('Cashier', sent.id, f.payment('1080', [f.card('1080')]))).json();
    expect(paid.bill).toMatchObject({ total: '1080.00', tax: { rate: '8.00', amount: '80.00' } });
    expect(await list()).toMatchObject({ grand_total: '1080.00', due: '0.00', digital_total: null, tax_amount: '80.00', bill_label: String(paid.bill.bill_number) });
  });

  it('discount, cancelled item and delivery charge are taken before the tax, also in a split', async () => {
    const area = await h.deliveryAreaFixture('150');
    const sent = await f.send('Cashier', { ...f.delivery([ITEM(m.pepsi.size, 10, '1000.00'), ITEM(m.mango.size, 1, '300.00')], '1300.00'), ...area.fields });
    const mango = sent.lines.find((x: Json) => x.menu_item_size_id === m.mango.size);
    await h.ok('Manager', 'POST', `/api/pos/orders/${sent.id}/cancellations`, { scope: 'LINES', lines: [{ line_id: mango.id, quantity: 1 }], reason: 'Customer changed', expected_amount: '300' }, 201, { 'idempotency-key': key() });
    await h.ok('Manager', 'POST', `/api/pos/orders/${sent.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '150', reason: 'Regular customer', expected_amount: '150' }, 201, { 'idempotency-key': key() });
    // 1,300 - 300 + 150 - 150 = 1,000.
    const answer = await f.payLater('Cashier', sent.id, f.payment('1115', [f.card('540'), f.cash('575')]));
    expect(answer.statusCode).toBe(201);
    expect(answer.json().bill).toMatchObject({ subtotal: '1300.00', cancelled_total: '300.00', delivery_charge: '150.00', discount_total: '150.00', total: '1115.00', tax: { amount: '115.00' } });
  });

  it('a discount of the whole bill: total 0, no part, the cash group', async () => {
    const free = await order();
    await h.ok('Manager', 'POST', `/api/pos/orders/${free.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '100', reason: 'Owner guest', expected_amount: '1000' }, 201, { 'idempotency-key': key() });
    const answer = (await f.payLater('Cashier', free.id, f.payment('0', []))).json();
    expect(taxOf(answer.bill)).toEqual(['0.00', '15.00', '0.00', [['CASH', '15.00', '0.00', '0.00']]]);
  });
});

describe('tax included, one rate, no tax', () => {
  it('included: the total stays 1,000; the tax inside follows the method and the split', async () => {
    await set({ tax: TAX('INCLUSIVE') });
    const of = async (...parts: unknown[]) => taxOf((await f.paid('Cashier', thousand(), f.payment('1000', parts))).bill);
    expect(await of(f.cash('1000'))).toEqual(['1000.00', '15.00', '130.43', [['CASH', '15.00', '869.57', '130.43']]]);
    expect(await of(f.card('1000'))).toEqual(['1000.00', '8.00', '74.07', [['DIGITAL', '8.00', '925.93', '74.07']]]);
    expect(await of(f.card('540'), f.cash('460'))).toEqual(['1000.00', '15.00', '100.00', [['CASH', '15.00', '400.00', '60.00'], ['DIGITAL', '8.00', '500.00', '40.00']]]);
    expect(await of(f.cash('500'), f.card('500'))).toEqual(['1000.00', '15.00', '102.26', [['CASH', '15.00', '434.78', '65.22'], ['DIGITAL', '8.00', '462.96', '37.04']]]);
    expect(await pay('1000', [f.card('540'), f.cash('461')])).toMatchObject({ error: 'PAYMENT_TOTAL_MISMATCH', details: { total: '1000.00', parts_total: '1001.00' } });
    expect((await order()).figures).toMatchObject({ bill_total: '1000.00', digital_total: '1000.00' });
  });

  it('one rate for both (acceptance 3) is exactly the single rate: no group, no second total, whatever the methods\' groups', async () => {
    await set({ tax: TAX('EXCLUSIVE', '16', '16') });
    const split = await f.paid('Cashier', thousand(), f.payment('1160', [f.card('540'), f.cash('620')]));
    expect(taxOf(split.bill)).toEqual(['1160.00', '16.00', '160.00', [[null, '16.00', '1000.00', '160.00']]]);
    expect(split.bill.payments.map((x: Json) => x.tax_group)).toEqual([null, null]);
    expect((await order()).figures).toMatchObject({ bill_total: '1160.00', digital_total: null });
    expect(await pay('1160', [f.card('1150')])).toMatchObject({ error: 'PAYMENT_TOTAL_MISMATCH', details: { total: '1160.00', parts_total: '1150.00' } });
    expect(await pay('1150', [f.card('1150')])).toMatchObject({ error: 'BILL_TOTAL_CHANGED', details: { total: '1160.00', tax: { mode: 'EXCLUSIVE', rate: '16.00', label: 'GST', amount: '160.00' } } });
  });

  it('tax off (acceptance 1): the answers as before, the new keys empty', async () => {
    await set({ tax: null });
    const none = await f.paid('Cashier', thousand(), f.payment('1000', [f.card('400'), f.cash('600')]));
    expect(none.bill).toMatchObject({ total: '1000.00', tax: null, tax_lines: [], tax_invoice: null, bill_label: String(none.bill.bill_number) });
    expect(none.receipt).toMatchObject({ tax: null, tax_lines: [], digital_total: null });
    const { receipt } = await get(`/api/pos/orders/${(await order()).id}/bill`);
    expect(receipt).toMatchObject({ total: '1000.00', tax: null, tax_lines: [], digital_total: null, digital_rate: null });
  });

  it('browser = server: any typed part and the rest that restOfBill gives is a payment of the bill', async () => {
    const random = (n: number) => 1 + Math.floor(Math.random() * n);
    for (let i = 0; i < 24; i += 1) {
      const rates = { mode: i % 2 === 0 ? 'EXCLUSIVE' as const : 'INCLUSIVE' as const, rate: money(BigInt(random(9_999))), digital_rate: money(BigInt(random(9_999))) };
      if (rates.rate === rates.digital_rate) continue;
      await set({ tax: { ...rates, label: 'GST' } });
      for (const group of ['CASH', 'DIGITAL'] as const) {
        const full = onTop('1000.00', rates.mode, group === 'CASH' ? rates.rate : rates.digital_rate).amount;
        const typed = money(BigInt(random(Number(paisa(full)) - 2)));
        const right = restOfBill('1000.00', rates, group, typed);
        if (!right || right.rest.amount === '0.00') continue;
        const [cash, card] = group === 'CASH' ? [typed, right.rest.amount] : [right.rest.amount, typed];
        const total = money(paisa(cash) + paisa(card));
        const bill = (await f.paid('Cashier', thousand(), f.payment(total, [f.cash(cash), f.card(card)]))).bill;
        const sum = (of: (x: Json) => string) => money(bill.tax_lines.reduce((n: bigint, x: Json) => n + paisa(of(x)), 0n));
        expect([bill.total, sum(x => x.amount)]).toEqual([total, bill.tax.amount]);
        expect(money(paisa(sum(x => x.base)) + (rates.mode === 'INCLUSIVE' ? paisa(bill.tax.amount) : 0n))).toBe('1000.00');
      }
    }
  }, 60_000);
});

describe('the setting changes while somebody works', () => {
  it('a rate or a method\'s group changed with the window open: 409 with the right figures, in both modes', async () => {
    for (const mode of ['EXCLUSIVE', 'INCLUSIVE'] as const) {
      await set({ tax: TAX(mode), method_groups: groups('DIGITAL') });
      const window = f.payment(mode === 'EXCLUSIVE' ? '1115' : '1000', [f.card('540'), f.cash(mode === 'EXCLUSIVE' ? '575' : '460')]);
      const [byRate, byGroup] = [await order(), await order()];
      await set({ tax: TAX(mode, '15', '10') });
      const rate = await refused(await f.payLater('Cashier', byRate.id, window));
      if (mode === 'EXCLUSIVE') expect(rate).toMatchObject({ status: 409, error: 'BILL_TOTAL_CHANGED', details: { total: '1125.45', bill_settings: { tax: { digital_rate: '10.00' } } } });
      else expect(rate).toMatchObject({ status: 201, details: { bill: { total: '1000.00', tax_lines: [{ rate: '15.00' }, { rate: '10.00' }] } } }); // the customer pays the same; the new tax is inside
      await set({ tax: TAX(mode), method_groups: groups('CASH') });
      const group = await refused(await f.payLater('Cashier', byGroup.id, window));
      if (mode === 'EXCLUSIVE') expect(group).toMatchObject({ status: 409, error: 'BILL_TOTAL_CHANGED', details: { total: '1150.00' } });
      else expect(group.status).toBe(201);
    }
  });

  it('a repeated request answers from the stored bill after rates, groups, mark and invoice have changed', async () => {
    await set({ tax: TAX(), method_groups: groups('DIGITAL'), bill_mark: 'ITP' });
    const [body, again] = [thousand(), key()];
    const first = (await f.payAndSend('Cashier', body, f.payment('1115', [f.card('540'), f.cash('575')]), again)).json();
    const sent = await order();
    const later = key();
    const paid = (await f.payLater('Cashier', sent.id, f.payment('1080', [f.card('1080')]), later)).json();
    await set({ tax: TAX('INCLUSIVE', '20', '5'), method_groups: groups('CASH'), bill_mark: 'NEW', tax_invoice: INVOICE });
    const second = await f.payAndSend('Cashier', body, f.payment('1115', [f.card('540'), f.cash('575')]), again);
    expect([second.statusCode, second.json().bill]).toEqual([201, first.bill]);
    const replay = await f.payLater('Cashier', sent.id, f.payment('1080', [f.card('1080')]), later);
    expect([replay.statusCode, replay.json().bill]).toEqual([201, paid.bill]);
    expect(await h.count('SELECT count(*) AS n FROM pos_bill WHERE order_id = $1', [sent.id])).toBe(1);
  });

  it('two cashiers pay while the Owner saves other rates: every bill is of one setting, a lost race is a clean 409, nothing hangs', async () => {
    await set({ tax: TAX(), method_groups: groups('DIGITAL'), bill_mark: null, tax_invoice: { on: false } });
    const saves = (async () => {
      for (let i = 0; i < 24; i += 1) {
        await set({ tax: i % 2 === 0 ? TAX('EXCLUSIVE', '16', '5') : TAX(), method_groups: groups(i % 3 === 0 ? 'CASH' : 'DIGITAL'), bill_mark: i % 2 === 0 ? 'KHI' : null });
      }
    })();
    const answers: { status: number; body: Json }[] = [];
    const cashier = async (who: string, counter: string) => {
      for (let i = 0; i < 20; i += 1) {
        const parts = i % 2 === 0 ? f.payment('1115', [f.card('540'), f.cash('575')]) : f.payment('1080', [f.card('1080')]);
        const response = await f.payAndSend(who, { ...thousand(), pos_counter_id: counter }, parts);
        answers.push({ status: response.statusCode, body: response.json() });
      }
    };
    await Promise.all([cashier('Cashier', m.counter), cashier('Cashier2', m.counter2), saves]);
    for (const { status, body } of answers) {
      if (status === 201) {
        expect(body.bill.tax_lines.every((x: Json) => x.rate === (x.tax_group === 'CASH' ? '15.00' : '8.00'))).toBe(true);
        expect(body.bill.bill_label).toBe(String(body.bill.bill_number)); // these rates were only ever saved without a mark
      } else expect([status, body.error]).toEqual([409, 'BILL_TOTAL_CHANGED']);
    }
    await set({ tax: TAX(), method_groups: groups('DIGITAL'), bill_mark: null });
    expect((await f.paid('Cashier', thousand(), f.payment('1080', [f.card('1080')]))).bill.total).toBe('1080.00');
  }, 60_000);
});

describe('credit (udhaar)', () => {
  const decide = (id: string) => h.call('Manager', 'POST', `/api/pos/credit-requests/${id}/decision`, { decision: 'APPROVE' });
  it('with a card part, over the limit: approved it is the same two-rate bill; after a rate or group change the request is stale, after a new mark it is not', async () => {
    await set({ tax: TAX(), method_groups: groups('DIGITAL'), bill_mark: null });
    const ask = async () => {
      const customer = await f.customer({ credit_limit: '100' });
      const answer = await f.payAndSend('Cashier', thousand(), f.payment('1115', [f.card('540'), f.credit('575', customer.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
      expect(answer.json()).toMatchObject({ bill: null, credit_request: { status: 'PENDING', bill_total: '1115.00', credit_amount: '575.00' } });
      return { id: answer.json().credit_request.id as string, customer: customer.id as string };
    };
    const [plain, rate, group, mark] = [await ask(), await ask(), await ask(), await ask()];
    const approved = await decide(plain.id);
    expect(approved.statusCode).toBe(200);
    expect(taxOf(approved.json().bill)).toEqual(['1115.00', '15.00', '115.00', [['CASH', '15.00', '500.00', '75.00'], ['DIGITAL', '8.00', '500.00', '40.00']]]);
    expect((await f.customerRow(plain.customer)).outstanding).toBe('575.00');

    await set({ tax: TAX('EXCLUSIVE', '15', '10') });
    expect(await refused(await decide(rate.id))).toMatchObject({ status: 409, error: 'CREDIT_REQUEST_STALE', details: { reason: 'BILL_TOTAL_CHANGED', bill_total_now: '1125.45' } });
    await set({ tax: TAX(), method_groups: groups('DIGITAL', 'DIGITAL') });
    expect(await refused(await decide(group.id))).toMatchObject({ status: 409, error: 'CREDIT_REQUEST_STALE', details: { reason: 'BILL_TOTAL_CHANGED', bill_total_now: '1080.00' } });
    // Included in the price the total stays, but the groups' shares would be other ones: still a payment of the bill only when they fit.
    await set({ tax: TAX(), method_groups: groups('DIGITAL', 'CASH'), bill_mark: 'ITP' });
    const again = await decide(mark.id);
    expect([again.statusCode, again.json().bill.bill_label.slice(0, 4)]).toEqual([200, 'ITP-']);
    // The stale ones are approved once the setting is as it was.
    expect((await decide(rate.id)).statusCode).toBe(200);
  });

  it('a setting that changes between the reading and the bill of an approval: read again, then approved with the new mark, or stale at a new rate', async () => {
    await set({ tax: TAX(), method_groups: groups('DIGITAL'), bill_mark: null });
    /** The approval stops at the customer's row, after it read the setting; `change` is saved meanwhile. */
    const lostRace = async (change: Json) => {
      const customer = await f.customer({ credit_limit: '100' });
      const { credit_request: request } = (await f.payAndSend('Cashier', thousand(), f.payment('1150', [f.credit('1150', customer.id)], { credit_over_limit: 'REQUEST_APPROVAL' }))).json();
      const held = await h.admin.connect();
      try {
        await held.query('BEGIN');
        await held.query('SELECT 1 FROM pos_customer WHERE id = $1 FOR UPDATE', [customer.id]);
        const pid = (await held.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
        const deciding = decide(request.id);
        for (let i = 0; (await rows('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid])).length === 0; i += 1) {
          if (i === 1000) throw new Error('the approval does not wait');
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        await set(change);
        await held.query('COMMIT');
        return await deciding;
      } finally {
        await held.query('ROLLBACK');
        held.release();
      }
    };
    const marked = await lostRace({ tax: TAX(), bill_mark: 'ITP' });
    expect([marked.statusCode, marked.json().bill.bill_label]).toEqual([200, `ITP-${marked.json().bill.bill_number}`]);
    expect(await refused(await lostRace({ tax: TAX('EXCLUSIVE', '16') }))).toMatchObject({ status: 409, error: 'CREDIT_REQUEST_STALE', details: { reason: 'BILL_TOTAL_CHANGED', bill_total_now: '1160.00' } });
  });

  it('Market Delivery goes to credit at the rate of the Credit method', async () => {
    const customer = await f.customer({ credit_limit: '50000' });
    const area = await h.deliveryAreaFixture('0');
    const market = async (total: string) => f.payAndSend('Cashier', { ...f.delivery([ITEM(m.pepsi.size, 10, '1000.00')], '1000.00'), ...area.fields, order_type: 'MARKET_DELIVERY', customer_id: customer.id },
      f.payment(total, [f.credit(total, customer.id)]));
    await set({ tax: TAX(), method_groups: groups('DIGITAL', 'CASH'), bill_mark: null });
    expect((await market('1150')).json().bill.tax_lines).toEqual([{ tax_group: 'CASH', rate: '15.00', base: '1000.00', amount: '150.00' }]);
    await set({ tax: TAX(), method_groups: groups('DIGITAL', 'DIGITAL') });
    expect((await market('1150')).json()).toMatchObject({ error: 'BILL_TOTAL_CHANGED', total: '1080.00' });
    expect((await market('1080')).json().bill.tax_lines).toEqual([{ tax_group: 'DIGITAL', rate: '8.00', base: '1000.00', amount: '80.00' }]);
    await set({ tax: TAX(), method_groups: groups('DIGITAL', 'CASH') });
  });
});

describe('refunds', () => {
  beforeEach(async () => { await set({ tax: TAX(), method_groups: groups('DIGITAL'), bill_mark: null }); });
  const half = async () => (await f.paid('Manager', { ...thousand(), pos_counter_id: m.counter3 }, f.payment('1115', [f.card('540'), f.cash('575')]))).bill as Json;

  it('by parts: each rate gives back its own tax and the bill\'s refunds add up to its two taxes (acceptance 5)', async () => {
    const bill = await half();
    const [card, cash] = [part(bill, 'CARD'), part(bill, 'CASH')];
    // The rate changes in between: the refund goes by the bill.
    await set({ tax: TAX('INCLUSIVE', '20', '3') });
    const one = await refundOk(bill, [[card, '100']], '1115');
    expect([one.tax_amount, one.tax_lines, one.bill_label]).toEqual(['7.41', [{ tax_group: 'DIGITAL', rate: '8.00', base: '92.59', amount: '7.41' }], String(bill.bill_number)]);
    const two = await refundOk(bill, [[cash, '200']], '1015');
    expect([two.tax_amount, two.tax_lines]).toEqual(['26.09', [{ tax_group: 'CASH', rate: '15.00', base: '173.91', amount: '26.09' }]]);
    const both = await refund(bill, [[card, '440'], [cash, '375']], '815');
    const { refund: rest, receipt } = both.json();
    // The refund slip has the tax per rate.
    expect(receipt).toMatchObject({ tax_amount: '81.50', tax_lines: rest.tax_lines });
    expect([rest.tax_amount, rest.tax_lines.map((x: Json) => x.amount)]).toEqual(['81.50', ['48.91', '32.59']]);
    expect((await rows('SELECT sum(tax_amount)::text AS tax, sum(digital_tax_amount)::text AS digital FROM pos_refund WHERE bill_id = $1', [bill.id]))[0]).toEqual({ tax: '115.00', digital: '40.00' });
    const [audit] = await rows(`SELECT after_data AS a FROM pos_money_audit WHERE entity_type = 'REFUND' AND entity_id = $1`, [one.id]);
    expect(audit!.a).toMatchObject({ tax_amount: '7.41', tax_lines: one.tax_lines, bill_label: one.bill_label });
    expect((await refund(bill, [[card, '1']], '1')).json().error).toBe('BILL_FULLY_REFUNDED');
  });

  it('a card part paid back in cash still gives back the digital tax; with a returned item; through an approval', async () => {
    const bill = await half();
    const out = await refundOk(bill, [[part(bill, 'CARD'), '540', 'CASH']], '1115', { cancel: { scope: 'LINES', lines: [{ line_id: (await get(`/api/pos/orders/${bill.order_id}`)).lines[0].id, quantity: 5 }] } });
    expect([out.tax_lines, out.cancellation.amount]).toEqual([[{ tax_group: 'DIGITAL', rate: '8.00', base: '500.00', amount: '40.00' }], '500.00']);
    const asked = await h.call('Cashier', 'POST', `/api/pos/bills/${bill.id}/refunds`, { parts: [{ payment_id: part(bill, 'CASH').id, amount: '75' }], reason: 'Too salty', expected_refundable: '575' }, { 'idempotency-key': key() });
    expect(asked.statusCode).toBe(202);
    const decided = await h.ok('Manager', 'POST', `/api/pos/approval-requests/${asked.json().approval_request.id}/decision`, { decision: 'APPROVE' }, 200);
    expect(decided.json().refund).toMatchObject({ amount: '75.00', tax_amount: '9.78', tax_lines: [{ tax_group: 'CASH', rate: '15.00', base: '65.22', amount: '9.78' }] });
  });

  it('a bill of one group and a bill of one rate: as before', async () => {
    const card = (await f.paid('Cashier', thousand(), f.payment('1080', [f.card('1080')]))).bill;
    expect(await refundOk(card, [[part(card, 'CARD'), '540']], '1080')).toMatchObject({ tax_amount: '40.00', tax_lines: [{ tax_group: 'DIGITAL', rate: '8.00', base: '500.00', amount: '40.00' }] });
    await set({ tax: TAX('EXCLUSIVE', '16', '16') });
    const one = (await f.paid('Cashier', thousand(), f.payment('1160', [f.card('580'), f.cash('580')]))).bill;
    expect(await refundOk(one, [[part(one, 'CARD'), '290']], '1160')).toMatchObject({ tax_amount: '40.00', tax_lines: [{ tax_group: null, rate: '16.00', base: '250.00', amount: '40.00' }] });
    expect((await rows('SELECT digital_amount FROM pos_refund WHERE bill_id = $1', [one.id]))[0]!.digital_amount).toBeNull();
  });
});

describe('the bill number, its mark, the tax invoice', () => {
  it('a reprint says what the original said, whatever is set now (acceptance 6); the next number is shown', async () => {
    const make = async (body: Json) => {
      const next = (await set({ tax: TAX(), method_groups: groups('DIGITAL'), ...body })).next_bill_number;
      const made = await f.paid('Cashier', thousand(), f.payment('1080', [f.card('1080')]));
      expect(made.bill.bill_number).toBe(next);
      return made;
    };
    const itp = await make({ bill_mark: 'itp', tax_invoice: INVOICE });
    const khi = await make({ bill_mark: 'KHI', tax_invoice: { on: true, registered_name: 'Other name' } });
    const none = await make({ bill_mark: null, tax_invoice: { on: false } });
    const TEXTS = { authority: 'PRA', registered_name: 'Ideal Tasty Point', registration_no: '1234567-8' };
    expect([itp, khi, none].map(x => [x.bill.bill_label, x.bill.tax_invoice])).toEqual([
      [`ITP-${itp.bill.bill_number}`, TEXTS], [`KHI-${khi.bill.bill_number}`, { ...TEXTS, registered_name: 'Other name' }], [String(none.bill.bill_number), null]]);
    await set({ tax: null, bill_mark: 'ZZZ' });
    for (const made of [itp, khi, none]) {
      const { receipt } = (await h.ok('Cashier', 'POST', `/api/pos/bills/${made.bill.id}/reprint`, {}, 200)).json();
      const { duplicate: _d, reprint_no: _n, printed_at: _p, ...said } = made.receipt;
      expect(receipt).toMatchObject({ ...said, duplicate: true, reprint_no: 1 });
      void _d; void _n; void _p;
    }
  });

  it('is found as 15240, #15240, ITP-15240 and itp15240 (acceptance 8); another mark does not find it', async () => {
    await set({ tax: null, bill_mark: 'ITP', tax_invoice: { on: false } });
    const marked = await f.paid('Cashier', thousand(), f.payment('1000', [f.cash('1000')]));
    await set({ tax: null, bill_mark: 'K2' });
    const other = await f.paid('Cashier', thousand(), f.payment('1000', [f.cash('1000')]));
    const { order_id, bill_number: n } = marked.bill;
    const day = (await get('/api/pos/start')).day.id;
    const list = async (typed: string) => h.call('Manager', 'GET', `/api/pos/orders?state=IN_KITCHEN&day_id=${day}&view=full&bill_no=${encodeURIComponent(typed)}`);
    const trail = async (typed: string) => h.call('Owner', 'GET', `/api/activity/order-trail?number=${encodeURIComponent(typed)}`);
    for (const typed of [`${n}`, `#${n}`, ` ITP-${n} `, `itp-${n}`, `itp${n}`, `#ITP-0${n}`]) {
      const found = (await list(typed)).json() as Json[];
      expect(found.map(x => [x.id, x.bill_label])).toEqual([[order_id, `ITP-${n}`]]);
    }
    for (const typed of [`ITP-${n}`, `itp${n}`]) {
      const found = (await trail(typed)).json();
      expect([found.matched_by, found.order.id]).toEqual(['BILL', order_id]);
      expect(found.events.find((x: Json) => x.kind === 'PAID').details).toMatchObject({ bill_number: n, bill_label: `ITP-${n}` });
    }
    expect((await trail(`#${marked.order.order_number}`)).json().order.order_number).toBe(marked.order.order_number);
    expect((await list(`K2-${other.bill.bill_number}`)).json()).toHaveLength(1);
    for (const wrong of [`KHI-${n}`, `K2-${n}`]) {
      expect((await list(wrong)).json()).toEqual([]);
      expect((await trail(wrong)).statusCode).toBe(404);
    }
    for (const bad of ['ITP', 'I-T-1', '1.5', 'K2 5']) expect([(await list(bad)).statusCode, (await trail(bad)).statusCode]).toEqual([400, 400]);
    expect((await h.call('Other', 'GET', `/api/activity/order-trail?number=ITP-${n}`)).statusCode).toBe(404);
    const today = (await get('/api/pos/start')).day.business_date;
    const wise = await get(`/api/pos/reports/bills?from=${today}&to=${today}&number=${n}`);
    expect(wise.rows.find((x: Json) => x.bill_number === n)).toMatchObject({ bill_label: `ITP-${n}` });
    expect((await h.ok('Manager', 'GET', `/api/pos/reports/bills.csv?from=${today}&to=${today}&number=${n}`)).body.split('\r\n')
      .find(line => line.startsWith(`${n},`))).toMatch(new RegExp(`,ITP-${n}$`));
    // Bill wise: with the mark only that bill; another mark finds nothing.
    for (const typed of [`ITP-${n}`, `itp${n}`]) expect((await get(`/api/pos/reports/bills?from=${today}&to=${today}&number=${typed}`)).rows.map((x: Json) => x.id)).toEqual([marked.bill.id]);
    expect((await get(`/api/pos/reports/bills?from=${today}&to=${today}&number=K2-${n}`)).rows).toEqual([]);
    expect((await h.call('Manager', 'GET', `/api/pos/reports/bills?from=${today}&to=${today}&number=ITP`)).statusCode).toBe(400);
  });

  it('the activity search takes it with its mark in the whole range; a name that looks like one is still a name', async () => {
    await set({ tax: TAX(), method_groups: groups('DIGITAL'), bill_mark: 'ITP' });
    const paid = (await f.paid('Cashier', thousand(), f.payment('1150', [f.cash('1150')]))).bill;
    const n = paid.bill_number as number;
    const search = async (typed: string, range = '') => h.call('Owner', 'GET', `/api/activity?section=all&search=${encodeURIComponent(typed)}${range}`);
    const long = `&from=${new Date(Date.now() - 20 * 86_400_000).toISOString()}&to=${new Date(Date.now() + 60_000).toISOString()}`;
    for (const typed of [`ITP-${n}`, `itp${n}`, `#ITP-${n}`]) {
      for (const range of ['', long]) {
        const found = (await search(typed, range)).json() as Json[];
        expect([typed, found.length > 0, found.every(x => x.changes.some((c: Json) => c.after === `ITP-${n}`))]).toEqual([typed, true, true]);
      }
    }
    expect((await search(`KHI-${n}`)).json()).toEqual([]);
    await f.customer({ name: `Zed${n}` });
    expect(((await search(`zed${n}`)).json() as Json[]).map(x => x.text)).toEqual([expect.stringContaining(`Zed${n}`)]);
    const refusedName = await search(`zed${n}`, long);
    expect([refusedName.statusCode, refusedName.json().message]).toEqual([400, 'Naam se talash 7 din tak']);
  });

  it('every list that names a bill has the number as printed: the shift, the customer account, the approval requests', async () => {
    await set({ tax: TAX(), method_groups: groups('DIGITAL'), bill_mark: 'ITP' });
    const customer = await f.customer({ credit_limit: '50000' });
    const { bill } = await f.paid('Cashier', thousand(), f.payment('1150', [f.cash('150'), f.credit('1000', customer.id)]));
    const label = `ITP-${bill.bill_number}`;
    const entries = (await f.currentShift('Cashier')).entries as Json[];
    expect(entries.find(x => x.bill_number === bill.bill_number)).toMatchObject({ kind: 'SALE', bill_label: label });
    expect(entries.find(x => x.kind === 'FLOAT') ?? { bill_number: null, bill_label: null }).toMatchObject({ bill_number: null, bill_label: null });
    expect(((await get(`/api/pos/customers/${customer.id}/ledger`)) as Json[])[0]).toMatchObject({ kind: 'CHARGE', bill_number: bill.bill_number, bill_label: label });
    const asked = await h.call('Cashier', 'POST', `/api/pos/bills/${bill.id}/refunds`, { parts: [{ payment_id: part(bill, 'CASH').id, amount: '50' }], reason: 'Too salty', expected_refundable: '1150' }, { 'idempotency-key': key() });
    expect(asked.json().approval_request).toMatchObject({ bill_label: label });
    expect(asked.json().approval_request).not.toHaveProperty('bill_mark');
    const sent = await order();
    await h.call('Cashier', 'POST', `/api/pos/orders/${sent.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular', expected_amount: '100' }, { 'idempotency-key': key() });
    const waiting = (await get('/api/pos/approval-requests')) as unknown as Json[];
    expect(waiting.filter(x => x.bill_number === bill.bill_number || x.order?.id === sent.id).map(x => [x.kind, x.bill_label]).sort()).toEqual([['DISCOUNT', null], ['REFUND', label]]);
  });
});

describe('the day report and the activity log', () => {
  it('tax_by_rate is the tax of the bills less the refunds, per rate, and adds up to tax_collected (acceptance 9)', async () => {
    const report = await get('/api/pos/reports/day');
    const lines = report.money.tax_by_rate as Json[];
    const sum = (list: Json[], of: string) => list.reduce((n, x) => n + Math.round(Number(x[of]) * 100), 0);
    expect(sum(lines, 'tax')).toBe(Math.round(Number(report.money.tax_collected) * 100));
    expect(lines.length).toBeGreaterThan(3);
    const [cash15] = lines.filter(x => x.tax_group === 'CASH' && x.rate === '15.00');
    const [own] = await rows(`SELECT (sum(CASE WHEN b.digital_amount IS NULL THEN b.tax_amount ELSE b.tax_amount - b.digital_tax_amount END)
        - COALESCE((SELECT sum(r.tax_amount - COALESCE(r.digital_tax_amount, 0)) FROM pos_refund r JOIN pos_bill x ON x.id = r.bill_id WHERE x.tax_group = 'CASH' AND x.tax_rate = 15), 0))::text AS tax
      FROM pos_bill b WHERE b.tax_group = 'CASH' AND b.tax_rate = 15`);
    expect(cash15!.tax).toBe(own!.tax);
    const csv = (await h.ok('Manager', 'GET', '/api/pos/reports/day.csv?section=payments')).body;
    expect(csv).toContain(`\r\nSALE_BEFORE_TAX,15.00 %,CASH_RATE,${cash15!.sale_before_tax},`);
    expect(csv).toContain(`\r\nTAX,15.00 %,CASH_RATE,${cash15!.tax},`);
    expect(await h.count(`SELECT count(*) AS n FROM pos_bill b WHERE b.tax_group IS NOT NULL AND b.tax_amount <> (SELECT sum(l.tax_amount) FROM pos_tax_line l WHERE l.bill_id = b.id AND l.refund_id IS NULL)`)).toBe(0);
  });

  it('the log says it in words: rates, mark, invoice, a method\'s rate, the bill with its mark; nothing about sending to anyone', async () => {
    await set({ tax: TAX('EXCLUSIVE', '16', '16'), method_groups: groups('DIGITAL'), bill_mark: null, tax_invoice: { on: false } });
    await set({ tax: TAX('EXCLUSIVE', '17', '17') });
    const log1 = (await h.ok('Owner', 'GET', '/api/activity?section=all&limit=1')).json() as Json[];
    expect(log1[0]!.changes).toEqual([{ label: 'Tax %', kind: 'qty', before: '16', after: '17' }]);
    await set({ tax: TAX(), method_groups: groups('CASH'), bill_mark: 'ITP', tax_invoice: INVOICE });
    const paid = (await f.paid('Cashier', thousand(), f.payment('1150', [f.cash('1150')]))).bill;
    await h.ok('Cashier', 'POST', `/api/pos/bills/${paid.id}/reprint`, {}, 200);
    await refundOk(paid, [[part(paid, 'CASH'), '115']], '1150');
    const log = (await h.ok('Owner', 'GET', '/api/activity?section=all&limit=8')).json() as Json[];
    const all = log.flatMap(x => x.changes.map((c: Json) => `${c.label}: ${c.before ?? ''} > ${c.after}`));
    expect(all).toEqual(expect.arrayContaining(['Cash rate %: 17 > 15', 'Digital rate %: 17 > 8', 'Bill ka nishan:  > ITP', 'Tax invoice: Nahi > Haan', 'Rate: Digital rate > Cash rate',
      `Bill:  > ${paid.bill_label}`, 'Tax:  > Rs 150']));
    expect(log.map(x => x.text)).toEqual(expect.arrayContaining([expect.stringContaining(`bill ${paid.bill_label} dobara print kiya`)]));
    expect(JSON.stringify(log)).not.toMatch(/bhej|sent to|submitted|reported to/i);
  });
});
