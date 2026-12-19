import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { AuthService } from '../../src/identity/application/auth-service.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { requestHash } from '../../src/platform/idempotency/idempotency.js';
import type { PosOrderRepository } from '../../src/pos/application/order-repository.js';
import type { PosPaymentRepository } from '../../src/pos/application/payment-repository.js';
import { withoutApproverPassword } from '../../src/pos/domain/order-schemas.js';
import { cashEntrySchema, expenseHeadCreateSchema, expenseHeadPatchSchema, expensesQuerySchema } from '../../src/pos/domain/pay-schemas.js';
import { CSV_COLUMNS } from '../../src/pos/domain/report-csv.js';
import type { PosApprovalRepository } from '../../src/pos/persistence/pg-pos-approval-repository.js';
import { CASH_OUT_SPLIT_SQL, REPORT_SQL } from '../../src/pos/persistence/report-sql.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';
import { addUser, testConfig } from './helpers/identity-app.js';
import { InMemoryIdentityRepository } from './helpers/in-memory-identity-repository.js';

/**
 * Mahir parity slice 1.10 without a database (docs/engineering/mahir-1.10-top-bar-contract.md 4, 6): the widened
 * cash-entry body, the head and list schemas, the body copy without the receiver's password, Identity's step-up check
 * for a handover receiver (pos.shift.manage, CASH_HANDOVER, shift in the audit), the routes' permissions and the
 * receiver path through Fastify inject with fake repositories, and the CSV / report statement shape.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const newPassword = () => randomBytes(18).toString('base64url');
const paths = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.success ? [] : result.error!.issues.map(i => i.path.join('.'));

describe('cashEntrySchema (6.2)', () => {
  it('a body of today parses as before; an expense, a handover (reason optional) and a correction', () => {
    expect(cashEntrySchema.parse({ kind: 'CASH_OUT', amount: '100', reason: ' Drop to safe ' })).toEqual({ kind: 'CASH_OUT', amount: '100.00', reason: 'Drop to safe' });
    expect(cashEntrySchema.parse({ kind: 'CASH_OUT', amount: '50', reason: 'Sabzi', expense_head_id: ID })).toMatchObject({ expense_head_id: ID });
    expect(cashEntrySchema.parse({ kind: 'CASH_OUT', amount: '50', receiver: { username: 'manager.one', password: 'x'.repeat(10) } }))
      .toMatchObject({ receiver: { username: 'manager.one' } });
    expect(cashEntrySchema.parse({ kind: 'CASH_OUT', amount: '50', receiver: { username: 'manager.one' } }).reason).toBeUndefined();
    expect(cashEntrySchema.parse({ kind: 'CASH_IN', amount: '50', reason: 'Ghalat expense', corrects_entry_id: ID })).toMatchObject({ corrects_entry_id: ID });
  });

  it('refusals name their path', () => {
    const receiver = { username: 'manager.one', password: 'x'.repeat(10) };
    expect(paths(cashEntrySchema.safeParse({ kind: 'CASH_OUT', amount: '50' }))).toEqual(['reason']);
    expect(paths(cashEntrySchema.safeParse({ kind: 'CASH_IN', amount: '50', reason: '' }))).toEqual(['reason']);
    expect(paths(cashEntrySchema.safeParse({ kind: 'CASH_OUT', amount: '50', reason: 'ab' }))).toContain('reason');
    expect(paths(cashEntrySchema.safeParse({ kind: 'CASH_OUT', amount: '50', reason: 'Sabzi', expense_head_id: ID, receiver }))).toEqual(['receiver']);
    expect(paths(cashEntrySchema.safeParse({ kind: 'CASH_IN', amount: '50', reason: 'Sabzi', expense_head_id: ID }))).toEqual(['expense_head_id']);
    expect(paths(cashEntrySchema.safeParse({ kind: 'CASH_IN', amount: '50', reason: 'Sabzi', receiver }))).toEqual(['receiver']);
    expect(paths(cashEntrySchema.safeParse({ kind: 'CASH_OUT', amount: '50', reason: 'Sabzi', corrects_entry_id: ID }))).toEqual(['corrects_entry_id']);
    expect(paths(cashEntrySchema.safeParse({ kind: 'CASH_OUT', amount: '50', receiver: { username: 'manager.one', password: 'x', extra: 1 } }))).toContain('receiver');
    expect(cashEntrySchema.safeParse({ kind: 'CASH_OUT', amount: '50', reason: 'Sabzi', head: ID }).success).toBe(false);
  });

  it('heads and the list query', () => {
    expect(expenseHeadCreateSchema.parse({ name: ' Gas ' })).toEqual({ name: 'Gas' });
    expect(expenseHeadCreateSchema.safeParse({ name: 'X'.repeat(41) }).success).toBe(false);
    expect(expenseHeadCreateSchema.safeParse({ name: 'Gas', active: false }).success).toBe(false);
    expect(expenseHeadPatchSchema.safeParse({}).success).toBe(false);
    expect(expenseHeadPatchSchema.parse({ active: false })).toEqual({ active: false });
    expect(expensesQuerySchema.parse({ head_id: ID })).toMatchObject({ head_id: ID, limit: expect.any(Number) });
    expect(expensesQuerySchema.safeParse({ who: 'x' }).success).toBe(false);
  });
});

describe('withoutApproverPassword (H-3)', () => {
  it('also strips receiver.password; a body without it hashes as today', () => {
    const body = { kind: 'CASH_OUT', amount: '50', receiver: { username: 'm.one', password: 'secret-pass' } };
    expect(withoutApproverPassword(body)).toEqual({ kind: 'CASH_OUT', amount: '50', receiver: { username: 'm.one' } });
    expect(body.receiver.password).toBe('secret-pass');
    const plain = { kind: 'CASH_IN', amount: '25', reason: 'Change' };
    expect(requestHash('CASH:x', withoutApproverPassword(plain))).toBe(requestHash('CASH:x', plain));
  });
});

describe('verifyApprover for a cash handover (H-1)', () => {
  it('pos.shift.manage is checked; the audit carries purpose CASH_HANDOVER and the shift', async () => {
    const password = newPassword();
    const hash = await hashPassword(password);
    const repository = new InMemoryIdentityRepository();
    const auth = new AuthService(repository, testConfig, () => new Date('2026-12-19T10:00:00Z'));
    const cashier = addUser(repository, hash, { username: 'cashier.one', role: 'CASHIER', display_name: 'Cashier One' });
    const manager = addUser(repository, hash, { username: 'manager.one', role: 'MANAGER', display_name: 'Manager One' });
    addUser(repository, hash, { username: 'cashier.two', role: 'CASHIER', display_name: 'Cashier Two' });
    const caller: AuthContext = { userId: cashier.id, role: 'CASHIER', branchId: 'branch-main', permissions: new Set(['pos.cash.inout']), sessionId: randomUUID() };
    const meta = { ip: '10.0.0.5', userAgent: 'vitest' };
    const check = (username: string) => ({ caller, username, password, permission: 'pos.shift.manage' as const, purpose: 'CASH_HANDOVER' as const,
      orderId: null, shiftId: ID });
    expect(await auth.verifyApprover(check('manager.one'), meta)).toEqual({ id: manager.id, display_name: 'Manager One' });
    expect(repository.audit.at(-1)).toMatchObject({ event_type: 'APPROVER_VERIFIED',
      details: { purpose: 'CASH_HANDOVER', order_id: null, shift_id: ID, caller_session_id: caller.sessionId } });
    // A Cashier has no pos.shift.manage: the uniform 403.
    await expect(auth.verifyApprover(check('cashier.two'), meta)).rejects.toMatchObject({ status: 403, code: 'APPROVER_NOT_ACCEPTED',
      message: 'The user name or password is wrong, or this user may not approve this' });
    expect(repository.audit.at(-1)).toMatchObject({ event_type: 'LOGIN_FAILED',
      details: { reason: 'NOT_APPROVER', source: 'counter-approval', purpose: 'CASH_HANDOVER', shift_id: ID } });
    expect(JSON.stringify(repository.audit)).not.toContain(password);
  });
});

describe('routes (6.1 – 6.3)', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  const ctx = (role: AuthContext['role']) => withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  const shift = { id: ID, figures: {}, entries: [] };

  function setup(auth: AuthContext, stored: unknown = null) {
    const calls: { method: string; args: unknown[] }[] = [];
    const answers: Record<string, unknown> = {
      expenseHeads: [{ id: ID, name: 'Gas', sort_order: 0, active: true, created_at: 'x', updated_at: 'x' }],
      createExpenseHead: { id: ID, name: 'Gas' }, patchExpenseHead: { id: ID, name: 'Gas' }, findCashReplay: stored,
      cashEntry: { shift, replay: false }, currentShift: null,
      listExpenses: { page: { rows: [{ entry_id: ID }], next_cursor: 'c1' }, totals: { count: 1 } },
    };
    const fake = <T>() => new Proxy({}, {
      get: (_target, method: string) => vi.fn(async (...args: unknown[]) => { calls.push({ method, args }); return answers[method] ?? null; }),
    }) as T;
    const unused = new Proxy({}, { get: () => vi.fn() });
    const app = buildApp({
      repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
      supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
      stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
      stockTransferRepository: unused as never, posOrderRepository: fake<PosOrderRepository>(), posPaymentRepository: fake<PosPaymentRepository>(),
      posApprovalRepository: fake<PosApprovalRepository>(), authProvider: async () => auth,
    });
    apps.push(app);
    const inject = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
      app.inject({ method, url, headers: { 'idempotency-key': `k-${randomUUID()}` }, ...(payload === undefined ? {} : { payload: payload as object }) });
    return { calls, inject };
  }

  it('expense heads: a Cashier reads active ones (no ?all), cannot write; a Manager writes; no DELETE route; a STATION / Store Keeper 403', async () => {
    const cashier = setup(ctx('CASHIER'));
    expect((await cashier.inject('GET', '/api/pos/expense-heads')).json().items).toHaveLength(1);
    expect(cashier.calls.map(c => c.args[0])).toEqual([false]);
    expect((await cashier.inject('GET', '/api/pos/expense-heads?all=true')).statusCode).toBe(403);
    expect((await cashier.inject('POST', '/api/pos/expense-heads', { name: 'Gas' })).statusCode).toBe(403);
    expect((await cashier.inject('PATCH', `/api/pos/expense-heads/${ID}`, { active: false })).statusCode).toBe(403);
    expect((await setup(ctx('STORE_KEEPER')).inject('GET', '/api/pos/expense-heads')).statusCode).toBe(403);
    const manager = setup(ctx('MANAGER'));
    expect((await manager.inject('GET', '/api/pos/expense-heads?all=true')).statusCode).toBe(200);
    expect((await manager.inject('POST', '/api/pos/expense-heads', { name: 'Gas' })).statusCode).toBe(201);
    expect((await manager.inject('PATCH', '/api/pos/expense-heads/not-a-uuid', { active: false })).json().error).toBe('EXPENSE_HEAD_NOT_FOUND');
    expect((await manager.inject('DELETE', `/api/pos/expense-heads/${ID}`)).statusCode).toBe(404);
    expect(manager.calls.map(c => c.method)).toEqual(['expenseHeads', 'createExpenseHead']);
  });

  it('cash entry with a receiver: no identity module -> 503 after the read-only lookup; no password -> 409; a stored answer replays', async () => {
    const cashier = setup(ctx('CASHIER'));
    const secret = newPassword();
    const refused = await cashier.inject('POST', `/api/pos/shifts/${ID}/cash-entries`, { kind: 'CASH_OUT', amount: '50', receiver: { username: 'm.one', password: secret } });
    expect([refused.statusCode, refused.json().error]).toEqual([503, 'APPROVER_CHECK_UNAVAILABLE']);
    expect(cashier.calls.map(c => c.method)).toEqual(['findCashReplay']);
    expect((cashier.calls[0]!.args[0] as { hash: string }).hash)
      .toBe(requestHash(`CASH:${ID}`, { kind: 'CASH_OUT', amount: '50', receiver: { username: 'm.one' } }));
    expect(JSON.stringify(cashier.calls)).not.toContain(secret);
    expect(refused.body).not.toContain(secret);
    const none = await cashier.inject('POST', `/api/pos/shifts/${ID}/cash-entries`, { kind: 'CASH_OUT', amount: '50', receiver: { username: 'm.one' } });
    expect([none.statusCode, none.json().error]).toEqual([409, 'APPROVER_PASSWORD_REQUIRED']);
    const replayed = setup(ctx('CASHIER'), { shift, replay: true });
    const replay = await replayed.inject('POST', `/api/pos/shifts/${ID}/cash-entries`, { kind: 'CASH_OUT', amount: '50', receiver: { username: 'm.one' } });
    expect([replay.statusCode, replay.headers['idempotent-replay']]).toEqual([201, 'true']);
    expect(replayed.calls.map(c => c.method)).toEqual(['findCashReplay']);
    // A plain body goes straight to the unit of work, with today's hash.
    const plain = setup(ctx('CASHIER'));
    const body = { kind: 'CASH_IN', amount: '25', reason: 'Change' };
    expect((await plain.inject('POST', `/api/pos/shifts/${ID}/cash-entries`, body)).statusCode).toBe(201);
    expect(plain.calls.map(c => [c.method, (c.args[2] as { hash: string }).hash])).toEqual([['cashEntry', requestHash(`CASH:${ID}`, body)]]);
  });

  it('expense list: a Cashier is limited to himself (other cashier 403; default = his open shift, none -> empty); a Manager filters freely', async () => {
    const cashier = setup(ctx('CASHIER'));
    expect((await cashier.inject('GET', `/api/pos/expenses?cashier_id=${ID}`)).statusCode).toBe(403);
    expect((await cashier.inject('GET', '/api/pos/expenses')).json()).toEqual({ items: [], next_cursor: null,
      totals: { count: 0, gross: '0.00', corrected: '0.00', net: '0.00', by_head: [] } });
    const day = await cashier.inject('GET', `/api/pos/expenses?day_id=${ID}`);
    expect([day.json().items, day.json().next_cursor, day.headers['x-next-cursor'] ?? day.json().next_cursor]).toEqual([[{ entry_id: ID }], 'c1', 'c1']);
    expect(cashier.calls.filter(c => c.method === 'listExpenses').map(c => (c.args[0] as { cashierId: string }).cashierId)).toEqual(['u-1']);
    const manager = setup(ctx('MANAGER'));
    await manager.inject('GET', `/api/pos/expenses?cashier_id=${ID}`);
    expect(manager.calls.map(c => [c.method, (c.args[0] as { cashierId: string }).cashierId])).toEqual([['listExpenses', ID]]);
    expect((await setup(ctx('STORE_KEEPER')).inject('GET', '/api/pos/expenses')).statusCode).toBe(403);
  });
});

describe('the day report split (6.4)', () => {
  it('CSV shift columns: the four new ones appended after review_note; the split statement is apart from REPORT_SQL', () => {
    expect(CSV_COLUMNS.shifts.slice(-5)).toEqual(['review_note', 'cash_out_expense', 'cash_out_handover', 'cash_out_other', 'expense_corrections']);
    expect(Object.values(REPORT_SQL).some(sql => sql.includes('expense_head_id') || sql.includes('handover_to'))).toBe(false);
    expect(CASH_OUT_SPLIT_SQL).toContain('e.created_at <= t.at');
    expect(CASH_OUT_SPLIT_SQL.startsWith(REPORT_SQL.R2_shifts.split('\n')[2]!)).toBe(true);
  });
});
