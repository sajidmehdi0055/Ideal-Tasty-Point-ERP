import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashPassword, verifyPassword } from '../../src/identity/crypto/password.js';
import { createOwnerAccount } from '../../src/identity/application/user-service.js';
import type { Role } from '../../src/identity/domain/user.js';
import { addUser, identityApp, refreshCookieOf } from './helpers/identity-app.js';
import { InMemoryIdentityRepository } from './helpers/in-memory-identity-repository.js';

const PASSWORD = 'good-password-1';
let passwordHash: string;
const apps: FastifyInstance[] = [];

beforeAll(async () => { passwordHash = await hashPassword(PASSWORD); });
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

async function setup() {
  const context = identityApp();
  apps.push(context.app);
  const owner = addUser(context.repository, passwordHash, { username: 'owner.one', display_name: 'Zara Owner', branch_id: 'branch-7' });
  const tokenFor = async (username: string) => {
    const response = await context.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: PASSWORD } });
    expect(response.statusCode).toBe(200);
    return { authorization: `Bearer ${response.json().access_token}` };
  };
  return { ...context, owner, ownerAuth: await tokenFor('owner.one'), tokenFor };
}

const newUser = { username: 'Store.Keeper', display_name: '  Ali Keeper ', role: 'STORE_KEEPER', temporary_password: 'temp-pass-1' };
const missingId = '00000000-0000-4000-8000-000000000000';

describe('Owner-only access to /api/users', () => {
  it.each(['MANAGER', 'STORE_KEEPER'] as Role[])('answers 403 FORBIDDEN to %s on every endpoint', async role => {
    const ctx = await setup();
    const other = addUser(ctx.repository, passwordHash, { username: 'not.owner', role });
    const headers = await ctx.tokenFor('not.owner');
    for (const request of [
      { method: 'GET' as const, url: '/api/users' },
      { method: 'POST' as const, url: '/api/users', payload: newUser },
      { method: 'PATCH' as const, url: `/api/users/${other.id}`, payload: { display_name: 'X' } },
      { method: 'POST' as const, url: `/api/users/${other.id}/reset-password`, payload: { temporary_password: 'temp-pass-1' } },
      { method: 'POST' as const, url: `/api/users/${other.id}/revoke-sessions` },
    ]) {
      const response = await ctx.app.inject({ ...request, headers });
      expect(response.statusCode).toBe(403);
      expect(response.json().error).toBe('FORBIDDEN');
    }
  });

  it('answers 401 UNAUTHENTICATED without a token', async () => {
    const ctx = await setup();
    const response = await ctx.app.inject({ method: 'GET', url: '/api/users' });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe('UNAUTHENTICATED');
  });
});

describe('GET /api/users', () => {
  it('lists UserSummary sorted by display_name without password data', async () => {
    const ctx = await setup();
    addUser(ctx.repository, passwordHash, { username: 'm.one', display_name: 'Bilal', role: 'MANAGER', locked_until: new Date('2030-01-01T00:00:00Z') });
    addUser(ctx.repository, passwordHash, { username: 'k.one', display_name: 'Asif', role: 'STORE_KEEPER', locked_until: new Date('2020-01-01T00:00:00Z') });
    const response = await ctx.app.inject({ method: 'GET', url: '/api/users', headers: ctx.ownerAuth });
    expect(response.statusCode).toBe(200);
    const users = response.json();
    expect(users.map((u: { display_name: string }) => u.display_name)).toEqual(['Asif', 'Bilal', 'Zara Owner']);
    expect(Object.keys(users[0]).sort()).toEqual(['active', 'branch_id', 'created_at', 'custom_role', 'display_name', 'id', 'kitchen_location', 'last_login_at', 'locked_until', 'must_change_password', 'pos_department', 'role', 'updated_at', 'username']);
    expect(users[0].locked_until).toBeNull();
    expect(users[1].locked_until).toBe('2030-01-01T00:00:00.000Z');
    expect(users[2].last_login_at).not.toBeNull();
    expect(response.body).not.toContain('scrypt');
  });
});

