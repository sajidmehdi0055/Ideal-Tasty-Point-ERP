import { randomBytes, randomUUID } from 'node:crypto';
import type * as PasswordModule from '../../src/identity/crypto/password.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// S-3 / S-5: the scrypt runs are counted (the real functions run underneath).
vi.mock('../../src/identity/crypto/password.js', async original => {
  const actual = await original<typeof PasswordModule>();
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword), verifyDummy: vi.fn(actual.verifyDummy) };
});

import { hashPassword, verifyDummy, verifyPassword } from '../../src/identity/crypto/password.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * Mahir parity slice 1.8 (docs/engineering/mahir-1.8-discount-popup-contract.md 11): a Cashier's discount approved
 * at the counter by an Owner / Manager typing his user name and password, against a real PostgreSQL schema as the
 * runtime role, through the real login: the COUNTER record, the uniform refusal, the shared lock, the per-cashier
 * throttle, replay without the password, the unpaid-bill rule, Send and Pay & Send in one transaction, no password
 * at rest (rows, error bodies, log lines) and the test-copy quick login never bypassing the password.
 */
const h = createHarness('mahir18');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Every password of this file is made here, at random; never a fixed one. */
const used: string[] = [];
const newPassword = () => { const value = randomBytes(18).toString('base64url'); used.push(value); return value; };
const passwords: Record<string, string> = {};
async function setPassword(harness: typeof h, who: string) {
  passwords[who] = newPassword();
  await harness.admin.query('UPDATE app_user SET password_hash = $2 WHERE id = $1', [harness.users[who]!.id, await hashPassword(passwords[who]!)]);
}
const scrypt = () => vi.mocked(verifyPassword).mock.calls.length + vi.mocked(verifyDummy).mock.calls.length;

/** Every answer body of this file, and every log line the app writes, for the "never echoed" check. */
const bodies: string[] = [];
const logLines: string[] = [];
function captureLog(app: typeof h.app) {
  let holder: object | null = app.log;
  while (holder) {
    const symbol = Object.getOwnPropertySymbols(holder).find(s => s.description === 'pino.stream');
    if (symbol) {
      const stream = (holder as Record<symbol, { write: (line: string) => unknown }>)[symbol]!;
      const write = stream.write.bind(stream);
      stream.write = (line: string) => { logLines.push(String(line)); return write(line); };
      return;
    }
    holder = Object.getPrototypeOf(holder) as object | null;
  }
  throw new Error('The app log stream was not found');
}
const post = async (who: string, url: string, body: unknown, k = key(), harness = h) => {
  const response = await harness.call(who, 'POST', url, body, { 'idempotency-key': k });
  bodies.push(response.body);
  return response;
};
/** `password` null: the body names the approver without a password (a retry). */
const approver = (who: string, password: string | null = passwords[who]!, harness = h) =>
  ({ username: harness.users[who]!.username, ...(password === null ? {} : { password }) });
