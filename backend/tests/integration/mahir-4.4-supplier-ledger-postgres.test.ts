import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notificationRuntimeOf } from '../../src/app.js';
import { createHarness, PASSWORD, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 4.4 Part A (docs/engineering/mahir-4.4-supplier-ledger-contract.md 8 items 1 – 9), on real
 * PostgreSQL through the real login and HTTP as the runtime role: payments and the Owner's approval (list, password),
 * cheques (also of receiving), reversal, opening balance, statement = list = total, what each role sees, branch
 * isolation, retries, parallel writes, audit and the CSV files.
 */
const h = createHarness('mahir44');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TIN = 'a0000000-0000-4000-8000-000000000009';
const PAY = '/api/inventory/supplier-payments';
const BAL = '/api/inventory/supplier-balances';
const NOWHERE = '3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10';
let store = '';
let bank = '';
let otherBank = '';
let today = '';
let keyNo = 0;
const key = () => ({ 'idempotency-key': `k44-${keyNo += 1}` });
const day = async (back: number) => (await h.admin.query(`SELECT to_char($1::date - $2::int, 'YYYY-MM-DD') AS d`, [today, back])).rows[0].d as string;

const post = async (who: string, url: string, body: unknown, status = 201, headers: Record<string, string> = key()) =>
  (await h.ok(who, 'POST', url, body, status, headers)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const tried = async (who: string, method: 'GET' | 'POST', url: string, body?: unknown, headers: Record<string, string> = key()) => {
  const response = await h.call(who, method, url, body, method === 'GET' ? {} : headers);
  let json: Json = {};
  try { json = response.json(); } catch { /* a CSV */ }
  return { status: response.statusCode, error: json.error as string | undefined, body: json };
};
const supplier = async (name = 'Supplier', type = 'CREDIT'): Promise<string> =>
  (await post('Owner', '/api/inventory/suppliers', { name: uniq(name), contact: '0300-7654321', type })).id;
/** One part of the whole amount (the request shape of slice 10.4a); `part` gives another method, its account and reference. */
const pay = (supplierId: string, amount: string, extra: Json = {}, part: Json = { method: 'CASH', cash_from: 'OFFICE' }): Json =>
  ({ direction: 'TO_SUPPLIER', supplier_id: supplierId, amount, parts: [{ amount, ...part }], ...extra });
/** The bill block's money given at receiving, in one part. */
const given = (amount: string, method: string): Json => ({ amount_paid: amount, payments: [{ amount, method,
  ...(method === 'CASH' ? { cash_from: 'COUNTER' } : { account_id: bank, reference: uniq('REF') }) }] });
const cheque = (supplierId: string, amount: string): Json => pay(supplierId, amount, {}, { method: 'CHEQUE', account_id: bank, reference: uniq('CHQ') });
const total = async (supplierId: string, who = 'Owner') => (await get(who, `${BAL}/${supplierId}/total`)).balance as string;
const decide = (id: string, body: Json, who = 'Owner', headers: Record<string, string> = key()) => tried(who, 'POST', `${PAY}/${id}/decision`, body, headers);
const approve = async (id: string) => post('Owner', `${PAY}/${id}/decision`, { decision: 'APPROVE' }, 200);
const ownerApprover = (password = PASSWORD) => ({ username: h.users.Owner!.username, password });
const count = (table: string, where = 'true', params: unknown[] = []) => h.count(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, params);

let product: Json = {};
/** A saved receipt (bill) of `packs` × 100. */
async function receive(supplierId: string, packs: string, bill: Json = {}, receiptDate = today, who = 'Owner') {
  return post(who, '/api/inventory/receipts', {
    supplier_id: supplierId, location_id: store, receipt_date: receiptDate, lines: [{ ...product.line, pack_quantity: packs, rate: '100' }],
    bill: { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0', ...bill },
  });
}
const keysOf = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(keysOf)
  : value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]) : [];

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER', { overrides: [['supplier.balance.total', 'DENY']] });
  await h.addUser('Accountant', 'ACCOUNTANT');
  await h.addUser('Keeper', 'STORE_KEEPER');
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  store = (await post('Owner', '/api/inventory/locations', { name: uniq('Main Store'), location_type: 'STORE' })).id;
  const item = await post('Owner', '/api/inventory/items', { item_name: uniq('Chicken'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
  const brand = await post('Owner', '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post('Owner', '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: '1' });
  product = { item, line: { item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id } };
  const newBank = async (who: string) => (await post(who, '/api/pos/payment-methods',
    { name: uniq('Meezan Bank'), kind: 'BANK', reference_required: true, account_no: '0123-4567890-01', sort_order: 5 })).id as string;
  bank = await newBank('Owner');
  otherBank = await newBank('Other');
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('1. payment and the Owner\'s approval (D-1)', () => {
  it('Cashier, Manager and Accountant: the balance is unchanged until the Owner approves; the Owner\'s own counts at once', async () => {
    const s = await supplier();
    await receive(s, '10');
    expect(await total(s)).toBe('1000.00');
    let expected = 1000;
    for (const [who, role] of [['Cashier', 'CASHIER'], ['Manager', 'MANAGER'], ['Accountant', 'ACCOUNTANT']] as const) {
      const saved = await post(who, PAY, pay(s, '100.5', { note: 'Advance' }));
      expect(saved).toMatchObject({ source: 'PAYMENT', number: expect.stringMatching(/^SP-\d{6}$/), direction: 'TO_SUPPLIER', supplier: { id: s }, amount: '100.50', method: 'CASH',
        bank_name: null, reference: null, note: 'Advance', date: today, created_by_name: `${who} Person`, created_role: role, state: 'WAITING_APPROVAL', counted_on: null,
        decision: null, cheque: null, reversal: null, allowed: { decide: false, decide_reversal: false, cheque: false, reverse: false }, rejected_reversals: [] });
      expect(await total(s)).toBe(`${expected.toFixed(2)}`);
      expect((await get('Owner', `${PAY}/${saved.id}`)).allowed).toEqual({ decide: true, decide_reversal: false, cheque: false, reverse: false });
      expect((await decide(saved.id, { decision: 'APPROVE' }, 'Manager')).status).toBe(403);
      const done = await approve(saved.id);
      expect(done).toMatchObject({ state: 'COUNTED', counted_on: today, decision: { outcome: 'APPROVED', reason: null, by: 'Owner Person', via_password: false } });
      expected -= 100.5;
      expect(await total(s)).toBe(expected.toFixed(2));
      expect(await decide(saved.id, { decision: 'REJECT', reason: 'Late' })).toMatchObject({ status: 409, error: 'SUPPLIER_PAYMENT_NOT_WAITING' });
    }
    const own = await post('Owner', PAY, pay(s, '98.50'));
    expect(own).toMatchObject({ state: 'COUNTED', decision: null, counted_on: today });
    // D-8: more than the balance is an advance; D-1: money back follows the same rule.
    await post('Owner', PAY, pay(s, '700'));
    expect(await total(s)).toBe('-100.00');
    const back = await post('Manager', PAY, pay(s, '100', { direction: 'FROM_SUPPLIER' }, { method: 'BANK', account_id: bank, reference: 'TRX 1' }));
    expect(back.bank_name).toContain('Meezan Bank');
    expect(await total(s)).toBe('-100.00');
    await approve(back.id);
    expect(await total(s)).toBe('0.00');
  });

  it('reject needs a reason and changes nothing; notifications go to Owners and resolve; one audit row per write', async () => {
    const s = await supplier();
    const saved = await post('Cashier', PAY, pay(s, '40'));
    expect((await decide(saved.id, { decision: 'REJECT' })).error).toBe('VALIDATION_ERROR');
    expect((await decide(saved.id, { decision: 'APPROVE', reason: 'x' })).error).toBe('VALIDATION_ERROR');
    const drain = async () => { while (await notificationRuntimeOf(h.app)!.processor.processOne()) { /* every due event */ } };
    await drain();
    const notices = async () => (await h.admin.query(`SELECT recipient_user_id, title, body, link, actions, payload, resolved_at IS NOT NULL AS resolved
      FROM notification WHERE entity_id = $1`, [saved.id])).rows;
    expect(await notices()).toEqual([{ recipient_user_id: h.users.Owner!.id, title: `Supplier payment to approve: ${saved.number}`,
      body: expect.stringContaining('by Cashier Person (Cashier)'), link: `/supplier-payments?open=${saved.id}`, actions: [],
      payload: expect.objectContaining({ amount: '40.00', payment_id: saved.id }), resolved: false }]);
    expect((await notices())[0].title + (await notices())[0].body).not.toContain('40.00');
    const notice = (await h.admin.query('SELECT id FROM notification WHERE entity_id = $1', [saved.id])).rows[0].id;
    const rejected = await decide(saved.id, { decision: 'REJECT', reason: 'Written twice' }, 'Owner', { ...key(), 'x-notification-id': notice, 'x-notification-channel': 'CENTRE' });
    expect(rejected.body).toMatchObject({ state: 'REJECTED', counted_on: null, decision: { outcome: 'REJECTED', reason: 'Written twice' } });
    await drain();
    expect((await notices())[0].resolved).toBe(true);
    await expect.poll(() => count('notification_action', `entity_type = 'SUPPLIER_PAYMENT' AND entity_id = $1 AND action = 'REJECT' AND outcome = 'APPLIED'`, [saved.id])).toBe(1);
    expect(await total(s)).toBe('0.00');
    const audit = await h.admin.query('SELECT action, actor_role, actor_id FROM supplier_ledger_audit WHERE supplier_id = $1 ORDER BY occurred_at', [s]);
    expect(audit.rows).toEqual([{ action: 'PAYMENT_CREATE', actor_role: 'CASHIER', actor_id: h.users.Cashier!.id },
      { action: 'PAYMENT_PART', actor_role: 'CASHIER', actor_id: h.users.Cashier!.id }, { action: 'PAYMENT_REJECT', actor_role: 'OWNER', actor_id: h.users.Owner!.id }]);
  });

  it('refusals: method rules, bank of another branch, unknown and inactive supplier (D-6, D-7); a refused payment writes nothing', async () => {
    const s = await supplier();
    const before = await count('supplier_payment');
    const bad = async (body: Json) => { const r = await tried('Manager', 'POST', PAY, body); return [r.status, r.error, r.body.reason]; };
    expect(await bad(pay(s, '5', {}, { method: 'BANK', reference: 'x' }))).toEqual([400, 'INVALID_SUPPLIER_PAYMENT', 'ACCOUNT_REQUIRED']);
    expect(await bad(pay(s, '5', {}, { method: 'CHEQUE', account_id: bank }))).toEqual([400, 'INVALID_SUPPLIER_PAYMENT', 'REFERENCE_REQUIRED']);
    for (const wrong of [otherBank, NOWHERE]) {
      expect(await bad(pay(s, '5', {}, { method: 'BANK', account_id: wrong, reference: 'x' }))).toEqual([400, 'INVALID_SUPPLIER_PAYMENT', 'ACCOUNT_INVALID']);
    }
    expect((await bad(pay(NOWHERE, '5'))).slice(0, 2)).toEqual([404, 'SUPPLIER_NOT_FOUND']);
    expect((await bad(pay(s, '5.005'))).slice(0, 2)).toEqual([400, 'VALIDATION_ERROR']);
    expect((await tried('Manager', 'POST', PAY, pay(s, '5'), {})).error).toBe('INVALID_IDEMPOTENCY_KEY');
    expect((await tried('Keeper', 'POST', PAY, pay(s, '5'))).status).toBe(403);
    expect(await count('supplier_payment')).toBe(before);
    // Switched off with a payment waiting: no new payment, but the waiting one, the opening balance and the statement still work.
    const waiting = await post('Manager', PAY, pay(s, '5'));
    await h.ok('Owner', 'PATCH', `/api/inventory/suppliers/${s}`, { active: false });
    expect((await bad(pay(s, '5'))).slice(0, 2)).toEqual([409, 'SUPPLIER_INACTIVE']);
    expect((await bad(pay(s, '5', { direction: 'FROM_SUPPLIER' }))).slice(0, 2)).toEqual([409, 'SUPPLIER_INACTIVE']);
    await approve(waiting.id);
    expect((await get('Owner', `${BAL}/${s}/statement`)).closing_balance).toBe('-5.00');
    expect((await get('Cashier', `${PAY}/options`)).suppliers.some((x: Json) => x.id === s)).toBe(false);
  });
});

describe('2. cheques (PKQ-158, PKQ-167)', () => {
  it('a cheque counts only when cleared, whoever wrote it; a bounce never changes the balance', async () => {
    const s = await supplier();
    await receive(s, '10');
    const written = await post('Cashier', PAY, cheque(s, '300'));
    expect((await tried('Manager', 'POST', `${PAY}/${written.id}/cheque`, { outcome: 'CLEARED' }))).toMatchObject({ status: 409, error: 'SUPPLIER_CHEQUE_NOT_WAITING' });
    expect((await approve(written.id)).state).toBe('CHEQUE_TO_CLEAR');
    expect(await total(s)).toBe('1000.00');
    expect((await tried('Cashier', 'POST', `${PAY}/${written.id}/cheque`, { outcome: 'CLEARED' })).status).toBe(403);
    expect((await tried('Accountant', 'POST', `${PAY}/${written.id}/cheque`, { outcome: 'CLEARED', reason: 'x' })).error).toBe('VALIDATION_ERROR');
    expect(await post('Accountant', `${PAY}/${written.id}/cheque`, { outcome: 'CLEARED' }, 200))
      .toMatchObject({ state: 'COUNTED', counted_on: today, cheque: { outcome: 'CLEARED', reason: null, by: 'Accountant Person' } });
    expect(await total(s)).toBe('700.00');
    const own = await post('Owner', PAY, cheque(s, '200'));
    expect(own.state).toBe('CHEQUE_TO_CLEAR');
    expect((await tried('Manager', 'POST', `${PAY}/${own.id}/cheque`, { outcome: 'BOUNCED' })).error).toBe('VALIDATION_ERROR');
    expect(await post('Manager', `${PAY}/${own.id}/cheque`, { outcome: 'BOUNCED', reason: 'No funds' }, 200)).toMatchObject({ state: 'BOUNCED', counted_on: null });
    expect(await total(s)).toBe('700.00');
    expect((await tried('Owner', 'POST', `${PAY}/${own.id}/reversal`, { reason: 'x' })).error).toBe('SUPPLIER_PAYMENT_NOT_COUNTED');
  });

  it('a cheque given at receiving: no approval, shown in the payments list, counts when cleared; cheque_state on the bill; cash counts at once', async () => {
    const s = await supplier();
    const a = await receive(s, '10', { ...given('400', 'CHEQUE') });
    const b = await receive(s, '5', { ...given('100', 'CHEQUE') });
    const c = await receive(s, '1', { ...given('100', 'CASH') });
    expect([a.bill.cheque_state, c.bill.cheque_state]).toEqual(['TO_CLEAR', null]);
    expect(await total(s)).toBe('1500.00');
    const listed = (await get('Manager', `${PAY}?supplier_id=${s}`)) as Json[];
    expect(listed.map(r => [r.source, r.number, r.receipt_id, r.state, r.created_role])).toEqual(
      [b, a].map(r => ['RECEIVING', r.bill.gr_number, r.id, 'CHEQUE_TO_CLEAR', null]));
    expect(listed[0]!.allowed).toEqual({ decide: false, decide_reversal: false, cheque: true, reverse: false });
    const url = (bill: Json) => `${PAY}/receiving/${bill.bill.id}/cheque`;
    const cleared = await post('Accountant', url(a), { outcome: 'CLEARED' }, 200);
    expect(cleared).toMatchObject({ source: 'RECEIVING', id: a.bill.id, state: 'COUNTED', allowed: { reverse: false }, rejected_reversals: [] });
    await post('Manager', url(b), { outcome: 'BOUNCED', reason: 'Signature' }, 200);
    expect(await total(s)).toBe('1100.00');
    expect(await tried('Manager', 'POST', url(a), { outcome: 'BOUNCED', reason: 'x' })).toMatchObject({ status: 409, error: 'SUPPLIER_CHEQUE_NOT_WAITING' });
    expect((await tried('Manager', 'POST', url(c), { outcome: 'CLEARED' })).status).toBe(404);
    expect((await tried('Owner', 'POST', `${PAY}/${a.bill.id}/reversal`, { reason: 'x' })).status).toBe(404);
    const bills = (await get('Owner', `/api/inventory/purchase-bills?supplier_id=${s}`)) as Json[];
    expect(Object.fromEntries(bills.map(r => [r.bill_id, r.cheque_state]))).toEqual({ [a.bill.id]: 'CLEARED', [b.bill.id]: 'BOUNCED', [c.bill.id]: null });
    expect((await get('Owner', `/api/inventory/receipts/${b.id}`)).bill.cheque_state).toBe('BOUNCED');
  });
});

describe('3. approval with the Owner\'s password', () => {
  it('the right password counts at once, without a notification; the retry needs no password; a wrong one or a Manager\'s writes nothing', async () => {
    const s = await supplier();
    const headers = key();
    const body = pay(s, '60');
    const before = await count('supplier_payment');
    const numberBefore = await count('inventory_doc_counter', `doc_kind = 'SUPPLIER_PAYMENT' AND last_number > 0`);
    expect((await tried('Cashier', 'POST', PAY, { ...body, approver: ownerApprover('wrong-password') }, headers))).toMatchObject({ status: 403, error: 'APPROVER_NOT_ACCEPTED' });
    expect((await tried('Cashier', 'POST', PAY, { ...body, approver: { username: h.users.Manager!.username, password: PASSWORD } }, headers)))
      .toMatchObject({ status: 403, error: 'APPROVER_NOT_ACCEPTED' });
    expect((await tried('Cashier', 'POST', PAY, { ...body, approver: { username: h.users.Other!.username, password: PASSWORD } }, headers)).status).toBe(403);
    expect((await tried('Cashier', 'POST', PAY, { ...body, approver: { username: h.users.Owner!.username } }, headers)).error).toBe('APPROVER_PASSWORD_REQUIRED');
    expect((await tried('Owner', 'POST', PAY, { ...body, approver: ownerApprover() }, headers)).error).toBe('APPROVER_NOT_NEEDED');
    expect([await count('supplier_payment'), await count('inventory_doc_counter', `doc_kind = 'SUPPLIER_PAYMENT' AND last_number > 0`)]).toEqual([before, numberBefore]);
    const saved = await post('Cashier', PAY, { ...body, approver: ownerApprover() }, 201, headers);
    expect(saved).toMatchObject({ state: 'COUNTED', created_role: 'CASHIER', decision: { outcome: 'APPROVED', by: 'Owner Person', via_password: true } });
    expect(await total(s)).toBe('-60.00');
    expect(await count('outbox_event', 'entity_id = $1', [saved.id])).toBe(0);
    const again = await post('Cashier', PAY, { ...body, approver: { username: h.users.Owner!.username } }, 201, headers);
    expect(again.id).toBe(saved.id);
    expect((await tried('Cashier', 'POST', PAY, { ...pay(s, '61'), approver: { username: h.users.Owner!.username } }, headers)).error).toBe('IDEMPOTENCY_CONFLICT');
    const audit = (await h.admin.query(`SELECT details FROM identity_audit WHERE event_type = 'APPROVER_VERIFIED' AND details->>'supplier_id' = $1`, [s])).rows;
    expect(audit).toEqual([{ details: expect.objectContaining({ purpose: 'SUPPLIER_PAYMENT', supplier_id: s }) }]);
    // Nowhere is the password (nor a hash of a body with it) kept.
    expect(JSON.stringify((await h.admin.query('SELECT * FROM supplier_ledger_audit WHERE supplier_id = $1', [s])).rows)).not.toContain(PASSWORD);
    // A cheque approved with the password still has to clear; a reversal with the password counts at once.
    expect((await post('Cashier', PAY, { ...cheque(s, '5'), approver: ownerApprover() })).state).toBe('CHEQUE_TO_CLEAR');
    expect((await post('Manager', `${PAY}/${saved.id}/reversal`, { reason: 'Wrong supplier', approver: ownerApprover() })).state).toBe('REVERSED');
    expect(await total(s)).toBe('0.00');
  });

  it('lockout and throttle as 1.8: the fifth wrong password locks the Owner\'s account, then 423; the caller\'s own tries end in 429', async () => {
    const s = await supplier();
    await h.addUser('Owner2', 'OWNER');
    await h.addUser('Slow', 'CASHIER');
    await h.addUser('Slow2', 'CASHIER');
    const attempt = (who: string, password: string) =>
      tried(who, 'POST', PAY, { ...pay(s, '1'), approver: { username: h.users.Owner2!.username, password } });
    for (let i = 0; i < 5; i += 1) expect((await attempt('Slow', 'wrong-password')).error).toBe('APPROVER_NOT_ACCEPTED');
    expect(await attempt('Slow2', PASSWORD)).toMatchObject({ status: 423, error: 'APPROVER_LOCKED' });
    expect(await attempt('Slow', PASSWORD)).toMatchObject({ status: 429, error: 'APPROVER_TOO_MANY_TRIES' });
    expect(await count('supplier_payment', 'supplier_id = $1', [s])).toBe(0);
  });
});

describe('4. reversal (D-4)', () => {
  it('restores the balance after approval, both lines stay; a rejected one allows a new one and stays visible', async () => {
    const s = await supplier();
    await receive(s, '10');
    const paid = await post('Owner', PAY, pay(s, '400'));
    expect((await tried('Cashier', 'POST', `${PAY}/${paid.id}/reversal`, { reason: 'x' })).status).toBe(403);
    expect((await tried('Manager', 'POST', `${PAY}/${paid.id}/reversal`, {})).error).toBe('VALIDATION_ERROR');
    const asked = await post('Accountant', `${PAY}/${paid.id}/reversal`, { reason: 'Wrong amount' });
    expect(asked).toMatchObject({ state: 'REVERSAL_WAITING', counted_on: today, reversal: { reason: 'Wrong amount', by: 'Accountant Person', reversed_at: null } });
    expect(await total(s)).toBe('600.00');
    expect((await tried('Manager', 'POST', `${PAY}/${paid.id}/reversal`, { reason: 'again' })).error).toBe('SUPPLIER_PAYMENT_REVERSAL_EXISTS');
    expect(await count('outbox_event', `entity_id = $1 AND event_type = 'supplier.payment_approval_needed'`, [asked.reversal.id])).toBe(1);
    // The payment's own decision route is not the reversal's.
    expect((await decide(paid.id, { decision: 'APPROVE' })).error).toBe('SUPPLIER_PAYMENT_NOT_WAITING');
    const url = (id: string) => `${PAY}/${paid.id}/reversal/${id}/decision`;
    expect((await tried('Manager', 'POST', url(asked.reversal.id), { decision: 'APPROVE' })).status).toBe(403);
    expect((await tried('Owner', 'POST', url(NOWHERE), { decision: 'APPROVE' })).status).toBe(404);
    const kept = await post('Owner', url(asked.reversal.id), { decision: 'REJECT', reason: 'It was right' }, 200);
    expect(kept).toMatchObject({ state: 'COUNTED', reversal: null, allowed: { reverse: true },
      rejected_reversals: [{ reason: 'Wrong amount', by: 'Accountant Person', decision_reason: 'It was right', decided_by: 'Owner Person' }] });
    const second = await post('Manager', `${PAY}/${paid.id}/reversal`, { reason: 'Really wrong' });
    expect(await post('Owner', url(second.reversal.id), { decision: 'APPROVE' }, 200)).toMatchObject({ state: 'REVERSED', reversal: { reversed_at: expect.any(String) } });
    expect(await total(s)).toBe('1000.00');
    expect((await tried('Owner', 'POST', `${PAY}/${paid.id}/reversal`, { reason: 'x' })).error).toBe('SUPPLIER_PAYMENT_REVERSAL_EXISTS');
    const statement = await get('Owner', `${BAL}/${s}/statement`);
    expect(statement.lines.map((l: Json) => [l.kind, l.number, l.up, l.down, l.balance])).toEqual([
      ['BILL', expect.stringMatching(/^GR-/), '1000.00', null, '1000.00'], ['PAYMENT', paid.number, null, '400.00', '600.00'], ['REVERSAL', paid.number, '400.00', null, '1000.00']]);
    expect(statement.lines[2].details).toBe(`${paid.number} ki ulti entry · Really wrong`);
    const row = (await get('Owner', `${BAL}?filter=ALL`)).rows.find((r: Json) => r.supplier.id === s);
    expect(row.last_payment).toBeNull();
  });

  it('parallel: one live reversal, one decision, one cheque mark; the others are refused and nothing counts twice', async () => {
    const s = await supplier();
    const statuses = async (calls: Promise<{ status: number; error: string | undefined }>[]) =>
      (await Promise.all(calls)).map(r => r.status < 300 ? 'ok' : r.error).sort();
    const paid = await post('Owner', PAY, pay(s, '400'));
    expect(await statuses(['Manager', 'Accountant', 'Owner', 'Manager'].map(who => tried(who, 'POST', `${PAY}/${paid.id}/reversal`, { reason: 'x' }))))
      .toEqual(['SUPPLIER_PAYMENT_REVERSAL_EXISTS', 'SUPPLIER_PAYMENT_REVERSAL_EXISTS', 'SUPPLIER_PAYMENT_REVERSAL_EXISTS', 'ok']);
    expect(await count('supplier_payment_reversal', 'payment_id = $1', [paid.id])).toBe(1);
    const waiting = await post('Manager', PAY, pay(s, '10'));
    expect(await statuses([decide(waiting.id, { decision: 'APPROVE' }), decide(waiting.id, { decision: 'REJECT', reason: 'x' }), decide(waiting.id, { decision: 'APPROVE' })]))
      .toEqual(['SUPPLIER_PAYMENT_NOT_WAITING', 'SUPPLIER_PAYMENT_NOT_WAITING', 'ok']);
    const open = await post('Owner', PAY, cheque(s, '20'));
    expect(await statuses([tried('Manager', 'POST', `${PAY}/${open.id}/cheque`, { outcome: 'CLEARED' }), tried('Accountant', 'POST', `${PAY}/${open.id}/cheque`, { outcome: 'BOUNCED', reason: 'x' })]))
      .toEqual(['SUPPLIER_CHEQUE_NOT_WAITING', 'ok']);
    const bill = await receive(s, '1', { ...given('50', 'CHEQUE') });
    expect(await statuses(['Manager', 'Accountant', 'Owner'].map(who => tried(who, 'POST', `${PAY}/receiving/${bill.bill.id}/cheque`, { outcome: 'CLEARED' }))))
      .toEqual(['SUPPLIER_CHEQUE_NOT_WAITING', 'SUPPLIER_CHEQUE_NOT_WAITING', 'ok']);
    // The same key at the same time: one payment, one number.
    const headers = key();
    const twice = await Promise.all([1, 2, 3].map(() => post('Cashier', PAY, pay(s, '7'), 201, headers)));
    expect(new Set(twice.map(r => r.id)).size).toBe(1);
    const numbers = (await h.admin.query(`SELECT payment_number::int AS n FROM supplier_payment WHERE branch_id = 'branch-main' ORDER BY 1`)).rows.map(r => r.n);
    expect(numbers).toEqual(numbers.map((_, i) => i + 1));
  });
});

describe('5. statement = list = total over mixed data', () => {
  let s = '';
  it('opening, bills, return, receiving money, payments and a reversal: lines, running balance, dates, kind, pending', async () => {
    s = await supplier('=Mixed');
    const [d10, d5, d3] = [await day(10), await day(5), await day(3)];
    await post('Owner', `${BAL}/${s}/opening`, { side: 'WE_OWE', amount: '500', as_of_date: d10, note: 'Old book', expected_version: 0 });
    const a = await receive(s, '10', { ...given('200', 'CASH'), tax_amount: '50' }, d5);
    const b = await receive(s, '6', { ...given('300', 'CHEQUE') }, d3);
    const back = await post('Manager', '/api/inventory/purchase-returns', { receipt_id: a.id, lines: [{ goods_receipt_line_id: a.lines[0].id, pack_quantity: '2', reason: 'Bad' }] });
    const paid = await post('Owner', PAY, pay(s, '250', {}, { method: 'BANK', account_id: bank, reference: '=1+1' }));
    await post('Manager', `${PAY}/receiving/${b.bill.id}/cheque`, { outcome: 'CLEARED' }, 200);
    await post('Owner', `${PAY}/${paid.id}/reversal`, { reason: 'Twice' });
    const waiting = await post('Cashier', PAY, pay(s, '40'));
    const toClear = await post('Owner', PAY, cheque(s, '60'));
    const counted = await post('Owner', PAY, pay(s, '25'));
    const asked = await post('Manager', `${PAY}/${counted.id}/reversal`, { reason: 'Maybe' });

    const all = await get('Accountant', `${BAL}/${s}/statement`);
    expect(all.lines.map((l: Json) => [l.kind, l.date, l.number, l.up, l.down, l.balance])).toEqual([
      ['OPENING', d10, null, '500.00', null, '500.00'], ['BILL', d5, a.bill.gr_number, '1050.00', null, '1550.00'],
      ['PAID_AT_RECEIVING', d5, a.bill.gr_number, null, '200.00', '1350.00'], ['BILL', d3, b.bill.gr_number, '600.00', null, '1950.00'],
      ['RETURN', today, back.return_number, null, '210.00', '1740.00'], ['PAYMENT', today, paid.number, null, '250.00', '1490.00'],
      ['PAID_AT_RECEIVING', today, b.bill.gr_number, null, '300.00', '1190.00'], ['REVERSAL', today, paid.number, '250.00', null, '1440.00'],
      ['PAYMENT', today, counted.number, null, '25.00', '1415.00']]);
    expect(all.lines[0]).toMatchObject({ details: 'Owner ne likha · Old book' });
    expect(all.lines[1].receipt_id).toBe(a.id);
    expect(all.lines[4]).toMatchObject({ details: `${a.bill.gr_number} se`, receipt_id: a.id });
    // D-2: the cheque of receiving stands on the day it cleared and says when it was given.
    const writtenOn = (await h.admin.query(`SELECT to_char($1::date, 'DD Mon') AS d`, [d3])).rows[0].d;
    expect(all.lines[6].details).toContain(`likhi: ${writtenOn}`);
    expect(all).toMatchObject({ supplier: { id: s, type: 'CREDIT', active: true }, brought_forward: null, totals: { up: '2400.00', down: '985.00' }, closing_balance: '1415.00',
      current_balance: '1415.00', opening: { version_no: 1, amount: '500.00', as_of_date: d10 } });
    // Not in the balance yet, oldest first: the waiting payment (−40) and the cheque (−60); the waiting reversal (+25) on its own: it still counts
    // (read by the Accountant: he may not decide it).
    expect(all.pending.map((p: Json) => [p.id, p.state])).toEqual([[waiting.id, 'WAITING_APPROVAL'], [toClear.id, 'CHEQUE_TO_CLEAR']]);
    expect(all.reversals_waiting.map((p: Json) => [p.id, p.state, p.allowed.decide_reversal])).toEqual([[asked.id, 'REVERSAL_WAITING', false]]);
    expect(all.balance_if_all_count).toBe('1340.00');

    const part = await get('Owner', `${BAL}/${s}/statement?date_from=${await day(4)}&date_to=${await day(1)}`);
    expect(part).toMatchObject({ brought_forward: { date: await day(4), balance: '1350.00' }, totals: { up: '600.00', down: '0.00' }, closing_balance: '1950.00', current_balance: '1415.00' });
    expect(part.lines.map((l: Json) => l.balance)).toEqual(['1950.00']);
    const before = await get('Owner', `${BAL}/${s}/statement?date_to=${await day(20)}`);
    expect([before.lines, before.closing_balance, before.totals]).toEqual([[], '0.00', { up: '0.00', down: '0.00' }]);
    // `kind` hides lines and narrows the totals to them; the running and closing balance stay those of every line.
    const bills = await get('Owner', `${BAL}/${s}/statement?kind=BILL`);
    expect(bills.lines.map((l: Json) => l.balance)).toEqual(['1550.00', '1950.00']);
    expect([bills.closing_balance, bills.totals]).toEqual([all.closing_balance, { up: '1650.00', down: '0.00' }]);
    expect((await get('Owner', `${BAL}/${s}/statement?kind=RETURN&date_from=${await day(4)}`)).totals).toEqual({ up: '0.00', down: '210.00' });
    expect((await get('Owner', `${BAL}/${s}/statement?kind=PAYMENT`)).lines.map((l: Json) => l.kind)).toEqual(
      ['PAID_AT_RECEIVING', 'PAYMENT', 'PAID_AT_RECEIVING', 'REVERSAL', 'PAYMENT']);
    expect((await get('Owner', `${BAL}/${s}/statement?kind=RETURN`)).lines).toHaveLength(1);
  });

  it('for every supplier: statement (also cut by dates) = list row = total; the tiles = the sums; returns = the stored return values', async () => {
    const list = await get('Owner', `${BAL}?filter=ALL`);
    expect(list.rows.length).toBe(await count('supplier_master'));
    const cents = (value: string) => Math.round(Number(value) * 100);
    const sum = (values: string[]) => values.reduce((n, v) => n + cents(v), 0);
    const from = await day(4);
    for (const row of list.rows as Json[]) {
      const all = await get('Owner', `${BAL}/${row.supplier.id}/statement`);
      expect([all.closing_balance, all.current_balance, await total(row.supplier.id)]).toEqual([row.balance, row.balance, row.balance]);
      expect(cents(all.totals.up) - cents(all.totals.down)).toBe(cents(row.balance));
      const cut = await get('Owner', `${BAL}/${row.supplier.id}/statement?date_from=${from}&date_to=${today}`);
      expect(cents(cut.brought_forward.balance) + cents(cut.totals.up) - cents(cut.totals.down)).toBe(cents(cut.closing_balance));
      expect(cut.closing_balance).toBe(row.balance);
      const payments = (await get('Owner', `${PAY}?supplier_id=${row.supplier.id}&state=OPEN`)) as Json[];
      expect(row.waiting.count + row.cheques.count).toBe(payments.length);
      expect([...all.pending, ...all.reversals_waiting].map((p: Json) => p.id).sort()).toEqual(payments.map(p => p.id).sort());
    }
    const balances = list.rows.map((r: Json) => r.balance as string);
    expect(balances.map(Number)).toEqual([...balances.map(Number)].sort((x: number, y: number) => y - x));
    expect(cents(list.rows_balance)).toBe(sum(balances));
    const owed = balances.filter((b: string) => Number(b) > 0);
    const owing = balances.filter((b: string) => Number(b) < 0);
    expect([cents(list.totals.we_owe), list.totals.we_owe_count, cents(list.totals.they_owe), list.totals.they_owe_count])
      .toEqual([sum(owed), owed.length, -sum(owing), owing.length]);
    const returns = (await h.admin.query(`SELECT (SELECT sum(-balance_delta) FROM supplier_ledger_line WHERE kind = 'RETURN')::text AS ledger,
      (SELECT sum(return_value) FROM purchase_return)::text AS stored`)).rows[0];
    expect(returns.ledger).toBe(returns.stored);
    // The bills page's tile, the payments page's tiles and the balances page's tiles are the same figures, whatever the filter.
    const bills = await h.ok('Owner', 'GET', '/api/inventory/purchase-bills?search=nothing&summary=true');
    expect(JSON.parse(String(bills.headers['x-purchase-bill-summary'])).we_owe).toBe(list.totals.we_owe);
    const summary = JSON.parse(String((await h.ok('Owner', 'GET', `${PAY}?summary=true&state=REJECTED&limit=1`)).headers['x-supplier-payment-summary']));
    expect([summary.waiting, summary.cheques]).toEqual([list.totals.waiting, list.totals.cheques]);
    const month = (await h.admin.query(`SELECT count(*)::int AS count, sum(amount)::text AS amount FROM supplier_payment_state WHERE branch_id = 'branch-main'
      AND direction = 'TO_SUPPLIER' AND state IN ('COUNTED', 'REVERSAL_WAITING')`)).rows[0];
    expect(summary.month).toEqual(month);
  });

  it('balances list: filters, last bill and payment; payments list: filters, number search, pages', async () => {
    const mixed = (await get('Manager', `${BAL}?search=mixed`)).rows[0];
    expect(mixed).toMatchObject({ supplier: { id: s }, balance: '1415.00', last_bill: { date: await day(3), amount: '600.00' }, last_payment: { date: today, method: 'CASH', amount: '25.00' },
      waiting: { count: 2, amount: '65.00' }, cheques: { count: 1, amount: '60.00' } });
    expect((await get('Manager', BAL)).rows.every((r: Json) => r.balance !== '0.00')).toBe(true);
    expect((await get('Manager', `${BAL}?filter=OWES_US`)).rows.every((r: Json) => r.balance.startsWith('-'))).toBe(true);
    expect(await get('Manager', `${BAL}?type=CASH`)).toMatchObject({ rows: [], rows_balance: '0.00' });
    const all = (await get('Manager', `${PAY}?supplier_id=${s}&limit=500`)) as Json[];
    expect(all.map(r => r.source).filter(x => x === 'RECEIVING')).toHaveLength(1);
    const seen: string[] = [];
    let cursor = '';
    for (let i = 0; i < 20; i += 1) {
      const page = await h.ok('Manager', 'GET', `${PAY}?supplier_id=${s}&limit=2${cursor && `&cursor=${cursor}`}`);
      seen.push(...page.json().map((r: Json) => r.id));
      cursor = String(page.headers['x-next-cursor'] ?? '');
      if (!cursor) break;
    }
    expect(seen).toEqual(all.map(r => r.id));
    const one = all.find(r => r.source === 'PAYMENT')!;
    expect(((await get('Manager', `${PAY}?search=${one.number}`)) as Json[]).map(r => r.id)).toEqual([one.id]);
    expect(((await get('Manager', `${PAY}?search=%3D1%2B1`)) as Json[])).toHaveLength(1);
    expect(((await get('Manager', `${PAY}?supplier_id=${s}&method=CHEQUE`)) as Json[])).toHaveLength(2);
    expect(await get('Manager', `${PAY}?date_to=2020-01-01`)).toEqual([]);
  });

  it('CSV files: no cell starts a formula; the statement ends with the pending entries', async () => {
    const csv = async (url: string) => {
      const response = await h.ok('Accountant', 'GET', url);
      expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(String(response.headers['content-disposition'])).toMatch(/^attachment; filename="supplier-[a-z]+\.csv"$/);
      return response.body;
    };
    for (const url of [`${PAY}/export.csv?supplier_id=${s}`, `${BAL}/export.csv?filter=ALL`, `${BAL}/${s}/statement.csv`]) {
      const cells = (await csv(url)).replace('\ufeff', '').split(/[\r\n,]+/);
      expect(cells.filter(c => /^"?[=+@]/.test(c) || /^"?-(?![0-9]+(\.[0-9]+)?$)/.test(c))).toEqual([]);
    }
    expect(await csv(`${PAY}/export.csv?supplier_id=${s}`)).toContain(",'=1+1,250.00,");
    expect(await csv(`${BAL}/export.csv?filter=ALL`)).toContain("'=Mixed");
    const lines = (await csv(`${BAL}/${s}/statement.csv`)).trim().split('\r\n');
    expect(lines.slice(-6)).toEqual([',Total,,,2400.00,985.00,1415.00', 'Not in the balance yet,State,Number,Details,Amount',
      expect.stringMatching(/^\d{4}-\d{2}-\d{2},Waiting for the Owner,SP-\d{6},Cash · Office,40\.00$/), expect.stringMatching(/,Cheque to clear,SP-\d{6},Cheque · .*,60\.00$/),
      'Reversal waiting for the Owner (still in the balance),State,Number,Details,Amount',
      expect.stringMatching(/,Reversal waiting for the Owner,SP-\d{6},Cash · Office,25\.00$/)]);
    const kindCsv = (await csv(`${BAL}/${s}/statement.csv?kind=BILL`)).trim().split('\r\n');
    expect(kindCsv).toContain(',Total,,,1650.00,0.00,1415.00');
  });
});

describe('6. and 7. what the Cashier and the Accountant see', () => {
  it('Cashier: options without contact or balance, the one total (off by permission), only his own payments, no balances or statement', async () => {
    const s = await supplier();
    await receive(s, '3', { ...given('100', 'CHEQUE') });
    const options = await get('Cashier', `${PAY}/options`);
    expect(options.today).toBe(today);
    expect(options.suppliers.find((x: Json) => x.id === s)).toEqual({ id: s, name: expect.any(String) });
    expect(options.accounts).toEqual([{ id: bank, name: expect.any(String), kind: 'BANK', account_last4: '9001' }]);
    expect(JSON.stringify(options)).not.toMatch(/0300|0123|balance|contact/);
    expect(await get('Cashier', `${BAL}/${s}/total`)).toEqual({ balance: '300.00' });
    expect((await tried('Cashier2', 'GET', `${BAL}/${s}/total`)).status).toBe(403);
    const mine = await post('Cashier', PAY, pay(s, '5'));
    const theirs = await post('Cashier2', PAY, pay(s, '6'));
    const listed = (await h.ok('Cashier', 'GET', `${PAY}?supplier_id=${s}&summary=true`));
    expect(listed.json().map((r: Json) => r.id)).toEqual([mine.id]);
    expect(listed.headers['x-supplier-payment-summary']).toBeUndefined();
    expect((await tried('Cashier', 'GET', `${PAY}/${theirs.id}`))).toMatchObject({ status: 404, error: 'SUPPLIER_PAYMENT_NOT_FOUND' });
    expect((await get('Cashier', `${PAY}/${mine.id}`)).id).toBe(mine.id);
    for (const url of [BAL, `${BAL}/export.csv`, `${BAL}/${s}/statement`, `${BAL}/${s}/statement.csv`, `${BAL}/${s}/opening`, `${PAY}/export.csv`, '/api/inventory/suppliers']) {
      expect({ url, status: (await tried('Cashier', 'GET', url)).status }).toEqual({ url, status: 403 });
    }
    expect(keysOf(mine)).not.toEqual(expect.arrayContaining(['contact']));
    expect(keysOf(mine)).not.toEqual(expect.arrayContaining(['balance']));
  });

  it('Accountant: exactly his rights over the real API; no landed or cost figure; the day report, its CSV, days and print header', async () => {
    const me = await get('Accountant', '/api/auth/me');
    expect((me.user ?? me).permissions).toEqual(['item.view', 'uom.view', 'brand.view', 'pack_variant.view', 'supplier.view', 'purchase.view', 'receipt.view',
      'supplier.payment.record', 'supplier.payment.view', 'supplier.payment.clear', 'supplier.payment.reverse', 'supplier.balance.total', 'supplier.balance.view',
      'supplier.price.view', 'location.view', 'pos.report.view',
      // Mahir 10.1 (mahir-10.1-ledger-core-contract.md 7, PKQ-192 Q-7 a, Q-8 a).
      'accounts.entry.record', 'accounts.ledger.view', 'dashboard.supplier.view']);
    const s = await supplier();
    const receipt = await receive(s, '4', { other_charges: '40' });
    const back = await post('Owner', '/api/inventory/purchase-returns', { receipt_id: receipt.id, lines: [{ goods_receipt_line_id: receipt.lines[0].id, pack_quantity: '1', reason: 'Bad' }] });
    const seen: unknown[] = [];
    for (const url of [`/api/inventory/receipts/${receipt.id}`, '/api/inventory/receipts', '/api/inventory/purchase-bills?summary=true', `/api/inventory/purchase-returns/${back.id}`,
      '/api/inventory/purchase-returns', '/api/inventory/purchases', '/api/inventory/items', BAL, `${BAL}/${s}/statement`, PAY]) seen.push(await get('Accountant', url));
    expect(keysOf(seen).filter(k => /landed|cost|avg/.test(k))).toEqual([]);
    expect((seen[0] as Json).lines[0].bill_shares).toEqual({ discount_share: '0.00', tax_share: '0.00', charges_share: '40.00' });
    expect((await get('Owner', `/api/inventory/receipts/${receipt.id}`)).lines[0].bill_shares.landed_amount).toBe('440.000000');
    for (const url of ['/api/pos/orders', '/api/pos/orders/export.csv', '/api/pos/start', '/api/pos/shifts', '/api/pos/customers', '/api/pos/menu/items', '/api/inventory/stock/balances',
      `/api/inventory/purchase-returns/draft?receipt_id=${receipt.id}`, '/api/inventory/purchase-orders', '/api/inventory/recipes', '/api/users', '/api/permissions']) {
      expect({ url, status: (await tried('Accountant', 'GET', url)).status }).toEqual({ url, status: 403 });
    }
    expect((await tried('Accountant', 'POST', '/api/inventory/receipts', {})).status).toBe(403);
    expect((await tried('Accountant', 'POST', '/api/inventory/purchase-returns', {})).status).toBe(403);
    expect((await tried('Accountant', 'POST', `${BAL}/${s}/opening`, {})).status).toBe(403);
    expect((await tried('Accountant', 'POST', '/api/pos/days/start', {})).status).toBe(403);
    await h.ok('Owner', 'POST', '/api/pos/days/start', {});
    const days = await get('Accountant', '/api/pos/days');
    expect(days).toHaveLength(1);
    expect((await get('Accountant', `/api/pos/reports/day?day_id=${days[0].id}`)).day.id).toBe(days[0].id);
    expect((await h.call('Accountant', 'GET', `/api/pos/reports/day.csv?day_id=${days[0].id}&section=sales`)).statusCode).toBe(200);
    expect((await h.call('Accountant', 'GET', '/api/pos/bill-settings')).statusCode).toBe(200);
    // Who else reads them: the Cashier as before, a Store Keeper not.
    expect((await h.call('Cashier', 'GET', '/api/pos/days')).statusCode).toBe(200);
    expect((await h.call('Keeper', 'GET', '/api/pos/days')).statusCode).toBe(403);
    expect((await h.call('Keeper', 'GET', '/api/pos/bill-settings')).statusCode).toBe(403);
    expect((await h.call('Manager', 'GET', '/api/pos/orders/export.csv?state=DONE')).statusCode).toBe(200);
  });

  it('the role is assignable and its list editable; purchase.return and the Owner-only codes are refused to it', async () => {
    const made = await h.call('Owner', 'POST', '/api/users', { username: 'new.accountant', display_name: 'New Accountant', role: 'ACCOUNTANT', temporary_password: PASSWORD });
    expect([made.statusCode, made.json().role]).toEqual([201, 'ACCOUNTANT']);
    const roles = (await get('Owner', '/api/permissions')).roles;
    expect(roles.ACCOUNTANT).toHaveLength(19);
    const put = (permissions: string[]) => h.call('Owner', 'PUT', '/api/permissions/roles/ACCOUNTANT', { permissions });
    expect((await put([...roles.ACCOUNTANT, 'purchase.return'])).json().error).toBe('MANAGER_ONLY_PERMISSION');
    expect((await put([...roles.ACCOUNTANT, 'supplier.price.manage'])).json().error).toBe('MANAGER_ONLY_PERMISSION');
    expect((await put([...roles.ACCOUNTANT, 'supplier.payment.approve'])).statusCode).toBe(400);
    expect((await put(roles.ACCOUNTANT)).statusCode).toBe(200);
  });
});

describe('8. branch isolation, retries, audit', () => {
  it('another branch: 404 for a payment, its decision, reversal and cheque and a bill\'s cheque; its figures are its own', async () => {
    const s = await supplier();
    const bill = await receive(s, '3', { ...given('100', 'CHEQUE') });
    const waiting = await post('Manager', PAY, pay(s, '5'));
    const counted = await post('Owner', PAY, pay(s, '6'));
    const open = await post('Owner', PAY, cheque(s, '7'));
    const asked = await post('Manager', `${PAY}/${counted.id}/reversal`, { reason: 'x' });
    const calls: [string, Json | undefined][] = [
      [`${PAY}/${waiting.id}`, undefined], [`${PAY}/${bill.bill.id}`, undefined], [`${PAY}/${waiting.id}/decision`, { decision: 'APPROVE' }],
      [`${PAY}/${counted.id}/reversal`, { reason: 'x' }], [`${PAY}/${counted.id}/reversal/${asked.reversal.id}/decision`, { decision: 'APPROVE' }],
      [`${PAY}/${open.id}/cheque`, { outcome: 'CLEARED' }], [`${PAY}/receiving/${bill.bill.id}/cheque`, { outcome: 'CLEARED' }]];
    for (const [url, body] of calls) {
      expect({ url, ...(({ status, error }) => ({ status, error }))(await tried('Other', body ? 'POST' : 'GET', url, body)) })
        .toEqual({ url, status: 404, error: 'SUPPLIER_PAYMENT_NOT_FOUND' });
    }
    expect(await total(s, 'Other')).toBe('0.00');
    const theirs = await get('Other', `${BAL}/${s}/statement`);
    expect([theirs.lines, theirs.pending, theirs.opening, theirs.closing_balance]).toEqual([[], [], null, '0.00']);
    expect((await get('Other', `${BAL}?filter=ALL`)).totals).toEqual({ we_owe: '0.00', we_owe_count: 0, they_owe: '0.00', they_owe_count: 0, waiting: { count: 0, amount: '0.00' }, cheques: { count: 0, amount: '0.00' } });
    expect(await get('Other', PAY)).toEqual([]);
    expect((await get('Other', `${PAY}/options`)).accounts.map((b: Json) => b.id)).toEqual([otherBank]);
    // Its numbers are its own series and its payment does not touch this branch.
    expect((await post('Other', PAY, pay(s, '1000'))).number).toBe('SP-000001');
    expect(await total(s)).toBe('294.00');
    expect((await get('Owner', `${BAL}/${s}/opening`)).first_entry_date).toBe(today);
    expect((await tried('Owner', 'GET', `${BAL}/${NOWHERE}/total`)).error).toBe('SUPPLIER_NOT_FOUND');
    expect((await tried('Owner', 'GET', `${BAL}/not-an-id/statement`)).error).toBe('SUPPLIER_NOT_FOUND');
  });

  it('the retry of every POST answers the first record; another body is refused; every write has exactly one audit row', async () => {
    const s = await supplier();
    const replay = async (who: string, url: string, body: Json, status: number, table: string, changed: Json) => {
      const headers = key();
      const before = await count(table);
      const first = await post(who, url, body, status, headers);
      const again = await post(who, url, body, status, headers);
      expect(again).toEqual(first);
      expect((await tried(who, 'POST', url, changed, headers))).toMatchObject({ status: 409, error: 'IDEMPOTENCY_CONFLICT' });
      expect(await count(table)).toBe(before + 1);
      return first;
    };
    await replay('Owner', `${BAL}/${s}/opening`, { side: 'WE_OWE', amount: '9', as_of_date: today, expected_version: 0 }, 201, 'supplier_opening_balance',
      { side: 'WE_OWE', amount: '8', as_of_date: today, expected_version: 0 });
    const paid = await replay('Manager', PAY, cheque(s, '5'), 201, 'supplier_payment', pay(s, '6'));
    await replay('Owner', `${PAY}/${paid.id}/decision`, { decision: 'APPROVE' }, 200, 'supplier_payment_decision', { decision: 'REJECT', reason: 'x' });
    await replay('Accountant', `${PAY}/${paid.id}/cheque`, { outcome: 'CLEARED' }, 200, 'supplier_cheque_event', { outcome: 'BOUNCED', reason: 'x' });
    const asked = await replay('Manager', `${PAY}/${paid.id}/reversal`, { reason: 'a' }, 201, 'supplier_payment_reversal', { reason: 'b' });
    await replay('Owner', `${PAY}/${paid.id}/reversal/${asked.reversal.id}/decision`, { decision: 'APPROVE' }, 200, 'supplier_payment_decision', { decision: 'REJECT', reason: 'x' });
    const bill = await receive(s, '3', { ...given('100', 'CHEQUE') });
    await replay('Manager', `${PAY}/receiving/${bill.bill.id}/cheque`, { outcome: 'BOUNCED', reason: 'a' }, 200, 'supplier_cheque_event', { outcome: 'CLEARED' });
    const audit = (await h.admin.query('SELECT action FROM supplier_ledger_audit WHERE supplier_id = $1 ORDER BY occurred_at', [s])).rows.map(r => r.action);
    expect(audit).toEqual(['OPENING_SET', 'PAYMENT_CREATE', 'PAYMENT_PART', 'PAYMENT_APPROVE', 'CHEQUE_CLEAR', 'REVERSAL_CREATE', 'REVERSAL_APPROVE', 'CHEQUE_BOUNCE']);
    const written = await h.admin.query(`SELECT (SELECT count(*) FROM supplier_payment) + (SELECT count(*) FROM supplier_payment_reversal)
      + (SELECT count(*) FROM supplier_payment_decision) + (SELECT count(*) FROM supplier_cheque_event) + (SELECT count(*) FROM supplier_opening_balance)
      + (SELECT count(*) FROM supplier_payment_part WHERE payment_id IS NOT NULL) AS writes,
      (SELECT count(*) FROM supplier_ledger_audit) AS audits`);
    expect(written.rows[0].writes).toBe(written.rows[0].audits);
    // The same key of another user is another request.
    const headers = key();
    const a = await post('Cashier', PAY, pay(s, '1'), 201, headers);
    expect((await post('Cashier2', PAY, pay(s, '1'), 201, headers)).id).not.toBe(a.id);
  });
});

describe('9. opening balance (D-5)', () => {
  it('Owner only; not after the first bill or payment nor after today; a correction keeps the old version; a stale version is refused', async () => {
    const s = await supplier();
    const url = `${BAL}/${s}/opening`;
    const body = (extra: Json = {}) => ({ side: 'SUPPLIER_OWES', amount: '70', as_of_date: today, expected_version: 0, ...extra });
    expect(await get('Manager', url)).toEqual({ first_entry_date: null, after_first_entry: false, versions: [] });
    for (const who of ['Manager', 'Accountant', 'Cashier']) expect((await tried(who, 'POST', url, body())).status).toBe(403);
    const tomorrow = await day(-1);
    expect((await tried('Owner', 'POST', url, body({ as_of_date: tomorrow })))).toMatchObject({ status: 400, error: 'OPENING_DATE_IN_FUTURE' });
    expect((await tried('Owner', 'POST', url, body({ amount: '0' }))).error).toBe('VALIDATION_ERROR');
    expect((await tried('Owner', 'POST', url, body({ as_of_date: '1999-12-31' })))).toMatchObject({ status: 400, error: 'OPENING_DATE_INVALID' });
    const [d5, d6] = [await day(5), await day(6)];
    await receive(s, '1', {}, d5);
    expect((await tried('Owner', 'POST', url, body()))).toMatchObject({ status: 409, error: 'OPENING_AFTER_FIRST_ENTRY', body: { first_entry_date: d5 } });
    expect(await post('Owner', url, body({ as_of_date: d6, note: 'Book' }))).toEqual({ first_entry_date: d5, after_first_entry: false,
      versions: [{ version_no: 1, amount: '-70.00', as_of_date: d6, note: 'Book', reason: null, by: 'Owner Person', at: expect.any(String) }] });
    expect(await total(s)).toBe('30.00');
    expect((await tried('Owner', 'POST', url, body({ as_of_date: d6 })))).toMatchObject({ status: 409, error: 'OPENING_CHANGED', body: { current_version: 1 } });
    expect((await tried('Owner', 'POST', url, body({ as_of_date: d6, expected_version: 1 }))).error).toBe('VALIDATION_ERROR');
    const both = await Promise.all(['50', '60'].map(amount =>
      tried('Owner', 'POST', url, body({ side: 'WE_OWE', amount, as_of_date: d6, expected_version: 1, reason: 'Wrong side' }))));
    expect(both.map(r => r.status).sort()).toEqual([201, 409]);
    const zero = await post('Owner', url, body({ amount: '0', as_of_date: d6, expected_version: 2, reason: 'Nothing open' }));
    expect(zero.versions.map((v: Json) => [v.version_no, v.reason])).toEqual([[3, 'Nothing open'], [2, 'Wrong side'], [1, null]]);
    expect(await total(s)).toBe('100.00');
    const statement = await get('Owner', `${BAL}/${s}/statement`);
    expect(statement.lines.map((l: Json) => [l.kind, l.up, l.down])).toEqual([['OPENING', '0.00', null], ['BILL', '100.00', null]]);
    // A bill saved later for an older day: the opening stays the first line and the dates still add up.
    const d8 = await day(8);
    await receive(s, '2', {}, d8);
    expect(await get('Owner', url)).toMatchObject({ first_entry_date: d8, after_first_entry: true });
    const cut = await get('Owner', `${BAL}/${s}/statement?date_from=${await day(7)}`);
    expect([cut.brought_forward.balance, cut.lines.map((l: Json) => l.kind), cut.closing_balance]).toEqual(['200.00', ['BILL'], '300.00']);
  });
});
