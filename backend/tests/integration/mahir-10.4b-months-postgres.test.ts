import { afterAll, beforeAll, expect, it } from 'vitest';
import { B, cash, purchaseBooks, type Json } from './helpers/purchase-books.js';

/**
 * Mahir parity slice 10.4b (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 3 to 5, 7 points 1, 2, 4, 5, 7) on real
 * PostgreSQL through the API as the runtime role: three months from the opening to the lock against a hand calculation, the food
 * cost entry, places without a count, reopening, the purchase tax setting, the paper behind an entry, and the checks S-6 and S-9.
 */
const k = purchaseBooks('mahir104bm');
const { h, w, on, runNow, flat, lines, balance, rows, get, post, tried, close, monthOf, partsOf } = k;
const API = '/api/accounts';
let big: Json;
let noTaxBill: Json;
let count2: Json;
/** What the wasted goods cost over 500.00: the price of a wastage is the inventory's rule (last or average rate, PKQ-313); the books take its stored cost. */
let over = 0;
const rs = (amount: number) => Math.round(amount * 100) / 100;
const checks = (month: string, who = 'Owner') => get(`${API}/checks?month=${month}`, who);
const preview = async (start: string, who = 'Owner') => get(`${API}/months/${await k.monthId(start)}/close-preview`, who);
const refOf = async (entryId: string) => (await get(`${API}/entries/${entryId}`)).source_ref;

