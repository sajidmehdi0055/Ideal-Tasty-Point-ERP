import { randomBytes } from 'node:crypto';
import type * as PasswordModule from '../../src/identity/crypto/password.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The scrypt runs are counted (1.8 S-3 / S-5 hold for the handover receiver); the real functions run underneath.
vi.mock('../../src/identity/crypto/password.js', async original => {
  const actual = await original<typeof PasswordModule>();
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword), verifyDummy: vi.fn(actual.verifyDummy) };
});

import { hashPassword, verifyDummy, verifyPassword } from '../../src/identity/crypto/password.js';
import { requestHash } from '../../src/platform/idempotency/idempotency.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * Mahir parity slice 1.10 (docs/engineering/mahir-1.10-top-bar-contract.md 4, 6, 8, 11) against a real PostgreSQL
 * schema as the runtime role: expense heads (pos.bill.setup, never deleted), an expense / a correction / a cash
 * handover as entries of the one cash account (CASH_OUT / CASH_IN), the receiver's confirmation through the 1.8
 * step-up check (uniform 403, shared lock, per-cashier throttle across purposes, replay without the password, no
 * password at rest), the figures split, the expense list per role, and the day report / CSV split as at t.at.
 */
const h = createHarness('mahir110');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const used: string[] = [];
const newPassword = () => { const value = randomBytes(18).toString('base64url'); used.push(value); return value; };
const passwords: Record<string, string> = {};
async function setPassword(harness: typeof h, who: string) {
  passwords[who] = newPassword();
  await harness.admin.query('UPDATE app_user SET password_hash = $2 WHERE id = $1', [harness.users[who]!.id, await hashPassword(passwords[who]!)]);
}
const scrypt = () => vi.mocked(verifyPassword).mock.calls.length + vi.mocked(verifyDummy).mock.calls.length;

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
const receiver = (who: string, password: string | null = passwords[who]!, harness = h) =>
  ({ username: harness.users[who]!.username, ...(password === null ? {} : { password }) });
const NOT_ACCEPTED = { error: 'APPROVER_NOT_ACCEPTED', message: 'The user name or password is wrong, or this user may not approve this' };

const shifts: Record<string, string> = {};
const entry = (who: string, body: Json, k = key(), shift = shifts[who]!, harness = h) => post(who, `/api/pos/shifts/${shift}/cash-entries`, body, k, harness);
const expense = (head: string, amount: string, reason = 'Sabzi market se') => ({ kind: 'CASH_OUT', amount, reason, expense_head_id: head });
const shiftOf = async (who: string) => (await h.ok(who, 'GET', `/api/pos/shifts/${shifts[who]}`)).json() as Json;
const entries = async () => h.count('SELECT count(*) AS n FROM pos_cash_entry');
const lastMoneyAudit = async (shift: string) => (await h.admin.query(
  `SELECT action, before_data, after_data FROM pos_money_audit WHERE entity_type = 'SHIFT' AND entity_id = $1 ORDER BY occurred_at DESC, id DESC LIMIT 1`,
  [shift])).rows[0];
const heads: Record<string, string> = {};

