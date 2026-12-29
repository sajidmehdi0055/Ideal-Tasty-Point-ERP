import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { signAccessToken } from '../../src/identity/crypto/jwt.js';
import { ALL_PERMISSION_CODES } from '../../src/identity/domain/permissions.js';
import { addUser, identityApp, refreshCookieOf, TEST_SECRET, testConfig } from './helpers/identity-app.js';

const PASSWORD = 'good-password-1';
let passwordHash: string;
const apps: FastifyInstance[] = [];

beforeAll(async () => { passwordHash = await hashPassword(PASSWORD); });
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

function setup() {
  const context = identityApp();
  apps.push(context.app);
  const owner = addUser(context.repository, passwordHash, { username: 'owner.one', display_name: 'Owner One' });
  return { ...context, owner };
}

type Ctx = ReturnType<typeof setup>;

async function login(ctx: Ctx, username = 'owner.one', password = PASSWORD) {
  return ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password }, headers: { 'user-agent': 'vitest' } });
}

async function signIn(ctx: Ctx, username = 'owner.one') {
  const response = await login(ctx, username);
  expect(response.statusCode).toBe(200);
  return { token: response.json().access_token as string, refresh: refreshCookieOf(response.headers['set-cookie'])! };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const cookie = (refresh: string) => ({ cookie: `itp_refresh=${refresh}` });

describe('POST /api/auth/login', () => {
  it('returns LoginResult, sets the refresh cookie and audits LOGIN_SUCCEEDED', async () => {
    const ctx = setup();
    const response = await login(ctx, '  OWNER.One ');
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toEqual({
      access_token: expect.any(String), expires_in: 900,
      user: { id: ctx.owner.id, username: 'owner.one', display_name: 'Owner One', role: 'OWNER', branch_id: 'branch-main', kitchen_location: null, pos_department: null, custom_role: null, must_change_password: false, permissions: [...ALL_PERMISSION_CODES] },
    });
    expect(JSON.stringify(body)).not.toContain('password_hash');
    const setCookie = String(response.headers['set-cookie']);
    expect(setCookie).toMatch(/^itp_refresh=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/api\/auth; Max-Age=43200$/);
    expect(ctx.repository.sessions.size).toBe(1);
    expect(ctx.repository.audit.map(e => e.event_type)).toEqual(['LOGIN_SUCCEEDED']);
    expect(ctx.repository.users.get(ctx.owner.id)!.last_login_at).toEqual(ctx.clock.now);
  });

  it('sets Secure on the cookie when AUTH_COOKIE_SECURE=true', async () => {
    const context = identityApp({ ...testConfig, cookieSecure: true });
    apps.push(context.app);
    addUser(context.repository, passwordHash, { username: 'owner.one' });
    const response = await context.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'owner.one', password: PASSWORD } });
    expect(String(response.headers['set-cookie'])).toMatch(/; Secure$/);
  });

  it.each([
    ['unknown user', 'nobody', PASSWORD],
    ['wrong password', 'owner.one', 'wrong-password'],
  ])('answers 401 INVALID_CREDENTIALS for %s', async (_case, username, password) => {
    const ctx = setup();
    const response = await login(ctx, username, password);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'INVALID_CREDENTIALS', message: 'Username or password is incorrect' });
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(ctx.repository.audit.map(e => e.event_type)).toEqual(['LOGIN_FAILED']);
  });

  it.each(['owner\u0000one', 'has space', 'ab', 'my-Secret-Pa$$word!'])('answers 401 for a malformed username %j and does not keep it', async username => {
    const ctx = setup();
    const response = await login(ctx, username, PASSWORD);
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe('INVALID_CREDENTIALS');
    expect(ctx.repository.audit).toEqual([expect.objectContaining({
      event_type: 'LOGIN_FAILED', actor: null, username_attempted: null, details: expect.objectContaining({ username_format_invalid: true }),
    })]);
  });

  it('keeps a well-formed attempted username in the log', async () => {
    const ctx = setup();
    await login(ctx, 'Nobody.Here', PASSWORD);
    expect(ctx.repository.audit[0]).toMatchObject({ username_attempted: 'nobody.here', details: { reason: 'UNKNOWN_USER' } });
    expect(ctx.repository.audit[0]!.details).not.toHaveProperty('username_format_invalid');
  });

  it('answers 401 INVALID_CREDENTIALS for an inactive user, even with the right password', async () => {
    const ctx = setup();
    addUser(ctx.repository, passwordHash, { username: 'gone', active: false });
    const response = await login(ctx, 'gone');
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe('INVALID_CREDENTIALS');
    expect(ctx.repository.sessions.size).toBe(0);
  });

  it.each([{}, { username: 'a' }, { username: 'a', password: '' }, { username: 'a', password: 'x', extra: 1 }, { username: 'a', password: 'x'.repeat(201) }])(
    'answers 400 VALIDATION_ERROR for body %j', async payload => {
      const ctx = setup();
      const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('VALIDATION_ERROR');
    });

  it('locks after the threshold, answers 423 while locked without checking the password or extending the lock', async () => {
    const ctx = setup();
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect((await login(ctx, 'owner.one', 'wrong-password')).statusCode).toBe(401);
      expect(ctx.repository.users.get(ctx.owner.id)!.failed_login_count).toBe(attempt);
    }
    const fifth = await login(ctx, 'owner.one', 'wrong-password');
    expect(fifth.statusCode).toBe(401);
    const lockedUntil = new Date(ctx.clock.now.getTime() + 15 * 60_000);
    expect(ctx.repository.users.get(ctx.owner.id)!.locked_until).toEqual(lockedUntil);
    expect(ctx.repository.audit.filter(e => e.event_type === 'ACCOUNT_LOCKED')).toHaveLength(1);

    ctx.clock.now = new Date(ctx.clock.now.getTime() + 60_000);
    for (const password of [PASSWORD, 'wrong-password']) {
      const response = await login(ctx, 'owner.one', password);
      expect(response.statusCode).toBe(423);
      expect(response.json()).toEqual({ error: 'ACCOUNT_LOCKED', message: expect.any(String), locked_until: lockedUntil.toISOString() });
    }
    expect(ctx.repository.users.get(ctx.owner.id)!.locked_until).toEqual(lockedUntil);
    expect(ctx.repository.audit.filter(e => e.event_type === 'ACCOUNT_LOCKED')).toHaveLength(1);

    ctx.clock.now = new Date(lockedUntil.getTime() + 1000);
    expect((await login(ctx)).statusCode).toBe(200);
    expect(ctx.repository.users.get(ctx.owner.id)).toMatchObject({ failed_login_count: 0, locked_until: null });
  });

  it('a successful login resets the failed count', async () => {
    const ctx = setup();
    await login(ctx, 'owner.one', 'wrong-password');
    await login(ctx, 'owner.one', 'wrong-password');
    expect(ctx.repository.users.get(ctx.owner.id)!.failed_login_count).toBe(2);
    expect((await login(ctx)).statusCode).toBe(200);
    expect(ctx.repository.users.get(ctx.owner.id)!.failed_login_count).toBe(0);
  });
});

