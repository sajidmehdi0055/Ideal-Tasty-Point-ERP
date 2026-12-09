import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { IdentityConfig } from '../../src/identity/config.js';
import { createOwnerAccount, UserService } from '../../src/identity/application/user-service.js';
import { PgIdentityRepository } from '../../src/identity/persistence/pg-identity-repository.js';
import { PgItemRepository } from '../../src/inventory/persistence/pg-item-repository.js';
import { PgUomRepository } from '../../src/inventory/persistence/pg-uom-repository.js';
import { PgBrandRepository } from '../../src/inventory/persistence/pg-brand-repository.js';
import { PgPackVariantRepository } from '../../src/inventory/persistence/pg-pack-variant-repository.js';
import { PgSupplierRepository } from '../../src/inventory/persistence/pg-supplier-repository.js';
import { PgPurchaseRecordRepository } from '../../src/inventory/persistence/pg-purchase-record-repository.js';
import { PgStockLocationRepository } from '../../src/inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from '../../src/inventory/persistence/pg-stock-repository.js';
import { PgGoodsReceiptRepository } from '../../src/inventory/persistence/pg-goods-receipt-repository.js';
import { PgPurchaseOrderRepository } from '../../src/inventory/persistence/pg-purchase-order-repository.js';
import { PgStockTransferRepository } from '../../src/inventory/persistence/pg-stock-transfer-repository.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const OWNER_PASSWORD = 'first-owner-password';
const TEMP_PASSWORD = 'temporary-password';
const NEW_PASSWORD = 'my-own-new-password';
const config: IdentityConfig = {
  jwtSecret: `integration-${randomUUID()}-secret`, passwordMinLength: 8, lockoutThreshold: 5, lockoutMinutes: 15,
  accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
};

