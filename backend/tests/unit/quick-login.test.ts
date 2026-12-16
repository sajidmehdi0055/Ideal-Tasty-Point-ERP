import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { QuickLoginConfigError, resolveQuickLogin, type QuickLoginGuardInput } from '../../src/identity/quick-login.js';
import { DEMO_DATABASE_NAME } from '../../src/data-import/demo-load.js';
import { addUser, identityApp, refreshCookieOf, testConfig } from './helpers/identity-app.js';
import { isLoopbackHostHeader } from '../../src/identity/api/quick-login-routes.js';

const PASSWORD = 'good-password-1';
let passwordHash: string;
const apps: FastifyInstance[] = [];

beforeAll(async () => { passwordHash = await hashPassword(PASSWORD); });
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

function guard(overrides: Partial<QuickLoginGuardInput> = {}): QuickLoginGuardInput {
  return {
    flag: 'on', host: '127.0.0.1', nodeId: 'laptop-test',
    databaseName: async () => 'itp_test', isTestDatabase: name => DEMO_DATABASE_NAME.test(name), ...overrides,
  };
}

describe('resolveQuickLogin (start-up guard, fail closed)', () => {
  it('is off when TEST_QUICK_LOGIN is unset or empty, without asking the database', async () => {
    const databaseName = vi.fn(async () => 'erp_local');
    expect(await resolveQuickLogin(guard({ flag: undefined, host: '0.0.0.0', nodeId: 'main', databaseName }))).toBe(false);
    expect(await resolveQuickLogin(guard({ flag: '', host: '0.0.0.0', nodeId: 'main', databaseName }))).toBe(false);
    expect(databaseName).not.toHaveBeenCalled();
  });

  it.each(['127.0.0.1', '::1', 'localhost'])('is on with every guard met (HOST %s)', async host => {
    expect(await resolveQuickLogin(guard({ host }))).toBe(true);
    expect(await resolveQuickLogin(guard({ host, databaseName: async () => 'itp_x_demo' }))).toBe(true);
  });

  it.each([
    ['flag not exactly "on"', { flag: 'ON' }, 'TEST_QUICK_LOGIN must be exactly "on"'],
    ['flag "true"', { flag: 'true' }, 'TEST_QUICK_LOGIN must be exactly "on"'],
    ['LAN host', { host: '0.0.0.0' }, 'HOST must be 127.0.0.1, ::1 or localhost'],
    ['LAN address', { host: '192.168.1.10' }, 'HOST must be'],
    ['any-address ::', { host: '::' }, 'HOST must be'],
    ['wrong NODE_ID', { nodeId: 'main' }, 'NODE_ID must be "laptop-test"'],
    ['missing NODE_ID', { nodeId: undefined }, 'NODE_ID must be "laptop-test"'],
    ['real database', { databaseName: async (): Promise<string> => 'erp_local' }, 'the database "erp_local" does not end in _test or _demo'],
    ['look-alike database', { databaseName: async (): Promise<string> => 'erp_test_backup' }, 'does not end in _test or _demo'],
    ['database unreachable', { databaseName: async (): Promise<string> => { throw new Error('connect ECONNREFUSED'); } }, 'the database name could not be read'],
  ] as const)('refuses to start: %s', async (_case, overrides, message) => {
    const run = resolveQuickLogin(guard(overrides as Partial<QuickLoginGuardInput>));
    await expect(run).rejects.toBeInstanceOf(QuickLoginConfigError);
    await expect(run).rejects.toThrow(message);
  });

  it('names every failed guard at once', async () => {
    const run = resolveQuickLogin(guard({ host: '0.0.0.0', nodeId: 'main', databaseName: async () => 'erp_local' }));
    await expect(run).rejects.toThrow(/HOST must be[\s\S]*NODE_ID must be[\s\S]*erp_local/);
  });
});

function setup(quickTestLogin: boolean) {
  const context = identityApp(testConfig, undefined, { quickTestLogin });
  apps.push(context.app);
  const owner = addUser(context.repository, passwordHash, { username: 'owner.one', display_name: 'Owner One' });
  const manager = addUser(context.repository, passwordHash, {
    username: 'manager.one', display_name: 'Manager One', role: 'MANAGER', must_change_password: true,
  });
  const cashier = addUser(context.repository, passwordHash, { username: 'cashier.old', display_name: 'Old Cashier', role: 'CASHIER', active: false });
  const station = addUser(context.repository, passwordHash, {
    username: 'pizza.screen', display_name: 'Pizza Screen', role: 'STATION', pos_department_id: randomUUID(), pos_department_name: 'Pizza',
    must_change_password: true,
  });
  return { ...context, owner, manager, cashier, station };
}

const quick = (app: FastifyInstance, userId: unknown) =>
  app.inject({ method: 'POST', url: '/api/auth/quick-login', payload: { user_id: userId }, headers: { 'user-agent': 'vitest' } });