describe('expired logins are marked ended at the next login (Mahir 7.4 part 2)', () => {
  it('marks run-out logins without a device, not live ones; a wrong password marks nothing; no extra log row', async () => {
    const ctx = setup();
    const start = ctx.clock.now;
    await signIn(ctx);
    await signIn(ctx);
    const [first, second] = [...ctx.repository.sessions.keys()];
    ctx.repository.approvalDevices.set(second!, { subscriptionId: 'phone', deviceLabel: 'Phone' });
    ctx.clock.now = new Date(start.getTime() + 13 * 3_600_000);
    expect((await login(ctx, 'owner.one', 'wrong-password-1')).statusCode).toBe(401);
    expect(ctx.repository.sessions.get(first!)!.revoked_at).toBeNull();
    const events = ctx.repository.audit.length;
    await signIn(ctx);
    expect(ctx.repository.sessions.get(first!)).toMatchObject({ revoked_at: ctx.clock.now, revoked_reason: 'EXPIRED' });
    expect(ctx.repository.sessions.get(second!)!.revoked_at).toBeNull();
    expect([...ctx.repository.sessions.values()].at(-1)!.revoked_at).toBeNull();
    expect(ctx.repository.audit.slice(events).map(e => e.event_type)).toEqual(['LOGIN_SUCCEEDED']);
  });
});