describe('POST /api/users', () => {
  it('creates a user that must change the password, in the Owner\'s branch by default, and audits USER_CREATED', async () => {
    const ctx = await setup();
    const response = await ctx.app.inject({ method: 'POST', url: '/api/users', headers: ctx.ownerAuth, payload: newUser });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body).toMatchObject({ username: 'store.keeper', display_name: 'Ali Keeper', role: 'STORE_KEEPER', branch_id: 'branch-7', must_change_password: true, active: true, locked_until: null, last_login_at: null });
    const stored = ctx.repository.users.get(body.id)!;
    expect(stored.password_hash).not.toContain('temp-pass-1');
    expect(await verifyPassword('temp-pass-1', stored.password_hash)).toBe(true);
    const audit = ctx.repository.audit.find(e => e.event_type === 'USER_CREATED')!;
    expect(audit).toMatchObject({ actor: { userId: ctx.owner.id, role: 'OWNER', branchId: 'branch-7' }, target_user_id: body.id });
    expect(JSON.stringify(audit)).not.toContain('temp-pass-1');
  });

  it('accepts an explicit branch_id', async () => {
    const ctx = await setup();
    const response = await ctx.app.inject({ method: 'POST', url: '/api/users', headers: ctx.ownerAuth, payload: { ...newUser, branch_id: 'branch-2' } });
    expect(response.json().branch_id).toBe('branch-2');
  });

  it('answers 409 USERNAME_TAKEN case-insensitively', async () => {
    const ctx = await setup();
    const response = await ctx.app.inject({ method: 'POST', url: '/api/users', headers: ctx.ownerAuth, payload: { ...newUser, username: 'OWNER.ONE' } });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('USERNAME_TAKEN');
  });

  it.each([
    [{ ...newUser, temporary_password: 'short' }, 'PASSWORD_TOO_SHORT'],
    [{ ...newUser, temporary_password: 'x'.repeat(201) }, 'VALIDATION_ERROR'],
    [{ ...newUser, username: 'ab' }, 'VALIDATION_ERROR'],
    [{ ...newUser, username: 'has space' }, 'VALIDATION_ERROR'],
    [{ ...newUser, username: 'x'.repeat(51) }, 'VALIDATION_ERROR'],
    [{ ...newUser, display_name: '   ' }, 'VALIDATION_ERROR'],
    [{ ...newUser, display_name: 'x'.repeat(101) }, 'VALIDATION_ERROR'],
    [{ ...newUser, role: 'ADMIN' }, 'VALIDATION_ERROR'],
    [{ ...newUser, branch_id: ' ' }, 'VALIDATION_ERROR'],
    [{ ...newUser, active: false }, 'VALIDATION_ERROR'],
    [{ ...newUser, password_hash: 'scrypt$x' }, 'VALIDATION_ERROR'],
  ])('answers 400 for %j', async (payload, code) => {
    const ctx = await setup();
    const response = await ctx.app.inject({ method: 'POST', url: '/api/users', headers: ctx.ownerAuth, payload });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe(code);
    expect(ctx.repository.users.size).toBe(1);
  });
});

