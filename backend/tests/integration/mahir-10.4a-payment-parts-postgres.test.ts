import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notificationRuntimeOf } from '../../src/app.js';
import { createHarness, PASSWORD, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 10.4a (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 2, 7 points 1, 2, 3, 5, 6), on
 * real PostgreSQL through the real login and HTTP as the runtime role: a supplier payment and the money given at receiving
 * in parts, each with its account; one approval, each cheque on its own, reversal as a whole; every figure with a
 * half-counted payment; refusals; retries and parallel writes. The database rules alone: mahir-10.4a-db-postgres.
 */
const h = createHarness('mahir104a');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PAY = '/api/inventory/supplier-payments';
const BAL = '/api/inventory/supplier-balances';
const RECEIPTS = '/api/inventory/receipts';
let keyNo = 0;
const key = () => ({ 'idempotency-key': `k104-${keyNo += 1}` });
let [store, bank, wallet, otherBank, offBank, today] = ['', '', '', '', '', ''];
let line: Json = {};

const post = async (who: string, url: string, body: unknown, status = 201, headers: Record<string, string> = key()) =>
  (await h.ok(who, 'POST', url, body, status, headers)).json() as Json;
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const tried = async (who: string, url: string, body: unknown, headers: Record<string, string> = key()) => {
  const response = await h.call(who, 'POST', url, body, headers);
  const json = response.json() as Json;
  return { status: response.statusCode, error: json.error as string | undefined, reason: json.reason as string | undefined, part_no: json.part_no as number | undefined };
};
const supplier = async (name = 'Supplier'): Promise<string> => (await post('Owner', '/api/inventory/suppliers', { name: uniq(name), type: 'CREDIT' })).id;
const cash = (amount: string, cash_from = 'COUNTER'): Json => ({ amount, method: 'CASH', cash_from });
const transfer = (amount: string, account_id = bank): Json => ({ amount, method: 'BANK', account_id, reference: uniq('TRX') });
const chq = (amount: string): Json => ({ amount, method: 'CHEQUE', account_id: bank, reference: uniq('CHQ') });
const card = (amount: string): Json => ({ amount, method: 'CARD', account_id: bank });
const pay = (supplierId: string, amount: string, parts: Json[], extra: Json = {}): Json => ({ direction: 'TO_SUPPLIER', supplier_id: supplierId, amount, parts, ...extra });
const receiptBody = (supplierId: string, packs: string, amountPaid: string, payments?: Json[]) => ({
  supplier_id: supplierId, location_id: store, receipt_date: today, lines: [{ ...line, pack_quantity: packs, rate: '100' }],
  bill: { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: amountPaid, ...(payments ? { payments } : {}) },
});
const receive = (supplierId: string, packs: string, amountPaid = '0', payments?: Json[]) => post('Owner', RECEIPTS, receiptBody(supplierId, packs, amountPaid, payments));
const total = async (supplierId: string) => (await get('Owner', `${BAL}/${supplierId}/total`)).balance as string;
const statement = (supplierId: string): Promise<Json> => get('Owner', `${BAL}/${supplierId}/statement`);
const summary = async (): Promise<Json> => JSON.parse(String((await h.ok('Owner', 'GET', `${PAY}?summary=true&limit=1`)).headers['x-supplier-payment-summary']));
const balanceRow = async (supplierId: string): Promise<Json> => (await get('Owner', `${BAL}?filter=ALL`)).rows.find((r: Json) => r.supplier.id === supplierId);
const mix = () => [transfer('6000'), transfer('1000', wallet), cash('700'), cash('300', 'OFFICE'), chq('2000')];
const approve = (id: string) => post('Owner', `${PAY}/${id}/decision`, { decision: 'APPROVE' }, 200);
const mark = (id: string, body: Json, status = 200) => post('Accountant', `${PAY}/${id}/cheque`, body, status);

beforeAll(async () => {
  await h.setUp();
  for (const [who, role] of [['Manager', 'MANAGER'], ['Cashier', 'CASHIER'], ['Accountant', 'ACCOUNTANT']]) await h.addUser(who!, role!);
  // As in 4.2 D-8: a Store Keeper who receives, with and without purchase.view.
  const keeper = ['receipt.create', 'receipt.view', 'po.view', 'supplier.view', 'item.view', 'location.view', 'pack_variant.view', 'brand.view', 'uom.view'];
  await h.addUser('Buyer', 'STORE_KEEPER', { overrides: [...keeper, 'purchase.view'].map(code => [code, 'GRANT'] as [string, 'GRANT']) });
  await h.addUser('Blind', 'STORE_KEEPER', { overrides: keeper.map(code => [code, 'GRANT'] as [string, 'GRANT']) });
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  store = (await post('Owner', '/api/inventory/locations', { name: uniq('Store'), location_type: 'STORE' })).id;
  const item = await post('Owner', '/api/inventory/items', { item_name: uniq('Rice'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
  const brand = await post('Owner', '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post('Owner', '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: 'a0000000-0000-4000-8000-000000000009', conversion_factor: '1' });
  line = { item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id };
  const method = async (who: string, body: Json) => (await post(who, '/api/pos/payment-methods', { reference_required: true, ...body })).id as string;
  bank = await method('Owner', { name: 'Test Bank', kind: 'BANK', account_no: '0123-4567890-01', sort_order: 5 });
  wallet = await method('Owner', { name: 'Test Wallet', kind: 'ONLINE', sort_order: 6 });
  offBank = await method('Owner', { name: 'Closed Bank', kind: 'BANK', account_no: '0123-4567890-03', sort_order: 7 });
  await h.ok('Owner', 'PATCH', `/api/pos/payment-methods/${offBank}`, { active: false });
  otherBank = await method('Other', { name: 'Other Bank', kind: 'BANK', account_no: '0123-4567890-02', sort_order: 5 });
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('one payment in five parts (contract 7, point 2)', () => {
  it('nothing before the OK, 8,000 after it, 10,000 when the cheque clears, 0 after the reversal; every figure agrees on the way', async () => {
    const s = await supplier();
    await receive(s, '200');
    const start = await summary();
    const saved = await post('Cashier', PAY, pay(s, '10000', mix(), { note: 'Do bill' }));
    expect(saved).toMatchObject({ amount: '10000.00', method: 'PARTS', bank_name: null, reference: null, state: 'WAITING_APPROVAL', counted_amount: '0.00', to_clear_amount: '0.00', cheque: null });
    expect(saved.parts.map((p: Json) => [p.part_no, p.amount, p.method, p.cash_from, p.account_name, p.state, p.counted_on, p.cheque])).toEqual([
      [1, '6000.00', 'BANK', null, 'Test Bank', 'WAITING_APPROVAL', null, null], [2, '1000.00', 'BANK', null, 'Test Wallet', 'WAITING_APPROVAL', null, null],
      [3, '700.00', 'CASH', 'COUNTER', null, 'WAITING_APPROVAL', null, null], [4, '300.00', 'CASH', 'OFFICE', null, 'WAITING_APPROVAL', null, null],
      [5, '2000.00', 'CHEQUE', null, 'Test Bank', 'WAITING_APPROVAL', null, null]]);
    // The Owner is asked once, for the whole payment; the amount and "PARTS" only in the payload.
    while (await notificationRuntimeOf(h.app)!.processor.processOne()) { /* every due event */ }
    const notices = (await h.admin.query('SELECT payload FROM notification WHERE entity_id = $1', [saved.id])).rows;
    expect(notices).toEqual([{ payload: expect.objectContaining({ amount: '10000.00', method: 'PARTS' }) }]);
    expect((await tried('Accountant', `${PAY}/${saved.id}/cheque`, { outcome: 'CLEARED', part_id: saved.parts[4].id })).error).toBe('SUPPLIER_CHEQUE_NOT_WAITING');
    expect(await total(s)).toBe('20000.00');
    const waiting = await summary();
    // One payment, not five.
    expect([waiting.waiting.count - start.waiting.count, Number(waiting.waiting.amount) - Number(start.waiting.amount)]).toEqual([1, 10000]);
    expect(await balanceRow(s)).toMatchObject({ balance: '20000.00', waiting: { count: 1, amount: '10000.00' }, cheques: { count: 0, amount: '0.00' }, last_payment: null });
    expect((await statement(s)).balance_if_all_count).toBe('10000.00');

    const ok = await approve(saved.id);
    expect(ok).toMatchObject({ state: 'CHEQUE_TO_CLEAR', counted_on: null, counted_amount: '8000.00', to_clear_amount: '2000.00', allowed: { decide: false, cheque: true, reverse: false } });
    expect(ok.parts.map((p: Json) => [p.state, p.counted_on])).toEqual([...Array(4).fill(['COUNTED', today]), ['CHEQUE_TO_CLEAR', null]]);
    // Half counted: tiles, list, statement, "if all count" and total say the same.
    expect(await total(s)).toBe('12000.00');
    const half = await summary();
    expect([half.waiting, half.cheques.count - start.cheques.count, Number(half.cheques.amount) - Number(start.cheques.amount),
      half.month.count - start.month.count, Number(half.month.amount) - Number(start.month.amount)]).toEqual([start.waiting, 1, 2000, 1, 8000]);
    expect(await balanceRow(s)).toMatchObject({ balance: '12000.00', waiting: { count: 0, amount: '0.00' }, cheques: { count: 1, amount: '2000.00' },
      last_payment: { date: today, method: 'PARTS', amount: '8000.00' } });
    const open = await statement(s);
    expect(open).toMatchObject({ closing_balance: '12000.00', current_balance: '12000.00', balance_if_all_count: '10000.00', totals: { up: '20000.00', down: '8000.00' } });
    expect(open.pending.map((p: Json) => [p.id, p.state, p.to_clear_amount])).toEqual([[saved.id, 'CHEQUE_TO_CLEAR', '2000.00']]);
    // One line per part, in the order of the parts, each with its own account.
    expect(open.lines.map((l: Json) => [l.kind, l.number, l.down, l.balance])).toEqual([['BILL', expect.any(String), null, '20000.00'],
      ['PAYMENT', saved.number, '6000.00', '14000.00'], ['PAYMENT', saved.number, '1000.00', '13000.00'], ['PAYMENT', saved.number, '700.00', '12300.00'], ['PAYMENT', saved.number, '300.00', '12000.00']]);
    expect(open.lines.slice(1).map((l: Json) => l.details)).toEqual([expect.stringMatching(/^Bank · Test Bank · TRX.* · Do bill$/), expect.stringMatching(/^Bank · Test Wallet · TRX.* · Do bill$/),
      'Cash · Counter · Do bill', 'Cash · Office · Do bill']);
    const csv = (await h.ok('Owner', 'GET', `${BAL}/${s}/statement.csv`)).body;
    expect(csv).toMatch(/,Cheque to clear,SP-\d{6},In parts · .*5\) 2000\.00 · Cheque · Test Bank · CHQ[^,]*,2000\.00\r\n/);

    expect((await tried('Manager', `${PAY}/${saved.id}/reversal`, { reason: 'x' })).error).toBe('SUPPLIER_PAYMENT_NOT_COUNTED');
    // The only waiting cheque needs no part_id.
    const cleared = await mark(saved.id, { outcome: 'CLEARED' });
    expect(cleared).toMatchObject({ state: 'COUNTED', counted_on: today, counted_amount: '10000.00', to_clear_amount: '0.00', cheque: { outcome: 'CLEARED', by: 'Accountant Person' } });
    expect(cleared.parts[4]).toMatchObject({ state: 'COUNTED', counted_on: today, cheque: { outcome: 'CLEARED', reason: null, by: 'Accountant Person', at: cleared.cheque.at } });
    expect(await total(s)).toBe('10000.00');
    const asked = await post('Manager', `${PAY}/${saved.id}/reversal`, { reason: 'Do dafa' });
    expect(asked).toMatchObject({ state: 'REVERSAL_WAITING', parts: Array(5).fill({ state: 'REVERSAL_WAITING' }).map(p => expect.objectContaining(p)) });
    expect(await total(s)).toBe('10000.00');
    expect((await statement(s)).balance_if_all_count).toBe('20000.00');
    expect(await balanceRow(s)).toMatchObject({ waiting: { count: 1, amount: '10000.00' } });
    await post('Owner', `${PAY}/${saved.id}/reversal/${asked.reversal.id}/decision`, { decision: 'APPROVE' }, 200);
    expect(await total(s)).toBe('20000.00');
    const after = await statement(s);
    expect(after.lines.filter((l: Json) => l.kind === 'REVERSAL').map((l: Json) => [l.up, l.details])).toEqual([
      ['6000.00', expect.stringMatching(/^SP-\d+ ki ulti entry · Bank · Test Bank · .* · Do dafa$/)], ['1000.00', expect.stringContaining('Test Wallet')],
      ['700.00', `${saved.number} ki ulti entry · Cash · Counter · Do dafa`], ['300.00', `${saved.number} ki ulti entry · Cash · Office · Do dafa`], ['2000.00', expect.stringContaining('Cheque')]]);
    expect((await summary()).month).toEqual(start.month);
    expect((await balanceRow(s)).last_payment).toBeNull();
  });

  it('a bounced cheque never counts and the 8,000 stay; the reversal then takes back 8,000 and asks for that much', async () => {
    const s = await supplier();
    const saved = await post('Owner', PAY, pay(s, '10000', mix()));
    expect(saved).toMatchObject({ state: 'CHEQUE_TO_CLEAR', counted_amount: '8000.00' });
    const bounced = await mark(saved.id, { outcome: 'BOUNCED', reason: 'No funds' });
    expect(bounced).toMatchObject({ state: 'COUNTED', counted_amount: '8000.00', to_clear_amount: '0.00', allowed: {} });
    expect(bounced.parts[4]).toMatchObject({ state: 'BOUNCED', counted_on: null, cheque: { outcome: 'BOUNCED', reason: 'No funds' } });
    expect(await total(s)).toBe('-8000.00');
    const asked = await post('Accountant', `${PAY}/${saved.id}/reversal`, { reason: 'x' });
    expect((await h.admin.query('SELECT facts FROM outbox_event WHERE entity_id = $1', [asked.reversal.id])).rows[0].facts).toMatchObject({ kind: 'REVERSAL', method: 'PARTS', amount: '8000.00' });
    expect((await statement(s))).toMatchObject({ balance_if_all_count: '0.00', reversals_waiting: [{ counted_amount: '8000.00' }] });
    expect(await balanceRow(s)).toMatchObject({ waiting: { count: 1, amount: '8000.00' } });
    await post('Owner', `${PAY}/${saved.id}/reversal/${asked.reversal.id}/decision`, { decision: 'APPROVE' }, 200);
    expect(await total(s)).toBe('0.00');
    // Only a cheque, and it bounces: nothing counts, nothing to reverse.
    const only = await post('Owner', PAY, pay(s, '50', [chq('50')]));
    expect(await mark(only.id, { outcome: 'BOUNCED', reason: 'x' })).toMatchObject({ state: 'BOUNCED', method: 'CHEQUE', bank_name: 'Test Bank', counted_amount: '0.00' });
  });

  it('money back from a supplier in parts; every method alone; approval with the Owner\'s password', async () => {
    const s = await supplier();
    const back = await post('Owner', PAY, pay(s, '100', [cash('40', 'OFFICE'), transfer('60', wallet)], { direction: 'FROM_SUPPLIER' }));
    expect([back.state, await total(s)]).toEqual(['COUNTED', '100.00']);
    expect((await statement(s)).lines[0]).toMatchObject({ up: '40.00', details: 'Supplier se wapas mila · Cash · Office' });
    for (const [part, state] of [[cash('10'), 'COUNTED'], [cash('10', 'OFFICE'), 'COUNTED'], [transfer('10'), 'COUNTED'], [transfer('10', wallet), 'COUNTED'], [card('10'), 'COUNTED'],
      [chq('10'), 'CHEQUE_TO_CLEAR']] as const) {
      for (const direction of ['TO_SUPPLIER', 'FROM_SUPPLIER']) {
        const one = await post('Owner', PAY, pay(s, '10', [part], { direction }));
        expect(one).toMatchObject({ state, method: part.method, parts: [{ part_no: 1, method: part.method, cash_from: part.cash_from ?? null, reference: part.reference ?? null }] });
        expect(one.reference).toBe(part.reference ?? null);
      }
    }
    const headers = key();
    const body = pay(s, '30', [cash('20'), chq('10')]);
    const withPassword = await post('Cashier', PAY, { ...body, approver: { username: h.users.Owner!.username, password: PASSWORD } }, 201, headers);
    expect(withPassword).toMatchObject({ state: 'CHEQUE_TO_CLEAR', counted_amount: '20.00', decision: { via_password: true } });
    // The retry needs no password; another split of the same amount is another request.
    expect((await post('Cashier', PAY, { ...body, approver: { username: h.users.Owner!.username } }, 201, headers)).id).toBe(withPassword.id);
    expect((await tried('Cashier', PAY, { ...pay(s, '30', [cash('30')]), approver: { username: h.users.Owner!.username } }, headers)).error).toBe('IDEMPOTENCY_CONFLICT');
  });
});

describe('two cheques: which one (contract 7, point 3)', () => {
  it('a payment: part_id is needed while two wait, not for the last; an unknown part is 404, a cash part no cheque', async () => {
    const s = await supplier();
    const saved = await post('Owner', PAY, pay(s, '600', [cash('100'), chq('200'), chq('300')]));
    const url = `${PAY}/${saved.id}/cheque`;
    expect(await tried('Accountant', url, { outcome: 'CLEARED' })).toMatchObject({ status: 400, error: 'CHEQUE_PART_REQUIRED' });
    expect(await tried('Accountant', url, { outcome: 'CLEARED', part_id: store })).toMatchObject({ status: 404, error: 'SUPPLIER_PAYMENT_NOT_FOUND' });
    expect(await tried('Accountant', url, { outcome: 'CLEARED', part_id: saved.parts[0].id })).toMatchObject({ status: 409, error: 'SUPPLIER_CHEQUE_NOT_WAITING' });
    const headers = key();
    const body = { outcome: 'CLEARED', part_id: saved.parts[2].id };
    const first = await post('Accountant', url, body, 200, headers);
    expect(first).toMatchObject({ state: 'CHEQUE_TO_CLEAR', cheque: null, counted_amount: '400.00', to_clear_amount: '200.00' });
    expect(await post('Accountant', url, body, 200, headers)).toEqual(first);
    expect((await tried('Accountant', url, { outcome: 'CLEARED', part_id: saved.parts[1].id }, headers)).error).toBe('IDEMPOTENCY_CONFLICT');
    expect((await tried('Accountant', url, body)).error).toBe('SUPPLIER_CHEQUE_NOT_WAITING');
    expect(await mark(saved.id, { outcome: 'BOUNCED', reason: 'Sign' })).toMatchObject({ state: 'COUNTED', counted_amount: '400.00' });
    expect(await total(s)).toBe('-400.00');
  });

  it('receiving: cash and card count at once without an OK, each cheque on its own; the bill, the bills list and the receipt say the same', async () => {
    const s = await supplier();
    const a = await receive(s, '10', '900', [cash('200', 'OFFICE'), card('100'), chq('400'), chq('200')]);
    expect(a.bill).toMatchObject({ amount_paid: '900.00', balance: '100.00', payment_status: 'PARTLY', cheque_state: 'TO_CLEAR' });
    expect(a.bill).not.toHaveProperty('payment_method');
    expect(a.bill.payments.map((p: Json) => [p.part_no, p.amount, p.method, p.cash_from, p.account_name, p.state, p.counted_on])).toEqual([
      [1, '200.00', 'CASH', 'OFFICE', null, 'COUNTED', today], [2, '100.00', 'CARD', null, 'Test Bank', 'COUNTED', today],
      [3, '400.00', 'CHEQUE', null, 'Test Bank', 'CHEQUE_TO_CLEAR', null], [4, '200.00', 'CHEQUE', null, 'Test Bank', 'CHEQUE_TO_CLEAR', null]]);
    expect(await total(s)).toBe('700.00');
    // In the payments list only the cheques of the bill.
    const [row] = await get('Owner', `${PAY}?supplier_id=${s}`) as Json[];
    expect(row).toMatchObject({ source: 'RECEIVING', id: a.bill.id, receipt_id: a.id, amount: '600.00', method: 'PARTS', counted_amount: '0.00', to_clear_amount: '600.00' });
    expect(row!.parts.map((p: Json) => p.part_no)).toEqual([3, 4]);
    expect(await balanceRow(s)).toMatchObject({ cheques: { count: 2, amount: '600.00' }, last_payment: { date: today, method: 'PARTS', amount: '300.00' } });
    const url = `${PAY}/receiving/${a.bill.id}/cheque`;
    const state = async () => [(await get('Owner', `${RECEIPTS}/${a.id}`)).bill.cheque_state, (await get('Owner', `/api/inventory/purchase-bills?supplier_id=${s}`))[0].cheque_state];
    expect((await tried('Manager', url, { outcome: 'CLEARED' })).error).toBe('CHEQUE_PART_REQUIRED');
    await post('Manager', url, { outcome: 'CLEARED', part_id: a.bill.payments[2].id }, 200);
    expect([await total(s), await state()]).toEqual(['300.00', ['TO_CLEAR', 'TO_CLEAR']]);
    await post('Manager', url, { outcome: 'BOUNCED', reason: 'x' }, 200);
    expect([await total(s), await state()]).toEqual(['300.00', ['CLEARED', 'CLEARED']]);
    const lines = (await statement(s)).lines;
    expect(lines.map((l: Json) => [l.kind, l.down, l.details])).toEqual([['BILL', null, ''], ['PAID_AT_RECEIVING', '200.00', 'Cash · Office'], ['PAID_AT_RECEIVING', '100.00', 'Card · Test Bank'],
      ['PAID_AT_RECEIVING', '400.00', expect.stringMatching(/^Cheque · Test Bank · CHQ/)]]);
    // The receipt's audit row has the parts as stored, with the account.
    const audit = (await h.admin.query('SELECT after_data FROM goods_receipt_audit WHERE goods_receipt_id = $1', [a.id])).rows[0].after_data;
    expect(audit.bill).not.toHaveProperty('payment_method');
    expect(audit.bill.payments).toHaveLength(4);
    expect(audit.bill.payments[2]).toEqual({ id: a.bill.payments[2].id, part_no: 3, amount: '400.00', method: 'CHEQUE', cash_from: null, account_method_id: bank, account_name: 'Test Bank',
      reference: a.bill.payments[2].reference });
    // A payment's parts are audited by the database, one row each.
    const b = await receive(s, '1', '100', [chq('100')]);
    await post('Manager', `${PAY}/receiving/${b.bill.id}/cheque`, { outcome: 'BOUNCED', reason: 'x' }, 200);
    expect((await get('Owner', `${RECEIPTS}/${b.id}`)).bill.cheque_state).toBe('BOUNCED');
    expect((await receive(s, '1', '0', [])).bill).toMatchObject({ payments: [], cheque_state: null });
  });
});

describe('list, filters, CSV, accounts to choose from', () => {
  it('the filter by method and the search find any part; the CSV has one row a payment with its parts as text; an account renamed later keeps its old name', async () => {
    const s = await supplier();
    const trx = { ...transfer('60'), reference: '=2+5' };
    const mixed = await post('Owner', PAY, pay(s, '100', [cash('40'), trx]));
    const plain = await post('Owner', PAY, pay(s, '5', [cash('5', 'OFFICE')]));
    const bill = await receive(s, '1', '100', [cash('60'), { ...chq('40'), reference: 'FINDME-9' }]);
    const ids = async (query: string) => (await get('Owner', `${PAY}?supplier_id=${s}&${query}`)).map((r: Json) => r.id);
    expect(await ids('method=CASH')).toEqual([plain.id, mixed.id]); // the bill's row is its cheque
    expect(await ids('method=BANK')).toEqual([mixed.id]);
    expect(await ids('method=CHEQUE')).toEqual([bill.bill.id]);
    expect(await ids(`search=${encodeURIComponent('=2+5')}`)).toEqual([mixed.id]);
    expect(await ids('search=findme')).toEqual([bill.bill.id]);
    expect((await h.call('Owner', 'GET', `${PAY}?method=PARTS`)).statusCode).toBe(400);
    const file = (await h.ok('Owner', 'GET', `${PAY}/export.csv?supplier_id=${s}`)).body.replace('\ufeff', '').trim().split('\r\n');
    expect(file).toHaveLength(4);
    expect(file[0]).toMatch(/,Note,Parts$/);
    expect(file[3]).toMatch(/^SP-\d+,.*,To supplier,In parts,,,100\.00,.*,1\) 40\.00 · Cash · Counter · Counted; 2\) 60\.00 · Bank · Test Bank · =2\+5 · Counted$/);
    // Pages: every payment once, each with all its parts.
    const first = await h.ok('Owner', 'GET', `${PAY}?supplier_id=${s}&limit=2`);
    const second = await h.ok('Owner', 'GET', `${PAY}?supplier_id=${s}&limit=2&cursor=${encodeURIComponent(String(first.headers['x-next-cursor']))}`);
    expect([...first.json(), ...second.json()].map((r: Json) => [r.id, r.parts.length])).toEqual([[bill.bill.id, 1], [plain.id, 1], [mixed.id, 2]]);
    await h.ok('Owner', 'PATCH', `/api/pos/payment-methods/${bank}`, { name: 'Renamed Bank' });
    expect((await get('Owner', `${PAY}/${mixed.id}`)).parts[1].account_name).toBe('Test Bank');
    await h.ok('Owner', 'PATCH', `/api/pos/payment-methods/${bank}`, { name: 'Test Bank' });
  });

  it('accounts: active banks and wallets of the branch, last 4 only; at receiving for receipt.create with purchase.view', async () => {
    const accounts = [{ id: bank, name: 'Test Bank', kind: 'BANK', account_last4: '9001' }, { id: wallet, name: 'Test Wallet', kind: 'ONLINE', account_last4: null }];
    const options = await get('Cashier', `${PAY}/options`);
    expect(options.accounts).toEqual(accounts);
    expect(options).not.toHaveProperty('banks');
    const url = '/api/inventory/purchase-bills/payment-accounts';
    expect(await get('Buyer', url)).toEqual({ accounts });
    expect((await get('Other', url)).accounts.map((x: Json) => x.id)).toEqual([otherBank]);
    for (const who of ['Cashier', 'Blind', 'Accountant']) expect({ who, status: (await h.call(who, 'GET', url)).statusCode }).toEqual({ who, status: 403 });
    expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
  });
});

describe('refusals: the same rules for a payment and at receiving; nothing is written', () => {
  it('sum, cash source, account, reference, wallet, other branch, switched off; the old shape', async () => {
    const s = await supplier();
    const counts = () => h.count('SELECT (SELECT count(*) FROM supplier_payment) + (SELECT count(*) FROM purchase_bill) + (SELECT count(*) FROM supplier_payment_part) + (SELECT sum(last_number) FROM inventory_doc_counter) AS n');
    const before = await counts();
    const good = cash('40');
    const cases: [Json[], string, number | undefined][] = [
      [[good, cash('59.99')], 'PARTS_NOT_EQUAL', undefined], [[good, cash('60.01')], 'PARTS_NOT_EQUAL', undefined],
      [[good, { amount: '60', method: 'CASH' }], 'CASH_FROM_REQUIRED', 2], [[{ ...transfer('100'), cash_from: 'OFFICE' }], 'CASH_FROM_NOT_ALLOWED', 1],
      [[good, { amount: '60', method: 'BANK', reference: 'x' }], 'ACCOUNT_REQUIRED', 2], [[{ ...cash('100'), account_id: bank }], 'ACCOUNT_NOT_ALLOWED', 1],
      [[good, transfer('60', otherBank)], 'ACCOUNT_INVALID', 2], [[good, transfer('60', offBank)], 'ACCOUNT_INVALID', 2], [[good, transfer('60', store)], 'ACCOUNT_INVALID', 2],
      [[{ ...chq('100'), account_id: wallet }], 'ACCOUNT_INVALID', 1], [[good, { ...card('60'), account_id: wallet }], 'ACCOUNT_INVALID', 2],
      [[good, { amount: '60', method: 'CHEQUE', account_id: bank }], 'REFERENCE_REQUIRED', 2], [[{ amount: '100', method: 'BANK', account_id: bank }], 'REFERENCE_REQUIRED', 1],
      [[{ ...cash('100'), reference: 'x' }], 'REFERENCE_NOT_ALLOWED', 1]];
    for (const [parts, reason, part_no] of cases) {
      expect({ parts, ...await tried('Manager', PAY, pay(s, '100', parts)) }).toEqual({ parts, status: 400, error: 'INVALID_SUPPLIER_PAYMENT', reason, part_no });
      expect({ parts, ...await tried('Owner', PAY, pay(s, '100', parts, { direction: 'FROM_SUPPLIER' })) }).toMatchObject({ parts, status: 400, reason, part_no });
      expect({ parts, ...await tried('Owner', RECEIPTS, receiptBody(s, '5', '100', parts)) }).toEqual({ parts, status: 400, error: 'INVALID_BILL', reason, part_no });
    }
    expect(await tried('Owner', RECEIPTS, receiptBody(s, '5', '100'))).toMatchObject({ error: 'INVALID_BILL', reason: 'PARTS_NOT_EQUAL' });
    expect(await tried('Owner', RECEIPTS, receiptBody(s, '5', '0', [good]))).toMatchObject({ error: 'INVALID_BILL', reason: 'PARTS_NOT_EQUAL' });
    expect(await tried('Owner', RECEIPTS, receiptBody(s, '1', '100.01', [cash('100.01')]))).toMatchObject({ error: 'INVALID_BILL', reason: 'PAID_OVER_TOTAL' });
    const eleven = Array.from({ length: 11 }, () => cash('1'));
    for (const bad of [pay(s, '11', eleven), pay(s, '5', []), pay(s, '5', [{ ...cash('5'), state: 'COUNTED' }]), { direction: 'TO_SUPPLIER', supplier_id: s, amount: '5', method: 'CASH' }]) {
      expect((await tried('Manager', PAY, bad)).error).toBe('VALIDATION_ERROR');
    }
    expect((await tried('Owner', RECEIPTS, receiptBody(s, '5', '11', eleven))).error).toBe('VALIDATION_ERROR');
    const old = receiptBody(s, '5', '5');
    expect((await tried('Owner', RECEIPTS, { ...old, bill: { ...old.bill, payment_method: 'CASH' } })).error).toBe('VALIDATION_ERROR');
    expect(await counts()).toBe(before);
    // Ten parts, and paisa that a float would not add up.
    expect((await post('Owner', PAY, pay(s, '1', Array.from({ length: 10 }, () => cash('0.1'))))).parts).toHaveLength(10);
  });

  it('another branch: a part of this branch cannot be marked from there', async () => {
    const s = await supplier();
    const saved = await post('Owner', PAY, pay(s, '30', [chq('10'), chq('20')]));
    expect(await tried('Other', `${PAY}/${saved.id}/cheque`, { outcome: 'CLEARED', part_id: saved.parts[0].id })).toMatchObject({ status: 404, error: 'SUPPLIER_PAYMENT_NOT_FOUND' });
    const theirs = await post('Other', PAY, pay(s, '7', [{ ...chq('7'), account_id: otherBank }]));
    expect(await tried('Other', `${PAY}/${theirs.id}/cheque`, { outcome: 'CLEARED', part_id: saved.parts[0].id })).toMatchObject({ status: 404 });
    expect((await get('Owner', `${PAY}/${saved.id}`)).to_clear_amount).toBe('30.00');
  });
});

describe('parallel (contract 7, point 6)', () => {
  const outcome = async (calls: Promise<{ status: number; error: string | undefined }>[]) => (await Promise.all(calls)).map(r => r.status < 300 ? 'ok' : r.error).sort();
  it('one cheque marked twice counts once; two cheques of one payment both count; a clearing against a reversal never leaves half of it', async () => {
    const s = await supplier();
    const one = await post('Owner', PAY, pay(s, '100', [cash('40'), chq('60')]));
    expect(await outcome([tried('Manager', `${PAY}/${one.id}/cheque`, { outcome: 'CLEARED' }), tried('Accountant', `${PAY}/${one.id}/cheque`, { outcome: 'BOUNCED', reason: 'x' })]))
      .toEqual(['SUPPLIER_CHEQUE_NOT_WAITING', 'ok']);
    const two = await post('Owner', PAY, pay(s, '100', [chq('40'), chq('60')]));
    expect(await outcome(two.parts.map((p: Json) => tried('Manager', `${PAY}/${two.id}/cheque`, { outcome: 'CLEARED', part_id: p.id })))).toEqual(['ok', 'ok']);
    expect((await get('Owner', `${PAY}/${two.id}`))).toMatchObject({ state: 'COUNTED', counted_amount: '100.00' });
    for (let i = 0; i < 5; i += 1) {
      const p = await post('Owner', PAY, pay(s, '100', [cash('40'), chq('60')]));
      const before = Number(await total(s));
      const results = await outcome([tried('Manager', `${PAY}/${p.id}/cheque`, { outcome: 'CLEARED' }), tried('Owner', `${PAY}/${p.id}/reversal`, { reason: 'x' })]);
      const now = await get('Owner', `${PAY}/${p.id}`);
      if (results.includes('SUPPLIER_PAYMENT_NOT_COUNTED')) expect([now.state, Number(await total(s))]).toEqual(['COUNTED', before - 60]);
      else expect([results, now.state, Number(await total(s))]).toEqual([['ok', 'ok'], 'REVERSED', before + 40]);
    }
    const headers = key();
    const body = pay(s, '3', [cash('1'), cash('2', 'OFFICE')]);
    const same = await Promise.all([1, 2, 3].map(() => post('Cashier', PAY, body, 201, headers)));
    expect(new Set(same.map(r => r.id)).size).toBe(1);
    expect(await h.count('SELECT count(*) AS n FROM supplier_payment_part WHERE payment_id = $1', [same[0]!.id])).toBe(2);
  });
});