describe('quick-login routes', () => {
  it('do not exist when quick login is off (404, normal login unchanged)', async () => {
    const ctx = setup(false);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/quick-login/users' })).statusCode).toBe(404);
    expect((await quick(ctx.app, ctx.owner.id)).statusCode).toBe(404);
    expect(ctx.repository.sessions.size).toBe(0);
    expect(ctx.repository.audit).toEqual([]);
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'owner.one', password: PASSWORD } });
    expect(login.statusCode).toBe(200);
  });

  it('lists only active users with id, username, display_name and role', async () => {
    const ctx = setup(true);
    const response = await ctx.app.inject({ method: 'GET', url: '/api/auth/quick-login/users' });
    expect(response.statusCode).toBe(200);
    const users = response.json().users as Record<string, unknown>[];
    expect(users).toHaveLength(3);
    expect(users.map(user => user.username).sort()).toEqual(['manager.one', 'owner.one', 'pizza.screen']);
    for (const user of users) expect(Object.keys(user).sort()).toEqual(['display_name', 'id', 'role', 'username']);
  });

  it('signs in like a normal login: same body and cookie, LOGIN_SUCCEEDED marked quick_test_login', async () => {
    const ctx = setup(true);
    const response = await quick(ctx.app, ctx.owner.id);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ access_token: expect.any(String), expires_in: 900, user: { id: ctx.owner.id, role: 'OWNER', must_change_password: false } });
    expect(String(response.headers['set-cookie'])).toMatch(/^itp_refresh=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/api\/auth; Max-Age=43200$/);
    const [session] = [...ctx.repository.sessions.values()];
    expect(session).toMatchObject({ user_id: ctx.owner.id, session_class: 'STANDARD' });
    expect(ctx.repository.audit).toEqual([expect.objectContaining({
      event_type: 'LOGIN_SUCCEEDED', target_user_id: ctx.owner.id, username_attempted: null,
      details: { session_id: session!.id, quick_test_login: true },
    })]);
    const me = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${body.access_token}` } });
    expect(me.json().id).toBe(ctx.owner.id);
  });

  it('skips the forced password change for the quick session only', async () => {
    const ctx = setup(true);
    const response = await quick(ctx.app, ctx.manager.id);
    expect(response.statusCode).toBe(200);
    expect(response.json().user.must_change_password).toBe(false);
    const auth = { authorization: `Bearer ${response.json().access_token as string}` };
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: auth })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: auth })).json().must_change_password).toBe(false);
    // After a refresh the session is still the quick one.
    const refresh = await ctx.app.inject({
      method: 'POST', url: '/api/auth/refresh', headers: { cookie: `itp_refresh=${refreshCookieOf(response.headers['set-cookie'])!}` },
    });
    expect(refresh.statusCode).toBe(200);
    expect(refresh.json().user.must_change_password).toBe(false);
    // The stored flag is unchanged; a password login of the same user is still forced to change it.
    expect(ctx.repository.users.get(ctx.manager.id)!.must_change_password).toBe(true);
    const normal = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'manager.one', password: PASSWORD } });
    expect(normal.json().user.must_change_password).toBe(true);
    const gated = await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: { authorization: `Bearer ${normal.json().access_token as string}` } });
    expect(gated.statusCode).toBe(403);
    expect(gated.json().error).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('gives a department screen user its STATION_SCREEN session, as a password login does', async () => {
    const ctx = setup(true);
    const response = await quick(ctx.app, ctx.station.id);
    expect(response.statusCode).toBe(200);
    expect(response.json().user).toMatchObject({ role: 'STATION', must_change_password: false });
    const [session] = [...ctx.repository.sessions.values()];
    expect(session).toMatchObject({ user_id: ctx.station.id, session_class: 'STATION_SCREEN' });
    // A second quick login replaces the first screen session (one per login, ADR-0023).
    expect((await quick(ctx.app, ctx.station.id)).statusCode).toBe(200);
    expect([...ctx.repository.sessions.values()].filter(s => !s.revoked_at)).toHaveLength(1);
  });

  it('refuses an inactive or unknown user with 401 and audits LOGIN_FAILED', async () => {
    const ctx = setup(true);
    const inactive = await quick(ctx.app, ctx.cashier.id);
    expect(inactive.statusCode).toBe(401);
    expect(inactive.json().error).toBe('INVALID_CREDENTIALS');
    expect(inactive.headers['set-cookie']).toBeUndefined();
    expect((await quick(ctx.app, randomUUID())).statusCode).toBe(401);
    expect(ctx.repository.sessions.size).toBe(0);
    expect(ctx.repository.audit).toEqual([
      expect.objectContaining({ event_type: 'LOGIN_FAILED', target_user_id: ctx.cashier.id, details: expect.objectContaining({ reason: 'INACTIVE', quick_test_login: true }) }),
      expect.objectContaining({ event_type: 'LOGIN_FAILED', target_user_id: null, details: expect.objectContaining({ reason: 'UNKNOWN_USER' }) }),
    ]);
  });

  it('refuses a locked user with 423, like a password login', async () => {
    const ctx = setup(true);
    ctx.repository.users.set(ctx.owner.id, { ...ctx.owner, locked_until: new Date(ctx.clock.now.getTime() + 60_000) });
    const response = await quick(ctx.app, ctx.owner.id);
    expect(response.statusCode).toBe(423);
    expect(ctx.repository.sessions.size).toBe(0);
  });

  it.each([{}, { user_id: 'not-a-uuid' }, { user_id: randomUUID(), password: 'x' }])('answers 400 for a bad body %j', async payload => {
    const ctx = setup(true);
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/quick-login', payload });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('VALIDATION_ERROR');
  });
});

describe('quick login Host header (DNS rebinding)', () => {
  it.each(['127.0.0.1', '127.0.0.1:3100', 'localhost:3100', 'LOCALHOST', '[::1]:3100'])('accepts %s', host => {
    expect(isLoopbackHostHeader(host)).toBe(true);
  });
  it.each([undefined, '', 'evil.example:3100', '127.0.0.1.evil.example', '192.168.1.4:3100', 'localhost.evil:3100', '[::1]x'])('refuses %s', host => {
    expect(isLoopbackHostHeader(host)).toBe(false);
  });
});
