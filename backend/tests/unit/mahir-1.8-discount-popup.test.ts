import { randomBytes, randomUUID } from 'node:crypto';
import type * as PasswordModule from '../../src/identity/crypto/password.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

// The scrypt calls are counted (S-3: every refusal but a lock costs one run; S-5: a throttled try costs none).
vi.mock('../../src/identity/crypto/password.js', async original => {
  const actual = await original<typeof PasswordModule>();
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword), verifyDummy: vi.fn(actual.verifyDummy) };
});

import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { SlidingWindowLimiter } from '../../src/http/session-rate-limit.js';
import { AuthService, type ApproverCheck } from '../../src/identity/application/auth-service.js';
import { hashPassword, verifyDummy, verifyPassword } from '../../src/identity/crypto/password.js';
import { requestHash } from '../../src/platform/idempotency/idempotency.js';
import type { PosOrderRepository } from '../../src/pos/application/order-repository.js';
import type { PosPaymentRepository } from '../../src/pos/application/payment-repository.js';
import { approverSchema, discountSchema, withoutApproverPassword } from '../../src/pos/domain/approval-schemas.js';
import { createOrderSchema } from '../../src/pos/domain/order-schemas.js';
import type { PosApprovalRepository } from '../../src/pos/persistence/pg-pos-approval-repository.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';
import { addUser, testConfig } from './helpers/identity-app.js';
import { InMemoryIdentityRepository } from './helpers/in-memory-identity-repository.js';

/**
 * Mahir parity slice 1.8 without a database (docs/engineering/mahir-1.8-discount-popup-contract.md 4, 6, 7, 11):
 * the limiter's release, the body copy without the approver's password, Identity's step-up check
 * (uniform 403, one scrypt run per refusal, the shared lock, the per-caller throttle, the audit, no session) and
 * the POS routes' approver path through Fastify inject with fake repositories.
 */
const newPassword = () => randomBytes(18).toString('base64url');
const scrypt = () => vi.mocked(verifyPassword).mock.calls.length + vi.mocked(verifyDummy).mock.calls.length;
beforeEach(() => { vi.mocked(verifyPassword).mockClear(); vi.mocked(verifyDummy).mockClear(); });

describe('SlidingWindowLimiter.release (S-5)', () => {
  it('takes back the newest hit in the window; nothing to take back is a no-op', () => {
    let now = 0;
    const limiter = new SlidingWindowLimiter(2, 1000, () => now);
    limiter.release('a');
    expect(limiter.size).toBe(0);
    expect(limiter.hit('a')).toBe(true);
    expect(limiter.hit('a')).toBe(true);
    expect(limiter.hit('a')).toBe(false);
    limiter.release('a');
    expect(limiter.hit('a')).toBe(true);
    expect(limiter.hit('a')).toBe(false);
    limiter.release('a');
    limiter.release('a');
    expect(limiter.size).toBe(0);
    expect(limiter.hit('b')).toBe(true);
    now = 1000;
    limiter.release('b');
    expect(limiter.size).toBe(0);
  });
});

describe('withoutApproverPassword and the schemas (B-3, S-4)', () => {
  const discount = { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '24' };
  it('drops approver.password and discount.approver.password from a deep copy; the hash no longer depends on it', () => {
    const secret = newPassword();
    const body = { ...discount, approver: { username: 'manager.one', password: secret } };
    const copy = withoutApproverPassword(body);
    expect(copy).toEqual({ ...discount, approver: { username: 'manager.one' } });
    expect(body.approver.password).toBe(secret);
    expect(requestHash('DISCOUNT:x', copy)).toBe(requestHash('DISCOUNT:x', withoutApproverPassword({ ...discount, approver: { username: 'manager.one' } })));
    const create = { lines: [], discount: { kind: 'AMOUNT', value: '5', reason: 'Old friend', expected_amount: '5', approver: { username: 'm.one', password: secret } } };
    expect(JSON.stringify(withoutApproverPassword(create))).not.toContain(secret);
    expect(create.discount.approver.password).toBe(secret);
    expect(withoutApproverPassword(discount)).toEqual(discount);
    for (const value of [null, 'text', 3, [1]]) expect(withoutApproverPassword(value)).toEqual(value);
  });

  it('the approver object is strict, the login fields; a validation error never echoes the password', () => {
    expect(approverSchema.parse({ username: '  Manager.One ' })).toEqual({ username: 'manager.one' });
    expect(approverSchema.safeParse({ username: 'm', password: '' }).success).toBe(false);
    expect(approverSchema.safeParse({ username: 'm', password: 'x'.repeat(201) }).success).toBe(false);
    expect(approverSchema.safeParse({ username: 'm', pin: '1234' }).success).toBe(false);
    const secret = newPassword();
    const refused = discountSchema.safeParse({ ...discount, approver: { username: 'm', password: secret, extra: secret } });
    expect(refused.success).toBe(false);
    expect(JSON.stringify(refused.error!.issues.map(issue => ({ path: issue.path, message: issue.message })))).not.toContain(secret);
    expect(createOrderSchema.shape.discount.unwrap().shape.approver).toBeDefined();
  });
});