describe('Identity 1A: users, login, sessions (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `identity_test_${suffix}`;
  const role = `identity_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 12 });
  const identityRepository = new PgIdentityRepository(runtime);
  // Only ever moves forward, to step past the refresh grace without sleeping.
  let clockOffsetMs = 0;
  const advance = (seconds: number) => { clockOffsetMs += seconds * 1000; };
  const app = buildApp({
    repository: new PgItemRepository(runtime), uomRepository: new PgUomRepository(runtime), brandRepository: new PgBrandRepository(runtime),
    packVariantRepository: new PgPackVariantRepository(runtime), supplierRepository: new PgSupplierRepository(runtime),
    purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: new PgStockLocationRepository(runtime),
    stockRepository: new PgStockRepository(runtime), goodsReceiptRepository: new PgGoodsReceiptRepository(runtime),
    purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: new PgStockTransferRepository(runtime),
    identity: { repository: identityRepository, config, clock: () => new Date(Date.now() + clockOffsetMs) },
  });
  let ownerId: string;
  const plainPasswords = new Set([OWNER_PASSWORD, TEMP_PASSWORD, NEW_PASSWORD]);
  const issuedRefreshTokens = new Set<string>();

  const login = async (username: string, password: string) => {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password }, headers: { 'user-agent': 'integration-test' } });
    const refresh = /^itp_refresh=([^;]+)/.exec(String(response.headers['set-cookie'] ?? ''))?.[1];
    if (refresh) issuedRefreshTokens.add(refresh);
    return { response, token: response.statusCode === 200 ? response.json().access_token as string : '', refresh: refresh ?? '' };
  };
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const refreshWith = async (refresh: string) => {
    const response = await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: `itp_refresh=${refresh}` } });
    const next = /^itp_refresh=([^;]+)/.exec(String(response.headers['set-cookie'] ?? ''))?.[1];
    if (next) issuedRefreshTokens.add(next);
    return { response, refresh: next ?? '' };
  };
  const ownerAuth = async () => bearer((await login('first.owner', OWNER_PASSWORD)).token);
  const createUser = async (username: string, userRole: string) => {
    const response = await app.inject({
      method: 'POST', url: '/api/users', headers: await ownerAuth(),
      payload: { username, display_name: `User ${username}`, role: userRole, temporary_password: TEMP_PASSWORD },
    });
    expect(response.statusCode).toBe(201);
    return response.json() as { id: string; username: string };
  };
  /** Logs a new user in and replaces the temporary password, so it can use the Inventory API. */
  const activeUser = async (username: string, userRole: string) => {
    const user = await createUser(username, userRole);
    const first = await login(username, TEMP_PASSWORD);
    const changed = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: bearer(first.token), payload: { current_password: TEMP_PASSWORD, new_password: NEW_PASSWORD } });
    expect(changed.statusCode).toBe(200);
    return { ...user, token: changed.json().access_token as string };
  };
  const auditOf = async (userId: string, eventType: string) =>
    (await admin.query('SELECT * FROM identity_audit WHERE target_user_id = $1 AND event_type = $2 ORDER BY occurred_at', [userId, eventType])).rows;

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    // The CLI path: `npm run user:create-owner` uses the migration-owner connection.
    const owner = await createOwnerAccount(new PgIdentityRepository(admin), {
      username: 'First.Owner', display_name: 'First Owner', branch_id: 'branch-main', password: OWNER_PASSWORD,
    }, 8, new Date());
    ownerId = owner.id;
  });

  afterAll(async () => { await app.close(); await runtime.end(); await admin.end(); });

  it('the CLI-created Owner is active, needs no password change and is audited with source cli', async () => {
    const row = (await admin.query('SELECT * FROM app_user WHERE id = $1', [ownerId])).rows[0];
    expect(row).toMatchObject({ username: 'first.owner', role: 'OWNER', active: true, must_change_password: false, branch_id: 'branch-main' });
    const audit = await auditOf(ownerId, 'USER_CREATED');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_user_id: null, actor_role: null, actor_branch_id: null, details: expect.objectContaining({ source: 'cli' }) });
    await expect(createOwnerAccount(new PgIdentityRepository(admin), {
      username: 'first.owner', display_name: 'Again', branch_id: 'branch-main', password: OWNER_PASSWORD,
    }, 8, new Date())).rejects.toMatchObject({ code: 'USERNAME_TAKEN' });
  });

  it('full flow: login -> me -> Inventory call -> refresh rotation -> reuse detection revokes the session -> logout', async () => {
    const first = await login('FIRST.OWNER', OWNER_PASSWORD);
    expect(first.response.statusCode).toBe(200);
    expect(first.response.json().user).toMatchObject({ id: ownerId, role: 'OWNER', must_change_password: false });

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(first.token) });
    expect(me.statusCode).toBe(200);
    expect(me.json().username).toBe('first.owner');

    const supplier = await app.inject({ method: 'POST', url: '/api/inventory/suppliers', headers: bearer(first.token), payload: { name: `Identity Supplier ${suffix}`, type: 'CASH' } });
    expect(supplier.statusCode).toBe(201);
    const supplierAudit = (await admin.query('SELECT actor_id, actor_role, branch_id FROM supplier_audit WHERE supplier_id = $1', [supplier.json().id])).rows[0];
    expect(supplierAudit).toEqual({ actor_id: ownerId, actor_role: 'OWNER', branch_id: 'branch-main' });

    const rotated = await refreshWith(first.refresh);
    expect(rotated.response.statusCode).toBe(200);
    expect(rotated.refresh).not.toBe(first.refresh);
    const sessionId = (await admin.query('SELECT id FROM user_session WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [ownerId])).rows[0].id;

    advance(31);
    const reuse = await refreshWith(first.refresh);
    expect(reuse.response.statusCode).toBe(401);
    expect(reuse.response.json().error).toBe('SESSION_EXPIRED');
    expect(String(reuse.response.headers['set-cookie'])).toContain('Max-Age=0');
    const revoked = (await admin.query('SELECT revoked_at, revoked_reason FROM user_session WHERE id = $1', [sessionId])).rows[0];
    expect(revoked.revoked_reason).toBe('REFRESH_REUSE');
    expect(await auditOf(ownerId, 'REFRESH_REUSE_DETECTED')).toHaveLength(1);
    expect((await refreshWith(rotated.refresh)).response.statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(rotated.response.json().access_token) })).statusCode).toBe(401);

    const second = await login('first.owner', OWNER_PASSWORD);
    const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...bearer(second.token), cookie: `itp_refresh=${second.refresh}` } });
    expect(logout.statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(second.token) })).statusCode).toBe(401);
    expect((await refreshWith(second.refresh)).response.statusCode).toBe(401);
    expect((await auditOf(ownerId, 'LOGOUT')).length).toBeGreaterThanOrEqual(1);
    expect((await auditOf(ownerId, 'LOGIN_SUCCEEDED')).length).toBeGreaterThanOrEqual(2);
  });

  it('locks after the threshold, answers 423 without extending the lock, and an Owner reset clears it', async () => {
    const keeper = await activeUser('lock.keeper', 'STORE_KEEPER');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await login('lock.keeper', 'wrong-password')).response.statusCode).toBe(401);
    }
    const locked = (await admin.query('SELECT failed_login_count, locked_until FROM app_user WHERE id = $1', [keeper.id])).rows[0];
    expect(locked.locked_until).not.toBeNull();
    expect(await auditOf(keeper.id, 'ACCOUNT_LOCKED')).toHaveLength(1);

    const whileLocked = await login('lock.keeper', NEW_PASSWORD);
    expect(whileLocked.response.statusCode).toBe(423);
    expect(whileLocked.response.json()).toMatchObject({ error: 'ACCOUNT_LOCKED', locked_until: locked.locked_until.toISOString() });
    const after = (await admin.query('SELECT locked_until FROM app_user WHERE id = $1', [keeper.id])).rows[0];
    expect(after.locked_until).toEqual(locked.locked_until);

    const reset = await app.inject({ method: 'POST', url: `/api/users/${keeper.id}/reset-password`, headers: await ownerAuth(), payload: { temporary_password: TEMP_PASSWORD } });
    expect(reset.statusCode).toBe(200);
    expect(reset.json()).toMatchObject({ locked_until: null, must_change_password: true });
    const cleared = (await admin.query('SELECT failed_login_count, locked_until, must_change_password FROM app_user WHERE id = $1', [keeper.id])).rows[0];
    expect(cleared).toEqual({ failed_login_count: 0, locked_until: null, must_change_password: true });
    expect(await auditOf(keeper.id, 'PASSWORD_RESET')).toHaveLength(1);
    const relogin = await login('lock.keeper', TEMP_PASSWORD);
    expect(relogin.response.statusCode).toBe(200);
    expect(relogin.response.json().user.must_change_password).toBe(true);
  });

  it('concurrent wrong-password logins never lose an increment and lock exactly once', async () => {
    const user = await activeUser('race.keeper', 'STORE_KEEPER');
    const nul = await login('race\u0000keeper', 'wrong-password');
    expect(nul.response.statusCode).toBe(401);
    expect(nul.response.json().error).toBe('INVALID_CREDENTIALS');
    const four = await Promise.all(Array.from({ length: 4 }, () => login('race.keeper', 'wrong-password')));
    expect(four.map(r => r.response.statusCode)).toEqual([401, 401, 401, 401]);
    expect((await admin.query('SELECT failed_login_count FROM app_user WHERE id = $1', [user.id])).rows[0].failed_login_count).toBe(4);

    const burst = await Promise.all(Array.from({ length: 6 }, () => login('race.keeper', 'wrong-password')));
    expect(burst.every(r => [401, 423].includes(r.response.statusCode))).toBe(true);
    expect(await auditOf(user.id, 'ACCOUNT_LOCKED')).toHaveLength(1);
    expect((await admin.query('SELECT locked_until FROM app_user WHERE id = $1', [user.id])).rows[0].locked_until).not.toBeNull();
    expect(await auditOf(user.id, 'LOGIN_FAILED')).toHaveLength(10);
    const malformed = (await admin.query(`SELECT * FROM identity_audit WHERE event_type = 'LOGIN_FAILED' AND details->>'username_format_invalid' = 'true'`)).rows;
    expect(malformed.length).toBeGreaterThanOrEqual(1);
    expect(malformed.every(r => r.username_attempted === null)).toBe(true);
  });

  it('deactivation cuts access immediately for an existing token and refresh cookie', async () => {
    const manager = await activeUser('cut.manager', 'MANAGER');
    const session = await login('cut.manager', NEW_PASSWORD);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: bearer(session.token) })).statusCode).toBe(200);

    const deactivate = await app.inject({ method: 'PATCH', url: `/api/users/${manager.id}`, headers: await ownerAuth(), payload: { active: false } });
    expect(deactivate.statusCode).toBe(200);
    expect(deactivate.json().active).toBe(false);

    const blocked = await app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: bearer(session.token) });
    expect(blocked.statusCode).toBe(401);
    expect(blocked.json().error).toBe('UNAUTHENTICATED');
    expect((await refreshWith(session.refresh)).response.statusCode).toBe(401);
    expect((await login('cut.manager', NEW_PASSWORD)).response.statusCode).toBe(401);
    const open = (await admin.query('SELECT count(*)::int AS n FROM user_session WHERE user_id = $1 AND revoked_at IS NULL', [manager.id])).rows[0].n;
    expect(open).toBe(0);
    expect((await auditOf(manager.id, 'USER_UPDATED')).at(-1).details).toMatchObject({ before: { active: true }, after: { active: false } });
  });

  it('must_change_password: Inventory answers 403 until the password is changed', async () => {
    await createUser('gate.manager', 'MANAGER');
    const first = await login('gate.manager', TEMP_PASSWORD);
    expect(first.response.json().user.must_change_password).toBe(true);
    const gated = await app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: bearer(first.token) });
    expect(gated.statusCode).toBe(403);
    expect(gated.json().error).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(first.token) })).statusCode).toBe(200);
    const changed = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: bearer(first.token), payload: { current_password: TEMP_PASSWORD, new_password: NEW_PASSWORD } });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().user.must_change_password).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: bearer(changed.json().access_token) })).statusCode).toBe(200);
  });

  it('LAST_OWNER: the last active Owner can never be removed, also under concurrent demotions', async () => {
    const second = await activeUser('second.owner', 'OWNER');
    const users = new UserService(identityRepository, config, () => new Date());
    const meta = { ip: null, userAgent: null };
    const firstAuth = await ownerAuth();
    const secondAuth = bearer((await login('second.owner', NEW_PASSWORD)).token);

    // Each Owner tries to deactivate the other at the same moment.
    const [a, b] = await Promise.all([
      app.inject({ method: 'PATCH', url: `/api/users/${second.id}`, headers: firstAuth, payload: { active: false } }),
      app.inject({ method: 'PATCH', url: `/api/users/${ownerId}`, headers: secondAuth, payload: { active: false } }),
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes[0]).toBe(200);
    expect([401, 409]).toContain(codes[1]);
    const activeOwners = (await admin.query(`SELECT id FROM app_user WHERE role = 'OWNER' AND active`)).rows;
    expect(activeOwners).toHaveLength(1);

    // A stale Owner context (already deactivated) cannot remove the remaining Owner.
    const survivor = activeOwners[0].id as string;
    const loser = survivor === ownerId ? second.id : ownerId;
    await expect(users.update(withRoleDefaults({ userId: loser, role: 'OWNER', branchId: 'branch-main' }), survivor, { active: false }, meta))
      .rejects.toMatchObject({ code: 'LAST_OWNER', status: 409 });
    await expect(users.update(withRoleDefaults({ userId: loser, role: 'OWNER', branchId: 'branch-main' }), survivor, { role: 'MANAGER' }, meta))
      .rejects.toMatchObject({ code: 'LAST_OWNER', status: 409 });

    // Restore the first Owner for the remaining tests.
    if (survivor !== ownerId) {
      const restore = await app.inject({ method: 'PATCH', url: `/api/users/${ownerId}`, headers: bearer((await login('second.owner', NEW_PASSWORD)).token), payload: { active: true } });
      expect(restore.statusCode).toBe(200);
    }
    const self = await app.inject({ method: 'PATCH', url: `/api/users/${ownerId}`, headers: await ownerAuth(), payload: { role: 'MANAGER' } });
    expect(self.statusCode).toBe(409);
    expect(self.json().error).toBe('CANNOT_CHANGE_SELF');
  });

  it('USERNAME_TAKEN is enforced by the database for concurrent creates', async () => {
    const headers = await ownerAuth();
    const results = await Promise.all(['dup.user', 'DUP.USER', 'Dup.User'].map(username => app.inject({
      method: 'POST', url: '/api/users', headers, payload: { username, display_name: 'Dup', role: 'MANAGER', temporary_password: TEMP_PASSWORD },
    })));
    expect(results.map(r => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect(results.filter(r => r.statusCode === 409).every(r => r.json().error === 'USERNAME_TAKEN')).toBe(true);
  });

  it('parallel refreshes with one cookie (several tabs) both succeed and the session stays valid', async () => {
    const first = await login('first.owner', OWNER_PASSWORD);
    const [tabA, tabB] = await Promise.all([refreshWith(first.refresh), refreshWith(first.refresh)]);
    expect([tabA.response.statusCode, tabB.response.statusCode]).toEqual([200, 200]);
    expect(tabA.refresh).not.toBe(tabB.refresh);
    for (const tab of [tabA, tabB]) {
      expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(tab.response.json().access_token) })).statusCode).toBe(200);
    }
    const sessionId = (await admin.query('SELECT session_id FROM user_session_refresh_history WHERE session_id IN (SELECT id FROM user_session WHERE user_id = $1) GROUP BY session_id HAVING count(*) = 2', [ownerId])).rows;
    expect(sessionId).toHaveLength(1);
    const latest = (await admin.query('SELECT refresh_token_hash FROM user_session WHERE id = $1', [sessionId[0].session_id])).rows[0];
    expect(latest.refresh_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect((await admin.query('SELECT revoked_at FROM user_session WHERE id = $1', [sessionId[0].session_id])).rows[0].revoked_at).toBeNull();
    const grace = (await admin.query(`SELECT * FROM identity_audit WHERE event_type = 'REFRESH_GRACE_USED' AND details->>'session_id' = $1`, [sessionId[0].session_id])).rows;
    expect(grace).toHaveLength(1);
    expect(grace[0]).toMatchObject({ actor_user_id: ownerId, actor_role: 'OWNER', target_user_id: ownerId });
    // Whichever cookie the browser kept still works.
    const kept = await refreshWith(tabB.refresh);
    const keptOther = kept.response.statusCode === 200 ? kept : await refreshWith(tabA.refresh);
    expect(keptOther.response.statusCode).toBe(200);
  });

  it('after the grace, the same cookie or one from three rotations ago revokes the session', async () => {
    for (const depth of [1, 3]) {
      const c0 = (await login('first.owner', OWNER_PASSWORD)).refresh;
      let current = c0;
      for (let step = 0; step < depth; step += 1) {
        advance(31);
        const next = await refreshWith(current);
        expect(next.response.statusCode).toBe(200);
        current = next.refresh;
      }
      advance(31);
      const sessionId = (await admin.query('SELECT id FROM user_session WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [ownerId])).rows[0].id;
      expect((await refreshWith(c0)).response.statusCode).toBe(401);
      expect((await admin.query('SELECT revoked_reason FROM user_session WHERE id = $1', [sessionId])).rows[0].revoked_reason).toBe('REFRESH_REUSE');
      expect((await refreshWith(current)).response.statusCode).toBe(401);
      const audit = (await admin.query(`SELECT * FROM identity_audit WHERE event_type = 'REFRESH_REUSE_DETECTED' AND details->>'session_id' = $1`, [sessionId])).rows;
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actor_user_id: null, actor_role: null, actor_branch_id: null, target_user_id: ownerId });
      expect((await admin.query('SELECT count(*)::int AS n FROM user_session_refresh_history WHERE session_id = $1', [sessionId])).rows[0].n).toBe(depth);
    }
  });

  it('the pre-change refresh token gets no grace: reusing it right after change-password revokes the session', async () => {
    await createUser('nograce.manager', 'MANAGER');
    const first = await login('nograce.manager', TEMP_PASSWORD);
    const changed = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: bearer(first.token), payload: { current_password: TEMP_PASSWORD, new_password: NEW_PASSWORD } });
    expect(changed.statusCode).toBe(200);
    const sessionId = (await admin.query('SELECT session_id, grace_allowed FROM user_session_refresh_history h JOIN user_session s ON s.id = h.session_id JOIN app_user u ON u.id = s.user_id WHERE u.username = $1', ['nograce.manager'])).rows;
    expect(sessionId).toEqual([{ session_id: expect.any(String), grace_allowed: false }]);
    const reuse = await refreshWith(first.refresh);
    expect(reuse.response.statusCode).toBe(401);
    expect(reuse.response.json().error).toBe('SESSION_EXPIRED');
    expect((await admin.query('SELECT revoked_reason FROM user_session WHERE id = $1', [sessionId[0].session_id])).rows[0].revoked_reason).toBe('REFRESH_REUSE');
    const audit = (await admin.query(`SELECT details FROM identity_audit WHERE event_type = 'REFRESH_REUSE_DETECTED' AND details->>'session_id' = $1`, [sessionId[0].session_id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].details).toMatchObject({ grace_allowed: false, session_revoked: true });
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(changed.json().access_token) })).statusCode).toBe(401);
  });

  it('a token rotated within the grace before a password change gets no grace afterwards', async () => {
    await createUser('prechange.manager', 'MANAGER');
    const first = await login('prechange.manager', TEMP_PASSWORD);
    const c1 = await refreshWith(first.refresh);
    expect(c1.response.statusCode).toBe(200);
    const changed = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: bearer(first.token), payload: { current_password: TEMP_PASSWORD, new_password: NEW_PASSWORD } });
    expect(changed.statusCode).toBe(200);
    const sessionId = (await admin.query('SELECT s.id FROM user_session s JOIN app_user u ON u.id = s.user_id WHERE u.username = $1', ['prechange.manager'])).rows[0].id;
    const reuse = await refreshWith(first.refresh);
    expect(reuse.response.statusCode).toBe(401);
    expect(reuse.response.json().error).toBe('SESSION_EXPIRED');
    expect((await admin.query('SELECT revoked_reason FROM user_session WHERE id = $1', [sessionId])).rows[0].revoked_reason).toBe('REFRESH_REUSE');
    const audit = (await admin.query(`SELECT details FROM identity_audit WHERE event_type = 'REFRESH_REUSE_DETECTED' AND details->>'session_id' = $1`, [sessionId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].details).toMatchObject({ grace_allowed: false, session_revoked: true });
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(changed.json().access_token) })).statusCode).toBe(401);
  });

  it('change-password with a wrong current password counts toward the same lockout and revokes sessions on lock', async () => {
    const keeper = await activeUser('cp.keeper', 'STORE_KEEPER');
    const other = await login('cp.keeper', NEW_PASSWORD);
    const session = await login('cp.keeper', NEW_PASSWORD);
    // Two wrong logins and three wrong current passwords share one counter.
    for (let attempt = 0; attempt < 2; attempt += 1) expect((await login('cp.keeper', 'wrong-password')).response.statusCode).toBe(401);
    const wrong = { current_password: 'wrong-password', new_password: 'another-new-password' };
    const results = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      results.push(await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: bearer(session.token), payload: wrong }));
    }
    expect(results.map(r => r.statusCode)).toEqual([401, 401, 423]);
    const row = (await admin.query('SELECT locked_until, failed_login_count FROM app_user WHERE id = $1', [keeper.id])).rows[0];
    expect(results[2]!.json()).toMatchObject({ error: 'ACCOUNT_LOCKED', locked_until: row.locked_until.toISOString() });
    expect(row.failed_login_count).toBe(0);
    const open = (await admin.query('SELECT count(*)::int AS n FROM user_session WHERE user_id = $1 AND revoked_at IS NULL', [keeper.id])).rows[0].n;
    expect(open).toBe(0);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(other.token) })).statusCode).toBe(401);
    const failed = (await auditOf(keeper.id, 'LOGIN_FAILED')).filter(r => r.details.reason === 'WRONG_CURRENT_PASSWORD');
    expect(failed).toHaveLength(3);
    expect(failed[0]).toMatchObject({ actor_user_id: keeper.id, actor_role: 'STORE_KEEPER', actor_branch_id: 'branch-main' });
    expect(await auditOf(keeper.id, 'ACCOUNT_LOCKED')).toHaveLength(1);
  });

  it('audit rows record the actor\'s role and branch; an Owner cannot reset their own password', async () => {
    const headers = await ownerAuth();
    const created = await createUser('audit.manager', 'MANAGER');
    const row = (await auditOf(created.id, 'USER_CREATED'))[0];
    expect(row).toMatchObject({ actor_user_id: ownerId, actor_role: 'OWNER', actor_branch_id: 'branch-main' });
    const self = await app.inject({ method: 'POST', url: `/api/users/${ownerId}/reset-password`, headers, payload: { temporary_password: TEMP_PASSWORD } });
    expect(self.statusCode).toBe(409);
    expect(self.json().error).toBe('CANNOT_RESET_SELF');
    expect(await auditOf(ownerId, 'PASSWORD_RESET')).toHaveLength(0);
  });

  it('the runtime role cannot change or delete the security log, delete users or sessions', async () => {
    const auditId = (await admin.query('SELECT id FROM identity_audit LIMIT 1')).rows[0].id;
    await expect(runtime.query('UPDATE identity_audit SET details = NULL WHERE id = $1', [auditId])).rejects.toThrow(/permission denied/);
    await expect(runtime.query('DELETE FROM identity_audit WHERE id = $1', [auditId])).rejects.toThrow(/permission denied/);
    await expect(runtime.query('TRUNCATE identity_audit')).rejects.toThrow(/permission denied/);
    await expect(runtime.query('SELECT * FROM identity_audit')).rejects.toThrow(/permission denied/);
    await expect(runtime.query(
      `INSERT INTO identity_audit (id, occurred_at, event_type, ip) VALUES ($1, '2020-01-01T00:00:00Z', 'LOGOUT', 'x')`, [randomUUID()],
    )).rejects.toThrow(/permission denied/);
    const history = (await admin.query('SELECT token_hash FROM user_session_refresh_history LIMIT 1')).rows[0].token_hash;
    await expect(runtime.query('UPDATE user_session_refresh_history SET rotated_at = now() WHERE token_hash = $1', [history])).rejects.toThrow(/permission denied/);
    await expect(runtime.query('DELETE FROM user_session_refresh_history WHERE token_hash = $1', [history])).rejects.toThrow(/permission denied/);
    await expect(admin.query('UPDATE user_session_refresh_history SET rotated_at = now() WHERE token_hash = $1', [history])).rejects.toThrow(/append-only/);
    await expect(admin.query('DELETE FROM user_session_refresh_history WHERE token_hash = $1', [history])).rejects.toThrow(/append-only/);
    await expect(runtime.query('DELETE FROM app_user WHERE id = $1', [ownerId])).rejects.toThrow(/permission denied/);
    await expect(runtime.query('DELETE FROM user_session')).rejects.toThrow(/permission denied/);
    await expect(runtime.query(`UPDATE app_user SET username = 'renamed' WHERE id = $1`, [ownerId])).rejects.toThrow(/permission denied/);
    await expect(runtime.query(`UPDATE app_user SET branch_id = 'other' WHERE id = $1`, [ownerId])).rejects.toThrow(/permission denied/);
    // Even the table owner is stopped by the triggers.
    await expect(admin.query('UPDATE identity_audit SET details = NULL WHERE id = $1', [auditId])).rejects.toThrow(/append-only/);
    await expect(admin.query('DELETE FROM identity_audit WHERE id = $1', [auditId])).rejects.toThrow(/append-only/);
    await expect(admin.query('DELETE FROM app_user WHERE id = $1', [ownerId])).rejects.toThrow(/cannot be deleted/);
    await expect(admin.query('DELETE FROM user_session')).rejects.toThrow(/cannot be deleted/);
    await expect(admin.query('TRUNCATE app_user CASCADE')).rejects.toThrow(/cannot be deleted/);
    await expect(admin.query(`UPDATE app_user SET username = 'renamed' WHERE id = $1`, [ownerId])).rejects.toThrow(/immutable/);
    await expect(admin.query(`UPDATE app_user SET password_hash = 'plain-text' WHERE id = $1`, [ownerId])).rejects.toThrow(/check constraint/);
    await expect(admin.query(`UPDATE user_session SET revoked_at = NULL, revoked_reason = NULL WHERE revoked_at IS NOT NULL`)).rejects.toThrow(/revoked session/);
  });

  it('never stores a plain password or refresh token, and every security event is in the log', async () => {
    const tables = await admin.query(`
      SELECT (SELECT coalesce(string_agg(row_to_json(u)::text, ' '), '') FROM app_user u) AS users,
             (SELECT coalesce(string_agg(row_to_json(s)::text, ' '), '') FROM user_session s) AS sessions,
             (SELECT coalesce(string_agg(row_to_json(a)::text, ' '), '') FROM identity_audit a) AS audit,
             (SELECT coalesce(string_agg(row_to_json(h)::text, ' '), '') FROM user_session_refresh_history h) AS history`);
    const { users, sessions, audit, history } = tables.rows[0] as { users: string; sessions: string; audit: string; history: string };
    expect(history.length).toBeGreaterThan(0);
    expect(issuedRefreshTokens.size).toBeGreaterThan(5);
    for (const secret of [...plainPasswords, 'wrong-password', ...issuedRefreshTokens]) {
      expect(users).not.toContain(secret);
      expect(sessions).not.toContain(secret);
      expect(audit).not.toContain(secret);
      expect(history).not.toContain(secret);
    }
    expect(audit).not.toContain('scrypt$');
    const hashes = (await admin.query('SELECT password_hash FROM app_user')).rows.map(r => r.password_hash as string);
    expect(hashes.every(hash => /^scrypt\$32768\$8\$1\$/.test(hash))).toBe(true);
    const events = (await admin.query('SELECT DISTINCT event_type FROM identity_audit ORDER BY 1')).rows.map(r => r.event_type);
    expect(events).toEqual(expect.arrayContaining([
      'ACCOUNT_LOCKED', 'LOGIN_FAILED', 'LOGIN_SUCCEEDED', 'LOGOUT', 'PASSWORD_CHANGED', 'PASSWORD_RESET',
      'REFRESH_REUSE_DETECTED', 'USER_CREATED', 'USER_UPDATED',
    ]));
  });

  it('revoke-sessions signs a user out everywhere and is audited', async () => {
    const keeper = await activeUser('revoke.keeper', 'STORE_KEEPER');
    const a = await login('revoke.keeper', NEW_PASSWORD);
    const b = await login('revoke.keeper', NEW_PASSWORD);
    const response = await app.inject({ method: 'POST', url: `/api/users/${keeper.id}/revoke-sessions`, headers: await ownerAuth() });
    expect(response.statusCode).toBe(204);
    for (const session of [a, b]) {
      expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(session.token) })).statusCode).toBe(401);
      expect((await refreshWith(session.refresh)).response.statusCode).toBe(401);
    }
    const audit = await auditOf(keeper.id, 'SESSIONS_REVOKED');
    expect(audit).toHaveLength(1);
    expect(audit[0].details).toEqual({ sessions_revoked: 3 });
  });
});
