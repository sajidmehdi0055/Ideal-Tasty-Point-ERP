import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * Mahir parity slice 1.9, Pay in Bank and banks list (docs/engineering/mahir-1.9-pay-in-bank-contract.md 6, 8, 11),
 * against a real PostgreSQL schema as the runtime role: a BANK method with its account number (full only to
 * pos.bill.setup), Pay & Send with one BANK part (never in the cash drawer), split cash + bank, the per-bank lines of
 * the shift and day report, pay later, credit collection, rider receipt, refunds of a bank part (as bank, as cash
 * with the PKQ-66 approver) and the 1.8 counter discount in the same Pay & Send.
 */
const h = createHarness('mahir19');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const password = randomBytes(18).toString('base64url');
const post = (who: string, url: string, body: unknown, k = key()) => h.call(who, 'POST', url, body, { 'idempotency-key': k });
const createBank = (who: string, body: Json) => h.call(who, 'POST', '/api/pos/payment-methods', body);
const bankPart = (method: string, amount: string, reference?: string) => ({ method_id: method, amount, ...(reference ? { reference } : {}) });
const drawer = async (who: string) => (await f.currentShift(who)).figures.expected_cash as string;
const cashEntries = () => h.count('SELECT count(*) AS n FROM pos_cash_entry');
const methodLine = (figures: Json, id: string): Json => (figures.by_method as Json[]).find(x => x.method_id === id)!;
let meezan: Json;
let hbl: Json;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Manager2', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.admin.query('UPDATE app_user SET password_hash = $2 WHERE id = $1', [h.users.Manager2!.id, await hashPassword(password)]);
  await f.openShift('Cashier', m.counter, '1000');
  await f.openShift('Manager', m.counter2, '2000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('banks in Billing setup (D-1, D-2, D-7; contract 6)', () => {
  it('a Manager adds a bank: 201 with account_no and the derived account_last4; bad or missing numbers 400; a Cashier 403', async () => {
    const created = await createBank('Manager', { name: 'Meezan Bank', kind: 'BANK', reference_required: true, account_no: ' 0123-4567890-01 ', sort_order: 5 });
    expect(created.statusCode).toBe(201);
    meezan = created.json();
    expect(meezan).toMatchObject({ kind: 'BANK', reference_required: true, active: true, account_no: '0123-4567890-01', account_last4: '9001' });
    for (const body of [{ account_no: undefined }, { account_no: '12' }, { account_no: '12/3456' }, { account_no: 'A'.repeat(35) }, { kind: 'CARD' }]) {
      const refused = await createBank('Manager', { name: uniq('Bank'), kind: 'BANK', reference_required: true, account_no: '1234 5678', ...body });
      expect([refused.statusCode, refused.json().error, refused.json().issues[0].path]).toEqual([400, 'VALIDATION_ERROR', ['account_no']]);
    }
    expect((await createBank('Cashier', { name: uniq('Bank'), kind: 'BANK', reference_required: false, account_no: '1234 5678' })).statusCode).toBe(403);
    hbl = (await h.ok('Owner', 'POST', '/api/pos/payment-methods', { name: 'HBL', kind: 'BANK', reference_required: false, account_no: 'PK36 HABB 0000 0011 2345 4521',
      sort_order: 6 })).json();
    expect(hbl.account_last4).toBe('4521');
    expect(await h.count(`SELECT count(*) AS n FROM pos_payment_method WHERE kind = 'BANK'`)).toBe(2);
    const audit = (await h.admin.query(`SELECT action, after_data FROM pos_money_audit WHERE entity_type = 'PAYMENT_METHOD' AND entity_id = $1`, [meezan.id])).rows;
    expect(audit.map(r => [r.action, r.after_data.account_no])).toEqual([['CREATE', '0123-4567890-01']]);
  });

  it('a Cashier lists only account_last4 (no account_no key); pos/start never has account_no; a Manager sees the full number', async () => {
    const asCashier = (await h.ok('Cashier', 'GET', '/api/pos/payment-methods')).json() as Json[];
    const mine = asCashier.find(x => x.id === meezan.id)!;
    expect(mine.account_last4).toBe('9001');
    expect(asCashier.every(x => !('account_no' in x))).toBe(true);
    expect(JSON.stringify(asCashier)).not.toContain('4567890');
    for (const who of ['Cashier', 'Manager', 'Owner']) {
      const start = (await h.ok(who, 'GET', '/api/pos/start')).json();
      const banks = (start.payment_methods as Json[]).filter(x => x.kind === 'BANK');
      expect([who, banks.map(x => x.account_last4), banks.some(x => 'account_no' in x), JSON.stringify(start).includes('4567890')])
        .toEqual([who, ['9001', '4521'], false, false]);
    }
    const asManager = (await h.ok('Manager', 'GET', '/api/pos/payment-methods')).json() as Json[];
    expect(asManager.find(x => x.id === meezan.id)!.account_no).toBe('0123-4567890-01');
    expect(asManager.find(x => x.kind === 'CASH')!).toMatchObject({ account_no: null, account_last4: null });
  });

  it('patch: the account number of a bank is audited before / after; on a card 400; reference_required on a bank allowed', async () => {
    const patched = await h.call('Manager', 'PATCH', `/api/pos/payment-methods/${hbl.id}`, { account_no: 'PK36 HABB 0000 0011 2345 4522' });
    expect([patched.statusCode, patched.json().account_last4, patched.json().account_no]).toEqual([200, '4522', 'PK36 HABB 0000 0011 2345 4522']);
    const audit = (await h.admin.query(`SELECT before_data, after_data FROM pos_money_audit WHERE entity_type = 'PAYMENT_METHOD' AND entity_id = $1 AND action = 'UPDATE'`,
      [hbl.id])).rows;
    expect(audit).toEqual([{ before_data: { account_no: 'PK36 HABB 0000 0011 2345 4521' }, after_data: { account_no: 'PK36 HABB 0000 0011 2345 4522' } }]);
    const card = f.methods().card;
    const onCard = await h.call('Manager', 'PATCH', `/api/pos/payment-methods/${card}`, { account_no: '1234 5678' });
    expect([onCard.statusCode, onCard.json().issues[0].path]).toEqual([400, ['account_no']]);
    expect((await h.call('Manager', 'PATCH', `/api/pos/payment-methods/${hbl.id}`, { reference_required: true })).json().reference_required).toBe(true);
    expect((await h.call('Manager', 'PATCH', `/api/pos/payment-methods/${hbl.id}`, { reference_required: false })).json().reference_required).toBe(false);
    expect((await h.call('Cashier', 'PATCH', `/api/pos/payment-methods/${hbl.id}`, { account_no: '1234 5678' })).statusCode).toBe(403);
  });
});

