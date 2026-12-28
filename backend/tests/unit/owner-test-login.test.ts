import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { QuickLoginConfigError, resolveOwnerLogin, type OwnerLoginGuardInput } from '../../src/identity/quick-login.js';
import { TEST_UNLOCK_SECONDS } from '../../src/identity/test-unlock.js';
import { DEMO_DATABASE_NAME } from '../../src/data-import/demo-load.js';
import { addUser, identityApp, testConfig } from './helpers/identity-app.js';

/** TEST_OWNER_LOGIN: the login buttons of a test server on the internet, only behind an Owner's password. */
const PASSWORD = 'good-password-1';
let passwordHash: string;
const apps: FastifyInstance[] = [];
beforeAll(async () => { passwordHash = await hashPassword(PASSWORD); });
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

describe('resolveOwnerLogin (start-up guard, fail closed)', () => {
  const guard = (overrides: Partial<OwnerLoginGuardInput> = {}): OwnerLoginGuardInput => ({
    flag: 'on', quickLoginFlag: undefined, host: '127.0.0.1', isCopy: false,
    databaseName: async () => 'erp_demo', isTestDatabase: name => DEMO_DATABASE_NAME.test(name), ...overrides,
  });
  it('is off when not set, on when every guard holds', async () => {
    expect(await resolveOwnerLogin(guard({ flag: undefined, databaseName: async () => 'erp_local' }))).toBe(false);
    expect(await resolveOwnerLogin(guard({ flag: '' }))).toBe(false);
    expect(await resolveOwnerLogin(guard())).toBe(true);
  });
  it.each([
    [{ flag: 'yes' }, 'must be exactly "on"'],
    [{ quickLoginFlag: 'on' }, 'only one of them'],
    [{ host: '0.0.0.0' }, 'HOST must be'],
    [{ isCopy: true }, 'live copy'],
    [{ databaseName: async () => 'erp_local' }, '"erp_local" does not end in _test or _demo'],
    [{ databaseName: async (): Promise<string> => { throw new Error('x'); } }, 'could not be read'],
  ] as [Partial<OwnerLoginGuardInput>, string][])('refuses to start with %j', async (overrides, message) => {
    await expect(resolveOwnerLogin(guard(overrides))).rejects.toThrow(QuickLoginConfigError);
    await expect(resolveOwnerLogin(guard(overrides))).rejects.toThrow(message);
  });
});