describe('PATCH /api/users/:id', () => {
  it('edits display_name and role and audits USER_UPDATED with before/after', async () => {
    const ctx = await setup();
    const manager = addUser(ctx.repository, passwordHash, { username: 'manager', display_name: 'Old', role: 'MANAGER' });
    const response = await ctx.app.inject({ method: 'PATCH', url: `/api/users/${manager.id}`, headers: ctx.ownerAuth, payload: { display_name: 'New Name', role: 'OWNER' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ display_name: 'New Name', role: 'OWNER', active: true });
    const audit = ctx.repository.audit.find(e => e.event_type === 'USER_UPDATED')!;
    expect(audit.details).toMatchObject({ before: { display_name: 'Old', role: 'MANAGER' }, after: { display_name: 'New Name', role: 'OWNER' } });
  });

  it('deactivation revokes every session of that user at once', async () => {
    const ctx = await setup();
    const keeper = addUser(ctx.repository, passwordHash, { username: 'keeper', role: 'STORE_KEEPER' });
    const keeperAuth = await ctx.tokenFor('keeper');
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: keeperAuth })).statusCode).toBe(200);
    const response = await ctx.app.inject({ method: 'PATCH', url: `/api/users/${keeper.id}`, headers: ctx.ownerAuth, payload: { active: false } });
    expect(response.statusCode).toBe(200);
    expect(response.json().active).toBe(false);
    expect([...ctx.repository.sessions.values()].filter(s => s.user_id === keeper.id).every(s => s.revoked_reason === 'USER_DEACTIVATED')).toBe(true);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: keeperAuth })).statusCode).toBe(401);
  });

  it.each([{ role: 'MANAGER' }, { active: false }])('answers 409 CANNOT_CHANGE_SELF for %j', async payload => {
    const ctx = await setup();
    addUser(ctx.repository, passwordHash, { username: 'owner.two' });
    const response = await ctx.app.inject({ method: 'PATCH', url: `/api/users/${ctx.owner.id}`, headers: ctx.ownerAuth, payload });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('CANNOT_CHANGE_SELF');
  });

  it('lets an Owner rename themselves and resend unchanged role/active', async () => {
    const ctx = await setup();
    const response = await ctx.app.inject({ method: 'PATCH', url: `/api/users/${ctx.owner.id}`, headers: ctx.ownerAuth, payload: { display_name: 'Me', role: 'OWNER', active: true } });
    expect(response.statusCode).toBe(200);
    expect(response.json().display_name).toBe('Me');
  });

  it('answers 409 LAST_OWNER when the change would leave no active Owner (concurrent change)', async () => {
    const ctx = await setup();
    const second = addUser(ctx.repository, passwordHash, { username: 'owner.two' });
    const original = ctx.repository.transaction.bind(ctx.repository);
    // After the request was authorised, owner.one is deactivated elsewhere, so owner.two is the last active Owner.
    ctx.repository.transaction = async work => {
      ctx.repository.users.set(ctx.owner.id, { ...ctx.repository.users.get(ctx.owner.id)!, active: false });
      return original(work);
    };
    for (const payload of [{ active: false }, { role: 'MANAGER' }]) {
      ctx.repository.users.set(ctx.owner.id, { ...ctx.repository.users.get(ctx.owner.id)!, active: true });
      const response = await ctx.app.inject({ method: 'PATCH', url: `/api/users/${second.id}`, headers: ctx.ownerAuth, payload });
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe('LAST_OWNER');
    }
    expect(ctx.repository.users.get(second.id)).toMatchObject({ active: true, role: 'OWNER' });
    expect(ctx.repository.audit.some(e => e.event_type === 'USER_UPDATED')).toBe(false);
  });

  it('answers 404 USER_NOT_FOUND and 400 for a malformed id or empty body', async () => {
    const ctx = await setup();
    const missing = await ctx.app.inject({ method: 'PATCH', url: `/api/users/${missingId}`, headers: ctx.ownerAuth, payload: { display_name: 'X' } });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error).toBe('USER_NOT_FOUND');
    expect((await ctx.app.inject({ method: 'PATCH', url: '/api/users/not-a-uuid', headers: ctx.ownerAuth, payload: { display_name: 'X' } })).statusCode).toBe(400);
    expect((await ctx.app.inject({ method: 'PATCH', url: `/api/users/${ctx.owner.id}`, headers: ctx.ownerAuth, payload: {} })).statusCode).toBe(400);
    expect((await ctx.app.inject({ method: 'PATCH', url: `/api/users/${ctx.owner.id}`, headers: ctx.ownerAuth, payload: { username: 'x.y.z' } })).statusCode).toBe(400);
  });
});