const pct = (expected: string, extra: Json = {}) => ({ line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: expected, ...extra });
const discount = (who: string, orderId: string, body: Json, k = key(), harness = h) => post(who, `/api/pos/orders/${orderId}/discounts`, body, k, harness);
const pizzaOrder = (who = 'Cashier') => f.send(who, f.takeaway([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'));
const audits = async (type: string, target: string) => (await h.admin.query(
  `SELECT actor_user_id, target_user_id, username_attempted, details FROM identity_audit WHERE event_type = $1 AND target_user_id = $2 ORDER BY occurred_at, id`,
  [type, target])).rows;
const lastFailed = async () => (await h.admin.query(
  `SELECT actor_user_id, target_user_id, details FROM identity_audit WHERE event_type = 'LOGIN_FAILED' ORDER BY occurred_at DESC, id DESC LIMIT 1`)).rows[0];
const NOT_ACCEPTED = { error: 'APPROVER_NOT_ACCEPTED', message: 'The user name or password is wrong, or this user may not approve a discount' };

beforeAll(async () => {
  await h.setUp();
  captureLog(h.app);
  for (const who of ['Manager', 'Manager2', 'Manager3', 'Inactive', 'MustChange']) await h.addUser(who, 'MANAGER', who === 'MustChange' ? { mustChange: true } : {});
  await h.addUser('Blocked', 'MANAGER', { overrides: [['pos.discount.approve', 'DENY']] });
  await h.addUser('Elsewhere', 'MANAGER', { branch: 'branch-other' });
  await h.addUser('Store', 'STORE_KEEPER');
  for (const who of ['Cashier', 'Cashier2', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7']) await h.addUser(who, 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
  const kitchen = randomUUID();
  await h.admin.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-main', $2, 'KITCHEN')`, [kitchen, uniq('Kitchen')]);
  await h.addUser('Cook', 'KITCHEN', { kitchen });
  for (const who of Object.keys(h.users)) await setPassword(h, who);
  await h.admin.query(`UPDATE app_user SET active = false WHERE id = $1`, [h.users.Inactive!.id]);
  await f.openShift('Cashier', m.counter, '5000');
  await f.openShift('Cashier2', m.counter2, '2000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('a Cashier\'s discount approved at the counter (D-2, D-8, S-1, S-7)', () => {
  it('201: requested by the cashier, approved by the manager, no request; audit approved_at_counter; APPROVER_VERIFIED; counter reset; no session', async () => {
    const order = await pizzaOrder();
    const manager = h.users.Manager!;
    await h.admin.query('UPDATE app_user SET failed_login_count = 2 WHERE id = $1', [manager.id]);
    const before = (await h.admin.query('SELECT last_login_at, (SELECT count(*) FROM user_session s WHERE s.user_id = u.id) AS sessions FROM app_user u WHERE id = $1',
      [manager.id])).rows[0];
    const given = await discount('Cashier', order.id, pct('240', { approver: approver('Manager') }));
    expect(given.statusCode).toBe(201);
    expect(given.json().discount).toMatchObject({ kind: 'PERCENT', amount: '240.00', requested_by_name: 'Cashier Person', approved_by_name: 'Manager Person',
      approval_request_number: null, status: 'ACTIVE' });
    expect(given.json().order).toMatchObject({ figures: { discount_total: '240.00', bill_total: '2160.00' }, approval_request: null, pending_approval: null });
    const row = (await h.admin.query('SELECT requested_by, approved_by, approval_request_id FROM pos_discount WHERE id = $1', [given.json().discount.id])).rows[0];
    expect(row).toEqual({ requested_by: h.users.Cashier!.id, approved_by: manager.id, approval_request_id: null });
    const money = (await h.admin.query(`SELECT action, after_data FROM pos_money_audit WHERE entity_type = 'DISCOUNT' AND entity_id = $1`, [given.json().discount.id])).rows;
    expect(money).toEqual([{ action: 'APPLY', after_data: expect.objectContaining({ approved_at_counter: true, approved_by: manager.id,
      requested_by: h.users.Cashier!.id, approval_request_number: null }) }]);
    expect(await audits('APPROVER_VERIFIED', manager.id)).toEqual([{ actor_user_id: h.users.Cashier!.id, target_user_id: manager.id,
      username_attempted: manager.username, details: { purpose: 'DISCOUNT', order_id: order.id, caller_session_id: expect.any(String) } }]);
    const after = (await h.admin.query('SELECT failed_login_count, last_login_at, (SELECT count(*) FROM user_session s WHERE s.user_id = u.id) AS sessions FROM app_user u WHERE id = $1',
      [manager.id])).rows[0];
    expect(after).toEqual({ failed_login_count: 0, last_login_at: before.last_login_at, sessions: before.sessions });
    expect(given.headers['set-cookie']).toBeUndefined();
    expect(JSON.stringify(given.json())).not.toMatch(/access_token|refresh/);
    expect(await h.count('SELECT count(*) AS n FROM pos_approval_request WHERE order_id = $1', [order.id])).toBe(0);
  });

  it('a line, AMOUNT: 201 with the line label; a Manager sending an approver -> 400; a Cashier without one still asks (202)', async () => {
    const order = await pizzaOrder();
    const line = order.lines[0];
    const given = await discount('Cashier', order.id, { line_id: line.id, kind: 'AMOUNT', value: '100', reason: 'Cold pizza', expected_amount: '100',
      approver: approver('Manager2') });
    expect([given.statusCode, given.json().discount?.approved_by_name, given.json().discount?.line_label?.startsWith('2 × ')]).toEqual([201, 'Manager2 Person', true]);
    const manager = await discount('Manager', order.id, pct('230', { approver: approver('Manager2') }));
    expect([manager.statusCode, manager.json().error]).toEqual([400, 'APPROVER_NOT_NEEDED']);
    const asked = await discount('Cashier', order.id, pct('230'));
    expect([asked.statusCode, asked.json().approval_request?.status]).toEqual([202, 'PENDING']);
    expect((await post('Cashier', `/api/pos/approval-requests/${asked.json().approval_request.id}/withdraw`, {})).statusCode).toBe(200);
  });
});

describe('refusals (S-3): one 403 after one scrypt run each; nothing written', () => {
  it('wrong password, unknown, inactive, no approve code, other branch, STATION, KITCHEN, self, must change', async () => {
    const order = await pizzaOrder();
    const cases: [string, Json, string][] = [
      ['C1', { username: h.users.Manager!.username, password: newPassword() }, 'WRONG_PASSWORD'],
      ['C1', { username: 'nobody.here', password: newPassword() }, 'UNKNOWN_USER'],
      ['C1', approver('Inactive'), 'INACTIVE'],
      ['C1', approver('Store'), 'NOT_APPROVER'],
      ['C2', approver('Blocked'), 'NOT_APPROVER'],
      ['C2', approver('Elsewhere'), 'OTHER_BRANCH'],
      ['C2', approver('Screen'), 'NOT_APPROVER'],
      ['C2', approver('Cook'), 'NOT_APPROVER'],
      ['C3', approver('C3'), 'SELF'],
      ['C3', approver('MustChange'), 'PASSWORD_CHANGE_REQUIRED'],
    ];
    const discounts = await h.count('SELECT count(*) AS n FROM pos_discount');
    const actions = await h.count('SELECT count(*) AS n FROM pos_action_request');
    for (const [who, typed, reason] of cases) {
      const before = scrypt();
      const refused = await discount(who, order.id, pct('240', { approver: typed }));
      expect([typed.username, refused.statusCode, refused.json(), scrypt() - before]).toEqual([typed.username, 403, NOT_ACCEPTED, 1]);
      const row = await lastFailed();
      expect([typed.username, row.actor_user_id, row.details.reason, row.details.source, row.details.order_id])
        .toEqual([typed.username, h.users[who]!.id, reason, 'counter-approval', order.id]);
    }
    expect(await h.count('SELECT count(*) AS n FROM pos_discount')).toBe(discounts);
    expect(await h.count('SELECT count(*) AS n FROM pos_action_request')).toBe(actions);
  });

  it('wrong passwords up to the threshold lock the account for login too; then 423 APPROVER_LOCKED without a password check', async () => {
    const order = await pizzaOrder();
    const target = h.users.Manager3!;
    for (let i = 0; i < 5; i += 1) {
      const refused = await discount('C4', order.id, pct('240', { approver: approver('Manager3', newPassword()) }));
      expect([refused.statusCode, refused.json().error]).toEqual([403, 'APPROVER_NOT_ACCEPTED']);
    }
    const lockedUntil = (await h.admin.query('SELECT locked_until FROM app_user WHERE id = $1', [target.id])).rows[0].locked_until as Date;
    expect(lockedUntil).not.toBeNull();
    expect((await audits('ACCOUNT_LOCKED', target.id)).map(r => r.details)).toEqual([expect.objectContaining({ source: 'counter-approval', sessions_revoked: 0 })]);
    const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: target.username, password: passwords.Manager3 } });
    expect([login.statusCode, login.json().error]).toEqual([423, 'ACCOUNT_LOCKED']);
    const before = scrypt();
    const locked = await discount('C5', order.id, pct('240', { approver: approver('Manager3') }));
    expect([locked.statusCode, locked.json()]).toEqual([423, { error: 'APPROVER_LOCKED', message: expect.any(String), locked_until: lockedUntil.toISOString() }]);
    expect(scrypt() - before).toBe(0);
    // revokeSessionsOnLock: false, as at login: his own open login goes on.
    expect((await h.call('Manager3', 'GET', '/api/pos/start')).statusCode).toBe(200);
  });

  it('a cashier failing across two approvers: 429 at the threshold with no scrypt run, logged once; a success does not count', async () => {
    const order = await pizzaOrder();
    for (const who of ['Manager', 'Manager', 'Manager', 'Manager2', 'Manager2']) {
      expect((await discount('C6', order.id, pct('240', { approver: approver(who, newPassword()) }))).statusCode).toBe(403);
    }
    const before = scrypt();
    for (let i = 0; i < 2; i += 1) {
      const paused = await discount('C6', order.id, pct('240', { approver: approver('Manager') }));
      expect([paused.statusCode, paused.json().error]).toEqual([429, 'APPROVER_TOO_MANY_TRIES']);
    }
    expect(scrypt() - before).toBe(0);
    expect(await h.count(`SELECT count(*) AS n FROM identity_audit WHERE actor_user_id = $1 AND details->>'reason' = 'TOO_MANY_TRIES'`, [h.users.C6!.id])).toBe(1);
    // C7: four failures, a success, one more failure is still a 403; the next one is paused.
    for (let i = 0; i < 4; i += 1) expect((await discount('C7', order.id, pct('240', { approver: { username: 'nobody.at.all', password: newPassword() } }))).statusCode).toBe(403);
    expect((await discount('C7', order.id, pct('240', { approver: approver('Manager') }))).statusCode).toBe(201);
    expect((await discount('C7', order.id, { line_id: order.lines[0].id, kind: 'AMOUNT', value: '1', reason: 'One more', expected_amount: '1',
      approver: { username: 'nobody.at.all', password: newPassword() } })).statusCode).toBe(403);
    expect((await discount('C7', order.id, pct('216', { approver: approver('Manager') }))).statusCode).toBe(429);
  });
});

describe('replay, the unpaid-bill print, a paid order (contract 6 steps 3 – 6, D-6, D-7)', () => {
  it('the same key replays without the password; a new key without it -> 409, nothing written; another body -> IDEMPOTENCY_CONFLICT', async () => {
    const order = await pizzaOrder('Cashier2');
    const k = key();
    const given = await discount('Cashier2', order.id, pct('240', { approver: approver('Manager2') }), k);
    expect(given.statusCode).toBe(201);
    const counts = async () => [await h.count('SELECT count(*) AS n FROM pos_discount'), await h.count('SELECT count(*) AS n FROM pos_action_request'),
      await h.count(`SELECT count(*) AS n FROM identity_audit WHERE event_type = 'APPROVER_VERIFIED'`)];
    const before = await counts();
    const replay = await discount('Cashier2', order.id, pct('240', { approver: approver('Manager2', null) }), k);
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().discount.id]).toEqual([201, 'true', given.json().discount.id]);
    const again = await discount('Cashier2', order.id, pct('240', { approver: approver('Manager2') }), k);
    expect([again.statusCode, again.headers['idempotent-replay']]).toEqual([201, 'true']);
    const fresh = await discount('Cashier2', order.id, { line_id: order.lines[0].id, kind: 'AMOUNT', value: '5', reason: 'Cold', expected_amount: '5',
      approver: approver('Manager2', null) });
    expect([fresh.statusCode, fresh.json().error]).toEqual([409, 'APPROVER_PASSWORD_REQUIRED']);
    const conflict = await discount('Cashier2', order.id, pct('240', { reason: 'Another reason', approver: approver('Manager2', null) }), k);
    expect([conflict.statusCode, conflict.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect(await counts()).toEqual(before);
  });

  it('after an unpaid-bill print: without the acknowledgement 409, with it 201 and flagged in the day report; a paid order -> ORDER_ALREADY_PAID', async () => {
    const order = await pizzaOrder();
    expect((await post('Cashier', `/api/pos/orders/${order.id}/unpaid-bill/print`, {})).statusCode).toBe(200);
    const refused = await discount('Cashier', order.id, pct('240', { approver: approver('Manager') }));
    expect([refused.statusCode, refused.json().error, refused.json().total]).toEqual([409, 'UNPAID_BILL_PRINTED', '2400.00']);
    const given = await discount('Cashier', order.id, pct('240', { printed_bill_ack: true, approver: approver('Manager') }));
    expect(given.statusCode).toBe(201);
    const report = (await h.ok('Owner', 'GET', '/api/pos/reports/day')).json();
    expect(report.actions.discounts.find((d: Json) => d.id === given.json().discount.id)).toMatchObject({
      approved_by_name: 'Manager Person', approval_request_number: null, unpaid_bill_printed: { total: '2400.00' },
    });
    const paid = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]));
    const late = await discount('Cashier', paid.order.id, { line_id: null, kind: 'AMOUNT', value: '50', reason: 'Too late', expected_amount: '50',
      approver: approver('Manager') });
    expect([late.statusCode, late.json().error]).toEqual([409, 'ORDER_ALREADY_PAID']);
  });
});

describe('a cart discount approved at Send and Pay & Send (D-3): one transaction', () => {
  const cartDiscount = (extra: Json = {}) => ({ kind: 'AMOUNT', value: '50', reason: 'Old customer', expected_amount: '50', ...extra });

  it('Send: 201 with the counter discount; a refusal or a missing password writes no order; a retry replays without the password', async () => {
    const orders = await h.count('SELECT count(*) AS n FROM pos_order');
    const refused = await post('Cashier', '/api/pos/orders', f.takeaway(f.burger(), '850.00', m.counter, { discount: cartDiscount({ approver: approver('Manager', newPassword()) }) }));
    expect([refused.statusCode, refused.json()]).toEqual([403, NOT_ACCEPTED]);
    const missing = await post('Cashier', '/api/pos/orders', f.takeaway(f.burger(), '850.00', m.counter, { discount: cartDiscount({ approver: approver('Manager', null) }) }));
    expect([missing.statusCode, missing.json().error]).toEqual([409, 'APPROVER_PASSWORD_REQUIRED']);
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(orders);
    const k = key();
    const sent = await post('Cashier', '/api/pos/orders', f.takeaway(f.burger(), '850.00', m.counter, { discount: cartDiscount({ approver: approver('Manager') }) }), k);
    expect(sent.statusCode).toBe(201);
    expect(sent.json().discounts).toEqual([expect.objectContaining({ amount: '50.00', requested_by_name: 'Cashier Person', approved_by_name: 'Manager Person' })]);
    expect(sent.json().figures).toMatchObject({ discount_total: '50.00', bill_total: '800.00' });
    const row = (await h.admin.query('SELECT requested_by, approved_by, approval_request_id FROM pos_discount WHERE order_id = $1', [sent.json().id])).rows;
    expect(row).toEqual([{ requested_by: h.users.Cashier!.id, approved_by: h.users.Manager!.id, approval_request_id: null }]);
    const replay = await post('Cashier', '/api/pos/orders', f.takeaway(f.burger(), '850.00', m.counter, { discount: cartDiscount({ approver: approver('Manager', null) }) }), k);
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().id]).toEqual([201, 'true', sent.json().id]);
    const plain = await post('Cashier', '/api/pos/orders', f.takeaway(f.burger(), '850.00', m.counter, { discount: cartDiscount() }));
    expect([plain.statusCode, plain.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(orders + 1);
  });

  it('Pay & Send: order, discount and bill together; an approver refusal writes no order and no bill', async () => {
    const counts = async () => [await h.count('SELECT count(*) AS n FROM pos_order'), await h.count('SELECT count(*) AS n FROM pos_bill')];
    const before = await counts();
    const body = (who: Json) => ({ ...f.takeaway(f.burger(), '850.00', m.counter, { discount: cartDiscount({ approver: who }) }),
      payment: f.payment('800.00', [f.cash('800.00')]) });
    const refused = await post('Cashier', '/api/pos/orders/pay-and-send', body({ username: 'nobody.here', password: newPassword() }));
    expect([refused.statusCode, refused.json()]).toEqual([403, NOT_ACCEPTED]);
    expect(await counts()).toEqual(before);
    const paid = await post('Cashier', '/api/pos/orders/pay-and-send', body(approver('Manager2')));
    expect(paid.statusCode).toBe(201);
    expect(paid.json().bill).toMatchObject({ subtotal: '850.00', discount_total: '50.00', total: '800.00' });
    expect(paid.json().order.discounts).toEqual([expect.objectContaining({ approved_by_name: 'Manager2 Person' })]);
    expect(await counts()).toEqual([before[0]! + 1, before[1]! + 1]);
  });
});

describe('no password at rest (S-4)', () => {
  it('no typed password in any retry, audit, outbox, live or discount row, any answer body or any log line', async () => {
    expect(used.length).toBeGreaterThan(20);
    for (const table of ['pos_action_request', 'pos_order_request', 'pos_payment_request', 'pos_money_audit', 'identity_audit', 'outbox_event', 'data_change',
      'pos_discount', 'pos_approval_request', 'notification', 'pos_order_audit']) {
      const text = (await h.admin.query(`SELECT COALESCE(string_agg(x::text, E'\\n'), '') AS t FROM ${table} x`)).rows[0].t as string;
      for (const secret of used) expect([table, text.includes(secret)]).toEqual([table, false]);
    }
    expect(logLines.length).toBeGreaterThan(10);
    const everything = `${bodies.join('\n')}\n${logLines.join('\n')}`;
    for (const secret of used) expect(everything.includes(secret)).toBe(false);
  });
});

describe('the test-copy quick login never bypasses the password (S-8)', () => {
  const q = createHarness('mahir18q', { quickTestLogin: true });
  const fq = pos3(q);
  let mq: Menu;
  beforeAll(async () => {
    await q.setUp();
    await q.addUser('Manager', 'MANAGER');
    await q.addUser('Fresh', 'MANAGER', { mustChange: true });
    await q.addUser('Cashier', 'CASHIER');
    ({ m: mq } = await fq.setUpMenu());
    for (const who of ['Manager', 'Fresh']) await setPassword(q, who);
    // The Cashier signs in with the quick-login button (no password).
    const quick = await q.app.inject({ method: 'POST', url: '/api/auth/quick-login', payload: { user_id: q.users.Cashier!.id } });
    expect(quick.statusCode).toBe(200);
    q.users.Cashier!.token = quick.json().access_token as string;
  }, 180_000);
  afterAll(async () => { await q.tearDown(); });

  it('the approver still types his password; a user who must change it cannot approve, even here', async () => {
    const order = await fq.send('Cashier', fq.takeaway([ITEM(mq.pizza.medium, 1, '1200.00')], '1200.00'));
    const body = (who: Json) => ({ line_id: null, kind: 'AMOUNT', value: '100', reason: 'Test copy', expected_amount: '100', approver: who });
    const none = await discount('Cashier', order.id, body(approver('Manager', null, q)), key(), q);
    expect([none.statusCode, none.json().error]).toEqual([409, 'APPROVER_PASSWORD_REQUIRED']);
    const wrong = await discount('Cashier', order.id, body(approver('Manager', newPassword(), q)), key(), q);
    expect([wrong.statusCode, wrong.json()]).toEqual([403, NOT_ACCEPTED]);
    const fresh = await discount('Cashier', order.id, body(approver('Fresh', passwords.Fresh, q)), key(), q);
    expect([fresh.statusCode, fresh.json()]).toEqual([403, NOT_ACCEPTED]);
    const given = await discount('Cashier', order.id, body(approver('Manager', passwords.Manager, q)), key(), q);
    expect([given.statusCode, given.json().discount?.approved_by_name]).toEqual([201, 'Manager Person']);
  });
});