beforeAll(async () => {
  await h.setUp();
  captureLog(h.app);
  for (const who of ['Manager', 'Manager2', 'ManagerL', 'Inactive', 'MustChange']) await h.addUser(who, 'MANAGER', who === 'MustChange' ? { mustChange: true } : {});
  await h.addUser('Blocked', 'MANAGER', { overrides: [['pos.shift.manage', 'DENY']] });
  await h.addUser('Elsewhere', 'MANAGER', { branch: 'branch-other' });
  for (const who of ['Cashier', 'Cashier2', 'Cashier3', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6']) await h.addUser(who, 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
  for (const who of Object.keys(h.users)) await setPassword(h, who);
  await h.admin.query('UPDATE app_user SET active = false WHERE id = $1', [h.users.Inactive!.id]);
  shifts.Cashier = (await f.openShift('Cashier', m.counter, '5000')).id;
  shifts.Cashier2 = (await f.openShift('Cashier2', m.counter2, '2000')).id;
  shifts.Cashier3 = (await f.openShift('Cashier3', m.counter3, '1000')).id;
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('expense heads (6.1, D-3)', () => {
  it('Manager creates (audit CREATE); Cashier 403; duplicate names 409; rename / switch off audited; lists; no DELETE route', async () => {
    const created = await h.call('Manager', 'POST', '/api/pos/expense-heads', { name: '  Sabzi ', sort_order: 2 });
    expect([created.statusCode, created.json()]).toEqual([201, {
      id: expect.any(String), name: 'Sabzi', sort_order: 2, active: true, created_at: expect.any(String), updated_at: expect.any(String) }]);
    heads.sabzi = created.json().id;
    heads.gas = (await h.ok('Owner', 'POST', '/api/pos/expense-heads', { name: 'Gas' })).json().id;
    heads.old = (await h.ok('Manager', 'POST', '/api/pos/expense-heads', { name: 'Purana', sort_order: 9 })).json().id;
    expect((await h.admin.query(`SELECT action, before_data, after_data FROM pos_money_audit WHERE entity_type = 'EXPENSE_HEAD' AND entity_id = $1`,
      [heads.sabzi])).rows).toEqual([{ action: 'CREATE', before_data: null, after_data: expect.objectContaining({ name: 'Sabzi', sort_order: 2, active: true }) }]);
    const cashier = await h.call('Cashier', 'POST', '/api/pos/expense-heads', { name: 'Chai' });
    expect([cashier.statusCode, cashier.json().error]).toEqual([403, 'FORBIDDEN']);
    for (const name of ['sabzi', 'SABZI', 'Sabzi ']) {
      const twice = await h.call('Manager', 'POST', '/api/pos/expense-heads', { name });
      expect([name, twice.statusCode, twice.json().error]).toEqual([name, 409, 'DUPLICATE_EXPENSE_HEAD_NAME']);
    }
    expect((await h.call('Manager', 'POST', '/api/pos/expense-heads', { name: '' })).statusCode).toBe(400);
    expect((await h.call('Manager', 'POST', '/api/pos/expense-heads', { name: 'X'.repeat(41) })).statusCode).toBe(400);
    expect((await h.call('Manager', 'PATCH', `/api/pos/expense-heads/${heads.gas}`, { name: 'sabzi' })).json().error).toBe('DUPLICATE_EXPENSE_HEAD_NAME');
    expect((await h.call('Manager', 'PATCH', `/api/pos/expense-heads/${heads.gas}`, {})).statusCode).toBe(400);

    const renamed = await h.ok('Manager', 'PATCH', `/api/pos/expense-heads/${heads.old}`, { name: 'Purani cheez', active: false }, 200);
    expect(renamed.json()).toMatchObject({ name: 'Purani cheez', active: false });
    expect((await h.admin.query(`SELECT before_data, after_data FROM pos_money_audit WHERE entity_type = 'EXPENSE_HEAD' AND entity_id = $1 AND action = 'UPDATE'`,
      [heads.old])).rows).toEqual([{ before_data: { name: 'Purana', active: true }, after_data: { name: 'Purani cheez', active: false } }]);
    const same = await h.ok('Manager', 'PATCH', `/api/pos/expense-heads/${heads.old}`, { active: false }, 200);
    expect(same.json().updated_at).toBe(renamed.json().updated_at);

    const asCashier = (await h.ok('Cashier', 'GET', '/api/pos/expense-heads')).json().items as Json[];
    expect(asCashier.map(x => x.name)).toEqual(['Gas', 'Sabzi']);
    expect((await h.call('Cashier', 'GET', '/api/pos/expense-heads?all=true')).statusCode).toBe(403);
    expect(((await h.ok('Manager', 'GET', '/api/pos/expense-heads?all=true')).json().items as Json[]).map(x => [x.name, x.active]))
      .toEqual([['Gas', true], ['Sabzi', true], ['Purani cheez', false]]);
    expect((await h.call('Screen', 'GET', '/api/pos/expense-heads')).statusCode).toBe(403);
    expect((await h.call('Manager', 'DELETE', `/api/pos/expense-heads/${heads.gas}`)).statusCode).toBe(404);
    expect((await h.call('Manager', 'PATCH', '/api/pos/expense-heads/00000000-0000-4000-8000-000000000009', { active: false })).json().error)
      .toBe('EXPENSE_HEAD_NOT_FOUND');
    // Another branch's head is "not found".
    heads.other = (await h.ok('Elsewhere', 'POST', '/api/pos/expense-heads', { name: 'Sabzi' })).json().id;
    expect((await h.call('Manager', 'PATCH', `/api/pos/expense-heads/${heads.other}`, { active: false })).json().error).toBe('EXPENSE_HEAD_NOT_FOUND');
  });
});

describe('an expense (6.2, D-1, D-4)', () => {
  it('201: one CASH_OUT with the head id and name; expected cash down; figures split; audit; replay; refusals write nothing', async () => {
    const before = await shiftOf('Cashier');
    const k = key();
    const saved = await entry('Cashier', expense(heads.sabzi!, '350'), k);
    expect(saved.statusCode).toBe(201);
    const row = (await h.admin.query(`SELECT kind, amount::text, reason, expense_head_id, expense_head_name, handover_to, corrects_entry_id
      FROM pos_cash_entry WHERE request_key = $1`, [k])).rows[0];
    expect(row).toEqual({ kind: 'CASH_OUT', amount: '-350.00', reason: 'Sabzi market se', expense_head_id: heads.sabzi, expense_head_name: 'Sabzi',
      handover_to: null, corrects_entry_id: null });
    const figures = saved.json().figures;
    expect(Number(figures.expected_cash)).toBe(Number(before.figures.expected_cash) - 350);
    expect(figures).toMatchObject({ cash_out: '350.00', cash_out_expense: '350.00', cash_out_handover: '0.00', cash_out_other: '0.00',
      expense_corrections: '0.00', expenses_by_head: [{ head_id: heads.sabzi, head_name: 'Sabzi', count: 1, net: '350.00' }] });
    expect(saved.json().entries[0]).toMatchObject({ kind: 'CASH_OUT', expense_head_name: 'Sabzi', handover_to_name: null, corrects_entry_id: null, corrected: false });
    expect(await lastMoneyAudit(shifts.Cashier!)).toEqual({ action: 'CASH_OUT', before_data: { expected_cash: before.figures.expected_cash },
      after_data: { entry_id: saved.json().entries[0].id, amount: '350.00', reason: 'Sabzi market se', expected_cash: figures.expected_cash,
        expense_head_id: heads.sabzi, expense_head_name: 'Sabzi' } });

    const count = await entries();
    const replay = await entry('Cashier', expense(heads.sabzi!, '350'), k);
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().figures.expected_cash]).toEqual([201, 'true', figures.expected_cash]);
    const conflict = await entry('Cashier', expense(heads.sabzi!, '351'), k);
    expect([conflict.statusCode, conflict.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);

    const refusals: [Json, number, string, string?][] = [
      [expense(heads.old!, '10'), 409, 'EXPENSE_HEAD_INACTIVE'],
      [expense(heads.other!, '10'), 404, 'EXPENSE_HEAD_NOT_FOUND'],
      [{ kind: 'CASH_OUT', amount: '10', expense_head_id: heads.sabzi }, 400, 'VALIDATION_ERROR', 'reason'],
      [{ ...expense(heads.sabzi!, '10'), receiver: receiver('Manager') }, 400, 'VALIDATION_ERROR', 'receiver'],
      [{ ...expense(heads.sabzi!, '10'), kind: 'CASH_IN' }, 400, 'VALIDATION_ERROR', 'expense_head_id'],
      [expense(heads.sabzi!, String(Number(figures.expected_cash) + 1)), 409, 'CASH_OUT_EXCEEDS_DRAWER'],
    ];
    for (const [body, status, code, path] of refusals) {
      const refused = await entry('Cashier', body);
      expect([refused.statusCode, refused.json().error]).toEqual([status, code]);
      if (path) expect(refused.json().issues.map((d: Json) => d.path.join('.'))).toContain(path);
    }
    expect(await entries()).toBe(count);
  });
});

describe('a correction (D-9)', () => {
  it('a full Cash in names the expense: corrected, head net 0, expected back; refusals', async () => {
    const saved = (await entry('Cashier', expense(heads.gas!, '200', 'Cylinder'))).json();
    const wrong = saved.entries[0].id as string;
    const plain = (await entry('Cashier', { kind: 'CASH_OUT', amount: '50', reason: 'Drop to safe' })).json().entries[0].id as string;
    const other = (await entry('Cashier2', expense(heads.gas!, '20', 'Other shift'))).json().entries[0].id as string;
    const count = await entries();
    const odd = await entry('Cashier', { kind: 'CASH_IN', amount: '150', reason: 'Ghalat expense', corrects_entry_id: wrong });
    expect([odd.statusCode, odd.json().error, odd.json().issues?.[0]?.path]).toEqual([400, 'VALIDATION_ERROR', ['amount']]);
    for (const target of [plain, other, '00000000-0000-4000-8000-000000000009']) {
      const refused = await entry('Cashier', { kind: 'CASH_IN', amount: '50', reason: 'Ghalat expense', corrects_entry_id: target });
      expect([refused.statusCode, refused.json().error]).toEqual([409, 'NOT_A_CORRECTABLE_EXPENSE']);
    }
    const onOut = await entry('Cashier', { kind: 'CASH_OUT', amount: '200', reason: 'Ghalat', corrects_entry_id: wrong });
    expect([onOut.statusCode, onOut.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect(await entries()).toBe(count);

    const fixed = await entry('Cashier', { kind: 'CASH_IN', amount: '200', reason: 'Ghalat head, Gas nahi tha', corrects_entry_id: wrong });
    expect(fixed.statusCode).toBe(201);
    const figures = fixed.json().figures;
    expect(Number(figures.expected_cash)).toBe(Number(saved.figures.expected_cash) - 50 + 200);
    expect(figures).toMatchObject({ expense_corrections: '200.00', cash_out_expense: '550.00', cash_out_other: '50.00' });
    expect(figures.expenses_by_head).toEqual([{ head_id: heads.gas, head_name: 'Gas', count: 0, net: '0.00' },
      { head_id: heads.sabzi, head_name: 'Sabzi', count: 1, net: '350.00' }]);
    const shown = fixed.json().entries as Json[];
    expect(shown.find(e => e.id === wrong)).toMatchObject({ corrected: true });
    expect(shown[0]).toMatchObject({ kind: 'CASH_IN', corrects_entry_id: wrong, corrected: false });
    expect((await lastMoneyAudit(shifts.Cashier!)).after_data).toMatchObject({ corrects_entry_id: wrong, amount: '200.00' });
    const again = await entry('Cashier', { kind: 'CASH_IN', amount: '200', reason: 'Dobara', corrects_entry_id: wrong });
    expect([again.statusCode, again.json().error]).toEqual([409, 'EXPENSE_ALREADY_CORRECTED']);
  });

  it('a closed shift is not corrected (409 SHIFT_NOT_OPEN); the next shift cannot correct the old one', async () => {
    const saved = (await entry('Cashier3', expense(heads.sabzi!, '100'))).json();
    const id = saved.entries[0].id as string;
    await f.closeOwnShift('Cashier3');
    const closed = await entry('Cashier3', { kind: 'CASH_IN', amount: '100', reason: 'Ghalat expense', corrects_entry_id: id });
    expect([closed.statusCode, closed.json().error]).toEqual([409, 'SHIFT_NOT_OPEN']);
    shifts.Cashier3 = (await f.openShift('Cashier3', m.counter3, '1000')).id;
    const later = await entry('Cashier3', { kind: 'CASH_IN', amount: '100', reason: 'Ghalat expense', corrects_entry_id: id });
    expect([later.statusCode, later.json().error]).toEqual([409, 'NOT_A_CORRECTABLE_EXPENSE']);
  });
});

describe('a cash handover confirmed by the receiver (D-7, D-8, H-1 … H-4)', () => {
  it('201 with the Manager\'s password and no reason: handover_to, audit, APPROVER_VERIFIED with the shift; figures split', async () => {
    const before = await shiftOf('Cashier');
    const saved = await entry('Cashier', { kind: 'CASH_OUT', amount: '1000', receiver: receiver('Manager') });
    expect(saved.statusCode).toBe(201);
    const row = (await h.admin.query(`SELECT reason, handover_to, expense_head_id FROM pos_cash_entry WHERE id = $1`, [saved.json().entries[0].id])).rows[0];
    expect(row).toEqual({ reason: null, handover_to: h.users.Manager!.id, expense_head_id: null });
    expect(saved.json().entries[0]).toMatchObject({ kind: 'CASH_OUT', reason: null, handover_to_name: 'Manager Person', expense_head_name: null });
    expect(saved.json().figures).toMatchObject({ cash_out_handover: '1000.00', cash_out_other: '50.00', cash_out_expense: '550.00', cash_out: '1600.00' });
    expect(Number(saved.json().figures.expected_cash)).toBe(Number(before.figures.expected_cash) - 1000);
    expect((await lastMoneyAudit(shifts.Cashier!)).after_data).toEqual({ entry_id: saved.json().entries[0].id, amount: '1000.00', reason: null,
      expected_cash: saved.json().figures.expected_cash, handover_to: h.users.Manager!.id, handover_to_name: 'Manager Person', received_confirmed: true });
    const verified = (await h.admin.query(`SELECT actor_user_id, details FROM identity_audit WHERE event_type = 'APPROVER_VERIFIED' AND target_user_id = $1`,
      [h.users.Manager!.id])).rows;
    expect(verified).toEqual([{ actor_user_id: h.users.Cashier!.id,
      details: { purpose: 'CASH_HANDOVER', order_id: null, shift_id: shifts.Cashier, caller_session_id: expect.any(String) } }]);
    // With a reason too; a plain cash out without a reason is still refused.
    expect((await entry('Cashier', { kind: 'CASH_OUT', amount: '100', reason: 'Bank jama', receiver: receiver('Manager2') })).statusCode).toBe(201);
    const noReason = await entry('Cashier', { kind: 'CASH_OUT', amount: '100' });
    expect([noReason.statusCode, noReason.json().issues[0].path]).toEqual([400, ['reason']]);
    const onIn = await entry('Cashier', { kind: 'CASH_IN', amount: '100', reason: 'Wapas', receiver: receiver('Manager') });
    expect([onIn.statusCode, onIn.json().issues[0].path]).toEqual([400, ['receiver']]);
  });

  it('refusals: one 403 body after one scrypt run each; nothing written in POS', async () => {
    const cases: [string, Json, string][] = [
      ['C1', { username: h.users.Manager!.username, password: newPassword() }, 'WRONG_PASSWORD'],
      ['C1', { username: 'nobody.here', password: newPassword() }, 'UNKNOWN_USER'],
      ['C1', receiver('Inactive'), 'INACTIVE'],
      ['C1', receiver('Cashier2'), 'NOT_APPROVER'],
      ['C2', receiver('Blocked'), 'NOT_APPROVER'],
      ['C2', receiver('Elsewhere'), 'OTHER_BRANCH'],
      ['C2', receiver('Screen'), 'NOT_APPROVER'],
      ['C3', receiver('C3'), 'SELF'],
      ['C3', receiver('MustChange'), 'PASSWORD_CHANGE_REQUIRED'],
    ];
    const count = await entries();
    for (const [who, typed, reason] of cases) {
      const before = scrypt();
      const refused = await entry(who, { kind: 'CASH_OUT', amount: '10', receiver: typed }, key(), shifts.Cashier!);
      expect([typed.username, refused.statusCode, refused.json(), scrypt() - before]).toEqual([typed.username, 403, NOT_ACCEPTED, 1]);
      const row = (await h.admin.query(`SELECT actor_user_id, details FROM identity_audit WHERE event_type = 'LOGIN_FAILED' ORDER BY occurred_at DESC, id DESC LIMIT 1`)).rows[0];
      expect([typed.username, row.actor_user_id, row.details.reason, row.details.source, row.details.purpose, row.details.shift_id])
        .toEqual([typed.username, h.users[who]!.id, reason, 'counter-approval', 'CASH_HANDOVER', shifts.Cashier]);
    }
    expect(await entries()).toBe(count);
  });

  it('wrong passwords lock the receiver for login too (423 after); the throttle is per cashier across discount and handover (429, no scrypt)', async () => {
    for (let i = 0; i < 5; i += 1) {
      const refused = await entry('C4', { kind: 'CASH_OUT', amount: '10', receiver: receiver('ManagerL', newPassword()) }, key(), shifts.Cashier!);
      expect(refused.statusCode).toBe(403);
    }
    const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: h.users.ManagerL!.username, password: passwords.ManagerL } });
    expect([login.statusCode, login.json().error]).toEqual([423, 'ACCOUNT_LOCKED']);
    const before = scrypt();
    const locked = await entry('C5', { kind: 'CASH_OUT', amount: '10', receiver: receiver('ManagerL') }, key(), shifts.Cashier!);
    expect([locked.statusCode, locked.json().error, scrypt() - before]).toEqual([423, 'APPROVER_LOCKED', 0]);

    const order = await f.send('C6', f.takeaway([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
    for (let i = 0; i < 3; i += 1) {
      const discount = await post('C6', `/api/pos/orders/${order.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '10', reason: 'Regular customer',
        expected_amount: '10', approver: { username: 'nobody.at.all', password: newPassword() } });
      expect(discount.statusCode).toBe(403);
    }
    for (let i = 0; i < 2; i += 1) {
      expect((await entry('C6', { kind: 'CASH_OUT', amount: '10', receiver: { username: 'nobody.at.all', password: newPassword() } }, key(), shifts.Cashier!))
        .statusCode).toBe(403);
    }
    const start = scrypt();
    const paused = await entry('C6', { kind: 'CASH_OUT', amount: '10', receiver: receiver('Manager') }, key(), shifts.Cashier!);
    expect([paused.statusCode, paused.json().error, scrypt() - start]).toEqual([429, 'APPROVER_TOO_MANY_TRIES', 0]);
  });

  it('replay without the password; a new key without it -> 409; above the drawer -> 409 after a correct password; nothing written', async () => {
    const k = key();
    const saved = await entry('Cashier2', { kind: 'CASH_OUT', amount: '300', receiver: receiver('Manager2') }, k);
    expect(saved.statusCode).toBe(201);
    const count = await entries();
    const replay = await entry('Cashier2', { kind: 'CASH_OUT', amount: '300', receiver: receiver('Manager2', null) }, k);
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().figures]).toEqual([201, 'true', saved.json().figures]);
    const conflict = await entry('Cashier2', { kind: 'CASH_OUT', amount: '301', receiver: receiver('Manager2', null) }, k);
    expect([conflict.statusCode, conflict.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    const fresh = await entry('Cashier2', { kind: 'CASH_OUT', amount: '300', receiver: receiver('Manager2', null) });
    expect([fresh.statusCode, fresh.json().error]).toEqual([409, 'APPROVER_PASSWORD_REQUIRED']);
    const tooMuch = await entry('Cashier2', { kind: 'CASH_OUT', amount: String(Number(saved.json().figures.expected_cash) + 1), receiver: receiver('Manager2') });
    expect([tooMuch.statusCode, tooMuch.json().error]).toEqual([409, 'CASH_OUT_EXCEEDS_DRAWER']);
    expect(await entries()).toBe(count);
    // A handover is not corrected by a linked Cash in.
    const back = await entry('Cashier2', { kind: 'CASH_IN', amount: '300', reason: 'Wapas', corrects_entry_id: saved.json().entries[0].id });
    expect([back.statusCode, back.json().error]).toEqual([409, 'NOT_A_CORRECTABLE_EXPENSE']);
  });
});

describe('unchanged (contract 10, acceptance 7)', () => {
  it('a plain cash in / out body of today: same row, same hash, same audit', async () => {
    const k = key();
    const body = { kind: 'CASH_IN', amount: '25', reason: 'Change from bank' };
    const saved = await entry('Cashier2', body, k);
    expect(saved.statusCode).toBe(201);
    const row = (await h.admin.query(`SELECT id, request_hash, expense_head_id, handover_to, corrects_entry_id FROM pos_cash_entry WHERE request_key = $1`, [k])).rows[0];
    expect(row).toMatchObject({ request_hash: requestHash(`CASH:${shifts.Cashier2}`, body), expense_head_id: null, handover_to: null, corrects_entry_id: null });
    expect(Object.keys((await lastMoneyAudit(shifts.Cashier2!)).after_data).sort()).toEqual(['amount', 'entry_id', 'expected_cash', 'reason']);
  });
});

describe('the expense list (6.3, D-10)', () => {
  it('Cashier: own shifts only, by default his open shift; another cashier -> 403. Manager: every shift, filters, totals over the filter, paging', async () => {
    const own = await h.ok('Cashier', 'GET', '/api/pos/expenses');
    expect(own.json().items.map((x: Json) => [x.head_name, x.amount, x.corrected === null])).toEqual([['Gas', '200.00', false], ['Sabzi', '350.00', true]]);
    expect(own.json().items[0]).toMatchObject({ shift_id: shifts.Cashier, cashier_id: h.users.Cashier!.id, cashier_name: 'Cashier Person', reason: 'Cylinder',
      corrected: { entry_id: expect.any(String), reason: 'Ghalat head, Gas nahi tha', created_at: expect.any(String) }, counter_name: expect.any(String) });
    expect(own.json().totals).toEqual({ count: 2, gross: '550.00', corrected: '200.00', net: '350.00',
      by_head: [{ head_id: heads.gas, head_name: 'Gas', count: 0, net: '0.00' }, { head_id: heads.sabzi, head_name: 'Sabzi', count: 1, net: '350.00' }] });
    expect((await h.call('Cashier', 'GET', `/api/pos/expenses?cashier_id=${h.users.Cashier2!.id}`)).statusCode).toBe(403);
    expect((await h.ok('Cashier', 'GET', `/api/pos/expenses?shift_id=${shifts.Cashier2}`)).json().items).toEqual([]);
    expect((await h.ok('C1', 'GET', '/api/pos/expenses')).json()).toEqual({ items: [], next_cursor: null,
      totals: { count: 0, gross: '0.00', corrected: '0.00', net: '0.00', by_head: [] } });
    // Cashier3: his closed shift's expense by day; his open shift (default) has none.
    expect((await h.ok('Cashier3', 'GET', '/api/pos/expenses')).json().items).toEqual([]);
    const day = (await h.ok('Cashier', 'GET', `/api/pos/shifts/${shifts.Cashier}`)).json().business_day_id as string;
    expect((await h.ok('Cashier3', 'GET', `/api/pos/expenses?day_id=${day}`)).json().items.map((x: Json) => x.amount)).toEqual(['100.00']);
    expect((await h.call('Screen', 'GET', '/api/pos/expenses')).statusCode).toBe(403);

    const all = (await h.ok('Manager', 'GET', '/api/pos/expenses')).json();
    expect(all.items.map((x: Json) => x.amount)).toEqual(['100.00', '20.00', '200.00', '350.00']);
    expect(all.totals).toMatchObject({ count: 4, gross: '670.00', corrected: '200.00', net: '470.00' });
    expect((await h.ok('Manager', 'GET', `/api/pos/expenses?head_id=${heads.sabzi}`)).json().totals).toMatchObject({ count: 2, net: '450.00' });
    expect((await h.ok('Manager', 'GET', `/api/pos/expenses?cashier_id=${h.users.Cashier2!.id}`)).json().items.map((x: Json) => x.amount)).toEqual(['20.00']);
    expect((await h.ok('Manager', 'GET', `/api/pos/expenses?day_id=${day}&head_id=${heads.gas}`)).json().totals).toMatchObject({ count: 2, net: '20.00' });
    const first = await h.ok('Manager', 'GET', '/api/pos/expenses?limit=3');
    expect([first.json().items.length, first.json().totals.count, typeof first.json().next_cursor]).toEqual([3, 4, 'string']);
    const second = (await h.ok('Manager', 'GET', `/api/pos/expenses?limit=3&cursor=${encodeURIComponent(first.json().next_cursor)}`)).json();
    expect([second.items.map((x: Json) => x.amount), second.next_cursor]).toEqual([['350.00'], null]);
    expect((await h.call('Manager', 'GET', '/api/pos/expenses?limit=0')).statusCode).toBe(400);
  });
});

describe('the day report and CSV (6.4, D-12)', () => {
  it('per shift expense / handover / other / corrections (cash_out their sum); per head; per receiver; CSV columns appended', async () => {
    const report = (await h.ok('Owner', 'GET', '/api/pos/reports/day')).json();
    const row = report.money.shifts.find((x: Json) => x.shift_id === shifts.Cashier);
    expect(row).toMatchObject({ cash_out_expense: '550.00', cash_out_handover: '1100.00', cash_out_other: '50.00', expense_corrections: '200.00', cash_out: '1700.00' });
    for (const x of report.money.shifts as Json[]) {
      expect(Number(x.cash_out_expense) + Number(x.cash_out_handover) + Number(x.cash_out_other)).toBeCloseTo(Number(x.cash_out), 2);
    }
    expect(report.money.expenses_by_head).toEqual([{ head_id: heads.gas, head_name: 'Gas', count: 1, net: '20.00' },
      { head_id: heads.sabzi, head_name: 'Sabzi', count: 2, net: '450.00' }]);
    expect(report.money.handovers_by_receiver).toEqual([{ user_id: h.users.Manager!.id, name: 'Manager Person', count: 1, amount: '1000.00' },
      { user_id: h.users.Manager2!.id, name: 'Manager2 Person', count: 2, amount: '400.00' }]);
    const csv = await h.call('Owner', 'GET', `/api/pos/reports/day.csv?section=shifts&day_id=${report.day.id}`);
    expect(csv.statusCode).toBe(200);
    const [header, ...lines] = csv.body.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(header!.endsWith(',review_note,cash_out_expense,cash_out_handover,cash_out_other,expense_corrections')).toBe(true);
    const counter = row.counter_name as string;
    expect(lines.find(l => l.startsWith(`${counter},Cashier Person,`))!.endsWith(',550.00,1100.00,50.00,200.00')).toBe(true);
  });

  it('as at t.at: an entry stamped after the report\'s moment is not counted (fixture, triggers off)', async () => {
    const counter = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id as string;
    const shift = (await f.openShift('C2', counter, '500')).id as string;
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(`INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, reason, request_key, request_hash, created_by, expense_head_id,
        expense_head_name, created_at) VALUES (gen_random_uuid(), 'branch-main', $1, 'CASH_OUT', -40, 'Later', $2, $3, $4, $5, 'Sabzi', clock_timestamp() + interval '1 hour')`,
      [shift, key(), 'a'.repeat(64), h.users.C2!.id, heads.sabzi]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const report = (await h.ok('Owner', 'GET', '/api/pos/reports/day')).json();
    expect(report.money.shifts.find((x: Json) => x.shift_id === shift)).toMatchObject({ cash_out: '0.00', cash_out_expense: '0.00' });
    expect(report.money.expenses_by_head.find((x: Json) => x.head_id === heads.sabzi).net).toBe('450.00');
  });
});

describe('no password at rest (H-3)', () => {
  it('no typed password in any cash entry, money / identity audit, live or outbox row, any answer body or any log line', async () => {
    expect(used.length).toBeGreaterThan(20);
    for (const table of ['pos_cash_entry', 'pos_money_audit', 'identity_audit', 'data_change', 'outbox_event', 'pos_order_audit']) {
      const text = (await h.admin.query(`SELECT COALESCE(string_agg(x::text, E'\\n'), '') AS t FROM ${table} x`)).rows[0].t as string;
      for (const secret of used) expect([table, text.includes(secret)]).toEqual([table, false]);
    }
    expect(logLines.length).toBeGreaterThan(10);
    const everything = `${bodies.join('\n')}\n${logLines.join('\n')}`;
    for (const secret of used) expect(everything.includes(secret)).toBe(false);
  });
});

describe('the test-copy quick login never bypasses the receiver\'s password (1.8 S-8)', () => {
  const q = createHarness('mahir110q', { quickTestLogin: true });
  const fq = pos3(q);
  let shift = '';
  beforeAll(async () => {
    await q.setUp();
    await q.addUser('Manager', 'MANAGER');
    await q.addUser('Cashier', 'CASHIER');
    const { m: mq } = await fq.setUpMenu();
    await setPassword(q, 'Manager');
    const quick = await q.app.inject({ method: 'POST', url: '/api/auth/quick-login', payload: { user_id: q.users.Cashier!.id } });
    expect(quick.statusCode).toBe(200);
    q.users.Cashier!.token = quick.json().access_token as string;
    shift = (await fq.openShift('Cashier', mq.counter, '1000')).id;
  }, 180_000);
  afterAll(async () => { await q.tearDown(); });

  it('no password -> 409; a wrong one -> 403; the right one -> 201', async () => {
    const body = (who: Json) => ({ kind: 'CASH_OUT', amount: '100', receiver: who });
    const none = await entry('Cashier', body(receiver('Manager', null, q)), key(), shift, q);
    expect([none.statusCode, none.json().error]).toEqual([409, 'APPROVER_PASSWORD_REQUIRED']);
    const wrong = await entry('Cashier', body(receiver('Manager', newPassword(), q)), key(), shift, q);
    expect([wrong.statusCode, wrong.json()]).toEqual([403, NOT_ACCEPTED]);
    const given = await entry('Cashier', body(receiver('Manager', passwords.Manager, q)), key(), shift, q);
    expect([given.statusCode, given.json().entries[0].handover_to_name]).toEqual([201, 'Manager Person']);
  });
});