describe('LAST_OWNER rule (service level)', () => {
  it('refuses to deactivate or demote the only other active Owner when the actor is not an active Owner row', async () => {
    const { planUserUpdate } = await import('../../src/identity/domain/user-rules.js');
    const now = new Date();
    const target = {
      id: 'target', username: 'owner.two', display_name: 'Two', role: 'OWNER' as const, branch_id: 'b',
      kitchen_location_id: null, kitchen_location_name: null, pos_department_id: null, pos_department_name: null, custom_role_id: null, custom_role_name: null, password_hash: 'h',
      must_change_password: false, active: true, failed_login_count: 0, locked_until: null, last_login_at: null,
      password_changed_at: null, created_at: now, updated_at: now,
    };
    for (const patch of [{ active: false }, { role: 'MANAGER' as const }]) {
      expect(() => planUserUpdate('actor', target, patch, ['target'])).toThrow(expect.objectContaining({ code: 'LAST_OWNER', status: 409 }));
      expect(planUserUpdate('actor', target, patch, ['actor', 'target'])).toEqual(patch);
    }
    expect(planUserUpdate('actor', { ...target, active: false }, { role: 'MANAGER' }, ['actor'])).toEqual({ role: 'MANAGER' });
  });
});

describe('POST /api/users/:id/reset-password', () => {
  it('sets a temporary password, clears lock and failed count, forces a change and revokes sessions', async () => {
    const ctx = await setup();
    const keeper = addUser(ctx.repository, passwordHash, { username: 'keeper', role: 'STORE_KEEPER' });
    const keeperAuth = await ctx.tokenFor('keeper');
    ctx.repository.users.set(keeper.id, { ...ctx.repository.users.get(keeper.id)!, failed_login_count: 3, locked_until: new Date('2030-01-01T00:00:00Z') });
    const response = await ctx.app.inject({ method: 'POST', url: `/api/users/${keeper.id}/reset-password`, headers: ctx.ownerAuth, payload: { temporary_password: 'temporary-1' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id: keeper.id, must_change_password: true, locked_until: null });
    expect(ctx.repository.users.get(keeper.id)).toMatchObject({ failed_login_count: 0, locked_until: null, must_change_password: true });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: keeperAuth })).statusCode).toBe(401);
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'keeper', password: 'temporary-1' } });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.must_change_password).toBe(true);
    expect(ctx.repository.audit.find(e => e.event_type === 'PASSWORD_RESET')).toMatchObject({ actor: { userId: ctx.owner.id }, target_user_id: keeper.id });
  });

  it('answers 409 CANNOT_RESET_SELF for the Owner\'s own account and changes nothing', async () => {
    const ctx = await setup();
    const before = ctx.repository.users.get(ctx.owner.id)!;
    const response = await ctx.app.inject({ method: 'POST', url: `/api/users/${ctx.owner.id}/reset-password`, headers: ctx.ownerAuth, payload: { temporary_password: 'temporary-1' } });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('CANNOT_RESET_SELF');
    expect(ctx.repository.users.get(ctx.owner.id)).toEqual(before);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: ctx.ownerAuth })).statusCode).toBe(200);
    expect(ctx.repository.audit.some(e => e.event_type === 'PASSWORD_RESET')).toBe(false);
  });

  it('answers 400 PASSWORD_TOO_SHORT and 404 USER_NOT_FOUND', async () => {
    const ctx = await setup();
    const other = addUser(ctx.repository, passwordHash, { username: 'other.user', role: 'MANAGER' });
    const short = await ctx.app.inject({ method: 'POST', url: `/api/users/${other.id}/reset-password`, headers: ctx.ownerAuth, payload: { temporary_password: 'abc' } });
    expect(short.statusCode).toBe(400);
    expect(short.json().error).toBe('PASSWORD_TOO_SHORT');
    const missing = await ctx.app.inject({ method: 'POST', url: `/api/users/${missingId}/reset-password`, headers: ctx.ownerAuth, payload: { temporary_password: 'temporary-1' } });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error).toBe('USER_NOT_FOUND');
  });
});

