import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays } from '../../src/pos/domain/sales-report.js';
import { uniq } from './helpers/pos2-harness.js';
import { ITEM, key } from './helpers/pos3-fixtures.js';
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
    expect(row(from, '1010').parts.map((p: Json) => [p.name, p.debit]).sort()).toEqual(counted.map((x: Json) => [x.counter_name, x.counted_cash]).sort());
    const times = (await h.admin.query(`SELECT closed_at FROM pos_shift WHERE status = 'CLOSED'`)).rows.map(x => (x.closed_at as Date).toISOString());
    expect(row(from, '1010').parts.every((p: Json) => times.includes(p.counted_at))).toBe(true);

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

  it('change given to a rider and written off before the close is his debt, no longer cash with him', async () => {
    // Day 3 becomes the last day before the start day: a rider with an order out, whose change is written off.
    await asOwner('UPDATE pos_business_day SET business_date = business_date - 1 WHERE id = ANY ($1)', [s.days.slice(0, 2)]);
    await asOwner('UPDATE pos_business_day SET business_date = $2::date - 1 WHERE id = $1', [s.days[2], start]);
    const rider = (await save('/api/pos/riders', { name: uniq('Rider Teen'), phone: '0300 1112229' }, 'Manager')).id as string;
    const area = await h.deliveryAreaFixture('0');
    const order = await f.send('Cashier', { ...f.delivery([ITEM(f.m().mango.size, 1, '300.00')], '300.00'), ...area.fields });
    const slip = (await save(`/api/pos/riders/${rider}/handovers`, { order_ids: [order.id], change_amount: '150', confirm_not_ready: true }, 'Cashier')).slip;
    await save(`/api/pos/riders/${rider}/writeoffs`, { handover_ids: [], change_slip_ids: [slip.id], reason: 'Gum ho gaya', expected_total: '150', before_due_confirmed: true }, 'Manager');
    for (const { id, total } of (await h.admin.query(`SELECT o.id, round(sum(l.line_total) * 1.16, 2)::text AS total FROM pos_order o JOIN pos_order_line l ON l.order_id = o.id
      WHERE o.business_day_id = $1 AND o.order_type = 'TAKEAWAY' AND NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = o.id) GROUP BY o.id`, [s.days[2]])).rows) {
      expect((await f.payLater('Cashier', id, f.payment(total, [f.cash(total)]))).statusCode).toBe(201);
    }
    for (const { id } of (await h.admin.query(`SELECT id FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE'`, [s.days[2]])).rows) {
      await h.ok('Owner', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    }
    await f.closeOwnShift('Cashier');
    const asked = await h.call('Manager', 'POST', `/api/pos/days/${s.days[2]}/close`, {});
    if (asked.statusCode !== 200) await h.ok('Manager', 'POST', `/api/pos/days/${s.days[2]}/close`, { riders_out_confirm: asked.json().blockers.riders_out.confirm }, 200);
    const mine = (await get(`/api/pos/reports/day?day_id=${s.days[2]}`)).outstanding.riders.find((r: Json) => r.rider_id === rider);
    expect(mine).toMatchObject({ change_out: '0.00', debt: '150.00' });
    const from = await preview();
    expect(Number(mine.total)).toBeGreaterThanOrEqual(300);
    expect([parts(from, '1140')[rider], parts(from, '1220')[rider]]).toEqual([mine.total, '150.00']);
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
    await receive(someone, eve, [oil.line('10', '200')]); // written today: 10 at 100 and 10 at 200
    expect(await stock()).toBe(before + 300_000);
    await receive(someone, start, [oil.line('10', '900')]);
    expect(await stock()).toBe(before + 300_000);
  });

  describe('a receipt written late comes in at its own cost, whatever the start month did to the average (3)', () => {
    /** What this item adds to the stock figure, in rupees. */
    let base = 0;
    const adds = async () => (await stock() - base) / 100;
    const moved = (id: string, quantity: string, at: string) => asOwner(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at)
      VALUES (gen_random_uuid(), $1, $2, 'ADJUSTMENT', $3, 'Istemal', $4)`, [id, store, quantity, at]);
    /** A count made for the evening before and written now. */
    const counted = async (id: string, quantity: string) => {
      const count = await save('/api/inventory/counts', { location_id: store, item_ids: [id] });
      await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: count.lines[0].id, counted_quantity: quantity }] });
      await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/submit`, {}, 200);
      const reason = (await get('/api/inventory/counts/reasons')).find((r: Json) => r.name === 'Pata nahi chala').id;
      await h.ok('Manager', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1, reasons: [{ line_id: count.lines[0].id, reason_id: reason }] }, 200);
      await asOwner('UPDATE stock_count SET business_date = $2::date WHERE id = $1', [count.id, eve]);
    };
    beforeEach(async () => { base = await stock(); });

    it('a purchase of the start month before it: 10 at 100 and late 1 at 100 = 1,100', async () => {
      const [someone, ghee] = [await supplier(), await product()];
      await writtenAt(await receive(someone, eve, [ghee.line('10', '100')]), `${eve}T10:00:00+05:00`);
      await receive(someone, start, [ghee.line('10', '900')]);
      expect(await adds()).toBe(1000);
      await receive(someone, eve, [ghee.line('1', '100')]);
      expect(await adds()).toBe(1100);
    });

    it('usage of the start month before it: 10 at 100, 9 used, late 10 at 200 = 3,000', async () => {
      const [someone, chawal] = [await supplier(), await product()];
      await writtenAt(await receive(someone, eve, [chawal.line('10', '100')]), `${eve}T10:00:00+05:00`);
      await moved(chawal.id, '-9', `${start}T00:00:01+05:00`);
      await receive(someone, eve, [chawal.line('10', '200')]);
      expect(await adds()).toBe(3000);
    });

    it('with a late count: the difference at the average of the beginning of the start day', async () => {
      const [someone, dal] = [await supplier(), await product()];
      await writtenAt(await receive(someone, eve, [dal.line('10', '100')]), `${eve}T10:00:00+05:00`);
      await receive(someone, start, [dal.line('10', '900')]);
      await receive(someone, eve, [dal.line('10', '200')]);
      await counted(dal.id, '28'); // 30 in the book: 2 missing
      expect(await adds()).toBe(1000 + 2000 - 200);
    });

    it('no average before: its own cost, and with a late count the same cost; a default price stands before it', async () => {
      const [someone, naya, dara] = [await supplier(), await product(), await product({ default_price: '50' })];
      await receive(someone, eve, [naya.line('10', '30'), naya.line('10', '50')]);
      expect(await adds()).toBe(800);
      await counted(naya.id, '19');
      expect(await adds()).toBe(760);
      await receive(someone, eve, [dara.line('10', '80')]);
      await counted(dara.id, '11');
      expect(await adds()).toBe(760 + 800 + 50);
      expect((await preview()).unvalued_stock.filter((x: Json) => [naya.id, dara.id].includes(x.item_id))).toEqual([]);
    });

    it('stock below zero at the start day: what the late receipt leaves is valued at its cost, never at more', async () => {
      const [someone, tel] = [await supplier(), await product()];
      await writtenAt(await receive(someone, eve, [tel.line('10', '100')]), `${eve}T10:00:00+05:00`);
      await moved(tel.id, '-19', `${eve}T11:00:00+05:00`);
      expect((await preview()).unvalued_stock.find((x: Json) => x.item_id === tel.id)).toMatchObject({ quantity: '-9.000000', reason: 'MINUS' });
      await receive(someone, eve, [tel.line('10', '200')]);
      expect(await adds()).toBe(200);
    });

    it('a late count that would leave goods worth nothing, or less: one mixed rate of what was there and what came late', async () => {
      const [someone, zero, below] = [await supplier(), await product(), await product()];
      for (const [item, left, value] of [[zero, '9', 225], [below, '8', 200]] as const) {
        base = await stock();
        await writtenAt(await receive(someone, eve, [item.line('2', '100')]), `${eve}T10:00:00+05:00`);
        await receive(someone, eve, [item.line('10', '10')]);
        expect(await adds()).toBe(300);
        await counted(item.id, left); // 3 or 4 missing at 100 each = all of the 300, or more
        expect(await adds()).toBe(value); // 300 for 12 = 25 each
      }
    });

    it('goods returned to the supplier on a day before the start day, written after it: at the cost they came in at', async () => {
      const [someone, atta] = [await supplier(), await product()];
      await writtenAt(await receive(someone, eve, [atta.line('10', '100')]), `${eve}T10:00:00+05:00`);
      const late = await receive(someone, eve, [atta.line('10', '200')]);
      const back = await save('/api/inventory/purchase-returns', { receipt_id: late.id, lines: [{ goods_receipt_line_id: late.lines[0].id, pack_quantity: '4', reason: 'Kharab' }] });
      expect(await adds()).toBe(3000); // today's return: a record of the start month
      await asOwner('UPDATE purchase_return SET return_date = $2::date WHERE id = $1', [back.id, eve]);
      expect(await adds()).toBe(3000 - 800);
    });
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
    const bank = (await save('/api/pos/payment-methods', { name: uniq('Bank'), kind: 'BANK', reference_required: true, account_no: '0123-4567890-01', sort_order: 9 })).id;
    await receive(bills, eve, [item.line('10', '100')]); // dated before, written after the beginning of the start day
    await receive(bills, start, [item.line('5', '100')]); // dated on the start day
    const chequeBill = await receive(cheque, eve, [item.line('10', '100')], { amount_paid: '400', payments: [{ amount: '400', method: 'CHEQUE', account_id: bank, reference: 'CHQ-1' }] });
    await receive(paid, eve, [item.line('10', '100')], { amount_paid: '400', payments: [{ amount: '400', method: 'CASH', cash_from: 'COUNTER' }] });
    await save('/api/inventory/supplier-payments', { direction: 'TO_SUPPLIER', supplier_id: paid, amount: '50', parts: [{ amount: '50', method: 'CASH', cash_from: 'OFFICE' }] }); // counted today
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
    await asOwner('UPDATE supplier_cheque_event SET created_at = $2 WHERE payment_part_id = (SELECT id FROM supplier_payment_part WHERE purchase_bill_id = $1)', [chequeBill.bill.id, `${eve}T18:00:00+05:00`]);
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