describe('GET /api/auth/me and Bearer handling', () => {
  it('returns CurrentUser for a valid token', async () => {
    const ctx = setup();
    const { token } = await signIn(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(token) });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: ctx.owner.id, username: 'owner.one', display_name: 'Owner One', role: 'OWNER', branch_id: 'branch-main', kitchen_location: null, pos_department: null, custom_role: null, must_change_password: false, permissions: [...ALL_PERMISSION_CODES] });
  });

  it.each([
    ['no header', {}],
    ['not Bearer', { authorization: 'Basic abc' }],
    ['garbage token', { authorization: 'Bearer not.a.jwt' }],
    ['empty bearer', { authorization: 'Bearer ' }],
  ])('answers 401 UNAUTHENTICATED with %s', async (_case, headers) => {
    const ctx = setup();
    const response = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe('UNAUTHENTICATED');
  });

  it('answers 401 for a token signed with another secret, an expired token or an unknown session', async () => {
    const ctx = setup();
    const { token } = await signIn(ctx);
    const sessionId = [...ctx.repository.sessions.keys()][0]!;
    const forged = signAccessToken({ sub: ctx.owner.id, sid: sessionId }, `${TEST_SECRET}-other`, ctx.clock.now, 900);
    const unknown = signAccessToken({ sub: ctx.owner.id, sid: '00000000-0000-4000-8000-000000000000' }, TEST_SECRET, ctx.clock.now, 900);
    for (const candidate of [forged, unknown]) {
      expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(candidate) })).statusCode).toBe(401);
    }
    ctx.clock.now = new Date(ctx.clock.now.getTime() + 16 * 60_000);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(token) })).statusCode).toBe(401);
  });

  it('accepts a lower-case bearer scheme', async () => {
    const ctx = setup();
    const { token } = await signIn(ctx);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `bearer ${token}` } })).statusCode).toBe(200);
  });

  it('rejects a revoked session, an inactive user and an idle-expired session at once', async () => {
    const ctx = setup();
    const { token } = await signIn(ctx);
    const session = [...ctx.repository.sessions.values()][0]!;
    ctx.repository.users.set(ctx.owner.id, { ...ctx.owner, active: false });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(token) })).statusCode).toBe(401);
    ctx.repository.users.set(ctx.owner.id, { ...ctx.owner, active: true });
    ctx.repository.sessions.set(session.id, { ...session, revoked_at: ctx.clock.now, revoked_reason: 'REVOKED_BY_OWNER' });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(token) })).statusCode).toBe(401);
    ctx.repository.sessions.set(session.id, { ...session, idle_expires_at: new Date(ctx.clock.now.getTime() - 1) });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(token) })).statusCode).toBe(401);
  });

  it('slides the idle expiry at most once per minute', async () => {
    const ctx = setup();
    const { token } = await signIn(ctx);
    const sessionId = [...ctx.repository.sessions.keys()][0]!;
    await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(token) });
    expect(ctx.repository.touches).toBe(0);
    ctx.clock.now = new Date(ctx.clock.now.getTime() + 61_000);
    await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(token) });
    await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(token) });
    expect(ctx.repository.touches).toBe(1);
    expect(ctx.repository.sessions.get(sessionId)!.idle_expires_at).toEqual(new Date(ctx.clock.now.getTime() + 30 * 60_000));
  });

  it('expires a session after 30 idle minutes', async () => {
    const ctx = setup();
    const { refresh } = await signIn(ctx);
    ctx.clock.now = new Date(ctx.clock.now.getTime() + 31 * 60_000);
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(refresh) });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe('SESSION_EXPIRED');
  });

  it('ends a session at the absolute maximum even when it stays active', async () => {
    const ctx = setup();
    let { refresh } = await signIn(ctx);
    for (let step = 0; step < 12 * 3; step += 1) {
      ctx.clock.now = new Date(ctx.clock.now.getTime() + 20 * 60_000);
      const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(refresh) });
      if (response.statusCode !== 200) {
        expect(step).toBe(35);
        expect(response.json().error).toBe('SESSION_EXPIRED');
        return;
      }
      refresh = refreshCookieOf(response.headers['set-cookie'])!;
    }
    expect.unreachable('session should have ended at 12 hours');
  });
});

