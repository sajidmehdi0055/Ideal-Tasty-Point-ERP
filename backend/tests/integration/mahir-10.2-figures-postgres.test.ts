import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../../src/pos/domain/sales-report.js';
import { uniq } from './helpers/pos2-harness.js';
import { key } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Mahir parity slice 10.2 (docs/engineering/mahir-10.2-opening-balances-contract.md 3 and 11 point 2): every software
 * figure of the preview, alone, with records before, on and after its border. The POS figures are compared with the day
 * report of the last closed day, stock with the Stock value report (6.1) of the day before the start day. The business
 * days are those of the sales report tests, moved to the two days before the first of this month; they closed in
 * reality today, that is after midnight of the start day, as a close at 02:00 does.
 */
const s = salesDays('mahir102fig');
const { h, f, get, post, asOwner } = s;
const TIN = 'a0000000-0000-4000-8000-000000000009';
const start = `${s.today.slice(0, 8)}01`;
const eve = addDays(start, -1);
let customer = '';
const preview = () => get('/api/accounts/opening-balances/preview', 'Owner');
const row = (from: Json, code: string): Json => from.software_rows.find((r: Json) => r.account.code === code);
const parts = (from: Json, code: string) => Object.fromEntries((row(from, code)?.parts ?? []).map((p: Json) => [p.id, p.debit !== '0.00' ? p.debit : `-${p.credit}`]));
const save = async (url: string, body: unknown, who = 'Owner', status = 201) => (await post(who, url, body, status)).json() as Json;
const number = (value: string) => Math.round(Number(value) * 100);