/** A browser: keeps the cookies it is given. */
function browser(app: FastifyInstance) {
  const jar = new Map<string, string>();
  const call = async (method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = {}) => {
    const response = await app.inject({
      method, url, ...(payload ? { payload } : {}),
      headers: { ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...headers },
    });
    for (const line of [response.headers['set-cookie'] ?? []].flat()) {
      const [pair] = line.split(';'); const at = pair!.indexOf('=');
      if (/Max-Age=0(;|$)/.test(line)) jar.delete(pair!.slice(0, at)); else jar.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return response;
  };
  return {
    jar, call,
    login: (username: string) => call('POST', '/api/auth/login', { username, password: PASSWORD }),
    list: () => call('GET', '/api/auth/quick-login/users'),
    open: (id: string) => call('POST', '/api/auth/quick-login', { user_id: id }),
  };
}

function setup() {
  const context = identityApp({ ...testConfig, cookieSecure: true }, undefined, { quickTestLogin: 'owner', trustLoopbackProxy: true });
  apps.push(context.app);
  const owner = addUser(context.repository, passwordHash, { username: 'owner.one' });
  const manager = addUser(context.repository, passwordHash, { username: 'manager.one', role: 'MANAGER' });
  const cashier = addUser(context.repository, passwordHash, { username: 'cashier.one', role: 'CASHIER', must_change_password: true });
  return { ...context, owner, manager, cashier };
}

describe('owner test login', () => {
  it('without an Owner the routes answer exactly like a path that does not exist', async () => {
    const ctx = setup(); const b = browser(ctx.app);
    const nothing = (await b.call('GET', '/api/auth/nothing-here')).json();
    const list = await b.list();
    expect([list.statusCode, list.json().error]).toEqual([404, nothing.error]);
    expect((await b.open(ctx.owner.id)).statusCode).toBe(404);
    // A manager's password does not open them either.
    const login = await b.login('manager.one');
    expect(login.json()).not.toHaveProperty('test_login');
    expect([...b.jar.keys()]).toEqual(['itp_refresh']);
    expect((await b.open(ctx.cashier.id)).statusCode).toBe(404);
    expect(ctx.repository.sessions.size).toBe(1);
  });

  it('after the Owner\'s password: the list, any user by one click, and the old login of this browser ends', async () => {
    const ctx = setup(); const b = browser(ctx.app);
    const login = await b.login('owner.one');
    expect(login.json().test_login).toBe(true);
    expect(String(login.headers['set-cookie'])).toMatch(new RegExp(`itp_test_unlock=[^;]+; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=${TEST_UNLOCK_SECONDS}; Secure`));
    expect((await b.list()).json().users).toHaveLength(3);
    const opened = await b.open(ctx.cashier.id);
    expect(opened.json()).toMatchObject({ test_login: true, user: { id: ctx.cashier.id, must_change_password: false } });
    const live = [...ctx.repository.sessions.values()].filter(session => !session.revoked_at);
    expect(live.map(session => session.user_id)).toEqual([ctx.cashier.id]);
    expect(ctx.repository.audit.filter(row => row.event_type === 'LOGIN_SUCCEEDED').at(-1)!.details)
      .toMatchObject({ quick_test_login: true, unlocked_by: ctx.owner.id });
    // It lasts over a refresh, and over "change login".
    expect((await b.call('POST', '/api/auth/refresh')).json().test_login).toBe(true);
    await b.call('POST', '/api/auth/logout?switch=1');
    expect([...b.jar.keys()]).toEqual(['itp_test_unlock']);
    expect((await b.open(ctx.manager.id)).statusCode).toBe(200);
    // "Log out", whoever is signed in, closes it.
    await b.call('POST', '/api/auth/logout');
    expect(b.jar.size).toBe(0);
    expect((await b.list()).statusCode).toBe(404);
  });

  it('ends with the Owner\'s password, his role, his account, its time, and cannot be forged', async () => {
    const ctx = setup(); const b = browser(ctx.app);
    await b.login('owner.one');
    const good = b.jar.get('itp_test_unlock')!;
    const [id, expires, signature] = good.split('.') as [string, string, string];
    const works = async (token: string) => { b.jar.set('itp_test_unlock', token); return (await b.list()).statusCode; };
    expect(await works(good)).toBe(200);
    expect(await works(`${ctx.manager.id}.${expires}.${signature}`)).toBe(404);
    expect(await works(`${id}.${Number(expires) + 1}.${signature}`)).toBe(404);
    expect(await works(`${id}.${expires}.${'A'.repeat(43)}`)).toBe(404);
    expect(await works('x')).toBe(404);
    const stored = ctx.repository.users.get(ctx.owner.id)!;
    for (const change of [{ password_hash: `${passwordHash}x` }, { role: 'MANAGER' as const }, { active: false }]) {
      ctx.repository.users.set(ctx.owner.id, { ...stored, ...change });
      expect(await works(good)).toBe(404);
    }
    ctx.repository.users.set(ctx.owner.id, stored);
    expect(await works(good)).toBe(200);
    ctx.clock.now = new Date(ctx.clock.now.getTime() + TEST_UNLOCK_SECONDS * 1000 + 1000);
    expect(await works(good)).toBe(404);
  });

  it('a changed own password keeps this browser open and closes every other one', async () => {
    const ctx = setup(); const [a, b] = [browser(ctx.app), browser(ctx.app)];
    await a.login('owner.one'); const token = (await b.login('owner.one')).json().access_token as string;
    const changed = await b.call('POST', '/api/auth/change-password', { current_password: PASSWORD, new_password: 'another-good-1' }, { authorization: `Bearer ${token}` });
    expect(changed.json().test_login).toBe(true);
    expect([(await b.list()).statusCode, (await a.list()).statusCode]).toEqual([200, 404]);
  });

  it('nothing of it exists while the setting is off', async () => {
    const ctx = identityApp(testConfig); apps.push(ctx.app);
    addUser(ctx.repository, passwordHash, { username: 'owner.one' });
    const b = browser(ctx.app); const login = await b.login('owner.one');
    expect(login.json()).not.toHaveProperty('test_login');
    expect([...b.jar.keys()]).toEqual(['itp_refresh']);
    expect((await b.list()).statusCode).toBe(404);
  });
});