describe('POST /api/auth/refresh', () => {
  it('rotates the refresh token and returns a fresh LoginResult', async () => {
    const ctx = setup();
    const first = await signIn(ctx);
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(first.refresh) });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ expires_in: 900, user: { id: ctx.owner.id } });
    const rotated = refreshCookieOf(response.headers['set-cookie']);
    expect(rotated).toBeDefined();
    expect(rotated).not.toBe(first.refresh);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(response.json().access_token) })).statusCode).toBe(200);
  });

  const refreshOnce = async (ctx: Ctx, refresh: string) => {
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(refresh) });
    return { response, refresh: refreshCookieOf(response.headers['set-cookie']) ?? '' };
  };
  const later = (ctx: Ctx, seconds: number) => { ctx.clock.now = new Date(ctx.clock.now.getTime() + seconds * 1000); };

  it('detects reuse of the previous token after the grace: revokes the session, audits, clears the cookie', async () => {
    const ctx = setup();
    const first = await signIn(ctx);
    const rotated = await refreshOnce(ctx, first.refresh);
    later(ctx, 30);
    const reuse = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(first.refresh) });
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().error).toBe('SESSION_EXPIRED');
    expect(String(reuse.headers['set-cookie'])).toContain('itp_refresh=; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=0');
    expect(ctx.repository.audit.filter(e => e.event_type === 'REFRESH_REUSE_DETECTED')).toHaveLength(1);
    expect([...ctx.repository.sessions.values()][0]!.revoked_reason).toBe('REFRESH_REUSE');
    expect((await refreshOnce(ctx, rotated.refresh)).response.statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(rotated.response.json().access_token) })).statusCode).toBe(401);
  });

  it('treats a token from several rotations ago as reuse (full rotation history)', async () => {
    const ctx = setup();
    const c0 = (await signIn(ctx)).refresh;
    later(ctx, 60);
    const c1 = await refreshOnce(ctx, c0);
    later(ctx, 60);
    const c2 = await refreshOnce(ctx, c1.refresh);
    later(ctx, 60);
    const c3 = await refreshOnce(ctx, c2.refresh);
    expect(c3.response.statusCode).toBe(200);
    later(ctx, 60);
    expect((await refreshOnce(ctx, c0)).response.statusCode).toBe(401);
    expect(ctx.repository.audit.filter(e => e.event_type === 'REFRESH_REUSE_DETECTED')).toHaveLength(1);
    expect((await refreshOnce(ctx, c3.refresh)).response.statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(c3.response.json().access_token) })).statusCode).toBe(401);
  });

  it('accepts a just-replaced token inside the grace (several tabs) and keeps the session valid', async () => {
    const ctx = setup();
    const first = await signIn(ctx);
    const tabA = await refreshOnce(ctx, first.refresh);
    later(ctx, 29);
    const tabB = await refreshOnce(ctx, first.refresh);
    expect(tabA.response.statusCode).toBe(200);
    expect(tabB.response.statusCode).toBe(200);
    expect(tabB.refresh).not.toBe(tabA.refresh);
    expect(ctx.repository.audit.some(e => e.event_type === 'REFRESH_REUSE_DETECTED')).toBe(false);
    expect(ctx.repository.audit.filter(e => e.event_type === 'REFRESH_GRACE_USED')).toEqual([expect.objectContaining({
      actor: expect.objectContaining({ userId: ctx.owner.id }), target_user_id: ctx.owner.id, details: expect.objectContaining({ token_age_seconds: 29 }),
    })]);
    for (const response of [tabA.response, tabB.response]) {
      expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(response.json().access_token) })).statusCode).toBe(200);
    }
    // tabA's cookie was replaced moments ago by tabB's refresh, so it is still inside the grace too.
    expect((await refreshOnce(ctx, tabA.refresh)).response.statusCode).toBe(200);
  });

  it('never revives a revoked session through a token inside the grace', async () => {
    const ctx = setup();
    const first = await signIn(ctx);
    const rotated = await refreshOnce(ctx, first.refresh);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/logout', headers: cookie(rotated.refresh) })).statusCode).toBe(204);
    expect((await refreshOnce(ctx, first.refresh)).response.statusCode).toBe(401);
  });

  it('with AUTH_REFRESH_GRACE_SECONDS=0 any earlier token is reuse at once', async () => {
    const context = identityApp({ ...testConfig, refreshGraceSeconds: 0 });
    apps.push(context.app);
    addUser(context.repository, passwordHash, { username: 'owner.one' });
    const ctx = { ...context, owner: [...context.repository.users.values()][0]! };
    const first = await signIn(ctx);
    expect((await refreshOnce(ctx, first.refresh)).response.statusCode).toBe(200);
    expect((await refreshOnce(ctx, first.refresh)).response.statusCode).toBe(401);
    expect(ctx.repository.audit.filter(e => e.event_type === 'REFRESH_REUSE_DETECTED')).toHaveLength(1);
  });

  it.each([undefined, 'itp_refresh=', 'itp_refresh=short', `itp_refresh=${'A'.repeat(43)}`])('answers 401 SESSION_EXPIRED for cookie %j', async header => {
    const ctx = setup();
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: header ? { cookie: header } : {} });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'SESSION_EXPIRED', message: expect.any(String) });
    expect(String(response.headers['set-cookie'])).toContain('Max-Age=0');
  });

  it('refuses refresh for a deactivated user', async () => {
    const ctx = setup();
    const { refresh } = await signIn(ctx);
    ctx.repository.users.set(ctx.owner.id, { ...ctx.owner, active: false });
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(refresh) })).statusCode).toBe(401);
  });
});