describe('AuthService.verifyApprover (S-1 … S-8)', () => {
  const now = new Date('2026-12-18T08:00:00.000Z');
  let approverPassword: string;
  let approverHash: string;
  beforeAll(async () => {
    approverPassword = newPassword();
    approverHash = await hashPassword(approverPassword);
  });

  function setup() {
    const repository = new InMemoryIdentityRepository();
    const clock = { now: new Date(now) };
    const auth = new AuthService(repository, testConfig, () => new Date(clock.now.getTime()));
    const cashier = addUser(repository, approverHash, { username: 'cashier.one', role: 'CASHIER', display_name: 'Cashier One' });
    const manager = addUser(repository, approverHash, { username: 'manager.one', role: 'MANAGER', display_name: 'Manager One' });
    const caller: AuthContext = { userId: cashier.id, role: 'CASHIER', branchId: 'branch-main', permissions: new Set(['pos.discount.request']), sessionId: randomUUID() };
    const check = (username: string, password = approverPassword, by: AuthContext = caller): ApproverCheck =>
      ({ caller: by, username, password, permission: 'pos.discount.approve', purpose: 'DISCOUNT', orderId: 'order-1', shiftId: null });
    const meta = { ip: '10.0.0.5', userAgent: 'vitest' };
    const refusal = async (promise: Promise<unknown>) => promise.then(() => null, (error: { status: number; code: string; message: string; details?: unknown }) =>
      ({ status: error.status, code: error.code, message: error.message, details: error.details }));
    return { repository, clock, auth, cashier, manager, caller, check, meta, refusal };
  }

  it('accepts: id and name only, APPROVER_VERIFIED, the counter reset, no session, no last_login_at', async () => {
    const ctx = setup();
    ctx.repository.users.get(ctx.manager.id)!.failed_login_count = 3;
    const answer = await ctx.auth.verifyApprover(ctx.check(' manager.one '.trim()), ctx.meta);
    expect(answer).toEqual({ id: ctx.manager.id, display_name: 'Manager One' });
    expect(ctx.repository.sessions.size).toBe(0);
    expect(ctx.repository.users.get(ctx.manager.id)).toMatchObject({ failed_login_count: 0, last_login_at: null });
    expect(ctx.repository.audit).toEqual([{
      event_type: 'APPROVER_VERIFIED', actor: { userId: ctx.cashier.id, role: 'CASHIER', branchId: 'branch-main' }, target_user_id: ctx.manager.id,
      username_attempted: 'manager.one', ip: '10.0.0.5', details: { purpose: 'DISCOUNT', order_id: 'order-1', caller_session_id: ctx.caller.sessionId },
    }]);
    expect(JSON.stringify(ctx.repository.audit)).not.toContain(approverPassword);
    expect(scrypt()).toBe(1);
  });

  it('every refusal but a lock is the same 403 after one scrypt run, audited with its reason and never the password', async () => {
    const ctx = setup();
    const add = (username: string, extra: Parameters<typeof addUser>[2] extends infer T ? Partial<T> : never) =>
      addUser(ctx.repository, approverHash, { username, role: 'MANAGER', ...extra });
    add('inactive.one', { active: false });
    add('other.branch', { branch_id: 'branch-other' });
    add('store.one', { role: 'STORE_KEEPER' });
    add('station.one', { role: 'STATION' });
    add('kitchen.one', { role: 'KITCHEN', kitchen_location_id: randomUUID() });
    add('must.change', { must_change_password: true });
    const blocked = add('blocked.one', {});
    ctx.repository.overrides.set(blocked.id, [{ code: 'pos.discount.approve', effect: 'DENY' }]);
    const cases: [string, string | undefined, string][] = [
      ['manager.one', newPassword(), 'WRONG_PASSWORD'], ['nobody.here', undefined, 'UNKNOWN_USER'], ['inactive.one', undefined, 'INACTIVE'],
      ['other.branch', undefined, 'OTHER_BRANCH'], ['store.one', undefined, 'NOT_APPROVER'], ['station.one', undefined, 'NOT_APPROVER'],
      ['kitchen.one', undefined, 'NOT_APPROVER'], ['blocked.one', undefined, 'NOT_APPROVER'], ['cashier.one', undefined, 'SELF'],
      ['must.change', undefined, 'PASSWORD_CHANGE_REQUIRED'], ['Has Space', undefined, 'UNKNOWN_USER'],
    ];
    const bodies = new Set<string>();
    for (const [index, [username, password, reason]] of cases.entries()) {
      // A fresh caller each time: the per-caller throttle is tested on its own.
      const caller: AuthContext = { ...ctx.caller, userId: index === 8 ? ctx.cashier.id : randomUUID() };
      const before = scrypt();
      const refused = await ctx.refusal(ctx.auth.verifyApprover(ctx.check(username, password ?? approverPassword, caller), ctx.meta));
      expect([username, refused?.status, scrypt() - before]).toEqual([username, 403, 1]);
      bodies.add(JSON.stringify(refused));
      const row = ctx.repository.audit.at(-1)!;
      expect([username, row.event_type, row.details?.reason, row.details?.source]).toEqual([username, 'LOGIN_FAILED', reason, 'counter-approval']);
      expect(row.actor?.userId).toBe(caller.userId);
    }
    expect([...bodies]).toEqual([JSON.stringify({ status: 403, code: 'APPROVER_NOT_ACCEPTED',
      message: 'The user name or password is wrong, or this user may not approve this', details: undefined })]);
    expect(ctx.repository.audit.at(-1)).toMatchObject({ username_attempted: null, target_user_id: null, details: { username_format_invalid: true } });
    expect(ctx.repository.audit.filter(row => row.details?.reason === 'UNKNOWN_USER')[0]).toMatchObject({ username_attempted: 'nobody.here', target_user_id: null });
    expect(JSON.stringify(ctx.repository.audit)).not.toContain(approverPassword);
    expect(ctx.repository.sessions.size).toBe(0);
  });

  it('wrong passwords count in the login counter: the threshold locks the account (login too); then 423 without a password check', async () => {
    const ctx = setup();
    const wrong = newPassword();
    for (let attempt = 1; attempt <= testConfig.lockoutThreshold; attempt += 1) {
      const by = { ...ctx.caller, userId: randomUUID() };
      expect((await ctx.refusal(ctx.auth.verifyApprover(ctx.check('manager.one', wrong, by), ctx.meta)))?.status).toBe(403);
    }
    const locked = ctx.repository.users.get(ctx.manager.id)!;
    expect(locked.locked_until).toEqual(new Date(now.getTime() + testConfig.lockoutMinutes * 60_000));
    expect(ctx.repository.audit.filter(row => row.event_type === 'ACCOUNT_LOCKED')).toEqual([expect.objectContaining({
      target_user_id: ctx.manager.id, details: expect.objectContaining({ source: 'counter-approval', purpose: 'DISCOUNT', order_id: 'order-1', sessions_revoked: 0 }),
    })]);
    const before = scrypt();
    const refused = await ctx.refusal(ctx.auth.verifyApprover(ctx.check('manager.one'), ctx.meta));
    expect(refused).toEqual({ status: 423, code: 'APPROVER_LOCKED', message: expect.any(String), details: { locked_until: locked.locked_until!.toISOString() } });
    expect(scrypt() - before).toBe(0);
    await expect(ctx.auth.login({ username: 'manager.one', password: approverPassword }, ctx.meta)).rejects.toMatchObject({ status: 423, code: 'ACCOUNT_LOCKED' });
  });

  it('throttles per caller across approvers: at the threshold 429 before any password work, audited once per window; a success does not count', async () => {
    const ctx = setup();
    const second = addUser(ctx.repository, approverHash, { username: 'manager.two', role: 'MANAGER' });
    for (const username of ['manager.one', 'manager.one']) await ctx.refusal(ctx.auth.verifyApprover(ctx.check(username, newPassword()), ctx.meta));
    await expect(ctx.auth.verifyApprover(ctx.check('manager.two'), ctx.meta)).resolves.toMatchObject({ id: second.id });
    for (const username of ['manager.two', 'manager.two', 'nobody.x']) await ctx.refusal(ctx.auth.verifyApprover(ctx.check(username, newPassword()), ctx.meta));
    const before = scrypt();
    for (let i = 0; i < 3; i += 1) {
      expect(await ctx.refusal(ctx.auth.verifyApprover(ctx.check('manager.one'), ctx.meta)))
        .toEqual({ status: 429, code: 'APPROVER_TOO_MANY_TRIES', message: expect.any(String), details: undefined });
    }
    expect(scrypt() - before).toBe(0);
    expect(ctx.repository.audit.filter(row => row.details?.reason === 'TOO_MANY_TRIES')).toHaveLength(1);
    // Not locked by the throttle: another caller still gets the approval.
    await expect(ctx.auth.verifyApprover(ctx.check('manager.one', approverPassword, { ...ctx.caller, userId: randomUUID() }), ctx.meta)).resolves.toBeDefined();
    // The window passes.
    ctx.clock.now = new Date(now.getTime() + testConfig.lockoutMinutes * 60_000 + 1);
    await expect(ctx.auth.verifyApprover(ctx.check('manager.one'), ctx.meta)).resolves.toMatchObject({ id: ctx.manager.id });
  });

  it('parallel tries from one caller cannot pass the limit together: the tries beyond it get 429 without password work', async () => {
    const ctx = setup();
    const before = scrypt();
    const tries = Array.from({ length: testConfig.lockoutThreshold + 3 }, () => ctx.refusal(ctx.auth.verifyApprover(ctx.check('manager.one', newPassword()), ctx.meta)));
    const statuses = (await Promise.all(tries)).map(refused => refused?.status);
    expect(statuses.filter(status => status === 403)).toHaveLength(testConfig.lockoutThreshold);
    expect(statuses.filter(status => status === 429)).toHaveLength(3);
    expect(scrypt() - before).toBe(testConfig.lockoutThreshold);
  });

  it('a password or permission change between the check and the record refuses (the locked row is re-checked)', async () => {
    const ctx = setup();
    const repository = ctx.repository;
    const original = repository.transaction.bind(repository);
    vi.spyOn(repository, 'transaction').mockImplementationOnce(async work => {
      repository.users.get(ctx.manager.id)!.password_hash = await hashPassword(newPassword());
      return original(work);
    });
    expect((await ctx.refusal(ctx.auth.verifyApprover(ctx.check('manager.one'), ctx.meta)))?.code).toBe('APPROVER_NOT_ACCEPTED');
    expect(repository.audit.at(-1)?.details?.reason).toBe('PASSWORD_CHANGED_DURING_CHECK');
    expect(repository.audit.some(row => row.event_type === 'APPROVER_VERIFIED')).toBe(false);
  });
});