beforeAll(async () => {
  await k.world('2026-09-01');
  await on('2026-08-31', () => k.bill('2026-08-31', '50', '100'));
  // Late: dated before the start and written before the cut-off, so inside the opening.
  await on('2026-09-01', () => k.bill('2026-08-31', '10', '120', {}, [cash('OFFICE', '200')]), '09:00');
  await on('2026-09-01', () => k.opening({ 1020: '50000', 1110: '100000' }), '10:00');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

it('the opening holds what was written up to its cut-off: nothing of it is pending or posted again', async () => {
  expect(await runNow()).toEqual({ posted: 0, nothing: 0, pending: [] });
  expect([await balance('1310'), await balance('2010', undefined, w.s1)]).toEqual([6200, -6000]);
  expect(await get(`${API}/purchase-tax`, 'Accountant')).toEqual({ claimed_back: true, changed_by: null, changed_at: null, claim_balance: '0.00' });
});

it('September event by event: P1, P2, P3, P4, P6, P9, P10, the tax setting, and the paper of each entry', async () => {
  const after = await on('2026-09-02', () => k.bill('2026-08-31', '5', '100'));
  big = await on('2026-09-05', () => k.bill('2026-09-05', '100', '100', { discount_value: '500', other_charges: '300', tax_amount: '950' },
    [cash('OFFICE', '1000'), { method: 'BANK', account_id: w.bank, reference: 'T1', amount: '2000' }, { method: 'CHEQUE', account_id: w.bank, reference: 'C1', amount: '3000' }]));
  const back = await on('2026-09-08', () => k.giveBack(big, '10'));
  // Five events wait: the month cannot be locked and says what is missing; the cheque does not hold it up.
  expect(await monthOf('2026-09-01')).toMatchObject({ unposted_events: 5, close: null, allowed: { lock: false } });
  const open = await checks('2026-09');
  expect(open.pending_events.map((x: Json) => [x.kind, x.number?.slice(0, 3) ?? null, x.event_date, x.entry_date, x.reason])).toEqual([
    ['PURCHASE_BILL', 'GR-', '2026-08-31', '2026-09-01', 'WAITING'], ['PURCHASE_BILL', 'GR-', '2026-09-05', '2026-09-05', 'WAITING'], ['SUPPLIER_PART', 'GR-', '2026-09-05', '2026-09-05', 'WAITING'],
    ['SUPPLIER_PART', 'GR-', '2026-09-05', '2026-09-05', 'WAITING'], ['PURCHASE_RETURN', 'RT-', '2026-09-08', '2026-09-08', 'WAITING']]);
  expect(open.pending_events.map((x: Json) => x.supplier_name)).toEqual(Array(5).fill('Supplier One'));
  expect(open).toMatchObject({ all_equal: false, differences: 0 });
  expect(open.suppliers.every((x: Json) => x.suppliers === null)).toBe(true);
  expect(open.stock.filter((x: Json) => x.purchases === null).map((x: Json) => x.date)).toEqual(['2026-09-05', '2026-09-08']);
  const refused = await close('2026-09-01');
  expect(refused).toMatchObject({ status: 409, error: 'MONTH_HAS_UNPOSTED', body: { unposted_days: [] } });
  expect(refused.body.unposted_events).toHaveLength(5);
  // Month lock and "Run now" need no right to the ledger: no supplier there.
  expect(refused.body.unposted_events.some((x: Json) => 'supplier_name' in x)).toBe(false);

  expect(await runNow()).toEqual({ posted: 5, nothing: 0, pending: [] });
  expect((await lines(after.bill.id)).map(l => [l.rule, l.code, l.amount, l.date, l.event])).toEqual([['P1', '1310', 500, '2026-09-01', '2026-08-31'], ['P1', '2010', -500, '2026-09-01', '2026-08-31']]);
  const bill = await lines(big.bill.id);
  expect(flat(bill)).toEqual([['P1', '1310', 9800], ['P1', '1320', 950], ['P1', '2010', -10750]]);
  expect(flat(await lines(back.id))).toEqual([['P3', '2010', 1045], ['P3', '5010', 30], ['P3', '1310', -980], ['P3', '1320', -95]]);
  const parts = await partsOf(big.bill.id);
  expect(flat(await lines(parts[0]!))).toEqual([['P2', '2010', 1000], ['P2', '1020', -1000]]);
  const viaBank = await lines(parts[1]!);
  expect(flat(viaBank)).toEqual([['P2', '2010', 2000], ['P2', '1110', -2000]]);
  expect(viaBank[1]!.remark).toMatch(/^GR-\d{6}, Supplier One, T1$/);
  // A bill and the money given with it open the receipt, a return itself.
  expect([await refOf(bill[0]!.entry_id), await refOf(viaBank[0]!.entry_id), await refOf((await lines(back.id))[0]!.entry_id)])
    .toEqual([{ kind: 'RECEIPT', id: big.id }, { kind: 'RECEIPT', id: big.id }, { kind: 'PURCHASE_RETURN', id: back.id }]);

  await on('2026-09-10', () => post(`/api/inventory/supplier-payments/receiving/${big.bill.id}/cheque`, { outcome: 'CLEARED' }, 200));
  const waste = await on('2026-09-12', () => k.waste('5'));
  await on('2026-09-15', () => k.adjust('3'));
  const payment = await on('2026-09-19', () => k.pay('2000', [cash('COUNTER', '2000')], 'Manager'));
  expect(await runNow()).toMatchObject({ posted: 2, pending: [] }); // the payment waits for the Owner: no event yet
  await on('2026-09-20', () => post(`/api/inventory/supplier-payments/${payment.id}/decision`, { decision: 'APPROVE' }, 200));
  await on('2026-09-25', () => k.setTax(false));
  noTaxBill = await on('2026-09-26', () => k.bill('2026-09-26', '10', '100', { tax_amount: '50' }));
  const back2 = await on('2026-09-27', () => k.giveBack(big, '1'));
  await on('2026-09-28', () => post(`/api/inventory/supplier-balances/${w.s2}/opening`, { side: 'WE_OWE', amount: '700', as_of_date: '2026-08-01', expected_version: 0 }));
  expect(await runNow()).toMatchObject({ posted: 4, pending: [] });
  expect((await lines(parts[2]!)).map(l => [l.rule, l.code, l.amount, l.date])).toEqual([['P6', '2010', 3000, '2026-09-10'], ['P6', '1110', -3000, '2026-09-10']]);
  over = rs(Number((await rows('SELECT sum(cost)::text AS cost FROM wastage_line WHERE wastage_id = $1', [waste.id]))[0]!.cost) - 500);
  expect(Math.abs(over)).toBeLessThan(1);
  const wasted = await lines(waste.id);
  expect(wasted.map(l => [l.rule, l.code, l.amount, l.date])).toEqual([['P10', '5020', rs(500 + over), '2026-09-12'], ['P10', '1310', rs(-500 - over), '2026-09-12']]);
  const paid = await lines((await partsOf(payment.id))[0]!);
  expect(paid.map(l => [l.rule, l.code, l.amount, l.date])).toEqual([['P4', '2010', 2000, '2026-09-20'], ['P4', '1910', -2000, '2026-09-20']]);
  expect(flat(await lines(noTaxBill.bill.id))).toEqual([['P1', '1310', 1000], ['P1', '6100', 50], ['P1', '2010', -1050]]);
  expect(flat(await lines(back2.id))).toEqual([['P3', '2010', 104.5], ['P3', '5010', 3], ['P3', '1310', -98], ['P3', '1320', -9.5]]);
  const old = (await rows('SELECT id FROM supplier_opening_balance WHERE supplier_id = $1', [w.s2]))[0]!.id;
  expect([await refOf(wasted[0]!.entry_id), await refOf(paid[0]!.entry_id), await refOf((await lines(old))[0]!.entry_id)])
    .toEqual([{ kind: 'WASTAGE', id: waste.id }, { kind: 'SUPPLIER_PAYMENT', id: payment.id }, { kind: 'SUPPLIER', id: w.s2 }]);
  expect({ stock: await balance('1310'), s1: await balance('2010', undefined, w.s1), s2: await balance('2010', undefined, w.s2), claim: await balance('1320'), tax: await balance('6100'),
    office: await balance('1020'), bank: await balance('1110'), sort: await balance('1910') })
    .toEqual({ stock: rs(15922 - over), s1: -9150.5, s2: -700, claim: 845.5, tax: 50, office: 49000, bank: 95000, sort: -2000 });
  expect(await get(`${API}/purchase-tax`, 'Accountant')).toEqual({ claimed_back: false, changed_by: 'Owner Person', changed_at: expect.stringMatching(/^2026-09-25T/), claim_balance: '845.50' });
}, 60_000);

it('September is locked: first the missing count, then counted; food used 3,938.87', async () => {
  const seen = await preview('2026-09-01', 'Closer');
  expect(seen).toMatchObject({ status: 'OPEN', blocked_by: [], needs_owner: true, can_lock: false, uncounted: [{ location_id: w.store, name: 'Main Store', items: 1, open_counts: 0 }], unvalued: [] });
  expect((await preview('2026-09-01')).can_lock).toBe(true);
  expect(await close('2026-09-01', 'Closer')).toMatchObject({ status: 409, error: 'MONTH_COUNT_MISSING', body: { places: [{ location_id: w.store, items: 1 }] } });
  expect(await close('2026-09-01', 'Closer', [w.store])).toMatchObject({ status: 403, error: 'FORBIDDEN' });
  expect(await close('2026-10-01', 'Owner', [w.store])).toMatchObject({ status: 409, error: 'EARLIER_MONTH_OPEN', body: { earlier_month: '2026-09-01' } });
  expect((await preview('2026-10-01')).blocked_by).toEqual(['EARLIER_MONTH_OPEN']);
  await expect(k.rt(`UPDATE acc_month SET status = 'LOCKED', changed_by = $1 WHERE start_date = '2026-09-01'`, [h.users.Owner!.id])).rejects.toThrow(/MONTH_CLOSE_REQUIRED/);

  const count = await on('2026-09-30', () => k.startCount(w.store, '120'), '23:00');
  expect(await close('2026-09-01')).toMatchObject({ error: 'MONTH_COUNT_MISSING', body: { places: [{ open_counts: 1 }] } });
  await on('2026-09-30', () => k.finalise(count), '23:30');
  const figures = { opening_stock: '6200.00', purchases: '11300.00', returned: '1078.00', returned_lost: '33.00', wasted: (500 + over).toFixed(2), adjusted: '300.39', count_difference: '3604.84', other_used: (0.64 - over).toFixed(2),
    closing_stock: '12016.13', food_used: (3938.87 - over).toFixed(2), food_cost: '4438.87' };
  const ready = await preview('2026-09-01', 'Closer');
  expect(ready).toMatchObject({ can_lock: true, needs_owner: false, uncounted: [], figures });
  const year = await close('2026-09-01', 'Closer');
  expect(year.status).toBe(200);
  const month = year.body.months.find((m: Json) => m.start_date === '2026-09-01');
  expect(month).toMatchObject({ status: 'LOCKED', unposted_events: 0, close: { close_no: 1, entry: { number: expect.stringMatching(/^AE-\d{6}$/) }, figures, uncounted: [], unvalued: [], closed_by: 'Closer Person' } });
  const food = await lines(month.id);
  // Debits stand first; which side "Istemal hua" takes depends on `over`.
  const byRemark = (x: unknown[], y: unknown[]) => String(x[3]).localeCompare(String(y[3]));
  expect(food.map(l => [l.rule, l.code, l.amount, l.remark, l.date]).sort(byRemark)).toEqual([['P11', '5010', rs(0.64 - over), 'Istemal hua', '2026-09-30'], ['P11', '5010', 300.39, 'Stock adjustments', '2026-09-30'],
    ['P11', '5010', 3604.84, 'Ginti ke farq', '2026-09-30'], ['P11', '1310', rs(-3905.87 + over), 'Ginti ke baad stock', '2026-09-30']].sort(byRemark));
  expect(await refOf(month.close.entry.id)).toEqual({ kind: 'MONTH', id: month.id });
  expect([await balance('1310', '2026-09-30'), await balance('5010'), await balance('5020')]).toEqual([12016.13, rs(3938.87 - over), rs(500 + over)]);
  expect(await close('2026-09-01')).toMatchObject({ status: 409, error: 'MONTH_STATE_CHANGED' });
  expect((await preview('2026-09-01')).blocked_by).toEqual(['MONTH_LOCKED']);
}, 60_000);

it('October: a bill of the locked month is late; places without a count: only the Owner, only the named ones, marked', async () => {
  await on('2026-10-10', () => k.bill('2026-10-10', '20', '110'));
  await runNow();
  const late = await on('2026-10-12', () => k.bill('2026-09-29', '10', '100'));
  await on('2026-10-12', runNow); // posted on "today", which the clock of the test then calls 12 October
  expect((await lines(late.bill.id)).map(l => [l.code, l.amount, l.date, l.event])).toEqual([['1310', 1000, '2026-10-12', '2026-09-29'], ['2010', -1000, '2026-10-12', '2026-09-29']]);
  await on('2026-10-20', () => k.adjust('2'));
  // One more place than he was shown refuses.
  expect(await close('2026-10-01', 'Owner', [w.store2])).toMatchObject({ status: 409, error: 'MONTH_COUNT_MISSING', body: { places: [{ location_id: w.store }] } });
  expect((await close('2026-10-01', 'Owner', [w.store])).status).toBe(200);
  const month = await monthOf('2026-10-01', 'Accountant');
  expect(month.close).toMatchObject({ uncounted: [{ location_id: w.store, items: 1, open_counts: 0 }],
    figures: { opening_stock: '12016.13', purchases: '3200.00', adjusted: '202.88', closing_stock: '15013.25', food_used: '202.88' } });
  expect(flat(await lines(month.id))).toEqual([['P11', '5010', 202.88], ['P11', '1310', -202.88]]);
  expect((await get(`${API}/entries/${month.close.entry.id}`)).narration).toBe('Mahine ki ginti, 10-2026, ginti poori nahi');
  const september = await checks('2026-09');
  expect(september.late).toEqual([{ id: (await lines(late.bill.id))[0]!.entry_id, number: expect.stringMatching(/^AE-/), kind: 'PURCHASE_BILL', narration: expect.stringContaining('Supplier One'), event_date: '2026-09-29', entry_date: '2026-10-12' }]);
}, 60_000);

it('November: more counted than booked turns the entry round; reopened and locked again posts only the difference', async () => {
  await on('2026-11-05', () => k.bill('2026-11-05', '10', '100', {}, [], w.store2));
  await runNow();
  const count = await on('2026-11-30', () => k.startCount(w.store, '150'), '22:00');
  await on('2026-11-30', () => k.finalise(count), '22:10');
  count2 = await on('2026-11-30', () => k.startCount(w.store2, '7'), '22:20');
  expect((await close('2026-11-01', 'Owner', [w.store2])).status).toBe(200);
  const id = await k.monthId('2026-11-01');
  expect(flat(await lines(id))).toEqual([['P11', '1310', 202.7], ['P11', '5010', -202.7]]);
  expect(await balance('1310', '2026-11-30')).toBe(16215.95);
  // Three months in a row: Σ food used = opening + purchases − returns − wastage − the last closing.
  const sum = (await rows(`SELECT sum(food_used)::text AS used, (6200 + sum(purchases) - sum(returned - returned_lost) - sum(wasted) - 16215.95)::text AS expected FROM acc_month_close`))[0]!;
  expect(sum).toEqual({ used: (3939.05 - over).toFixed(2), expected: (3939.05 - over).toFixed(2) });
  await k.finalise(count2);
  const reopen = (reason: string) => post(`${API}/months/${id}/reopen`, { reason }, 200);
  const opened = (await reopen('Ginti baad mein lagi')).months.find((m: Json) => m.id === id);
  expect(opened).toMatchObject({ status: 'OPEN', close: null });
  expect((await close('2026-11-01')).status).toBe(200);
  expect(flat(await lines(id, 'COUNT_2'))).toEqual([['P11', '5010', 304.05], ['P11', '1310', -304.05]]);
  expect((await monthOf('2026-11-01')).close).toMatchObject({ close_no: 2, uncounted: [], figures: { food_used: '101.35' } });
  await reopen('Kuch nahi');
  expect((await close('2026-11-01')).status).toBe(200);
  expect((await monthOf('2026-11-01')).close).toMatchObject({ close_no: 3, entry: null, figures: { food_used: '101.35' } });
}, 60_000);

it('S-6 and S-9: every day of three months equals the lists; a planted difference shows with its name; the CSV has them', async () => {
  for (const month of ['2026-09', '2026-10', '2026-11']) {
    const answer = await checks(month, 'Accountant');
    expect({ month, differences: answer.differences, all: answer.all_equal, days: answer.suppliers.length, stock: answer.stock.length, pending: answer.pending_events })
      .toEqual({ month, differences: 0, all: true, days: month === '2026-10' ? 31 : 30, stock: month === '2026-10' ? 31 : 30, pending: [] });
    expect(answer.suppliers.at(-1).suppliers).toMatchObject({ equal: true, difference: '0.00' });
    expect(answer.closing_stock).toMatchObject({ difference: '0.00', report_value: expect.stringMatching(/^\d+\.\d{2}$/) });
  }
  const csv = async () => (await h.ok('Accountant', 'GET', `${API}/checks/export.csv?month=2026-09`)).body.replace('\ufeff', '').trim().split('\r\n');
  expect(await csv()).toEqual([expect.stringMatching(/,Suppliers,Suppliers that differ,Purchases,Goods returned,Wastage$/), 'Stock at the end of the locked month,Ledger,Closing stock,Difference,Stock value report',
    expect.stringMatching(/^2026-09,12016\.13,12016\.13,0\.00,\d+\.\d{2}$/)]);
  const plant = (by: number) => k.asOwner(q => q('UPDATE purchase_bill SET other_charges = other_charges + $2, bill_total = bill_total + $2 WHERE id = $1', [noTaxBill.bill.id, by]));
  await plant(7);
  const wrong = await checks('2026-09', 'Accountant');
  // From the day of the bill on the supplier differs; the purchases only on that day.
  expect(wrong).toMatchObject({ all_equal: false, differences: 5 + 1 });
  expect(wrong.suppliers.filter((x: Json) => !x.suppliers.equal).map((x: Json) => x.date)).toEqual(['2026-09-26', '2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30']);
  expect(wrong.suppliers.at(-1).suppliers.differing).toEqual([{ id: w.s1, name: 'Supplier One', ledger: expect.any(String), source: expect.any(String), difference: '-7.00' }]);
  expect(wrong.stock.find((x: Json) => x.date === '2026-09-26').purchases).toEqual({ ledger: '1000.00', source: '1007.00', difference: '-7.00' });
  const lineOf = (await csv()).find(x => x.startsWith('2026-09-26,'))!;
  expect(lineOf).toMatch(/,-7\.00,1,-7\.00,0\.00,0\.00$/);
  await plant(-7);
  const october = await k.monthId('2026-10-01');
  await k.asOwner(q => q(`UPDATE acc_month_close SET closing_stock = closing_stock - 5, food_used = food_used + 5 WHERE month_id = $1`, [october]));
  expect(await checks('2026-10')).toMatchObject({ differences: 1, closing_stock: { difference: '5.00' } });
  await k.asOwner(q => q(`UPDATE acc_month_close SET closing_stock = closing_stock + 5, food_used = food_used - 5 WHERE month_id = $1`, [october]));
}, 60_000);

it('who may: tax setting and places Owner only, preview the month lock, another branch nothing; the same choice again writes nothing', async () => {
  const id = await k.monthId('2026-12-01');
  for (const [who, method, url, body] of [['Manager', 'GET', '/purchase-tax'], ['Manager', 'GET', `/months/${id}/close-preview`], ['Accountant', 'GET', `/months/${id}/close-preview`],
    ['Accountant', 'PUT', '/purchase-tax', { claimed_back: true }], ['Closer', 'PUT', '/purchase-tax', { claimed_back: true }], ['Closer', 'GET', '/checks?month=2026-09']] as const) {
    expect({ who, url, ...(({ status, error }) => ({ status, error }))(await tried(who, method, `${API}${url}`, body)) }).toEqual({ who, url, status: 403, error: 'FORBIDDEN' });
  }
  const before = await get(`${API}/purchase-tax`);
  await k.setTax(false);
  expect(await get(`${API}/purchase-tax`)).toEqual(before);
  expect((await tried('Owner', 'PUT', `${API}/purchase-tax`, { claimed_back: 'yes' })).status).toBe(400);
  expect((await tried('Owner', 'POST', `${API}/months/${id}/lock`, { accept_uncounted: ['x'] })).status).toBe(400);
  // The running month by the books' own clock (its year is the first one, up to 2027-06-30).
  const running = (await rows(`SELECT to_char(date_trunc('month', acc_today()), 'YYYY-MM-DD') AS start`))[0]!.start as string;
  expect(await close(running, 'Owner', [w.store])).toMatchObject({ status: 409, error: 'MONTH_NOT_OVER' });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  for (const url of ['/purchase-tax', `/months/${id}/close-preview`]) expect(await tried('Other', 'GET', `${API}${url}`)).toMatchObject({ status: 409, error: 'NOT_SET_UP' });
  expect(await tried('Other', 'PUT', `${API}/purchase-tax`, { claimed_back: false })).toMatchObject({ status: 409, error: 'NOT_SET_UP' });
  await post(`${API}/setup`, { start_date: '2026-09-01' }, 201, 'Other');
  for (const [method, url] of [['GET', 'close-preview'], ['POST', 'lock']] as const) expect(await tried('Other', method, `${API}/months/${id}/${url}`, method === 'POST' ? {} : undefined)).toMatchObject({ status: 404, error: 'MONTH_NOT_FOUND' });
  expect(await get(`${API}/checks?month=2026-09`, 'Other')).toMatchObject({ suppliers: [], stock: [], closing_stock: null, pending_events: [], late: [] });
  expect(await get(`${API}/to-sort/pairs`, 'Other')).toEqual([]);
  expect((await rows(`SELECT action, count(*)::int AS n FROM acc_audit WHERE branch_id = $1 AND action IN ('MONTH_LOCK', 'PURCHASE_TAX_SET') GROUP BY 1 ORDER BY 1`, [B])))
    .toEqual([{ action: 'MONTH_LOCK', n: 5 }, { action: 'PURCHASE_TAX_SET', n: 1 }]);
  expect((await rows('SELECT sum(debit - credit)::float AS d FROM acc_ledger_line'))[0]!.d).toBe(0);
}, 60_000);