describe('Pay in Bank = Pay & Send with one BANK part (D-3, D-6)', () => {
  it('reference required and missing: refused, nothing written; with it: PAID, one BANK row on the shift, no cash entry, drawer unchanged; a replay is the same bill', async () => {
    const before = { bills: await h.count('SELECT count(*) AS n FROM pos_bill'), orders: await h.count('SELECT count(*) AS n FROM pos_order'), cash: await cashEntries() };
    const drawerBefore = await drawer('Cashier');
    const noRef = await f.payAndSend('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [bankPart(meezan.id, '850.00')]));
    expect([noRef.statusCode, noRef.json().error]).toEqual([409, 'REFERENCE_REQUIRED']);
    expect([await h.count('SELECT count(*) AS n FROM pos_bill'), await h.count('SELECT count(*) AS n FROM pos_order'), await cashEntries()])
      .toEqual([before.bills, before.orders, before.cash]);
    const k = key();
    const body = [f.takeaway(f.burger(), '850.00'), f.payment('850.00', [bankPart(meezan.id, '850.00', 'TX-1001')])] as const;
    const paid = await f.payAndSend('Cashier', ...body, k);
    expect(paid.statusCode).toBe(201);
    const bill = paid.json().bill;
    expect(bill.payments).toEqual([expect.objectContaining({ method_id: meezan.id, method_kind: 'BANK', method_name: 'Meezan Bank', amount: '850.00', reference: 'TX-1001',
      tendered: null, change_due: null })]);
    expect(JSON.stringify(paid.json())).not.toContain('4567890');
    const shift = await f.currentShift('Cashier');
    const rows = (await h.admin.query('SELECT method_kind, shift_id FROM pos_payment WHERE bill_id = $1', [bill.id])).rows;
    expect(rows).toEqual([{ method_kind: 'BANK', shift_id: shift.id }]);
    expect(await cashEntries()).toBe(before.cash);
    expect(shift.figures.expected_cash).toBe(drawerBefore);
    expect(methodLine(shift.figures, meezan.id)).toMatchObject({ kind: 'BANK', sales: '850.00', count: 1 });
    const replay = await f.payAndSend('Cashier', ...body, k);
    expect([replay.statusCode, replay.json().bill.id]).toEqual([201, bill.id]);
    expect(await h.count('SELECT count(*) AS n FROM pos_bill')).toBe(before.bills + 1);
  });

  it('two banks: two lines in the shift and day report; split cash + bank: a cash entry for the cash part only', async () => {
    const cashBefore = await cashEntries();
    const drawerBefore = await drawer('Cashier');
    await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [bankPart(hbl.id, '850.00')]));
    const split = await f.paid('Cashier', f.takeaway(f.burger(2), '1700.00'), f.payment('1700.00', [f.cash('700.00', '1000.00'), bankPart(hbl.id, '1000.00')]));
    expect(split.bill.payments.map((p: Json) => [p.method_kind, p.amount])).toEqual([['CASH', '700.00'], ['BANK', '1000.00']]);
    expect(await cashEntries()).toBe(cashBefore + 1);
    expect(await drawer('Cashier')).toBe((Number(drawerBefore) + 700).toFixed(2));
    const figures = (await f.currentShift('Cashier')).figures;
    expect([methodLine(figures, meezan.id).sales, methodLine(figures, hbl.id).sales]).toEqual(['850.00', '1850.00']);
    const report = (await h.ok('Owner', 'GET', '/api/pos/reports/day')).json();
    const banks = (report.money.by_method as Json[]).filter(x => x.kind === 'BANK').map(x => [x.method_name, x.received]);
    expect(banks).toEqual(expect.arrayContaining([['Meezan Bank', '850.00'], ['HBL', '1850.00']]));
    expect(banks).toHaveLength(2);
    expect(JSON.stringify(report)).not.toContain('4567890');
  });

  it('an inactive bank is refused; Market Delivery with a BANK part is refused (credit only)', async () => {
    const off = (await h.ok('Owner', 'POST', '/api/pos/payment-methods', { name: uniq('Old Bank'), kind: 'BANK', reference_required: false, account_no: '5555 6666' })).json();
    await h.ok('Owner', 'PATCH', `/api/pos/payment-methods/${off.id}`, { active: false }, 200);
    const inactive = await f.payAndSend('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [bankPart(off.id, '850.00')]));
    expect([inactive.statusCode, inactive.json().error]).toEqual([409, 'PAYMENT_METHOD_INACTIVE']);
    const shop = await f.customer({ credit_limit: '5000' });
    const market = { ...f.delivery(f.burger(), '850.00'), order_type: 'MARKET_DELIVERY', customer_id: shop.id };
    const refused = await f.payAndSend('Cashier', market, f.payment('850.00', [bankPart(meezan.id, '850.00', 'TX-2')]));
    expect([refused.statusCode, refused.json().error]).toEqual([422, 'MARKET_DELIVERY_CREDIT_ONLY']);
  });

  it('a sent order paid later by bank: PAID', async () => {
    const order = await f.send('Cashier', f.takeaway(f.burger(), '850.00'));
    const paid = await f.payLater('Cashier', order.id, f.payment('850.00', [bankPart(meezan.id, '850.00', 'TX-3')]));
    expect([paid.statusCode, paid.json().bill.payments[0].method_kind, paid.json().order.payment_state]).toEqual([201, 'BANK', 'PAID']);
  });

  it('1.8: a Cashier counter discount with the approver + Pay & Send by bank in one call', async () => {
    const paid = await f.payAndSend('Cashier', f.takeaway(f.burger(), '850.00', m.counter, {
      discount: { kind: 'AMOUNT', value: '50', reason: 'Old customer', expected_amount: '50', approver: { username: h.users.Manager2!.username, password } },
    }), f.payment('800.00', [bankPart(meezan.id, '800.00', 'TX-4')]));
    expect(paid.statusCode).toBe(201);
    expect(paid.json().bill).toMatchObject({ discount_total: '50.00', total: '800.00' });
    expect(paid.json().bill.payments[0]).toMatchObject({ method_kind: 'BANK', amount: '800.00' });
    expect(paid.json().order.discounts).toEqual([expect.objectContaining({ approved_by_name: 'Manager2 Person' })]);
  });
});