describe('POS routes, the approver path (contract 6, 7)', () => {
  const ID = '00000000-0000-4000-8000-000000000001';
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  const ctx = (role: AuthContext['role']) => withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);

  function setup(auth: AuthContext, stored: unknown = null) {
    const calls: { method: string; args: unknown[] }[] = [];
    const fake = <T>() => new Proxy({}, {
      get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
        calls.push({ method, args });
        if (method.startsWith('find')) return stored;
        return { status: 202, approval_request: {}, order: { id: ID }, replay: false, menuVersion: '1' };
      }),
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
    const post = (url: string, payload: unknown, key = `k-${randomUUID()}`) => app.inject({ method: 'POST', url, payload: payload as object, headers: { 'idempotency-key': key } });
    return { app, calls, post };
  }
  const discount = (approver?: Record<string, unknown>) =>
    ({ line_id: null, kind: 'AMOUNT', value: '10', reason: 'Regular customer', expected_amount: '10', ...(approver ? { approver } : {}) });
  const order = (approver?: Record<string, unknown>) => ({
    pos_counter_id: ID, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '100',
    lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }],
    discount: { kind: 'AMOUNT', value: '10', reason: 'Regular customer', expected_amount: '10', ...(approver ? { approver } : {}) },
  });
  const payment = { payment: { expected_bill_total: '90', parts: [{ method_id: ID, amount: '90', tendered: '90' }] } };

  it('a Manager (approve code) sending an approver: 400 APPROVER_NOT_NEEDED on all three routes, nothing called', async () => {
    const { calls, post } = setup(ctx('MANAGER'));
    for (const [url, body] of [[`/api/pos/orders/${ID}/discounts`, discount({ username: 'm.one', password: 'x' })],
      ['/api/pos/orders', order({ username: 'm.one', password: 'x' })], ['/api/pos/orders/pay-and-send', { ...order({ username: 'm.one', password: 'x' }), ...payment }]] as const) {
      const response = await post(url, body);
      expect([url, response.statusCode, response.json().error]).toEqual([url, 400, 'APPROVER_NOT_NEEDED']);
    }
    expect(calls).toEqual([]);
  });

  it('a Cashier without a password and no stored answer: 409 APPROVER_PASSWORD_REQUIRED, only the read-only lookup called', async () => {
    const { calls, post } = setup(ctx('CASHIER'));
    for (const [url, body, lookup] of [[`/api/pos/orders/${ID}/discounts`, discount({ username: 'm.one' }), 'findDiscountReplay'],
      ['/api/pos/orders', order({ username: 'm.one' }), 'findCreateReplay'],
      ['/api/pos/orders/pay-and-send', { ...order({ username: 'm.one' }), ...payment }, 'findPayAndSendReplay']] as const) {
      calls.length = 0;
      const response = await post(url, body);
      expect([url, response.statusCode, response.json().error]).toEqual([url, 409, 'APPROVER_PASSWORD_REQUIRED']);
      expect(calls.map(call => call.method)).toEqual([lookup]);
    }
  });

  it('with a password but no identity module: 503 APPROVER_CHECK_UNAVAILABLE, never a silent success; the body hash leaves the password out', async () => {
    const { calls, post } = setup(ctx('CASHIER'));
    const secret = newPassword();
    const response = await post(`/api/pos/orders/${ID}/discounts`, discount({ username: 'm.one', password: secret }));
    expect([response.statusCode, response.json().error]).toEqual([503, 'APPROVER_CHECK_UNAVAILABLE']);
    expect(response.body).not.toContain(secret);
    expect(JSON.stringify(calls)).not.toContain(secret);
    const retry = calls[0]!.args[1] as { hash: string };
    expect(retry.hash).toBe(requestHash(`DISCOUNT:${ID}`, discount({ username: 'm.one' })));
  });

  it('a stored answer replays with no password; a Cashier without an approver still asks (202) and sends no cart discount (403)', async () => {
    const stored = { status: 201, discount: { id: 'd-1' }, order: { id: ID }, replay: true };
    const { calls, post } = setup(ctx('CASHIER'), stored);
    const replay = await post(`/api/pos/orders/${ID}/discounts`, discount({ username: 'm.one' }));
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().discount]).toEqual([201, 'true', { id: 'd-1' }]);
    expect(calls.map(call => call.method)).toEqual(['findDiscountReplay']);
    const asked = await setup(ctx('CASHIER')).post(`/api/pos/orders/${ID}/discounts`, discount());
    expect(asked.statusCode).toBe(202);
    const cart = await setup(ctx('CASHIER')).post('/api/pos/orders', order());
    expect([cart.statusCode, cart.json().error]).toEqual([403, 'FORBIDDEN']);
  });
});