describe('POST /api/auth/logout', () => {
  it('revokes the session named by the cookie, audits LOGOUT and clears the cookie', async () => {
    const ctx = setup();
    const { token, refresh } = await signIn(ctx);
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/logout', headers: cookie(refresh) });
    expect(response.statusCode).toBe(204);
    expect(String(response.headers['set-cookie'])).toContain('Max-Age=0');
    expect(ctx.repository.audit.map(e => e.event_type)).toContain('LOGOUT');
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(token) })).statusCode).toBe(401);
  });

  it('revokes the session named by the access token alone', async () => {
    const ctx = setup();
    const { token, refresh } = await signIn(ctx);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/logout', headers: bearer(token) })).statusCode).toBe(204);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(refresh) })).statusCode).toBe(401);
  });

  it('never fails without or with unknown credentials', async () => {
    const ctx = setup();
    for (const headers of [{}, { cookie: 'itp_refresh=nonsense' }, { authorization: 'Bearer x.y.z' }]) {
      const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/logout', headers });
      expect(response.statusCode).toBe(204);
    }
    expect(ctx.repository.audit).toHaveLength(0);
  });
});

describe('POST /api/auth/change-password', () => {
  async function mustChangeUser(ctx: Ctx) {
    const user = addUser(ctx.repository, passwordHash, { username: 'new.keeper', role: 'STORE_KEEPER', must_change_password: true });
    return { user, ...(await signIn(ctx, 'new.keeper')) };
  }

  it('changes the password, clears must_change_password, returns fresh tokens and revokes other sessions', async () => {
    const ctx = setup();
    const { user, token } = await mustChangeUser(ctx);
    const other = await signIn(ctx, 'new.keeper');
    const response = await ctx.app.inject({
      method: 'POST', url: '/api/auth/change-password', headers: bearer(token),
      payload: { current_password: PASSWORD, new_password: 'brand-new-pass' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ expires_in: 900, user: { id: user.id, must_change_password: false } });
    expect(refreshCookieOf(response.headers['set-cookie'])).toBeDefined();
    const stored = ctx.repository.users.get(user.id)!;
    expect(stored.must_change_password).toBe(false);
    expect(stored.password_hash).not.toBe(passwordHash);
    expect(stored.password_changed_at).toEqual(ctx.clock.now);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(other.token) })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(response.json().access_token) })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(other.refresh) })).statusCode).toBe(401);
    expect(ctx.repository.audit.filter(e => e.event_type === 'PASSWORD_CHANGED')).toHaveLength(1);
    expect((await login(ctx, 'new.keeper', 'brand-new-pass')).statusCode).toBe(200);
    expect((await login(ctx, 'new.keeper', PASSWORD)).statusCode).toBe(401);
  });

  it.each([
    [{ current_password: PASSWORD, new_password: 'short' }, 400, 'PASSWORD_TOO_SHORT'],
    [{ current_password: PASSWORD, new_password: PASSWORD }, 400, 'PASSWORD_UNCHANGED'],
    [{ current_password: 'wrong-password', new_password: 'brand-new-pass' }, 401, 'INVALID_CREDENTIALS'],
    [{ current_password: PASSWORD }, 400, 'VALIDATION_ERROR'],
    [{ current_password: PASSWORD, new_password: 'x'.repeat(201) }, 400, 'VALIDATION_ERROR'],
  ])('rejects %j with %i %s', async (payload, status, code) => {
    const ctx = setup();
    const { token } = await mustChangeUser(ctx);
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/change-password', headers: bearer(token), payload });
    expect(response.statusCode).toBe(status);
    expect(response.json().error).toBe(code);
  });

  it('counts wrong current passwords toward lockout: the 5th locks, revokes every session and answers 423', async () => {
    const ctx = setup();
    const { user, token } = await mustChangeUser(ctx);
    const other = await signIn(ctx, 'new.keeper');
    const wrong = { current_password: 'wrong-password', new_password: 'brand-new-pass' };
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/change-password', headers: bearer(token), payload: wrong });
      expect(response.statusCode).toBe(401);
      expect(ctx.repository.users.get(user.id)!.failed_login_count).toBe(attempt);
    }
    const failedAudit = ctx.repository.audit.filter(e => e.event_type === 'LOGIN_FAILED');
    expect(failedAudit).toHaveLength(4);
    expect(failedAudit[0]).toMatchObject({ actor: { userId: user.id, role: 'STORE_KEEPER' }, target_user_id: user.id, details: { reason: 'WRONG_CURRENT_PASSWORD' } });

    const fifth = await ctx.app.inject({ method: 'POST', url: '/api/auth/change-password', headers: bearer(token), payload: wrong });
    const lockedUntil = new Date(ctx.clock.now.getTime() + 15 * 60_000);
    expect(fifth.statusCode).toBe(423);
    expect(fifth.json()).toEqual({ error: 'ACCOUNT_LOCKED', message: expect.any(String), locked_until: lockedUntil.toISOString() });
    expect(ctx.repository.users.get(user.id)).toMatchObject({ locked_until: lockedUntil, failed_login_count: 0 });
    expect(ctx.repository.audit.filter(e => e.event_type === 'ACCOUNT_LOCKED')).toHaveLength(1);
    expect([...ctx.repository.sessions.values()].filter(s => s.user_id === user.id).every(s => s.revoked_reason === 'ACCOUNT_LOCKED')).toBe(true);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(other.token) })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(other.refresh) })).statusCode).toBe(401);
    expect((await login(ctx, 'new.keeper')).statusCode).toBe(423);
  });

  it('gives the pre-change refresh token no grace: using it right after change-password revokes the session', async () => {
    const ctx = setup();
    const { token, refresh } = await mustChangeUser(ctx);
    const changed = await ctx.app.inject({
      method: 'POST', url: '/api/auth/change-password', headers: bearer(token),
      payload: { current_password: PASSWORD, new_password: 'brand-new-pass' },
    });
    expect(changed.statusCode).toBe(200);
    const reuse = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(refresh) });
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().error).toBe('SESSION_EXPIRED');
    expect([...ctx.repository.sessions.values()].filter(s => s.revoked_reason === 'REFRESH_REUSE')).toHaveLength(1);
    expect(ctx.repository.audit.filter(e => e.event_type === 'REFRESH_REUSE_DETECTED')).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ grace_allowed: false, token_age_seconds: 0 }) }),
    ]);
    expect(ctx.repository.audit.some(e => e.event_type === 'REFRESH_GRACE_USED')).toBe(false);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(changed.json().access_token) })).statusCode).toBe(401);
  });

  it('gives no grace to a token rotated shortly before a password change', async () => {
    const ctx = setup();
    const { token, refresh: c0 } = await mustChangeUser(ctx);
    const c1 = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(c0) });
    expect(c1.statusCode).toBe(200);
    ctx.clock.now = new Date(ctx.clock.now.getTime() + 5000);
    const changed = await ctx.app.inject({
      method: 'POST', url: '/api/auth/change-password', headers: bearer(token),
      payload: { current_password: PASSWORD, new_password: 'brand-new-pass' },
    });
    expect(changed.statusCode).toBe(200);
    ctx.clock.now = new Date(ctx.clock.now.getTime() + 5000);
    const reuse = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie(c0) });
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().error).toBe('SESSION_EXPIRED');
    expect([...ctx.repository.sessions.values()].filter(s => s.revoked_reason === 'REFRESH_REUSE')).toHaveLength(1);
    expect(ctx.repository.audit.filter(e => e.event_type === 'REFRESH_REUSE_DETECTED')).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ grace_allowed: false, token_age_seconds: 10 }) }),
    ]);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(changed.json().access_token) })).statusCode).toBe(401);
  });

  it('answers 423 while locked without checking the password or extending the lock', async () => {
    const ctx = setup();
    const { user, token } = await mustChangeUser(ctx);
    const lockedUntil = new Date(ctx.clock.now.getTime() + 5 * 60_000);
    ctx.repository.users.set(user.id, { ...ctx.repository.users.get(user.id)!, locked_until: lockedUntil, failed_login_count: 0 });
    for (const current of [PASSWORD, 'wrong-password']) {
      const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/change-password', headers: bearer(token), payload: { current_password: current, new_password: 'brand-new-pass' } });
      expect(response.statusCode).toBe(423);
      expect(response.json().locked_until).toBe(lockedUntil.toISOString());
    }
    expect(ctx.repository.users.get(user.id)).toMatchObject({ locked_until: lockedUntil, failed_login_count: 0, password_hash: passwordHash });
  });

  it('requires an access token', async () => {
    const ctx = setup();
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/change-password', payload: { current_password: PASSWORD, new_password: 'brand-new-pass' } });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe('UNAUTHENTICATED');
  });
});

