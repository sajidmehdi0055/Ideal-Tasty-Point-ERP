import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createHarness, key, sleep } from './helpers/pur1-harness.js';
import { pur1 } from './helpers/pur1-flows.js';

/**
 * PUR-1 backend acceptance (docs/engineering/pur-1-contract.md 14.2 items
 * 1 – 11, 13 – 17): assignment, record / draft / submit / cancel, dates,
 * text rules, the receipt link port, the Manager link, notifications, live
 * rows and the Urdu item name, on real PostgreSQL with the runtime role.
 */
export const RECEIVER_CODES: [string, 'GRANT'][] = ['receipt.create', 'receipt.view', 'po.view', 'supplier.view', 'item.view', 'location.view',
  'pack_variant.view', 'brand.view', 'uom.view'].map(code => [code, 'GRANT']);

describe('PUR-1 purchaser purchases (real PostgreSQL)', () => {
  const h = createHarness('pur1_flows');
  const f = pur1(h);
  let store = '';
  const forbiddenKeys = ['total', 'amount', 'rate', 'lines', 'no_bill_reason', 'note', 'cancel_reason'];

  beforeAll(async () => {
    await h.setUp();
    await f.init();
    await h.addUser('Manager', 'MANAGER');
    await h.addUser('Aslam', 'PURCHASER');
    await h.addUser('Bilal', 'PURCHASER');
    await h.addUser('Keeper', 'STORE_KEEPER', { overrides: RECEIVER_CODES });
    await h.addUser('Cashier', 'CASHIER');
    store = (await h.location('STORE')).id;
  });
  afterAll(async () => {
    // 14.2 item 15 (MINOR-9): no PURCHASER_PURCHASE row written by these tests carries an amount, rate or typed reason.
    const rows = await h.admin.query(`SELECT fields FROM data_change WHERE entity_type = 'PURCHASER_PURCHASE'`);
    expect(rows.rows.length).toBeGreaterThan(0);
    for (const row of rows.rows) for (const k of forbiddenKeys) expect(Object.keys(row.fields)).not.toContain(k);
    await h.tearDown();
  });

  it('assignment (14.2 item 13, 1): only po.assign; Purchaser only; audit; po.assigned to the assignee only; live rows', async () => {
    const [rice] = await f.products(1);
    const { po } = await f.assignedPo(null, [h.poLine(rice!, '10', '4500')]);
    expect(po).toMatchObject({ assigned_purchaser_id: null, assigned_purchaser_name: null, assigned_at: null });
    expect((await h.call('Keeper', 'POST', `/api/inventory/purchase-orders/${po.id}/assign`, { purchaser_id: h.users.Aslam!.id })).statusCode).toBe(403);
    const toKeeper = await h.call('Manager', 'POST', `/api/inventory/purchase-orders/${po.id}/assign`, { purchaser_id: h.users.Keeper!.id });
    expect([toKeeper.statusCode, toKeeper.json().error]).toEqual([409, 'PURCHASER_NOT_ASSIGNABLE']);
    const aslamStream = await h.openStream('Aslam', 'PURCHASER_PO');
    await aslamStream.waitFor(e => e.event === 'ready' || e.event === 'hello' || true, 50).catch(() => undefined);
    const assigned = (await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${po.id}/assign`, { purchaser_id: h.users.Aslam!.id }, 200)).json();
    expect(assigned).toMatchObject({ assigned_purchaser_id: h.users.Aslam!.id, assigned_purchaser_name: 'Aslam Person' });
    expect(typeof assigned.assigned_at).toBe('string');
    await aslamStream.waitFor(e => e.event === 'data' && e.data.type === 'PURCHASER_PO' && (e.data.fields as { assigned?: boolean })?.assigned === true);
    const again = await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${po.id}/assign`, { purchaser_id: h.users.Aslam!.id }, 200);
    expect(again.json().assigned_at).toBe(assigned.assigned_at);
    expect(await h.count(`SELECT count(*) AS n FROM purchase_order_audit WHERE purchase_order_id = $1 AND action = 'ASSIGN'`, [po.id])).toBe(1);
    await h.drainOutbox();
    const notified = await h.admin.query(`SELECT recipient_user_id, title, body, link FROM notification WHERE event_type = 'po.assigned' AND entity_id = $1`, [po.id]);
    expect(notified.rows).toEqual([{ recipient_user_id: h.users.Aslam!.id, title: `New purchase order: ${po.po_number}`,
      body: expect.stringContaining('1 item · from Manager Person'), link: `/buy/orders/${po.id}` }]);
    expect((await h.ok('Aslam', 'GET', '/api/purchaser/orders')).json().map((o: { purchase_order_id: string }) => o.purchase_order_id)).toContain(po.id);
    // Reassigned: Aslam's list loses it at once; his row carries only the PO id.
    const started = performance.now();
    await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${po.id}/assign`, { purchaser_id: h.users.Bilal!.id }, 200);
    const gone = await aslamStream.waitFor(e => e.event === 'data' && e.data.type === 'PURCHASER_PO' && (e.data.fields as { assigned?: boolean })?.assigned === false);
    expect(gone.at - started).toBeLessThan(1000);
    expect(Object.keys(gone.data.fields as object).sort()).toEqual(['assigned', 'live_version', 'purchase_order_id']);
    aslamStream.close();
    const former = await h.admin.query(`SELECT fields FROM data_change WHERE entity_type = 'PURCHASER_PO' AND entity_key = $1`, [`${po.id}:${h.users.Aslam!.id}`]);
    expect(Object.keys(former.rows[0].fields).sort()).toEqual(['assigned', 'live_version', 'purchase_order_id']);
    expect((await h.call('Aslam', 'GET', `/api/purchaser/orders/${po.id}`)).statusCode).toBe(404);
    expect((await h.ok('Manager', 'GET', `/api/inventory/purchase-orders?purchaser_id=${h.users.Bilal!.id}`)).json().map((r: { id: string }) => r.id)).toEqual([po.id]);
    expect((await h.ok('Manager', 'GET', '/api/inventory/purchase-orders?assigned=no')).json().map((r: { id: string }) => r.id)).not.toContain(po.id);
    await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${po.id}/assign`, { purchaser_id: null }, 200);
    expect(await h.count(`SELECT count(*) AS n FROM purchase_order_audit WHERE purchase_order_id = $1 AND action = 'UNASSIGN'`, [po.id])).toBe(1);
    await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${po.id}/cancel`, { reason: 'not needed' }, 200);
    const final = await h.call('Manager', 'POST', `/api/inventory/purchase-orders/${po.id}/assign`, { purchaser_id: h.users.Aslam!.id });
    expect([final.statusCode, final.json().error]).toEqual([409, 'PO_NOT_OPEN']);
    // Create with an assignee needs po.assign besides po.manage.
    await h.addUser('Buyer', 'STORE_KEEPER', { overrides: [...RECEIVER_CODES, ['po.manage', 'GRANT']] });
    const sup = await h.supplier();
    const create = await h.call('Buyer', 'POST', '/api/inventory/purchase-orders', {
      supplier_id: sup.id, order_date: f.today(), lines: [h.poLine(rice!)], assigned_purchaser_id: h.users.Aslam!.id,
    });
    expect(create.statusCode).toBe(403);
    const created = (await h.ok('Manager', 'POST', '/api/inventory/purchase-orders', {
      supplier_id: sup.id, order_date: f.today(), lines: [h.poLine(rice!)], assigned_purchaser_id: h.users.Aslam!.id,
    })).json();
    expect(created.assigned_purchaser_id).toBe(h.users.Aslam!.id);
    const createAudit = await h.admin.query(`SELECT after_data FROM purchase_order_audit WHERE purchase_order_id = $1 AND action = 'CREATE'`, [created.id]);
    expect(createAudit.rows[0].after_data.assigned_purchaser_id).toBe(h.users.Aslam!.id);
  });

  it('records with a list shop, 2 lines and a photo; no stock movement or purchase record; PO page shows it (14.2 item 3, 15a)', async () => {
    const [rice, oil] = await f.products(2);
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${rice!.item.id}`, { name_ur: 'چاول' }, 200);
    const { po, sup } = await f.assignedPo('Aslam', [h.poLine(rice!, '10', '4500'), h.poLine(oil!, '5')]);
    const photo = await f.photo('Aslam');
    const before = [await h.count('SELECT count(*) AS n FROM stock_movement'), await h.count('SELECT count(*) AS n FROM purchase_record')];
    const manager = await h.openStream('Manager', 'PURCHASER_PURCHASE');
    const own = await h.openStream('Aslam', 'PURCHASER_PURCHASE');
    const other = await h.openStream('Bilal', 'PURCHASER_PURCHASE');
    await sleep(100);
    const purchase = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '10', '4600'], [po.lines[1].id, '2.5', '1200.50']],
      { shop: { supplier_id: sup.id }, photo_ids: [photo] }));
    expect(purchase).toMatchObject({
      purchase_number: expect.stringMatching(/^PUR-\d{6,}$/), status: 'SUBMITTED', total: '49001.25', shop_name: sup.name, shop_typed: false,
      line_count: 2, photo_count: 1, back_dated: false, revision: 1, po_number: po.po_number,
    });
    expect(purchase.lines.map((l: { amount: string }) => l.amount)).toEqual(['46000.00', '3001.25']);
    expect(purchase.lines[0].item_name_ur).toBe('چاول');
    expect(purchase.photos).toEqual([expect.objectContaining({ id: photo, position: 1, media_type: 'image/jpeg' })]);
    expect([await h.count('SELECT count(*) AS n FROM stock_movement'), await h.count('SELECT count(*) AS n FROM purchase_record')]).toEqual(before);
    for (const stream of [manager, own]) {
      const event = await stream.waitFor(e => e.event === 'data' && e.data.type === 'PURCHASER_PURCHASE' && e.data.id === purchase.id);
      for (const k of forbiddenKeys) expect(Object.keys(event.data.fields as object)).not.toContain(k);
    }
    await sleep(200);
    expect(other.data('PURCHASER_PURCHASE').filter(e => e.data.id === purchase.id)).toEqual([]);
    for (const s of [manager, own, other]) s.close();
    const tab = (await h.ok('Manager', 'GET', `/api/purchaser/purchase-orders/${po.id}`)).json();
    expect(tab.purchases.map((p: { id: string }) => p.id)).toEqual([purchase.id]);
    expect(tab.purchases[0].photos[0].id).toBe(photo);
    expect(tab.lines[0]).toMatchObject({ ordered_quantity: '10', bought_quantity: '10', to_buy_quantity: '0', item_name_ur: 'چاول', over_bought: false });
    expect(tab.lines[1].item_name_ur).toBeNull();
    const audits = await h.admin.query(`SELECT action, actor_role, session_id FROM purchaser_purchase_audit WHERE purchase_id = $1 ORDER BY occurred_at`, [purchase.id]);
    expect(audits.rows.map(r => r.action)).toEqual(['CREATE', 'SUBMIT']);
    expect(audits.rows[0]).toMatchObject({ actor_role: 'PURCHASER', session_id: expect.any(String) });
    const itemAudit = await h.admin.query(`SELECT before_data, after_data FROM inventory_audit WHERE item_id = $1 AND action = 'UPDATE'`, [rice!.item.id]);
    expect(itemAudit.rows.map(r => [r.before_data.name_ur, r.after_data.name_ur])).toEqual([[null, 'چاول']]);
    // Notification 14: receipt.create holders, not the purchaser or a cashier; no amount.
    await h.drainOutbox();
    const notes = await h.admin.query(`SELECT recipient_user_id, body FROM notification WHERE event_type = 'purchaser.purchase_submitted' AND entity_id = $1`, [purchase.id]);
    const recipients = notes.rows.map(r => r.recipient_user_id).sort();
    expect(recipients).toEqual([h.users.Owner!.id, h.users.Manager!.id, h.users.Keeper!.id, h.users.Buyer!.id].sort());
    expect(notes.rows[0].body).not.toMatch(/49001|4600/);
  });

  it('refusals (14.2 item 4): photo or reason; reason with tick; other PO line; duplicate; final PO', async () => {
    const [rice] = await f.products(1);
    const { po } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')]);
    const { po: other } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')]);
    const line = po.lines[0].id;
    const res = async (payload: unknown) => { const r = await f.record('Aslam', payload); return [r.statusCode, r.json().error]; };
    expect(await res(f.body(po, [[line, '1', '10']]))).toEqual([409, 'PHOTO_REQUIRED']);
    expect(await res(f.body(po, [[line, '1', '10']], { no_bill: true }))).toEqual([400, 'NO_BILL_REASON_REQUIRED']);
    const noBill = await f.recorded('Aslam', f.body(po, [[line, '1', '10']], { no_bill: true, no_bill_reason: 'Shop gave no slip' }));
    expect(noBill).toMatchObject({ no_bill: true, no_bill_reason: 'Shop gave no slip', status: 'SUBMITTED' });
    const list = (await h.ok('Manager', 'GET', '/api/purchaser/purchases?scope=all&no_bill=true')).json();
    expect(list.map((r: { id: string }) => r.id)).toContain(noBill.id);
    expect(await res(f.body(po, [[other.lines[0].id, '1', '10']], { no_bill: true, no_bill_reason: 'none' }))).toEqual([400, 'PO_LINE_NOT_ON_PO']);
    expect(await res(f.body(po, [[line, '1', '10'], [line, '2', '10']], { no_bill: true, no_bill_reason: 'none' }))).toEqual([400, 'DUPLICATE_PO_LINE']);
    expect(await res(f.body(po, [], { no_bill: true, no_bill_reason: 'none' }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await res(f.body(po, [[line, '1', '10']], { shop: null, no_bill: true, no_bill_reason: 'none' }))).toEqual([400, 'SHOP_REQUIRED']);
    await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${other.id}/cancel`, { reason: 'stop' }, 200);
    expect(await res(f.body(other, [[other.lines[0].id, '1', '10']], { no_bill: true, no_bill_reason: 'none' }))).toEqual([409, 'PO_NOT_OPEN']);
    const summary = await h.ok('Manager', 'GET', '/api/purchaser/purchases?scope=all&summary=true');
    expect(JSON.parse(String(summary.headers['x-purchaser-purchase-summary']))).toMatchObject({ no_bill_30d: expect.any(Number), submitted: expect.any(Number) });
    expect((await h.call('Aslam', 'GET', '/api/purchaser/purchases?scope=all')).statusCode).toBe(403);
  });

  it('dates (14.2 item 4a, 4d): today − 2 … today at submit, not before the PO date; back_dated; PO_NOT_STARTED; the API reads today on its own client', async () => {
    const [rice] = await f.products(1);
    const { po } = await f.assignedPo('Aslam', [h.poLine(rice!, '100')], { orderDate: await h.businessDate(-5) });
    const line = po.lines[0].id;
    const nb = { no_bill: true, no_bill_reason: 'no slip' };
    for (const [offset, backDated] of [[0, false], [-1, true], [-2, true]] as const) {
      const p = await f.recorded('Aslam', f.body(po, [[line, '1', '10']], { ...nb, purchased_on: await h.businessDate(offset) }));
      expect({ offset, back_dated: p.back_dated, purchased_on: p.purchased_on, submitted: typeof p.submitted_at }).toEqual(
        { offset, back_dated: backDated, purchased_on: await h.businessDate(offset), submitted: 'string' });
      const row = (await h.ok('Manager', 'GET', `/api/purchaser/purchases?scope=all&purchase_order_id=${po.id}`)).json().find((r: { id: string }) => r.id === p.id);
      expect(row.back_dated).toBe(backDated);
      const live = await h.admin.query(`SELECT fields FROM data_change WHERE entity_type = 'PURCHASER_PURCHASE' AND entity_id = $1`, [p.id]);
      expect(live.rows[0].fields.back_dated).toBe(backDated);
    }
    for (const offset of [-3, 1]) {
      const r = await f.record('Aslam', f.body(po, [[line, '1', '10']], { ...nb, purchased_on: await h.businessDate(offset) }));
      expect([r.statusCode, r.json().error, r.json().earliest, r.json().latest]).toEqual([400, 'PURCHASE_DATE_INVALID', await h.businessDate(-2), await h.businessDate(0)]);
    }
    const { po: young } = await f.assignedPo('Aslam', [h.poLine(rice!, '1')], { orderDate: await h.businessDate(-1) });
    const early = await f.record('Aslam', f.body(young, [[young.lines[0].id, '1', '10']], { ...nb, purchased_on: await h.businessDate(-2) }));
    expect([early.statusCode, early.json().error, early.json().earliest]).toEqual([400, 'PURCHASE_DATE_INVALID', await h.businessDate(-1)]);
    // A draft whose date falls out of the window: submit refused, discard allowed, a new one recorded.
    const draft = await f.recorded('Aslam', f.body(po, [[line, '1', '10']], { ...nb, submit: false, purchased_on: await h.businessDate(-3) }));
    expect(draft.status).toBe('DRAFT');
    const submit = await h.call('Aslam', 'POST', `/api/purchaser/purchases/${draft.id}/submit`, { revision: 1 });
    expect([submit.statusCode, submit.json().error]).toEqual([400, 'PURCHASE_DATE_INVALID']);
    expect((await h.ok('Aslam', 'POST', `/api/purchaser/purchases/${draft.id}/cancel`, { reason: null }, 200)).json().status).toBe('CANCELLED');
    // 4d: the PO dated in the future (only possible by an edit of the date): reason PO_NOT_STARTED.
    const { po: future } = await f.assignedPo('Aslam', [h.poLine(rice!, '1')]);
    await h.admin.query(`UPDATE purchase_order SET order_date = order_date + 1 WHERE id = $1`, [future.id]);
    const notStarted = await f.record('Aslam', f.body(future, [[future.lines[0].id, '1', '10']], nb));
    expect([notStarted.statusCode, notStarted.json().reason, notStarted.json().message]).toEqual(
      [400, 'PO_NOT_STARTED', `This PO starts on ${await h.businessDate(1)}; record purchases from that day.`]);
    // 4d: "today" is read on the submit's own transaction client.
    const calls: { client: unknown; text: string }[] = [];
    const original = pg.Client.prototype.query;
    pg.Client.prototype.query = function (this: unknown, ...args: unknown[]) {
      const first = args[0];
      calls.push({ client: this, text: typeof first === 'string' ? first : String((first as { text?: string } | null)?.text ?? '') });
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof original;
    let submitted;
    try {
      submitted = await f.record('Aslam', f.body(po, [[line, '1', '10']], nb));
    } finally {
      pg.Client.prototype.query = original;
    }
    expect(submitted.statusCode).toBe(201);
    const todayCall = calls.find(c => c.text.includes(`(now() AT TIME ZONE 'Asia/Karachi')::date AS t`));
    const statusCall = calls.find(c => c.text.includes(`SET status = 'SUBMITTED'`));
    expect(todayCall && statusCall && todayCall.client === statusCall.client).toBe(true);
  });
  it('PO date lock (N-7): PATCH of the order date refused with a SUBMITTED or RECEIVED purchase; allowed with drafts or cancelled only', async () => {
    const [rice] = await f.products(1);
    const { po } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')], { orderDate: await h.businessDate(-2) });
    const nb = { no_bill: true, no_bill_reason: 'no slip' };
    const draft = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '1', '10']], { ...nb, submit: false }));
    expect((await h.call('Manager', 'PATCH', `/api/inventory/purchase-orders/${po.id}`, { order_date: await h.businessDate(-1) })).statusCode).toBe(200);
    const submitted = (await h.ok('Aslam', 'POST', `/api/purchaser/purchases/${draft.id}/submit`, { revision: 1 }, 200)).json();
    const locked = await h.call('Manager', 'PATCH', `/api/inventory/purchase-orders/${po.id}`, { order_date: await h.businessDate(-2) });
    expect([locked.statusCode, locked.json().error]).toEqual([409, 'PO_DATE_LOCKED']);
    expect((await h.call('Manager', 'PATCH', `/api/inventory/purchase-orders/${po.id}`, { order_date: await h.businessDate(-1) })).statusCode).toBe(200);
    await h.ok('Aslam', 'POST', `/api/purchaser/purchases/${submitted.id}/cancel`, { reason: 'wrong shop' }, 200);
    expect((await h.call('Manager', 'PATCH', `/api/inventory/purchase-orders/${po.id}`, { order_date: await h.businessDate(-2) })).statusCode).toBe(200);
  });

  it('text rules (14.2 item 4b): refused characters in every free-text field answer 400 naming the field; Urdu with ZWNJ / RLM accepted', async () => {
    const [rice] = await f.products(1);
    const { po } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')]);
    const base = f.body(po, [[po.lines[0].id, '1', '10']], { no_bill: true, no_bill_reason: 'no slip' });
    const bad = ['‮', '⁦', '\u0000', '\u001f', ' ', '​', '￹'];
    for (const ch of bad) {
      for (const [field, payload] of [
        ['shop', { ...base, shop: { name: `Shop${ch}x` } }], ['bill_no', { ...base, bill_no: `B${ch}1` }],
        ['no_bill_reason', { ...base, no_bill_reason: `no${ch}slip` }], ['note', { ...base, note: `n${ch}ote` }],
      ] as const) {
        const r = await f.record('Aslam', payload);
        expect({ ch: ch.codePointAt(0), field, status: r.statusCode, error: r.json().error, path: r.json().issues?.[0]?.path?.[0] })
          .toEqual({ ch: ch.codePointAt(0), field, status: 400, error: 'VALIDATION_ERROR', path: field });
      }
      expect((await h.call('Aslam', 'GET', `/api/purchaser/purchases?search=${encodeURIComponent(`a${ch}b`)}`)).statusCode).toBe(400);
    }
    const urdu = await f.recorded('Aslam', { ...base, note: 'دو بوری‌چاول‏', shop: { name: 'چچا کریانہ' } });
    expect(urdu.note).toBe('دو بوری‌چاول‏');
    const cancel = await h.call('Aslam', 'POST', `/api/purchaser/purchases/${urdu.id}/cancel`, { reason: 'bad‮reason' });
    expect([cancel.statusCode, cancel.json().error]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('drafts (14.2 items 8, 4c): save with revision, stale, submit; invisible to the Manager; PO_CHANGED; reassigned / cancelled PO', async () => {
    const [rice, oil] = await f.products(2);
    const { po } = await f.assignedPo('Aslam', [h.poLine(rice!, '10'), h.poLine(oil!, '4')]);
    const outboxBefore = await h.count(`SELECT count(*) AS n FROM outbox_event WHERE event_type = 'purchaser.purchase_submitted'`);
    const draft = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '3', '100']], { submit: false, shop: null }));
    expect(draft).toMatchObject({ status: 'DRAFT', revision: 1, shop_name: null, total: '300.00', back_dated: false, submitted_at: null });
    expect((await h.call('Manager', 'GET', `/api/purchaser/purchases/${draft.id}`)).statusCode).toBe(404);
    expect((await h.ok('Aslam', 'GET', `/api/purchaser/orders/${po.id}`)).json().lines[0].bought_quantity).toBe('0');
    expect((await h.ok('Aslam', 'GET', '/api/purchaser/orders')).json().find((o: { purchase_order_id: string }) => o.purchase_order_id === po.id).my_draft_count).toBe(1);
    expect(await h.count(`SELECT count(*) AS n FROM data_change WHERE entity_type = 'PURCHASER_PURCHASE' AND entity_id = $1`, [draft.id])).toBe(0);
    const full: Record<string, unknown> = f.body(po, [[po.lines[0].id, '4', '100'], [po.lines[1].id, '1', '50']], { shop: { name: 'Bazaar' } });
    delete full.purchase_order_id;
    delete full.submit;
    const fields = full;
    const saved = (await h.ok('Aslam', 'PUT', `/api/purchaser/purchases/${draft.id}`, { ...fields, revision: 1 }, 200)).json();
    expect(saved).toMatchObject({ revision: 2, total: '450.00', line_count: 2, shop_name: 'Bazaar', shop_typed: true });
    const stale = await h.call('Aslam', 'PUT', `/api/purchaser/purchases/${draft.id}`, { ...fields, revision: 1 });
    expect([stale.statusCode, stale.json().error, stale.json().current_revision]).toEqual([409, 'PURCHASE_STALE', 2]);
    // The PO is edited: the draft's lines are of an older revision.
    await h.ok('Manager', 'PATCH', `/api/inventory/purchase-orders/${po.id}`, { lines: [h.poLine(rice!, '12'), h.poLine(oil!, '4')] }, 200);
    const changed = await h.call('Aslam', 'POST', `/api/purchaser/purchases/${draft.id}/submit`, { revision: 2 });
    expect([changed.statusCode, changed.json().error]).toEqual([409, 'PO_CHANGED']);
    expect(changed.json().lines.map((l: { ordered_quantity: string }) => l.ordered_quantity)).toEqual(['12', '4']);
    expect(changed.json().lines[0].prices).toBeUndefined();
    const current = (await h.ok('Aslam', 'GET', `/api/purchaser/orders/${po.id}`)).json();
    const remapped = { ...fields, lines: [{ purchase_order_line_id: current.lines[0].purchase_order_line_id, quantity: '4', rate: '100' }],
      no_bill: true, no_bill_reason: 'none', revision: 2 };
    await h.ok('Aslam', 'PUT', `/api/purchaser/purchases/${draft.id}`, remapped, 200);
    const submitted = (await h.ok('Aslam', 'POST', `/api/purchaser/purchases/${draft.id}/submit`, { revision: 3 }, 200)).json();
    expect(submitted.status).toBe('SUBMITTED');
    expect((await h.ok('Aslam', 'POST', `/api/purchaser/purchases/${draft.id}/submit`, { revision: 3 }, 200)).json().id).toBe(draft.id);
    expect(await h.count(`SELECT count(*) AS n FROM outbox_event WHERE event_type = 'purchaser.purchase_submitted'`)).toBe(outboxBefore + 1);
    // 4c: after reassignment a draft save is 404; after cancel 409 PO_NOT_OPEN; discard still works.
    const d2 = await f.recorded('Aslam', f.body(po, [[current.lines[0].purchase_order_line_id, '1', '10']], { submit: false }));
    await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${po.id}/assign`, { purchaser_id: h.users.Bilal!.id }, 200);
    const reassigned = await h.call('Aslam', 'PUT', `/api/purchaser/purchases/${d2.id}`, { ...fields, lines: [], revision: 1 });
    expect([reassigned.statusCode, reassigned.json().error]).toEqual([404, 'PURCHASE_ORDER_NOT_FOUND']);
    await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${po.id}/assign`, { purchaser_id: h.users.Aslam!.id }, 200);
    const { po: closed } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')]);
    const d3 = await f.recorded('Aslam', f.body(closed, [[closed.lines[0].id, '1', '10']], { submit: false }));
    await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${closed.id}/cancel`, { reason: 'stop' }, 200);
    const notOpen = await h.call('Aslam', 'PUT', `/api/purchaser/purchases/${d3.id}`, { ...fields, lines: [], revision: 1 });
    expect([notOpen.statusCode, notOpen.json().error]).toEqual([409, 'PO_NOT_OPEN']);
    expect((await h.ok('Aslam', 'POST', `/api/purchaser/purchases/${d3.id}/cancel`, {}, 200)).json().status).toBe('CANCELLED');
    expect((await h.call('Manager', 'POST', `/api/purchaser/purchases/${d2.id}/cancel`, { reason: 'manager' })).statusCode).toBe(404);
  });

  it('bought at two shops, over-buying marked (14.2 item 5); typed shop kept as typed, no supplier created (item 6)', async () => {
    const [rice] = await f.products(1);
    const { po } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')]);
    const nb = { no_bill: true, no_bill_reason: 'no slip' };
    const suppliersBefore = await h.count('SELECT count(*) AS n FROM supplier_master');
    const typed = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '6', '10']], { ...nb, shop: { name: 'Haji  Sahib Store' } }));
    expect(typed).toMatchObject({ shop_name: 'Haji Sahib Store', shop_typed: true, over_bought_line_ids: [] });
    const other = await h.supplier();
    const second = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '6', '10']], { ...nb, shop: { supplier_id: other.id } }));
    expect(second.over_bought_line_ids).toEqual([second.lines[0].id]);
    expect(await h.count('SELECT count(*) AS n FROM supplier_master')).toBe(suppliersBefore + 1);
    const order = (await h.ok('Aslam', 'GET', `/api/purchaser/orders/${po.id}`)).json();
    expect(order.lines[0]).toMatchObject({ bought_quantity: '12', to_buy_quantity: '0', over_bought: true });
    expect(order.my_purchases.map((p: { id: string }) => p.id)).toEqual([second.id, typed.id]);
    const found = (await h.ok('Manager', 'GET', '/api/purchaser/purchases?scope=all&typed_shop=true')).json().map((r: { id: string }) => r.id);
    expect(found).toContain(typed.id);
    expect(found).not.toContain(second.id);
    expect((await h.ok('Manager', 'GET', `/api/purchaser/purchases?scope=all&search=${encodeURIComponent('Haji Sahib')}`)).json().map((r: { id: string }) => r.id)).toEqual([typed.id]);
    expect((await h.ok('Manager', 'GET', `/api/purchaser/purchases?scope=all&search=${po.po_number}`)).json().length).toBe(2);
    // The store's receipt still needs the PO's supplier (ADR-0010 A-04 unchanged).
    const wrong = await h.call('Keeper', 'POST', '/api/inventory/receipts', {
      supplier_id: other.id, location_id: store, receipt_date: f.today(), purchase_order_id: po.id,
      lines: [{ item_id: rice!.item.id, brand_id: rice!.brand.id, pack_variant_id: rice!.pack.id, pack_quantity: '1', rate: '1', purchase_order_line_id: po.lines[0].id }],
    }, { 'idempotency-key': key() });
    expect(wrong.json().error).toBe('PO_SUPPLIER_MISMATCH');
  });

  it('retry safety (14.2 item 7): same key + body replays 200; another body 409; photo replay and conflict', async () => {
    const [rice] = await f.products(1);
    const { po } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')]);
    const k = key();
    const payload = f.body(po, [[po.lines[0].id, '1', '10']], { no_bill: true, no_bill_reason: 'no slip' });
    const first = await f.record('Aslam', payload, k);
    const replay = await f.record('Aslam', payload, k);
    expect([first.statusCode, replay.statusCode, replay.json().id]).toEqual([201, 200, first.json().id]);
    expect(await h.count('SELECT count(*) AS n FROM purchaser_purchase_request WHERE request_key = $1', [k])).toBe(1);
    const conflict = await f.record('Aslam', { ...payload, note: 'changed' }, k);
    expect([conflict.statusCode, conflict.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect((await h.call('Aslam', 'POST', '/api/purchaser/purchases', payload)).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await h.call('Aslam', 'POST', '/api/purchaser/purchases', payload, { 'idempotency-key': 'bad key!' })).json().error).toBe('INVALID_IDEMPOTENCY_KEY');
    const bytes = f.photoBytes();
    const pk = key();
    const up1 = await f.upload('Aslam', bytes, 'image/jpeg', pk);
    const up2 = await f.upload('Aslam', bytes, 'image/jpeg', pk);
    expect([up1.statusCode, up2.statusCode, up2.json().photo.id]).toEqual([201, 200, up1.json().photo.id]);
    expect((await f.upload('Aslam', f.photoBytes(), 'image/jpeg', pk)).json().error).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('cancel (14.2 item 9) and the Manager link (item 11)', async () => {
    const [rice] = await f.products(1);
    const { po, sup } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')]);
    const nb = { no_bill: true, no_bill_reason: 'no slip' };
    const a = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '4', '10']], nb));
    const noReason = await h.call('Aslam', 'POST', `/api/purchaser/purchases/${a.id}/cancel`, { reason: null });
    expect([noReason.statusCode, noReason.json().error]).toEqual([400, 'CANCEL_REASON_REQUIRED']);
    expect((await h.ok('Aslam', 'POST', `/api/purchaser/purchases/${a.id}/cancel`, { reason: 'wrong quantity' }, 200)).json()).toMatchObject({
      status: 'CANCELLED', cancel_reason: 'wrong quantity', cancelled_by_name: 'Aslam Person',
    });
    expect((await h.call('Aslam', 'POST', `/api/purchaser/purchases/${a.id}/cancel`, { reason: 'again' })).json().error).toBe('PURCHASE_ALREADY_CANCELLED');
    expect((await h.ok('Aslam', 'GET', `/api/purchaser/orders/${po.id}`)).json().lines[0].bought_quantity).toBe('0');
    const b2 = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '4', '10']], nb));
    expect((await h.ok('Manager', 'POST', `/api/purchaser/purchases/${b2.id}/cancel`, { reason: 'duplicate entry' }, 200)).json().cancelled_by_name).toBe('Manager Person');
    // Manager link: a receipt of the same PO, a direct receipt; a receipt of another PO refused.
    const c = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '4', '10']], nb));
    const receipt = (await f.receive(po, store, ['4'])).json();
    const linked = (await h.ok('Manager', 'POST', `/api/purchaser/purchases/${c.id}/link-receipt`, { goods_receipt_id: receipt.id }, 200)).json();
    expect(linked).toMatchObject({ status: 'RECEIVED', receive_source: 'MANAGER_LINK', received_goods_receipt_id: receipt.id, received_by_name: 'Manager Person' });
    expect((await h.ok('Manager', 'POST', `/api/purchaser/purchases/${c.id}/link-receipt`, { goods_receipt_id: receipt.id }, 200)).json().status).toBe('RECEIVED');
    const afterReceived = await h.call('Aslam', 'POST', `/api/purchaser/purchases/${c.id}/cancel`, { reason: 'too late' });
    expect([afterReceived.statusCode, afterReceived.json().error]).toEqual([409, 'PURCHASE_ALREADY_RECEIVED']);
    const d = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '1', '10']], nb));
    const direct = (await h.ok('Keeper', 'POST', '/api/inventory/receipts', {
      supplier_id: sup.id, location_id: store, receipt_date: f.today(),
      lines: [{ item_id: rice!.item.id, brand_id: rice!.brand.id, pack_variant_id: rice!.pack.id, pack_quantity: '1', rate: '9' }],
    })).json();
    expect((await h.ok('Manager', 'POST', `/api/purchaser/purchases/${d.id}/link-receipt`, { goods_receipt_id: direct.id }, 200)).json().receive_source).toBe('MANAGER_LINK');
    const { po: other } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')]);
    const e = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '1', '10']], nb));
    const otherReceipt = (await f.receive(other, store, ['1'])).json();
    const notLinkable = await h.call('Manager', 'POST', `/api/purchaser/purchases/${e.id}/link-receipt`, { goods_receipt_id: otherReceipt.id });
    expect([notLinkable.statusCode, notLinkable.json().error]).toEqual([409, 'RECEIPT_NOT_LINKABLE']);
    expect((await h.call('Manager', 'POST', `/api/purchaser/purchases/${e.id}/link-receipt`, { goods_receipt_id: '00000000-0000-4000-8000-000000000000' })).json().error).toBe('RECEIPT_NOT_FOUND');
    const audit = await h.admin.query(`SELECT goods_receipt_id FROM purchaser_purchase_audit WHERE purchase_id = $1 AND action = 'LINK'`, [d.id]);
    expect(audit.rows).toEqual([{ goods_receipt_id: direct.id }]);
  });

  it('store receipt links the ticked purchases atomically (14.2 item 10, 15: live rows written last)', async () => {
    const [rice] = await f.products(1);
    const { po } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')]);
    const { po: other } = await f.assignedPo('Aslam', [h.poLine(rice!, '10')]);
    const nb = { no_bill: true, no_bill_reason: 'no slip' };
    const a = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '4', '10']], nb));
    const bb = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '3', '10']], nb));
    const draft = await f.recorded('Aslam', f.body(po, [[po.lines[0].id, '1', '10']], { ...nb, submit: false }));
    const foreign = await f.recorded('Aslam', f.body(other, [[other.lines[0].id, '1', '10']], nb));
    const receivable = (await h.ok('Keeper', 'GET', `/api/purchaser/purchase-orders/${po.id}/receivable`)).json();
    expect(receivable.purchases.map((p: { id: string }) => p.id)).toEqual([a.id, bb.id]);
    expect(receivable.purchases[0].lines).toEqual([{ purchase_order_line_id: po.lines[0].id, pack_variant_id: rice!.pack.id, quantity: '4', rate: '10.00' }]);
    const counts = async () => [await h.count('SELECT count(*) AS n FROM goods_receipt'), await h.count('SELECT count(*) AS n FROM stock_movement'),
      await h.count('SELECT count(*) AS n FROM purchase_record')];
    const before = await counts();
    for (const ids of [[a.id, foreign.id], [a.id, draft.id], [bb.id, '00000000-0000-4000-8000-000000000001']]) {
      const refused = await f.receive(po, store, ['4'], ids);
      expect([refused.statusCode, refused.json().error]).toEqual([409, 'PURCHASE_NOT_RECEIVABLE']);
      expect(refused.json().purchases.length).toBe(1);
    }
    expect(await counts()).toEqual(before);
    const direct = await h.call('Keeper', 'POST', '/api/inventory/receipts', {
      supplier_id: po.supplier_id, location_id: store, receipt_date: f.today(), purchaser_purchase_ids: [a.id],
      lines: [{ item_id: rice!.item.id, brand_id: rice!.brand.id, pack_variant_id: rice!.pack.id, pack_quantity: '1', rate: '9' }],
    }, { 'idempotency-key': key() });
    expect([direct.statusCode, direct.json().error]).toEqual([400, 'PURCHASER_LINK_NEEDS_PO']);
    const seqBefore = Number((await h.admin.query('SELECT COALESCE(max(seq), 0) AS m FROM data_change')).rows[0].m);
    const k = key();
    const receipt = await f.receive(po, store, ['4'], [a.id], k);
    expect(receipt.statusCode).toBe(201);
    expect(await counts()).toEqual([before[0]! + 1, before[1]! + 1, before[2]! + 1]);
    const states = (await h.admin.query('SELECT id, status, received_goods_receipt_id, receive_source FROM purchaser_purchase WHERE id = ANY($1::uuid[])', [[a.id, bb.id]])).rows;
    expect(states.find(r => r.id === a.id)).toMatchObject({ status: 'RECEIVED', received_goods_receipt_id: receipt.json().id, receive_source: 'RECEIPT' });
    expect(states.find(r => r.id === bb.id)!.status).toBe('SUBMITTED');
    const rows = (await h.admin.query('SELECT entity_type, seq FROM data_change WHERE seq > $1 ORDER BY seq', [seqBefore])).rows;
    const purchaserSeqs = rows.filter(r => r.entity_type.startsWith('PURCHASER_')).map(r => Number(r.seq));
    const otherSeqs = rows.filter(r => !r.entity_type.startsWith('PURCHASER_')).map(r => Number(r.seq));
    expect(purchaserSeqs.length).toBe(2);
    expect(Math.min(...purchaserSeqs)).toBeGreaterThan(Math.max(0, ...otherSeqs));
    const replay = await f.receive(po, store, ['4'], [a.id], k);
    expect(replay.json().id).toBe(receipt.json().id);
    expect(await h.count(`SELECT count(*) AS n FROM purchaser_purchase_audit WHERE purchase_id = $1 AND action = 'RECEIVE'`, [a.id])).toBe(1);
    const tab = (await h.ok('Manager', 'GET', `/api/purchaser/purchase-orders/${po.id}`)).json();
    expect(tab.lines[0]).toMatchObject({ bought_quantity: '7', bought_received_quantity: '4', received_quantity: '4', difference_quantity: '0', to_buy_quantity: '3' });
    // A PO not in the branch is 404; a final PO answers an empty list.
    expect((await h.call('Keeper', 'GET', '/api/purchaser/purchase-orders/00000000-0000-4000-8000-000000000002/receivable')).statusCode).toBe(404);
    expect((await h.call('Aslam', 'GET', `/api/purchaser/purchase-orders/${po.id}/receivable`)).statusCode).toBe(403);
  });

  it('role (14.2 item 16): STANDARD session; an Owner DENY of price / stock takes effect on the next request (item 2)', async () => {
    const session = await h.admin.query(`SELECT s.session_class FROM user_session s WHERE s.user_id = $1 ORDER BY created_at DESC LIMIT 1`, [h.users.Aslam!.id]);
    expect(session.rows[0].session_class).toBe('STANDARD');
    const [rice] = await f.products(1);
    const { po } = await f.assignedPo('Aslam', [h.poLine(rice!, '10', '450')]);
    const withCodes = (await h.ok('Aslam', 'GET', `/api/purchaser/orders/${po.id}`)).json().lines[0];
    expect(Object.keys(withCodes)).toEqual(expect.arrayContaining(['prices', 'stock']));
    await h.ok('Owner', 'PUT', `/api/users/${h.users.Aslam!.id}/permissions`, {
      overrides: [{ code: 'purchaser.price.view', effect: 'DENY' }, { code: 'purchaser.stock.view', effect: 'DENY' }],
    }, 200);
    const without = (await h.ok('Aslam', 'GET', `/api/purchaser/orders/${po.id}`)).json();
    expect(Object.keys(without.lines[0])).not.toContain('prices');
    expect(Object.keys(without.lines[0])).not.toContain('stock');
    expect(JSON.stringify(without)).not.toMatch(/"po_rate"|"last"|"stores"/);
    await h.ok('Owner', 'PUT', `/api/users/${h.users.Aslam!.id}/permissions`, { overrides: [] }, 200);
    const matrix = (await h.ok('Owner', 'GET', '/api/permissions')).json();
    expect(matrix.roles.PURCHASER).toEqual(['purchaser.po.view', 'purchaser.purchase.record', 'purchaser.price.view', 'purchaser.stock.view']);
    expect((await h.call('Owner', 'POST', '/api/inventory/items', {
      item_name: 'Salt', primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand', name_ur: 'نمک‮',
    })).statusCode).toBe(400);
  });
});