describe('credit collection, rider receipt and refunds by bank (D-8, D-9)', () => {
  it('a credit collection by bank: accepted, not in the drawer', async () => {
    const c = await f.customer({ credit_limit: '5000' });
    await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.credit('850.00', c.id)]));
    const cashBefore = await cashEntries();
    const drawerBefore = await drawer('Cashier');
    const collected = await post('Cashier', `/api/pos/customers/${c.id}/collections`, { method_id: meezan.id, amount: '500', reference: 'TX-5' });
    expect(collected.statusCode).toBe(201);
    expect(await cashEntries()).toBe(cashBefore);
    expect(await drawer('Cashier')).toBe(drawerBefore);
    const row = (await h.admin.query(`SELECT method_kind, tendered FROM pos_credit_collection WHERE customer_id = $1`, [c.id])).rows;
    expect(row).toEqual([{ method_kind: 'BANK', tendered: null }]);
    expect(methodLine((await f.currentShift('Cashier')).figures, meezan.id).collections).toBe('500.00');
  });

  it('a rider receipt by bank: accepted, not in the drawer', async () => {
    const rider = (await h.ok('Owner', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id as string;
    const order = await f.send('Cashier', f.delivery(f.burger(1), '850.00'));
    const slip = (await h.ok('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: [order.id], confirm_not_ready: true }, 201,
      { 'idempotency-key': key() })).json();
    const drawerBefore = await drawer('Cashier');
    const received = await post('Cashier', `/api/pos/riders/${rider}/receipts`,
      { handovers: [{ handover_id: slip.slip.handovers[0].id, method_id: meezan.id, reference: 'TX-6' }], change_slip_ids: [], expected_total: '850' });
    expect(received.statusCode).toBe(201);
    expect(received.json().receipt.lines).toEqual([expect.objectContaining({ method_kind: 'BANK', reference: 'TX-6' })]);
    expect(await drawer('Cashier')).toBe(drawerBefore);
  });

  it('refund of a bank part: as BANK (reference) no drawer change; as CASH a Cashier asks (202), a Manager directly from his own shift; refunded as cash kind BANK', async () => {
    const paid = await f.paid('Cashier', f.takeaway(f.burger(2), '1700.00'), f.payment('1700.00', [bankPart(meezan.id, '1700.00', 'TX-7')]));
    const part = paid.bill.payments[0].id as string;
    const managerDrawer = await drawer('Manager');
    const cashBefore = await cashEntries();
    const asBank = await post('Manager', `/api/pos/bills/${paid.bill.id}/refunds`,
      { parts: [{ payment_id: part, amount: '100', payout_kind: 'BANK', reference: 'RF-1' }], reason: 'Returned', expected_refundable: '1700' });
    expect(asBank.statusCode).toBe(201);
    expect(asBank.json().refund.parts[0]).toMatchObject({ method_kind: 'BANK', payout_kind: 'BANK', reference: 'RF-1' });
    expect([await cashEntries(), await drawer('Manager')]).toEqual([cashBefore, managerDrawer]);
    const onCash = await post('Manager', `/api/pos/bills/${paid.bill.id}/refunds`,
      { parts: [{ payment_id: part, amount: '50', payout_kind: 'CASH', reference: 'RF-2' }], reason: 'Returned', expected_refundable: '1600' });
    expect([onCash.statusCode, onCash.json().issues[0].path]).toEqual([400, ['parts', 0, 'reference']]);
    const asCard = await post('Manager', `/api/pos/bills/${paid.bill.id}/refunds`,
      { parts: [{ payment_id: part, amount: '50', payout_kind: 'CARD' }], reason: 'Returned', expected_refundable: '1600' });
    expect([asCard.statusCode, asCard.json().issues[0].path]).toEqual([400, ['parts', 0, 'payout_kind']]);
    const asked = await post('Cashier', `/api/pos/bills/${paid.bill.id}/refunds`,
      { parts: [{ payment_id: part, amount: '100', payout_kind: 'CASH' }], reason: 'Returned', expected_refundable: '1600' });
    expect([asked.statusCode, asked.json().approval_request.summary]).toEqual([202, expect.stringMatching(/→ cash/)]);
    expect(await cashEntries()).toBe(cashBefore);
    expect((await h.call('Manager', 'POST', `/api/pos/approval-requests/${asked.json().approval_request.id}/decision`, { decision: 'REJECT' })).statusCode).toBe(200);
    const direct = await post('Manager', `/api/pos/bills/${paid.bill.id}/refunds`,
      { parts: [{ payment_id: part, amount: '200', payout_kind: 'CASH' }], reason: 'Returned', expected_refundable: '1600' });
    expect(direct.statusCode).toBe(201);
    expect(direct.json().refund.parts[0]).toMatchObject({ method_kind: 'BANK', payout_kind: 'CASH' });
    // Revision 3 (11) / D-8: a bank part paid out in cash tells the Owners (the refund cash payout alert).
    const alert = (await h.admin.query(`SELECT entity_type, facts FROM outbox_event WHERE event_type = 'pos.refund_cash_payout' AND entity_id = $1`,
      [direct.json().refund.id])).rows;
    expect(alert).toEqual([{ entity_type: 'POS_REFUND', facts: expect.objectContaining({ cash_paid_out: '200.00',
      parts: [{ method_name: 'Meezan Bank', amount: '200.00' }] }) }]);
    expect(await drawer('Manager')).toBe((Number(managerDrawer) - 200).toFixed(2));
    const report = (await h.ok('Owner', 'GET', '/api/pos/reports/day')).json();
    expect(report.money.refunded_as_cash).toEqual(expect.arrayContaining([{ method_name: 'Meezan Bank', kind: 'BANK', amount: '200.00', count: 1 }]));
  });
});