describe('POST /api/users/:id/revoke-sessions', () => {
  it('revokes all sessions of the user and answers 204', async () => {
    const ctx = await setup();
    addUser(ctx.repository, passwordHash, { username: 'keeper', role: 'STORE_KEEPER' });
    const keeper = [...ctx.repository.users.values()].find(u => u.username === 'keeper')!;
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'keeper', password: PASSWORD } });
    const refresh = refreshCookieOf(login.headers['set-cookie'])!;
    const response = await ctx.app.inject({ method: 'POST', url: `/api/users/${keeper.id}/revoke-sessions`, headers: ctx.ownerAuth });
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: `itp_refresh=${refresh}` } })).statusCode).toBe(401);
    expect(ctx.repository.audit.find(e => e.event_type === 'SESSIONS_REVOKED')).toMatchObject({ details: { sessions_revoked: 1 } });
  });

  it('answers 404 for an unknown user', async () => {
    const ctx = await setup();
    const response = await ctx.app.inject({ method: 'POST', url: `/api/users/${missingId}/revoke-sessions`, headers: ctx.ownerAuth });
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe('USER_NOT_FOUND');
  });
});

describe('GET /api/users/sessions (Mahir 7.3)', () => {
  it('Owner only; the logins of everyone by name, the current one first and marked; never stored', async () => {
    const ctx = await setup();
    addUser(ctx.repository, passwordHash, { username: 'manager.one', display_name: 'Bilal', role: 'MANAGER' });
    const manager = await ctx.tokenFor('manager.one');
    ctx.clock.now = new Date(ctx.clock.now.getTime() + 60_000);
    await ctx.tokenFor('owner.one');
    expect((await ctx.app.inject({ method: 'GET', url: '/api/users/sessions' })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/users/sessions', headers: manager })).statusCode).toBe(403);
    const response = await ctx.app.inject({ method: 'GET', url: '/api/users/sessions', headers: ctx.ownerAuth });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const { sessions } = response.json() as { sessions: { user: { display_name: string }; current: boolean }[] };
    expect(sessions.map(row => [row.user.display_name, row.current])).toEqual([['Bilal', false], ['Zara Owner', true], ['Zara Owner', false]]);
    expect(response.body).not.toMatch(/hash|token|password/i);
  });
});

describe('createOwnerAccount (npm run user:create-owner)', () => {
  it('creates an active Owner without a forced password change and audits source cli', async () => {
    const repository = new InMemoryIdentityRepository();
    const owner = await createOwnerAccount(repository, { username: 'First.Owner', display_name: 'First', branch_id: 'branch-main', password: 'owner-password' }, 8, new Date());
    expect(owner).toMatchObject({ username: 'first.owner', role: 'OWNER', active: true, must_change_password: false, branch_id: 'branch-main' });
    expect(owner.password_changed_at).not.toBeNull();
    expect(repository.audit).toEqual([expect.objectContaining({ event_type: 'USER_CREATED', actor: null, target_user_id: owner.id, details: expect.objectContaining({ source: 'cli' }) })]);
    expect(JSON.stringify(repository.audit)).not.toContain('owner-password');
  });

  it('refuses an existing username and a short password', async () => {
    const repository = new InMemoryIdentityRepository();
    const input = { username: 'first.owner', display_name: 'First', branch_id: 'branch-main', password: 'owner-password' };
    await createOwnerAccount(repository, input, 8, new Date());
    await expect(createOwnerAccount(repository, { ...input, username: 'FIRST.OWNER' }, 8, new Date())).rejects.toMatchObject({ code: 'USERNAME_TAKEN' });
    await expect(createOwnerAccount(repository, { ...input, username: 'other', password: 'short' }, 8, new Date())).rejects.toMatchObject({ code: 'PASSWORD_TOO_SHORT' });
    expect(repository.users.size).toBe(1);
  });
});