beforeAll(async () => {
  customer = (await s.seed()).customer.id;
  await asOwner(`UPDATE pos_business_day SET business_date = $2::date - 2 WHERE id = $1`, [s.days[0], start]);
  await asOwner(`UPDATE pos_business_day SET business_date = $2::date - 1 WHERE id = $1`, [s.days[1], start]);
  await save('/api/accounts/setup', { start_date: start });
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('POS figures = the report of the last closed day', () => {
  it('counter cash: the last count of every counter; customers and riders as that report shows them', async () => {
    const [first, last] = [await get(`/api/pos/reports/day?day_id=${s.days[0]}`), await get(`/api/pos/reports/day?day_id=${s.days[1]}`)];
    expect(last.day).toMatchObject({ business_date: eve, status: 'CLOSED' });
    expect(Date.parse(last.day.closed_at)).toBeGreaterThan(Date.parse(`${start}T00:00:00+05:00`));
    // The counter of Cashier2 had no shift on the last day: its count of the day before still lies in the drawer.
    const counted = [...last.money.shifts, ...first.money.shifts.filter((x: Json) => x.cashier_name === 'Cashier2 Person')];
    expect(counted).toHaveLength(3);
    const from = await preview();
    expect(from).toMatchObject({ start_date: start, blocked_by: [], open_day_date: null });
    expect(number(row(from, '1010').debit)).toBe(counted.reduce((sum: number, x: Json) => sum + number(x.counted_cash), 0));
    expect(number(row(from, '1010').debit)).toBeGreaterThan(0);

    expect([row(from, '1210').debit, row(from, '1210').credit]).toEqual([last.outstanding.credit.outstanding, last.outstanding.credit.advance]);
    expect(parts(from, '1210')).toEqual({ [customer]: '1200.00' });
    const riders = last.outstanding.riders as Json[];
    expect(riders.some(r => r.total !== '0.00') && riders.some(r => r.debt !== '0.00')).toBe(true);
    expect(parts(from, '1140')).toEqual(Object.fromEntries(riders.filter(r => r.total !== '0.00').map(r => [r.rider_id, r.total])));
    expect(parts(from, '1220')).toEqual(Object.fromEntries(riders.filter(r => r.debt !== '0.00').map(r => [r.rider_id, r.debt])));
  });

  it('what happens after that close changes nothing, except an old balance typed for a customer', async () => {
    const before = await preview();
    const rider = Object.keys(parts(before, '1220'))[0]!;
    const debt = parts(before, '1220')[rider];
    await save(`/api/pos/riders/${rider}/debt-payments`, { amount: '100', expected_debt: String(Number(debt)) }, 'Cashier');
    await save(`/api/pos/customers/${customer}/collections`, { method_id: f.methods().cash, amount: '150', tendered: '150' }, 'Cashier');
    await save(`/api/pos/shifts/${(await f.currentShift('Cashier')).id}/cash-entries`, { kind: 'CASH_IN', amount: '77', reason: 'Khulla' }, 'Cashier');
    const after = await preview();
    expect(after.figures_hash).toBe(before.figures_hash);

    const old = await f.customer();
    await save(`/api/pos/customers/${old.id}/opening-balance`, { amount: '600', note: 'Old register' }, 'Manager');
    const typed = await preview();
    expect(parts(typed, '1210')).toEqual({ [customer]: '1200.00', [old.id]: '600.00' });
    // Written after the cut-off: not in the figures of that cut-off.
    const known = async (at: string) => (await h.runtime.query(`SELECT sum(amount)::text AS n FROM pos_accounts_opening_read('branch-main', $1::date, $2::timestamptz) WHERE part = 'CUSTOMER'`, [start, at])).rows[0].n;
    expect([await known(after.cut_off_at), await known(typed.cut_off_at)]).toEqual(['1200.00', '1800.00']);
  });

  it('an open business day before the start day blocks the save and is named; one on the start day does not', async () => {
    await asOwner('UPDATE pos_business_day SET business_date = $2::date - 3 WHERE id = $1', [s.days[0], start]);
    await asOwner('UPDATE pos_business_day SET business_date = $2::date - 2 WHERE id = $1', [s.days[1], start]);
    await asOwner('UPDATE pos_business_day SET business_date = $2::date - 1 WHERE id = $1', [s.days[2], start]);
    const from = await preview();
    expect(from).toMatchObject({ blocked_by: ['OPENING_DAY_NOT_CLOSED'], open_day_date: eve });
    const lines = from.typed_accounts.filter((a: Json) => a.required).map((a: Json) => ({ account_id: a.id, debit: '0' }));
    let refused: Json = {};
    for (let attempt = 0; attempt < 5 && refused.error !== 'OPENING_DAY_NOT_CLOSED'; attempt += 1) {
      refused = (await h.call('Owner', 'POST', '/api/accounts/opening-balances', { cut_off_at: from.cut_off_at, figures_hash: from.figures_hash, lines }, { 'idempotency-key': key() })).json();
    }
    expect(refused).toMatchObject({ error: 'OPENING_DAY_NOT_CLOSED', open_day_date: eve });
    await asOwner('UPDATE pos_business_day SET business_date = $2::date WHERE id = $1', [s.days[2], start]);
    await asOwner('UPDATE pos_business_day SET business_date = $2::date - 1 WHERE id = $1', [s.days[1], start]);
    expect((await preview()).blocked_by).toEqual([]);
  });
});

describe('suppliers and stock', () => {
  let store = '';
  let kitchen = '';
  const supplier = async (): Promise<string> => (await save('/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).id;
  async function product(extra: Json = {}) {
    const item = await save('/api/inventory/items', { item_name: uniq('Ghee'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', ...extra });
    const brand = await save('/api/inventory/brands', { name: uniq('Brand') });
    const pack = await save('/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: '1' });
    return { id: item.id as string, line: (quantity: string, rate: string) => ({ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity: quantity, rate }) };
  }
  const receive = (supplierId: string, date: string, lines: Json[], bill: Json = {}) => save('/api/inventory/receipts', { supplier_id: supplierId, location_id: store, receipt_date: date, lines,
    bill: { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0', ...bill } });
  /** Moves a receipt's stock and average to a moment, as if it had been written then. */
  const writtenAt = async (receipt: Json, at: string) => {
    await asOwner('UPDATE stock_movement SET created_at = $2 WHERE id IN (SELECT stock_movement_id FROM goods_receipt_line WHERE goods_receipt_id = $1)', [receipt.id, at]);
    await asOwner('UPDATE item_cost_history SET created_at = $2 WHERE goods_receipt_line_id IN (SELECT id FROM goods_receipt_line WHERE goods_receipt_id = $1)', [receipt.id, at]);
  };
  const stock = async () => number(row(await preview(), '1310').debit);
  beforeAll(async () => {
    store = (await save('/api/inventory/locations', { name: uniq('Store'), location_type: 'STORE' })).id;
    kitchen = (await save('/api/inventory/locations', { name: uniq('Pizza kitchen'), location_type: 'KITCHEN' })).id;
  });

  it('stock = the Stock value report of the day before, when nothing was written late; midnight belongs to the start day', async () => {
    const someone = await supplier();
    const ghee = await product();
    await writtenAt(await receive(someone, eve, [ghee.line('22', '905')]), `${addDays(start, -2)}T10:00:00+05:00`);
    await writtenAt(await receive(someone, eve, [ghee.line('30', '931')]), `${eve}T23:59:59+05:00`);
    // On its way between two places at that midnight.
    const transfer = await save('/api/inventory/transfers', { from_location_id: store, to_location_id: kitchen, confirmNegative: true, lines: [{ item_id: ghee.id, quantity: '6' }] });
    await asOwner('UPDATE stock_transfer SET created_at = $2, updated_at = $2 WHERE id = $1', [transfer.id, `${eve}T20:00:00+05:00`]);
    await asOwner(`UPDATE stock_movement SET created_at = $2 WHERE item_id = $1 AND movement_type = 'TRANSFER_OUT'`, [ghee.id, `${eve}T20:00:00+05:00`]);
    const salt = await product({ default_price: '42.505' });
    await save('/api/inventory/stock/opening', { item_id: salt.id, location_id: store, quantity: '3' });
    await asOwner('UPDATE stock_movement SET created_at = $2 WHERE item_id = $1', [salt.id, `${eve}T09:00:00+05:00`]);
    const midnight = await product({ default_price: '1000' });
    await save('/api/inventory/stock/opening', { item_id: midnight.id, location_id: store, quantity: '1' });
    await asOwner('UPDATE stock_movement SET created_at = $2 WHERE item_id = $1', [midnight.id, `${start}T00:00:00+05:00`]);

    const report = await get(`/api/inventory/reports/stock-value?as_of=${eve}`, 'Owner');
    expect(report.summary.total_value).toBe('47967.52'); // 46 + 6 on the way at 920, and 127.52
    expect(row(await preview(), '1310').debit).toBe(report.summary.total_value);
  });

  it('goods on a receipt dated before the start day and written later are in; those dated on it are not', async () => {
    const someone = await supplier();
    const before = await stock();
    const oil = await product();
    await writtenAt(await receive(someone, eve, [oil.line('10', '100')]), `${eve}T12:00:00+05:00`);
    expect(await stock()).toBe(before + 100_000);
    await receive(someone, eve, [oil.line('10', '200')]); // written today: 20 at 150
    expect(await stock()).toBe(before + 300_000);
    await receive(someone, start, [oil.line('10', '900')]);
    expect(await stock()).toBe(before + 300_000);
  });

  it('the difference of a count made for a day before the start day is in; of a later day it is not', async () => {
    const before = await stock();
    const rice = await product({ default_price: '50' });
    await save('/api/inventory/stock/opening', { item_id: rice.id, location_id: store, quantity: '10' });
    await asOwner('UPDATE stock_movement SET created_at = $2 WHERE item_id = $1', [rice.id, `${eve}T09:00:00+05:00`]);
    expect(await stock()).toBe(before + 50_000);
    const count = await save('/api/inventory/counts', { location_id: store, item_ids: [rice.id] });
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: count.lines[0].id, counted_quantity: '8' }] });
    await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/submit`, {}, 200);
    const reason = (await get('/api/inventory/counts/reasons')).find((r: Json) => r.name === 'Pata nahi chala').id;
    await h.ok('Manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1, reasons: [{ line_id: count.lines[0].id, reason_id: reason }] }, 200);
    await asOwner('UPDATE stock_count SET business_date = $2::date WHERE id = $1', [count.id, start]);
    expect(await stock()).toBe(before + 50_000);
    await asOwner('UPDATE stock_count SET business_date = $2::date WHERE id = $1', [count.id, eve]);
    expect(await stock()).toBe(before + 40_000);
  });

  it('suppliers: bills dated before the start day, written up to the cut-off; a cheque only when cleared; the newest old balance whatever its day', async () => {
    const item = await product();
    const [bills, cheque, paid, owesUs] = [await supplier(), await supplier(), await supplier(), await supplier()];
    await receive(bills, eve, [item.line('10', '100')]); // dated before, written after the beginning of the start day
    await receive(bills, start, [item.line('5', '100')]); // dated on the start day
    const chequeBill = await receive(cheque, eve, [item.line('10', '100')], { amount_paid: '400', payment_method: 'CHEQUE' });
    await receive(paid, eve, [item.line('10', '100')], { amount_paid: '400', payment_method: 'CASH' });
    await save('/api/inventory/supplier-payments', { direction: 'TO_SUPPLIER', supplier_id: paid, amount: '50', method: 'CASH' }); // counted today
    await save(`/api/inventory/supplier-balances/${owesUs}/opening`, { side: 'WE_OWE', amount: '500', as_of_date: s.today, expected_version: 0 });
    const first = await preview();
    const mine = (from: Json) => { const all = parts(from, '2010'); return [bills, cheque, paid, owesUs].map(id => all[id]); };
    expect(mine(first)).toEqual(['-1000.00', '-1000.00', '-600.00', '-500.00']);
    await save(`/api/inventory/supplier-balances/${owesUs}/opening`, { side: 'SUPPLIER_OWES', amount: '30', as_of_date: s.today, reason: 'Ulta likha tha', expected_version: 1 });
    await receive(bills, eve, [item.line('1', '100')]);
    const second = await preview();
    expect(mine(second)).toEqual(['-1100.00', '-1000.00', '-600.00', '30.00']);
    expect(second.figures_hash).not.toBe(first.figures_hash);
    // The figures of the first cut-off have not moved.
    const known = (await h.runtime.query(`SELECT supplier_id, amount::text AS amount FROM inventory_accounts_supplier_read('branch-main', $1::date, $2::timestamptz)`, [start, first.cut_off_at])).rows as Json[];
    expect([bills, cheque, paid, owesUs].map(id => known.find(x => x.supplier_id === id)!.amount)).toEqual(['1000.00', '1000.00', '600.00', '500.00']);
    // The cheque clears today: a record of today, not of the opening.
    await save(`/api/inventory/supplier-payments/receiving/${chequeBill.bill.id}/cheque`, { outcome: 'CLEARED' }, 'Owner', 200);
    expect(mine(await preview())[1]).toBe('-1000.00');
    // Written and cleared on the evening before instead: it counts.
    await asOwner('UPDATE purchase_bill SET created_at = $2 WHERE id = $1', [chequeBill.bill.id, `${eve}T17:00:00+05:00`]);
    await asOwner('UPDATE supplier_cheque_event SET created_at = $2 WHERE purchase_bill_id = $1', [chequeBill.bill.id, `${eve}T18:00:00+05:00`]);
    expect(mine(await preview())[1]).toBe('-600.00');
    // The same supplier totals per name as the supplier's own list, once every record is dated before p_start.
    const own = await get(`/api/inventory/supplier-balances/${bills}/total`, 'Owner');
    const later = (await h.runtime.query(`SELECT amount::text AS amount FROM inventory_accounts_supplier_read('branch-main', $1::date + 1, clock_timestamp()) WHERE supplier_id = $2`, [s.today, bills])).rows[0];
    expect(later.amount).toBe(own.balance);
  });

  it('another branch reads none of it, and nobody else may run the functions', async () => {
    for (const call of [`pos_accounts_opening_read('branch-two', '${start}', now())`, `inventory_accounts_supplier_read('branch-two', '${start}', now())`, `inventory_accounts_stock_read('branch-two', '${start}', now())`]) {
      expect((await h.runtime.query(`SELECT * FROM ${call}`)).rows).toEqual([]);
    }
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM pg_proc p, aclexplode(p.proacl) a WHERE p.pronamespace = $1::regnamespace AND a.grantee = 0
      AND (p.proname LIKE '%\\_accounts\\_%\\_read' OR p.proname = 'acc_writers_settled')`, [h.schema])).rows[0].n).toBe(0);
  });
});