describe('PASSWORD_CHANGE_REQUIRED gate', () => {
  it('blocks Inventory and user routes but not me/change-password/logout', async () => {
    const ctx = setup();
    addUser(ctx.repository, passwordHash, { username: 'temp.owner', must_change_password: true });
    const { token } = await signIn(ctx, 'temp.owner');
    for (const request of [
      { method: 'GET' as const, url: '/api/inventory/suppliers' },
      { method: 'POST' as const, url: '/api/inventory/items', payload: {} },
      { method: 'GET' as const, url: '/api/users' },
    ]) {
      const response = await ctx.app.inject({ ...request, headers: bearer(token) });
      expect(response.statusCode).toBe(403);
      expect(response.json().error).toBe('PASSWORD_CHANGE_REQUIRED');
    }
    expect(ctx.supplierRepository.list).not.toHaveBeenCalled();
    const me = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(token) });
    expect(me.statusCode).toBe(200);
    expect(me.json().must_change_password).toBe(true);

    const changed = await ctx.app.inject({
      method: 'POST', url: '/api/auth/change-password', headers: bearer(token),
      payload: { current_password: PASSWORD, new_password: 'brand-new-pass' },
    });
    expect(changed.statusCode).toBe(200);
    const fresh = changed.json().access_token as string;
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: bearer(fresh) })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/logout', headers: bearer(fresh) })).statusCode).toBe(204);
  });

  it('keeps Inventory permissions unchanged: Store Keeper 403 FORBIDDEN, no token 401', async () => {
    const ctx = setup();
    addUser(ctx.repository, passwordHash, { username: 'keeper', role: 'STORE_KEEPER' });
    const { token } = await signIn(ctx, 'keeper');
    const keeper = await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: bearer(token) });
    expect(keeper.statusCode).toBe(403);
    expect(keeper.json().error).toBe('FORBIDDEN');
    const anonymous = await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers' });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.json().error).toBe('UNAUTHENTICATED');
    const owner = await signIn(ctx);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: bearer(owner.token) })).statusCode).toBe(200);
  });

  it('reads role and branch from the database, not from the token', async () => {
    const ctx = setup();
    const { token } = await signIn(ctx);
    ctx.repository.users.set(ctx.owner.id, { ...ctx.owner, role: 'STORE_KEEPER' });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: bearer(token) })).statusCode).toBe(403);
  });
});
