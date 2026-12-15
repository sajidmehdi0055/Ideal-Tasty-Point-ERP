import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, key, RECEIVER_CODES, sleep, uniq } from './helpers/pur1-harness.js';
import { pur1 } from './helpers/pur1-flows.js';

/**
 * PUR-2 backend acceptance (docs/engineering/pur-2-contract.md 14.2 items 1 – 6,
 * 8 – 10, 12, 13): the purchaser cash account, advances from hand and from a
 * POS drawer, expenses, cash purchases, settlements, adjustments, matching and
 * reviews, retry keys (also concurrent), notifications and live rows, on real
 * PostgreSQL with the runtime role and the shipped grants.
 */

type Json = Record<string, unknown>;
/** Every key of a JSON value, at any depth. */
const keysDeep = (value: unknown): string[] => (Array.isArray(value) ? value.flatMap(keysDeep)
  : value && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => [k, ...keysDeep(v)]) : []);

describe('PUR-2 purchaser account, settlement and matching (real PostgreSQL)', () => {
  const h = createHarness('pur2_flows', { pos: true });
  const f = pur1(h);
  let store = '';
  let counter1 = '';
  let counter2 = '';
  let counter3 = '';
  const id = (who: string) => h.users[who]!.id;
  const post = (who: string, url: string, payload: unknown, k = key()) => h.call(who, 'POST', url, payload, { 'idempotency-key': k });
  const advance = (who: string, to: string, payload: Json, k = key()) => post(who, `/api/purchaser/accounts/${id(to)}/advances`, payload, k);
  const balance = async (who: string) => (await h.ok('Manager', 'GET', `/api/purchaser/accounts/${id(who)}`)).json().balance as string;
  const counts = async () => ({
    cashOut: await h.count(`SELECT count(*) AS n FROM pos_cash_entry WHERE kind = 'CASH_OUT'`),
    entries: await h.count('SELECT count(*) AS n FROM purchaser_cash_entry'),
    requests: await h.count('SELECT count(*) AS n FROM purchaser_money_request'),
    audits: await h.count(`SELECT count(*) AS n FROM pos_money_audit WHERE action = 'CASH_OUT'`),
  });
  const noBill = { no_bill: true, no_bill_reason: 'Shop gave no bill' };

  async function cashPurchase(who: string, po: { id: string; lines: { id: string }[] }, quantity: string, rate: string, extra: Json = {}) {
    return f.recorded(who, f.body(po, [[po.lines[0]!.id, quantity, rate]], { ...noBill, ...extra }));
  }
  async function receipt(po: { id: string; supplier_id: string; lines: { id: string; item_id: string; brand_id: string; pack_variant_id: string }[] },
    quantity: string, rate: string, purchaseIds: string[]) {
    const line = po.lines[0]!;
    return h.ok('Keeper', 'POST', '/api/inventory/receipts', {
      supplier_id: po.supplier_id, location_id: store, receipt_date: f.today(), purchase_order_id: po.id,
      lines: [{ item_id: line.item_id, brand_id: line.brand_id, pack_variant_id: line.pack_variant_id, pack_quantity: quantity, rate, purchase_order_line_id: line.id }],
      ...(purchaseIds.length > 0 ? { purchaser_purchase_ids: purchaseIds } : {}),
    }, 201, { 'idempotency-key': key() });
  }
  const openShift = async (who: string, counter: string, float: string) =>
    (await h.ok(who, 'POST', '/api/pos/shifts', { pos_counter_id: counter, opening_float: float })).json() as { id: string };

  beforeAll(async () => {
    await h.setUp();
    await f.init();
    await h.addUser('Manager', 'MANAGER');
    await h.addUser('Aslam', 'PURCHASER');
    await h.addUser('Bilal', 'PURCHASER');
    await h.addUser('Keeper', 'STORE_KEEPER', { overrides: RECEIVER_CODES });
    await h.addUser('Cashier', 'CASHIER');
    store = (await h.location('STORE')).id;
    counter1 = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id;
    counter2 = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id;
    counter3 = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id;
    await h.ok('Owner', 'POST', '/api/pos/days/start', {}, 201);
  }, 120_000);
  afterAll(async () => {
    // 14.2 item 12: every live row written by these tests carries exactly its allowed keys.
    const rows = await h.admin.query(`SELECT entity_type, fields FROM data_change WHERE entity_type IN ('PURCHASER_ACCOUNT', 'PURCHASER_MATCH')`);
    expect(rows.rows.length).toBeGreaterThan(0);
    for (const row of rows.rows) {
      expect(Object.keys(row.fields).sort()).toEqual(row.entity_type === 'PURCHASER_ACCOUNT'
        ? ['entry_count', 'last_entry_at', 'live_version', 'purchaser_id', 'purchaser_name']
        : ['last_review_id', 'live_version', 'purchase_order_id', 'purchase_order_line_id']);
    }
    await h.tearDown();
  });

  it('hand advance (14.2 item 1): live row to the purchaser within 1 s; balance; refusals; notification to him only, no figures', async () => {
    const own = await h.openStream('Aslam', 'PURCHASER_ACCOUNT');
    const other = await h.openStream('Bilal', 'PURCHASER_ACCOUNT');
    const manager = await h.openStream('Manager', 'PURCHASER_ACCOUNT');
    await sleep(150);
    const started = performance.now();
    const given = await advance('Manager', 'Aslam', { amount: '20000', source: 'HAND', note: 'Morning market' });
    expect(given.statusCode).toBe(201);
    const body = given.json();
    expect(body).toMatchObject({
      view: 'FULL', balance: '20000.00',
      entry: { kind: 'ADVANCE', amount: '20000.00', balance_after: '20000.00', source: 'HAND', pos_counter_name: null, reason: 'Morning market',
        recorded_by_name: 'Manager Person', origin: 'APP', purchase: null, settlement_number: null },
    });
    expect(body.pos).toBeUndefined();
    const event = await own.waitFor(e => e.event === 'data' && e.data.type === 'PURCHASER_ACCOUNT' && e.data.id === id('Aslam'));
    expect(event.at - started).toBeLessThan(1000);
    expect(Object.keys(event.data.fields as object).sort()).toEqual(['entry_count', 'last_entry_at', 'live_version', 'purchaser_id', 'purchaser_name']);
    await manager.waitFor(e => e.event === 'data' && e.data.type === 'PURCHASER_ACCOUNT' && e.data.id === id('Aslam'));
    await sleep(200);
    expect(other.data('PURCHASER_ACCOUNT')).toEqual([]);
    for (const s of [own, other, manager]) s.close();
    const mine = (await h.ok('Aslam', 'GET', '/api/purchaser/account')).json();
    expect(mine).toMatchObject({ purchaser_id: id('Aslam'), purchaser_name: 'Aslam Person', active: true, balance: '20000.00' });
    expect(mine.entries).toHaveLength(1);
    // A purchaser never gives an advance, even with the codes granted by an Owner (M-1, 16 O-7).
    await h.ok('Owner', 'PUT', `/api/users/${id('Bilal')}/permissions`, {
      overrides: [{ code: 'purchaser.advance.give', effect: 'GRANT' }, { code: 'purchaser.account.view_all', effect: 'GRANT' }],
    }, 200);
    for (const to of ['Aslam', 'Bilal']) {
      const refused = await advance('Bilal', to, { amount: '10', source: 'HAND' });
      expect([refused.statusCode, refused.json().error]).toEqual([403, 'PURCHASER_ROLE_FORBIDDEN']);
    }
    await h.ok('Owner', 'PUT', `/api/users/${id('Bilal')}/permissions`, { overrides: [] }, 200);
    // A Manager on his own id: not a purchaser.
    const self = await advance('Manager', 'Manager', { amount: '10', source: 'HAND' });
    expect([self.statusCode, self.json().error]).toEqual([404, 'PURCHASER_NOT_FOUND']);
    expect((await h.call('Manager', 'GET', '/api/purchaser/account')).json().error).toBe('PURCHASER_NOT_FOUND');
    // Validation: amount, unknown key, note text rules.
    for (const bad of [{ amount: '0', source: 'HAND' }, { amount: '-5', source: 'HAND' }, { amount: '1.234', source: 'HAND' },
      { amount: '100000000', source: 'HAND' }, { amount: '5', source: 'SAFE' }, { amount: '5', source: 'HAND', extra: 1 },
      { amount: '5', source: 'HAND', note: 'ab‮cd' }]) {
      expect((await advance('Manager', 'Aslam', bad)).json().error).toBe('VALIDATION_ERROR');
    }
    expect((await h.call('Manager', 'POST', `/api/purchaser/accounts/${id('Aslam')}/advances`, { amount: '5', source: 'HAND' })).json().error)
      .toBe('IDEMPOTENCY_KEY_REQUIRED');
    // An inactive purchaser gets no advance.
    await h.addUser('Gone', 'PURCHASER');
    await h.admin.query('UPDATE app_user SET active = false WHERE id = $1', [id('Gone')]);
    const inactive = await advance('Manager', 'Gone', { amount: '5', source: 'HAND' });
    expect([inactive.statusCode, inactive.json().error]).toEqual([409, 'PURCHASER_NOT_ACTIVE']);
    // purchaser.advance_given: the named purchaser only; no figure anywhere.
    await h.drainOutbox();
    const notes = await h.admin.query(`SELECT recipient_user_id, title, body, payload, link FROM notification WHERE event_type = 'purchaser.advance_given'`);
    expect(notes.rows.map(r => r.recipient_user_id)).toEqual([id('Aslam')]);
    expect(notes.rows[0]).toMatchObject({ title: 'Advance recorded', body: 'By Manager Person · in hand', link: '/buy/account' });
    const facts = await h.admin.query(`SELECT facts FROM outbox_event WHERE event_type = 'purchaser.advance_given'`);
    expect(JSON.stringify([notes.rows, facts.rows])).not.toMatch(/20000|Morning market/);
  });

  it('cash purchases (14.2 item 2): submit takes, cancel (own and Manager) gives back; credit, draft and receipt change nothing', async () => {
    const [oil] = await f.products(1);
    const { po } = await f.assignedPo('Aslam', [h.poLine(oil!, '40', '350')]);
    const start = await balance('Aslam');
    const bought = await cashPurchase('Aslam', po, '10', '350');
    expect(await balance('Aslam')).toBe((Number(start) - 3500).toFixed(2));
    await h.ok('Aslam', 'POST', `/api/purchaser/purchases/${bought.id}/cancel`, { reason: 'Wrong shop' }, 200);
    expect(await balance('Aslam')).toBe(start);
    const second = await cashPurchase('Aslam', po, '10', '350');
    await h.ok('Manager', 'POST', `/api/purchaser/purchases/${second.id}/cancel`, { reason: 'Double entry' }, 200);
    expect(await balance('Aslam')).toBe(start);
    await cashPurchase('Aslam', po, '5', '350', { payment: 'CREDIT' });
    await f.recorded('Aslam', f.body(po, [[po.lines[0]!.id, '5', '350']], { ...noBill, submit: false }));
    expect(await balance('Aslam')).toBe(start);
    const third = await cashPurchase('Aslam', po, '2', '350');
    expect(await balance('Aslam')).toBe((Number(start) - 700).toFixed(2));
    await receipt(po, '2', '350', [third.id]);
    expect(await balance('Aslam')).toBe((Number(start) - 700).toFixed(2));
    const entries = (await h.ok('Aslam', 'GET', '/api/purchaser/account?limit=5')).json().entries;
    expect(entries.map((e: { kind: string }) => e.kind)).toEqual(['PURCHASE', 'PURCHASE_CANCELLED', 'PURCHASE', 'PURCHASE_CANCELLED', 'PURCHASE']);
    expect(entries[0]).toMatchObject({ amount: '-700.00', balance_after: (Number(start) - 700).toFixed(2),
      purchase: { id: third.id, purchase_number: third.purchase_number, po_number: po.po_number }, entry_date: f.today() });
    expect(entries[1]).toMatchObject({ amount: '3500.00', recorded_by_name: 'Manager Person' });
    // Paging: X-Next-Cursor, then the next page continues.
    const page = await h.ok('Aslam', 'GET', '/api/purchaser/account?limit=2');
    const next = page.headers['x-next-cursor'] as string;
    expect(next).toBeTruthy();
    const page2 = (await h.ok('Aslam', 'GET', `/api/purchaser/account?limit=2&cursor=${next}`)).json().entries;
    expect(page2.map((e: { id: string }) => e.id)).toEqual(entries.slice(2, 4).map((e: { id: string }) => e.id));
    // The Manager's filters.
    const filtered = (await h.ok('Manager', 'GET', `/api/purchaser/accounts/${id('Aslam')}?kind=PURCHASE_CANCELLED&date_from=${f.today()}`)).json();
    expect(filtered.entries.map((e: { kind: string }) => e.kind)).toEqual(['PURCHASE_CANCELLED', 'PURCHASE_CANCELLED']);
    expect(filtered.settlements).toEqual([]);
  });

  it('settlement and adjustment (14.2 item 3): part and full, both directions; stale / zero / too large; no entry ever updated', async () => {
    const adjust = (amount: string, reason: string | undefined, k = key()) =>
      post('Manager', `/api/purchaser/accounts/${id('Bilal')}/adjustments`, { amount, ...(reason === undefined ? {} : { reason }) }, k);
    const settle = (expected: string, amount: string, k = key()) =>
      post('Manager', `/api/purchaser/accounts/${id('Bilal')}/settlements`, { expected_balance: expected, amount }, k);
    expect((await adjust('4200', undefined)).json().error).toBe('REASON_REQUIRED');
    expect((await adjust('4200', 'ab')).json().error).toBe('REASON_REQUIRED');
    expect((await adjust('0', 'Opening balance')).json().error).toBe('VALIDATION_ERROR');
    expect((await adjust('4200', 'Opening balance from the register')).json()).toMatchObject({ view: 'FULL', balance: '4200.00' });
    const before = (await h.admin.query('SELECT id, xmin::text AS x FROM purchaser_cash_entry ORDER BY id')).rows;
    expect((await settle('4000', '1000')).json()).toMatchObject({ error: 'BALANCE_CHANGED', balance: '4200.00' });
    expect((await settle('4200', '5000')).json()).toMatchObject({ error: 'SETTLEMENT_TOO_LARGE', balance: '4200.00' });
    const part = await settle('4200', '1000');
    expect(part.statusCode).toBe(201);
    expect(part.json()).toMatchObject({
      view: 'FULL', balance: '3200.00', entry: { kind: 'RETURNED', amount: '-1000.00', balance_after: '3200.00' },
      settlement: { balance_before: '4200.00', returned_amount: '1000.00', paid_amount: '0.00', balance_after: '3200.00', settled_by_name: 'Manager Person' },
    });
    expect(part.json().settlement.settlement_number).toMatch(/^SET-\d{6,}$/);
    expect(part.json().entry.settlement_number).toBe(part.json().settlement.settlement_number);
    expect((await settle('3200', '3200')).json()).toMatchObject({ balance: '0.00', settlement: { balance_after: '0.00' } });
    expect((await settle('0', '1')).json().error).toBe('NOTHING_TO_SETTLE');
    await adjust('-300', 'Fare not given earlier');
    const paid = await settle('-300.00', '300');
    expect(paid.json()).toMatchObject({ balance: '0.00', entry: { kind: 'PAID_TO_PURCHASER', amount: '300.00' }, settlement: { paid_amount: '300.00' } });
    const after = (await h.admin.query('SELECT id, xmin::text AS x FROM purchaser_cash_entry WHERE id = ANY($1::uuid[]) ORDER BY id', [before.map(r => r.id)])).rows;
    expect(after).toEqual(before);
    const detail = (await h.ok('Manager', 'GET', `/api/purchaser/accounts/${id('Bilal')}`)).json();
    expect(detail.settlements).toHaveLength(3);
    const list = (await h.ok('Manager', 'GET', '/api/purchaser/accounts')).json();
    expect(list.find((r: { purchaser_id: string }) => r.purchaser_id === id('Bilal'))).toMatchObject({ balance: '0.00', entry_count: 5 });
    expect(list.at(-1)).toMatchObject({ purchaser_id: id('Gone'), active: false });
    // An inactive purchaser can still be settled (16 O-8); nobody settles or adjusts his own account; a purchaser never does.
    const self = await post('Aslam', `/api/purchaser/accounts/${id('Aslam')}/settlements`, { expected_balance: '0', amount: '1' });
    expect(self.statusCode).toBe(403);
  });

  it('matching and review (14.2 item 4): difference, notification, accept, later receipt, adjust, stale token; amounts only with purchase.view (item 6)', async () => {
    const [oil] = await f.products(1);
    const { po, sup } = await f.assignedPo('Aslam', [h.poLine(oil!, '10', '450')]);
    const bought = await cashPurchase('Aslam', po, '10', '450');
    const waiting = (await h.ok('Manager', 'GET', `/api/purchaser/matching?status=WAITING&purchase_order_id=${po.id}`)).json();
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ status: 'WAITING', waiting_quantity: '10', bought_quantity: '0', purchasers: [{ id: id('Aslam'), name: 'Aslam Person' }] });
    const accountBefore = await balance('Aslam');
    await receipt({ ...po, supplier_id: sup.id }, '9', '450', [bought.id]);
    expect(await balance('Aslam')).toBe(accountBefore);
    const list = await h.ok('Manager', 'GET', `/api/purchaser/matching?purchase_order_id=${po.id}`);
    const row = list.json()[0];
    expect(row).toMatchObject({
      po_number: po.po_number, ordered_quantity: '10', bought_quantity: '10', received_quantity: '9', difference_quantity: '-1', status: 'NEEDS_REVIEW',
      purchaser_amount: '4500.00', store_amount: '4050.00', difference_amount: '-450.00', last_review: null,
    });
    expect(row.pack_label).toMatch(/^TIN of 20 kg$/i);
    expect(JSON.parse(list.headers['x-purchaser-match-summary'] as string).needs_review).toBeGreaterThanOrEqual(1);
    await h.drainOutbox();
    const notes = await h.admin.query(`SELECT recipient_user_id, title, body, link FROM notification WHERE event_type = 'purchaser.match_difference' AND entity_id = $1`, [po.id]);
    expect(notes.rows.map(r => r.recipient_user_id).sort()).toEqual([id('Owner'), id('Manager')].sort());
    expect(notes.rows[0]).toMatchObject({ title: `Purchase difference: ${po.po_number}`, link: `/purchaser-matching?purchase_order_id=${po.id}` });
    expect(notes.rows[0].body).toContain('Aslam Person');
    expect(JSON.stringify(notes.rows)).not.toMatch(/4500|4050|450|\b9\b/);
    // Stale token.
    const lineUrl = `/api/purchaser/matching/${row.purchase_order_line_id}/review`;
    const stale = await post('Manager', lineUrl, { outcome: 'ACCEPTED', state: 'a'.repeat(64) });
    expect([stale.statusCode, stale.json().error, stale.json().row.status]).toEqual([409, 'MATCH_CHANGED', 'NEEDS_REVIEW']);
    expect((await post('Manager', lineUrl, { outcome: 'ADJUSTED', state: row.state })).json().error).toBe('VALIDATION_ERROR');
    expect((await post('Aslam', lineUrl, { outcome: 'ACCEPTED', state: row.state })).statusCode).toBe(403);
    // Accept: REVIEWED, account unchanged; live PURCHASER_MATCH.
    const stream = await h.openStream('Manager', 'PURCHASER_MATCH');
    await sleep(150);
    const accepted = await post('Manager', lineUrl, { outcome: 'ACCEPTED', state: row.state, note: 'Short by one tin, fine' });
    expect(accepted.statusCode).toBe(201);
    expect(accepted.json()).toMatchObject({ status: 'REVIEWED', last_review: { outcome: 'ACCEPTED', reviewed_by_name: 'Manager Person' } });
    expect(accepted.json().reviews).toEqual([expect.objectContaining({ outcome: 'ACCEPTED', note: 'Short by one tin, fine', adjustment: null })]);
    await stream.waitFor(e => e.event === 'data' && e.data.type === 'PURCHASER_MATCH' && e.data.id === row.purchase_order_line_id);
    stream.close();
    expect(await balance('Aslam')).toBe(accountBefore);
    const again = await post('Manager', lineUrl, { outcome: 'ACCEPTED', state: accepted.json().state });
    expect([again.statusCode, again.json().error]).toEqual([409, 'MATCH_NOT_REVIEWABLE']);
    // A later receipt of the missing tin: MATCHED.
    await receipt({ ...po, supplier_id: sup.id }, '1', '450', []);
    expect((await h.ok('Manager', 'GET', `/api/purchaser/matching/${row.purchase_order_line_id}`)).json()).toMatchObject({ status: 'MATCHED', received_quantity: '10' });

    // Adjusted review on a second PO.
    const { po: po2, sup: sup2 } = await f.assignedPo('Aslam', [h.poLine(oil!, '10', '450')]);
    const b2 = await cashPurchase('Aslam', po2, '10', '450');
    await receipt({ ...po2, supplier_id: sup2.id }, '9', '450', [b2.id]);
    const row2 = (await h.ok('Manager', 'GET', `/api/purchaser/matching?purchase_order_id=${po2.id}`)).json()[0];
    const url2 = `/api/purchaser/matching/${row2.purchase_order_line_id}/review`;
    const wrong = await post('Manager', url2, { outcome: 'ADJUSTED', state: row2.state, adjustment: { purchaser_id: id('Bilal'), amount: '450', reason: 'Short tin' } });
    expect([wrong.statusCode, wrong.json().error]).toEqual([400, 'ADJUSTMENT_PURCHASER_INVALID']);
    const noReason = await post('Manager', url2, { outcome: 'ADJUSTED', state: row2.state, adjustment: { purchaser_id: id('Aslam'), amount: '450' } });
    expect(noReason.json().error).toBe('REASON_REQUIRED');
    const startBalance = await balance('Aslam');
    const adjusted = await post('Manager', url2, {
      outcome: 'ADJUSTED', state: row2.state, adjustment: { purchaser_id: id('Aslam'), amount: '450', reason: 'One tin short; purchaser gives back' },
    });
    expect(adjusted.statusCode).toBe(201);
    expect(adjusted.json()).toMatchObject({ status: 'REVIEWED', last_review: { outcome: 'ADJUSTED' } });
    expect(adjusted.json().reviews[0].adjustment).toEqual({ purchaser_name: 'Aslam Person', amount: '450.00', reason: 'One tin short; purchaser gives back' });
    expect(Number(await balance('Aslam'))).toBe(Number(startBalance) + 450);
    const entry = (await h.ok('Aslam', 'GET', '/api/purchaser/account?limit=1')).json().entries[0];
    expect(entry).toMatchObject({ kind: 'ADJUSTMENT', amount: '450.00', purchase_order_line_id: row2.purchase_order_line_id });
    const review = (await h.admin.query('SELECT ordered_quantity::text AS o, bought_quantity::text AS b, received_quantity::text AS r, purchaser_amount::text AS pa, store_amount::text AS sa, reviewed_role FROM purchaser_match_review WHERE purchase_order_line_id = $1', [row2.purchase_order_line_id])).rows[0];
    expect(review).toEqual({ o: '10.000000', b: '10.000000', r: '9.000000', pa: '4500.00', sa: '4050.00', reviewed_role: 'MANAGER' });

    // 14.2 item 6: without purchase.view no amount, rate or adjustment amount; with purchaser.account.view_all the adjustment amount only.
    const viewer: [string, 'GRANT'][] = ['purchaser.match.view', 'po.view', 'supplier.view', 'item.view', 'pack_variant.view', 'brand.view', 'uom.view']
      .map(code => [code, 'GRANT']);
    await h.addUser('Viewer', 'STORE_KEEPER', { overrides: viewer });
    await h.addUser('Accounts', 'STORE_KEEPER', { overrides: [...viewer, ['purchaser.account.view_all', 'GRANT']] });
    const plain = (await h.ok('Viewer', 'GET', `/api/purchaser/matching?status=ALL&purchase_order_id=${po2.id}`)).json();
    expect(keysDeep(plain).filter(k => /amount|rate/.test(k))).toEqual([]);
    const plainDetail = (await h.ok('Viewer', 'GET', `/api/purchaser/matching/${row2.purchase_order_line_id}`)).json();
    expect(keysDeep(plainDetail).filter(k => /amount|rate/.test(k))).toEqual([]);
    expect(plainDetail.reviews[0].adjustment).toEqual({ purchaser_name: 'Aslam Person', reason: 'One tin short; purchaser gives back' });
    const accounts = (await h.ok('Accounts', 'GET', `/api/purchaser/matching/${row2.purchase_order_line_id}`)).json();
    expect(accounts.reviews[0].adjustment.amount).toBe('450.00');
    expect(keysDeep(accounts).filter(k => /amount|rate/.test(k))).toEqual(['amount']);
    expect(plainDetail.purchases[0]).toMatchObject({ purchaser_id: id('Aslam'), purchaser_name: 'Aslam Person', status: 'RECEIVED' });
    expect(plainDetail.status).toBe('REVIEWED');
    // Review note (c) and 8.10: a line that is not a current line of a branch PO answers 404.
    for (const lineId of ['00000000-0000-4000-8000-000000000001', 'not-a-uuid']) {
      expect((await h.call('Manager', 'GET', `/api/purchaser/matching/${lineId}`)).json().error).toBe('PO_LINE_NOT_FOUND');
      expect((await post('Manager', `/api/purchaser/matching/${lineId}/review`, { outcome: 'ACCEPTED', state: row2.state })).json().error)
        .toBe('PO_LINE_NOT_FOUND');
    }
    // 8.9 window: more than 92 days -> 400.
    expect((await h.call('Manager', 'GET', '/api/purchaser/matching?date_from=2026-01-01&date_to=2026-12-01')).json().error).toBe('VALIDATION_ERROR');
  });

  it('drawer advance (14.2 item 8): CASH_OUT in the giver\'s own shift; refusals write nothing; Cashier answer without any balance key', async () => {
    const shift = await openShift('Manager', counter1, '34200');
    const before = await counts();
    const given = await advance('Manager', 'Aslam', { amount: '20000', source: 'POS_DRAWER' });
    expect(given.statusCode).toBe(201);
    const body = given.json();
    expect(body).toMatchObject({ view: 'FULL', entry: { kind: 'ADVANCE', source: 'POS_DRAWER', amount: '20000.00' },
      pos: { shift_id: shift.id, drawer_after: '14200.00' } });
    expect(body.entry.pos_counter_name).toBe(body.pos.counter_name);
    const out = (await h.admin.query(`SELECT e.id, e.amount::text AS amount, e.reason, e.request_key, e.created_by FROM pos_cash_entry e WHERE e.shift_id = $1 AND e.kind = 'CASH_OUT'`, [shift.id])).rows;
    expect(out).toEqual([{ id: expect.any(String), amount: '-20000.00', reason: 'Advance to purchaser Aslam Person', request_key: `pur-adv-${body.entry.id}`, created_by: id('Manager') }]);
    expect((await h.admin.query('SELECT pos_cash_entry_id FROM purchaser_cash_entry WHERE id = $1', [body.entry.id])).rows[0].pos_cash_entry_id).toBe(out[0].id);
    expect(await counts()).toEqual({ cashOut: before.cashOut + 1, entries: before.entries + 1, requests: before.requests + 1, audits: before.audits + 1 });
    const detail = (await h.ok('Manager', 'GET', `/api/pos/shifts/${shift.id}`)).json();
    expect(detail.figures).toMatchObject({ cash_out: '20000.00', expected_cash: '14200.00' });
    // Refusals write nothing on either side.
    const unchanged = await counts();
    const tooMuch = await advance('Manager', 'Aslam', { amount: '40000', source: 'POS_DRAWER' });
    expect([tooMuch.statusCode, tooMuch.json().error, tooMuch.json().expected_cash]).toEqual([409, 'CASH_OUT_EXCEEDS_DRAWER', '14200.00']);
    const noShift = await advance('Owner', 'Aslam', { amount: '100', source: 'POS_DRAWER' });
    expect([noShift.statusCode, noShift.json().error]).toEqual([409, 'NO_OPEN_SHIFT']);
    await h.addUser('Blocked', 'MANAGER', { overrides: [['pos.cash.inout', 'DENY']] });
    const blocked = await advance('Blocked', 'Aslam', { amount: '100', source: 'POS_DRAWER' });
    expect([blocked.statusCode, blocked.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(await counts()).toEqual(unchanged);
    // The POS cash in / out route refuses the reserved key prefix (review note b) and works as before.
    for (const reserved of [`pur-adv-${body.entry.id}`, 'PUR-ADV-x']) {
      const refused = await h.call('Manager', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind: 'CASH_OUT', amount: '10', reason: 'Ice' },
        { 'idempotency-key': reserved });
      expect([refused.statusCode, refused.json().error]).toEqual([400, 'INVALID_IDEMPOTENCY_KEY']);
    }
    expect((await h.call('Manager', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind: 'CASH_OUT', amount: '200', reason: 'Ice' },
      { 'idempotency-key': key() })).statusCode).toBe(201);
    // The close works as POS-3 with the advance in the expected cash.
    await h.ok('Manager', 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: '14000', expected_cash: '14000' }, 200);
    const closed = await advance('Manager', 'Aslam', { amount: '100', source: 'POS_DRAWER' });
    expect(closed.json().error).toBe('NO_OPEN_SHIFT');

    // Cashier (PKQ-83): his own shift; GIVER answer without any balance-like key; the replay too.
    const cashierShift = await openShift('Cashier', counter2, '10000');
    const k = key();
    const cashier = await advance('Cashier', 'Aslam', { amount: '5000', source: 'POS_DRAWER', note: 'For vegetables' }, k);
    expect(cashier.statusCode).toBe(201);
    const giver = cashier.json();
    expect(giver).toMatchObject({ view: 'GIVER', entry: { kind: 'ADVANCE', amount: '5000.00', source: 'POS_DRAWER', reason: 'For vegetables',
      recorded_by_name: 'Cashier Person' }, pos: { shift_id: cashierShift.id, drawer_after: '5000.00' } });
    expect(keysDeep(giver).filter(key => key.includes('balance'))).toEqual([]);
    expect(keysDeep(giver)).not.toContain('settlement');
    const replay = await advance('Cashier', 'Aslam', { amount: '5000', source: 'POS_DRAWER', note: 'For vegetables' }, k);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(giver);
    expect(await h.count(`SELECT count(*) AS n FROM pos_cash_entry WHERE shift_id = $1 AND kind = 'CASH_OUT'`, [cashierShift.id])).toBe(1);
    const hand = await advance('Cashier', 'Aslam', { amount: '10', source: 'HAND' });
    expect([hand.statusCode, hand.json().error]).toEqual([403, 'FORBIDDEN']);
    await h.addUser('Cashier2', 'CASHIER', { overrides: [['purchaser.advance.give', 'GRANT'], ['purchaser.account.view_all', 'GRANT']] });
    const granted = await advance('Cashier2', 'Aslam', { amount: '10', source: 'HAND' });
    expect([granted.statusCode, granted.json().error]).toEqual([403, 'ADVANCE_ROLE_FORBIDDEN']);
    await h.addUser('Cashier3', 'CASHIER', { overrides: [['purchaser.advance.drawer', 'DENY']] });
    expect((await advance('Cashier3', 'Aslam', { amount: '10', source: 'POS_DRAWER' })).statusCode).toBe(403);
    expect((await h.call('Cashier', 'GET', '/api/purchaser/accounts')).statusCode).toBe(403);
    expect((await h.call('Cashier', 'GET', `/api/purchaser/accounts/${id('Aslam')}`)).statusCode).toBe(403);
    const recipients = (await h.ok('Cashier', 'GET', '/api/purchaser/advance-recipients')).json();
    expect(recipients).toEqual([{ purchaser_id: id('Aslam'), name: 'Aslam Person' }, { purchaser_id: id('Bilal'), name: 'Bilal Person' }]);
    // A Store Keeper never gives a drawer advance, whatever the matrix says (the database guard backs the API).
    await h.addUser('KeeperCash', 'STORE_KEEPER', { overrides: ['purchaser.advance.drawer', 'pos.cash.inout', 'pos.shift.own', 'pos.order.view'].map(c => [c, 'GRANT']) });
    expect((await advance('KeeperCash', 'Aslam', { amount: '10', source: 'POS_DRAWER' })).json().error).toBe('ADVANCE_ROLE_FORBIDDEN');

    await h.ok('Cashier', 'POST', `/api/pos/shifts/${cashierShift.id}/close`, { counted_cash: '5000', expected_cash: '5000' }, 200);
    // Race with the shift close (two pool clients): either order is consistent; a lost advance writes nothing.
    for (let round = 0; round < 3; round += 1) {
      const race = await openShift('Cashier', round % 2 === 0 ? counter3 : counter2, '1000');
      const raceBefore = await counts();
      const [adv, close] = await Promise.all([
        advance('Cashier', 'Bilal', { amount: '300', source: 'POS_DRAWER' }),
        h.call('Cashier', 'POST', `/api/pos/shifts/${race.id}/close`, { counted_cash: '1000', expected_cash: '1000' }),
      ]);
      if (adv.statusCode === 201) {
        expect([200, 409]).toContain(close.statusCode);
        if (close.statusCode === 409) {
          expect(close.json().error).toBe('SHIFT_CHANGED');
          await h.ok('Cashier', 'POST', `/api/pos/shifts/${race.id}/close`, { counted_cash: '700', expected_cash: '700' }, 200);
        }
        expect(await counts()).toEqual({ cashOut: raceBefore.cashOut + 1, entries: raceBefore.entries + 1, requests: raceBefore.requests + 1,
          audits: raceBefore.audits + 1 });
      } else {
        expect(close.statusCode).toBe(200);
        expect([409]).toContain(adv.statusCode);
        expect(['SHIFT_NOT_OPEN', 'NO_OPEN_SHIFT']).toContain(adv.json().error);
        expect(await counts()).toEqual(raceBefore);
      }
    }
  });

  it('expense (14.2 item 9): saved with reason and date; date window, reason, blocked code; not for a non-purchaser', async () => {
    const expense = (who: string, payload: Json, k = key()) => post(who, '/api/purchaser/expenses', payload, k);
    const start = await balance('Aslam');
    const saved = await expense('Aslam', { amount: '300', reason: 'Rickshaw fare', spent_on: f.today() });
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toMatchObject({ view: 'FULL', entry: { kind: 'EXPENSE', amount: '-300.00', reason: 'Rickshaw fare', entry_date: f.today(),
      recorded_by_name: 'Aslam Person' }, balance: (Number(start) - 300).toFixed(2) });
    const twoBack = await h.businessDate(-2);
    expect((await expense('Aslam', { amount: '50', reason: 'Labour', spent_on: twoBack })).statusCode).toBe(201);
    const old = await expense('Aslam', { amount: '50', reason: 'Labour', spent_on: await h.businessDate(-3) });
    expect([old.statusCode, old.json().error, old.json().earliest, old.json().latest]).toEqual([400, 'EXPENSE_DATE_INVALID', twoBack, f.today()]);
    expect((await expense('Aslam', { amount: '50', reason: 'Labour', spent_on: await h.businessDate(1) })).json().error).toBe('EXPENSE_DATE_INVALID');
    expect((await expense('Aslam', { amount: '50', spent_on: f.today() })).json().error).toBe('REASON_REQUIRED');
    expect((await expense('Aslam', { amount: '50', reason: '  ', spent_on: f.today() })).json().error).toBe('REASON_REQUIRED');
    expect((await expense('Manager', { amount: '50', reason: 'Labour', spent_on: f.today() })).json().error).toBe('PURCHASER_NOT_FOUND');
    await h.ok('Owner', 'PUT', `/api/users/${id('Bilal')}/permissions`, { overrides: [{ code: 'purchaser.expense.record', effect: 'DENY' }] }, 200);
    expect((await expense('Bilal', { amount: '50', reason: 'Labour', spent_on: f.today() })).statusCode).toBe(403);
    await h.ok('Owner', 'PUT', `/api/users/${id('Bilal')}/permissions`, { overrides: [] }, 200);
    // No notification for expenses (16 O-4).
    await h.drainOutbox();
    expect(await h.count(`SELECT count(*) AS n FROM outbox_event WHERE entity_type = 'PURCHASER_ACCOUNT' AND event_type <> 'purchaser.advance_given'`)).toBe(0);
  });

  it('retry (14.2 item 10): replay 200, other body 409; concurrent identical requests write once', async () => {
    const shift = await openShift('Manager', counter1, '50000');
    // Sequential: hand advance.
    const k = key();
    const first = await advance('Manager', 'Bilal', { amount: '700', source: 'HAND' }, k);
    const second = await advance('Manager', 'Bilal', { amount: '700.00', source: 'HAND' }, k);
    expect([first.statusCode, second.statusCode]).toEqual([201, 200]);
    expect(second.json().entry.id).toBe(first.json().entry.id);
    expect((await advance('Manager', 'Bilal', { amount: '701', source: 'HAND' }, k)).json().error).toBe('IDEMPOTENCY_CONFLICT');
    expect((await post('Manager', `/api/purchaser/accounts/${id('Bilal')}/adjustments`, { amount: '700', reason: 'Other route' }, k)).json().error)
      .toBe('IDEMPOTENCY_CONFLICT');
    // Concurrent: each money POST twice at once with one key -> one record, the other answer is the replay.
    const bilalBalance = await balance('Bilal');
    const cases: [string, () => Promise<{ statusCode: number; json: () => Json }>][] = [];
    const twice = (label: string, send: (k: string) => Promise<{ statusCode: number; json: () => Json }>) => {
      const shared = key();
      cases.push([label, () => send(shared)]);
    };
    twice('drawer advance', kk => advance('Manager', 'Bilal', { amount: '1000', source: 'POS_DRAWER' }, kk));
    twice('hand advance', kk => advance('Manager', 'Bilal', { amount: '1000', source: 'HAND' }, kk));
    twice('expense', kk => post('Bilal', '/api/purchaser/expenses', { amount: '20', reason: 'Tea for labour', spent_on: f.today() }, kk));
    twice('adjustment', kk => post('Manager', `/api/purchaser/accounts/${id('Bilal')}/adjustments`, { amount: '-5', reason: 'Rounding' }, kk));
    for (const [label, send] of cases) {
      const before = await counts();
      const answers = await Promise.all([send(), send()]);
      expect({ label, statuses: answers.map(a => a.statusCode).sort() }).toEqual({ label, statuses: [200, 201] });
      expect((answers[0]!.json().entry as Json).id).toBe((answers[1]!.json().entry as Json).id);
      const after = await counts();
      expect({ label, entries: after.entries - before.entries, requests: after.requests - before.requests })
        .toEqual({ label, entries: 1, requests: 1 });
      expect({ label, cashOut: after.cashOut - before.cashOut }).toEqual({ label, cashOut: label === 'drawer advance' ? 1 : 0 });
    }
    // Concurrent settlement of the whole balance.
    const now = await balance('Bilal');
    expect(Number(now)).toBe(Number(bilalBalance) + 1000 + 1000 - 20 - 5);
    const sk = key();
    const settle = () => post('Manager', `/api/purchaser/accounts/${id('Bilal')}/settlements`, { expected_balance: now, amount: now }, sk);
    const settled = await Promise.all([settle(), settle()]);
    expect(settled.map(a => a.statusCode).sort()).toEqual([200, 201]);
    expect(await h.count('SELECT count(*) AS n FROM purchaser_settlement WHERE purchaser_id = $1 AND balance_before = $2', [id('Bilal'), now])).toBe(1);
    expect(await balance('Bilal')).toBe('0.00');
    // Concurrent review.
    const [rice] = await f.products(1);
    const { po, sup } = await f.assignedPo('Bilal', [h.poLine(rice!, '5', '100')]);
    const p = await cashPurchase('Bilal', po, '5', '100');
    await receipt({ ...po, supplier_id: sup.id }, '4', '100', [p.id]);
    const row = (await h.ok('Manager', 'GET', `/api/purchaser/matching?purchase_order_id=${po.id}`)).json()[0];
    const rk = key();
    const review = () => post('Manager', `/api/purchaser/matching/${row.purchase_order_line_id}/review`, { outcome: 'ACCEPTED', state: row.state }, rk);
    const reviewed = await Promise.all([review(), review()]);
    expect(reviewed.map(a => a.statusCode).sort()).toEqual([200, 201]);
    expect(await h.count('SELECT count(*) AS n FROM purchaser_match_review WHERE purchase_order_line_id = $1', [row.purchase_order_line_id])).toBe(1);
    await h.ok('Manager', 'POST', `/api/pos/shifts/${shift.id}/close`, {
      counted_cash: '49000', expected_cash: '49000',
    }, 200);
  });

  it('permissions matrix (14.2 item 13): every route without its code -> 403; another branch\'s purchaser -> 404', async () => {
    await h.addUser('Nobody', 'STORE_KEEPER');
    const routes: [string, 'GET' | 'POST', string][] = [
      ['expense', 'POST', '/api/purchaser/expenses'],
      ['own account', 'GET', '/api/purchaser/account'],
      ['accounts', 'GET', '/api/purchaser/accounts'],
      ['detail', 'GET', `/api/purchaser/accounts/${id('Aslam')}`],
      ['advance', 'POST', `/api/purchaser/accounts/${id('Aslam')}/advances`],
      ['recipients', 'GET', '/api/purchaser/advance-recipients'],
      ['settle', 'POST', `/api/purchaser/accounts/${id('Aslam')}/settlements`],
      ['adjust', 'POST', `/api/purchaser/accounts/${id('Aslam')}/adjustments`],
      ['matching', 'GET', '/api/purchaser/matching'],
      ['match line', 'GET', '/api/purchaser/matching/00000000-0000-4000-8000-000000000001'],
      ['review', 'POST', '/api/purchaser/matching/00000000-0000-4000-8000-000000000001/review'],
    ];
    for (const [label, method, url] of routes) {
      const response = await h.call('Nobody', method, url, method === 'POST' ? {} : undefined, { 'idempotency-key': key() });
      expect({ label, status: response.statusCode, error: response.json().error }).toEqual({ label, status: 403, error: 'FORBIDDEN' });
    }
    await h.addUser('Far', 'PURCHASER', { branch: 'branch-far' });
    expect((await h.call('Manager', 'GET', `/api/purchaser/accounts/${id('Far')}`)).json().error).toBe('PURCHASER_NOT_FOUND');
    expect((await advance('Manager', 'Far', { amount: '5', source: 'HAND' })).json().error).toBe('PURCHASER_NOT_FOUND');
    expect((await h.ok('Manager', 'GET', '/api/purchaser/accounts')).json().map((r: { purchaser_id: string }) => r.purchaser_id)).not.toContain(id('Far'));
    const unauth = await h.app().inject({ method: 'GET', url: '/api/purchaser/account' });
    expect(unauth.statusCode).toBe(401);
  });
});
