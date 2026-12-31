import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/errors.js';
import type { RoleListEntry } from '../../src/identity/application/role-list.js';
import { signAccessToken } from '../../src/identity/crypto/jwt.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { hashRefreshToken, newRefreshToken } from '../../src/identity/crypto/tokens.js';
import { createHarness, PASSWORD, sleep, uniq, type Method } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 7.4 part 1 (docs/engineering/mahir-7.4-identity-lock-order-contract.md 4), on real PostgreSQL
 * through the real routes as the runtime role: two requests about the same person at the same instant never end in a
 * deadlock (40P01, answered 500). F-1: logout (and a refresh that writes the security log) against the Owner's changes
 * of that person. F-2: a supplier payment approved at the counter with the Owner's password against a password reset,
 * sign-out or edit of the caller, and against a sign-out or edit of the approver. A round is one such pair; the pairs
 * of a wave run together, each about another person. The "forced" tests hold one of the two at the point where the
 * other must pass it, so they fail on the code before 7.4 every time; the rounds fail on it most times (Build record).
 */
const h = createHarness('mahir74');
/** The same value as the harness gives the app (a test constant). */
const JWT_SECRET = 'pos2-integration-secret-0123456789abcdefghijklmn';
const PAY = '/api/inventory/supplier-payments';
const PEOPLE = 8;
const WAVES = Number(process.env.LOCK_ORDER_WAVES ?? 25);
const people = Array.from({ length: PEOPLE }, (_, i) => `Till${i}`);
/** Callers of wrong approver passwords: a caller's fifth failed try in the window is answered 429, so each tries four times at most. */
const triers = Array.from({ length: 12 }, (_, i) => `Try${i}`);
let passwordHash = '';
let supplier = '';
let keyNo = 0;

/** What the server could not answer: the PostgreSQL code (40P01 = deadlock) or the error's name. */
const serverErrors: string[] = [];
h.app.addHook('onError', async (_request, _reply, error) => {
  if (error instanceof AppError || error.name === 'ZodError') return;
  serverErrors.push(String((error as { code?: unknown }).code ?? error.name));
});

interface Login { sessionId: string; refresh: string; token: string }
/** A login of `who` written by the schema owner (no password work), with its cookie and access token. */
async function newLogin(who: string): Promise<Login> {
  const sessionId = randomUUID();
  const refresh = newRefreshToken();
  await h.admin.query(`INSERT INTO user_session (id, user_id, refresh_token_hash, idle_expires_at, absolute_expires_at)
    VALUES ($1, $2, $3, now() + interval '1 hour', now() + interval '1 day')`, [sessionId, h.users[who]!.id, hashRefreshToken(refresh)]);
  return { sessionId, refresh, token: signAccessToken({ sub: h.users[who]!.id, sid: sessionId }, JWT_SECRET, new Date(), 900) };
}
/** After a reset or a deactivation: the person works again with the test password. */
const restore = (who: string) => h.admin.query(
  `UPDATE app_user SET password_hash = $2, must_change_password = false, active = true, failed_login_count = 0, locked_until = NULL WHERE id = $1`,
  [h.users[who]!.id, passwordHash]);
const as = (login: Login, method: Method, url: string, payload: unknown, headers: Record<string, string> = {}) =>
  h.app.inject({ method, url, headers: { authorization: `Bearer ${login.token}`, ...headers }, payload: payload as object });
const audit = (where: string, params: unknown[]) =>
  h.count(`SELECT count(*) AS n FROM identity_audit WHERE ${where}`, params);
const jitter = () => sleep(Math.random() * 12);

/** What an Owner does to a person at the same instant. */
type Change = 'revoke-sessions' | 'reset-password' | 'deactivate' | 'revoke-one' | 'rename';
function change(kind: Change, by: string, who: string, sessionId = '') {
  const url = `/api/users/${h.users[who]!.id}`;
  if (kind === 'rename') return h.call(by, 'PATCH', url, { display_name: uniq(who) });
  if (kind === 'revoke-sessions') return h.call(by, 'POST', `${url}/revoke-sessions`, {});
  if (kind === 'reset-password') return h.call(by, 'POST', `${url}/reset-password`, { temporary_password: 'temporary-74' });
  if (kind === 'deactivate') return h.call(by, 'PATCH', url, { active: false });
  return h.call(by, 'POST', `${url}/sessions/${sessionId}/revoke`, {});
}

/** Holds a row lock until `release`; the requests started meanwhile queue behind it in the order they arrive. */
async function hold(sql: string, params: unknown[]) {
  const client = await h.admin.connect();
  await client.query('BEGIN');
  expect((await client.query(sql, params)).rowCount).toBe(1);
  return async () => { await client.query('COMMIT'); client.release(); };
}
/** Waits until `n` connections wait for a row lock (test files run one after the other). */
async function waiting(n: number) {
  for (let i = 0; i < 1000; i += 1) {
    if (await h.count(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`) >= n) return;
    await sleep(5);
  }
  throw new Error(`fewer than ${n} requests wait for a lock: the race did not happen`);
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Owner2', 'OWNER');
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Boss', 'OWNER');
  for (const who of [...people, ...triers]) await h.addUser(who, 'CASHIER');
  passwordHash = await hashPassword(PASSWORD);
  supplier = (await h.ok('Owner', 'POST', '/api/inventory/suppliers', { name: uniq('Supplier'), contact: '0300-7654321', type: 'CREDIT' })).json().id;
  // The first payment makes the branch's number row, which the forced F-2 test holds.
  await h.ok('Owner', 'POST', PAY, { direction: 'TO_SUPPLIER', supplier_id: supplier, amount: '1', parts: [{ amount: '1', method: 'CASH', cash_from: 'OFFICE' }] }, 201, { 'idempotency-key': 'k74-first' });
}, 180_000);
afterAll(() => h.tearDown());

describe('F-1: logout against the Owner\'s change of the same person (criterion 1)', () => {
  it('forced: the logout holds the login and writes the security log while the change holds the person and waits for the login', async () => {
    serverErrors.length = 0;
    for (const kind of ['revoke-sessions', 'reset-password', 'deactivate', 'revoke-one'] as const) {
      for (const who of people.slice(0, 3)) {
        const login = await newLogin(who);
        const release = await hold('SELECT 1 FROM user_session WHERE id = $1 FOR UPDATE', [login.sessionId]);
        const logout = h.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: `itp_refresh=${login.refresh}` } });
        await waiting(1);
        const changed = change(kind, 'Owner2', who, login.sessionId);
        await waiting(2);
        await release();
        // The logout was first: it ends the login, the change finds it ended (404 for the one login).
        expect([(await logout).statusCode, (await changed).statusCode, serverErrors]).toEqual([204, { 'revoke-sessions': 204, 'revoke-one': 404 }[kind as string] ?? 200, []]);
        expect(await audit(`event_type = 'LOGOUT' AND details->>'session_id' = $1`, [login.sessionId])).toBe(1);
        await restore(who);
      }
    }
  }, 120_000);

  for (const kind of ['revoke-sessions', 'reset-password', 'deactivate', 'revoke-one'] as const) {
    it(`logout against ${kind}: ${WAVES * PEOPLE} rounds, every request answered, no deadlock`, async () => {
      serverErrors.length = 0;
      const seen: number[] = [];
      for (let wave = 0; wave < WAVES; wave += 1) {
        const logins = await Promise.all(people.map(newLogin));
        const answers = await Promise.all(people.flatMap((who, i) => {
          const login = logins[i]!;
          // The cookie alone, the access token alone, or both: the three ways a logout names its login.
          const headers = [{ cookie: `itp_refresh=${login.refresh}` }, { authorization: `Bearer ${login.token}` },
            { cookie: `itp_refresh=${login.refresh}`, authorization: `Bearer ${login.token}` }][(wave + i) % 3]!;
          // A reset hashes the new password first; the logout starts around the time its transaction does.
          const logout = async () => {
            if (kind === 'reset-password') await sleep(Math.random() * 150);
            else await jitter();
            return h.app.inject({ method: 'POST', url: '/api/auth/logout', headers });
          };
          return [logout(), jitter().then(() => change(kind, i % 2 ? 'Owner' : 'Owner2', who, login.sessionId))];
        }));
        seen.push(...answers.map(r => r.statusCode));
        // Whoever won, the login is ended exactly once and nobody's login survives.
        expect(await h.count('SELECT count(*) AS n FROM user_session WHERE id = ANY($1::uuid[]) AND revoked_at IS NULL', [logins.map(l => l.sessionId)])).toBe(0);
        await Promise.all(people.map(restore));
      }
      expect(serverErrors).toEqual([]);
      // 404: the logout ended the one login first.
      expect(seen.filter(code => ![200, 204, 404].includes(code))).toEqual([]);
    }, 300_000);
  }

  it(`a refresh that writes the security log against revoke-sessions and reset-password: ${WAVES * PEOPLE} rounds, no deadlock`, async () => {
    serverErrors.length = 0;
    const seen: number[] = [];
    for (let wave = 0; wave < WAVES; wave += 1) {
      const logins = await Promise.all(people.map(newLogin));
      // An earlier token of each login: replaced a second ago (rotated again, REFRESH_GRACE_USED) or a minute ago (reuse: the login ends).
      const old = logins.map(() => newRefreshToken());
      await Promise.all(logins.map((login, i) => h.admin.query(
        `INSERT INTO user_session_refresh_history (token_hash, session_id, rotated_at, grace_allowed) VALUES ($1, $2, now() - $3::interval, true)`,
        [hashRefreshToken(old[i]!), login.sessionId, (wave + i) % 2 ? '1 second' : '1 minute'])));
      const kind = wave % 2 ? 'reset-password' : 'revoke-sessions';
      const answers = await Promise.all(people.flatMap((who, i) => [
        (kind === 'reset-password' ? sleep(Math.random() * 150) : jitter())
          .then(() => h.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: `itp_refresh=${old[i]!}` } })),
        jitter().then(() => change(kind, i % 2 ? 'Owner' : 'Owner2', who)),
      ]));
      seen.push(...answers.map(r => r.statusCode));
      expect(await h.count('SELECT count(*) AS n FROM user_session WHERE id = ANY($1::uuid[]) AND revoked_at IS NULL', [logins.map(l => l.sessionId)])).toBe(0);
      await Promise.all(people.map(restore));
    }
    expect(serverErrors).toEqual([]);
    // 401: the login had ended, or the old token ended it.
    expect(seen.filter(code => ![200, 204, 401].includes(code))).toEqual([]);
  }, 300_000);
});

describe('F-2: a supplier payment approved at the counter against a change of the people it names (criteria 1, 3)', () => {
  const payment = (login: Login, approver: string, password = PASSWORD) => as(login, 'POST', PAY,
    { direction: 'TO_SUPPLIER', supplier_id: supplier, amount: '1', parts: [{ amount: '1', method: 'CASH', cash_from: 'OFFICE' }], approver: { username: h.users[approver]!.username, password } },
    { 'idempotency-key': `k74-${keyNo += 1}` });
  /** The password check hashes first (as a reset does); the change starts around the time the payment is written. */
  const around = (kind: Change) => sleep(kind === 'reset-password' ? Math.random() * 80 : Math.random() * 220);

  it('forced: the payment holds the caller and then needs the approving Owner while the change of the caller waits for the caller', async () => {
    serverErrors.length = 0;
    for (const kind of ['reset-password', 'revoke-sessions', 'deactivate'] as const) {
      for (const who of people.slice(0, 3)) {
        const login = await newLogin(who);
        const release = await hold(`SELECT 1 FROM inventory_doc_counter WHERE branch_id = 'branch-main' AND doc_kind = 'SUPPLIER_PAYMENT' FOR UPDATE`, []);
        const paid = payment(login, 'Owner');
        await waiting(1);
        const changed = change(kind, 'Owner2', who);
        await waiting(2);
        await release();
        expect([(await paid).statusCode, (await changed).statusCode, serverErrors]).toEqual([201, kind === 'revoke-sessions' ? 204 : 200, []]);
        await restore(who);
      }
    }
  }, 120_000);

  for (const kind of ['reset-password', 'revoke-sessions', 'deactivate'] as const) {
    it(`against ${kind} of the caller: ${WAVES * PEOPLE} rounds, no deadlock`, async () => {
      serverErrors.length = 0;
      const seen: number[] = [];
      for (let wave = 0; wave < WAVES; wave += 1) {
        const logins = await Promise.all(people.map(newLogin));
        const answers = await Promise.all(people.flatMap((who, i) => [
          payment(logins[i]!, 'Owner'),
          around(kind).then(() => change(kind, i % 2 ? 'Owner' : 'Owner2', who)),
        ]));
        seen.push(...answers.map(r => r.statusCode));
        await Promise.all(people.map(restore));
      }
      expect(serverErrors).toEqual([]);
      // 401 / 403: the change ended the caller's login, or switched the caller off, before the payment was written.
      expect(seen.filter(code => ![200, 201, 204, 401, 403].includes(code))).toEqual([]);
      expect(seen.filter(code => code === 201).length).toBeGreaterThan(0);
    }, 300_000);
  }

  for (const kind of ['revoke-sessions', 'rename'] as const) {
    it(`against ${kind} of the approver (an Owner): ${WAVES * PEOPLE} rounds, no deadlock`, async () => {
      serverErrors.length = 0;
      const seen: number[] = [];
      for (let wave = 0; wave < WAVES; wave += 1) {
        const logins = await Promise.all(people.map(newLogin));
        const answers = await Promise.all(people.flatMap((_who, i) => [
          payment(logins[i]!, 'Boss'),
          around(kind).then(() => change(kind, i % 2 ? 'Owner' : 'Owner2', 'Boss')),
        ]));
        seen.push(...answers.map(r => r.statusCode));
      }
      expect(serverErrors).toEqual([]);
      expect([...new Set(seen)].sort()).toEqual(kind === 'rename' ? [200, 201] : [201, 204]);
    }, 300_000);
  }

  it('a wrong approver password during a reset of the approver or of the caller: refused, counted once, one row in the security log (criterion 3)', async () => {
    serverErrors.length = 0;
    const boss = h.users.Boss!.id;
    const failed = (actors: string[]) => audit(
      `event_type = 'LOGIN_FAILED' AND target_user_id = $1 AND actor_user_id = ANY($2::uuid[]) AND details->>'reason' = 'WRONG_PASSWORD'
       AND details->>'source' = 'counter-approval' AND details->>'supplier_id' = $3`, [boss, actors, supplier]);
    const paymentsBefore = await h.count('SELECT count(*) AS n FROM supplier_payment WHERE created_by = ANY($1::uuid[])', [triers.map(t => h.users[t]!.id)]);
    for (const reset of ['Boss', 'caller'] as const) {
      // Four callers a wave: four wrong passwords never lock the approver (the fifth would).
      for (let wave = 0; wave < 6; wave += 1) {
        const callers = triers.slice((wave % 3) * 4, (wave % 3) * 4 + 4);
        const ids = callers.map(c => h.users[c]!.id);
        await restore('Boss');
        const [logins, auditBefore] = [await Promise.all(callers.map(newLogin)), await failed(ids)];
        // One reset of the approver a wave (a second would only repeat it); of the caller: each one's own.
        const [tries, resets] = await Promise.all([
          Promise.all(callers.map((_who, i) => payment(logins[i]!, 'Boss', 'not-the-password'))),
          Promise.all((reset === 'caller' ? callers : ['Boss']).map(who => sleep(Math.random() * 40).then(() => change('reset-password', 'Owner2', who)))),
        ]);
        // 401: the caller's reset ended the login before the payment was read; then no password was tried at all.
        const refused = tries.filter(r => r.statusCode === 403);
        expect(tries.filter(r => ![401, 403].includes(r.statusCode)).map(r => r.body)).toEqual([]);
        expect(refused.map(r => r.json().error)).toEqual(refused.map(() => 'APPROVER_NOT_ACCEPTED'));
        expect(resets.map(r => r.statusCode)).toEqual(resets.map(() => 200));
        // One row a refused try; no try was counted twice or lost, whichever of the two wrote first.
        expect(await failed(ids) - auditBefore).toBe(refused.length);
        const counted = Number((await h.admin.query('SELECT failed_login_count FROM app_user WHERE id = $1', [boss])).rows[0].failed_login_count);
        // The approver's reset starts the count again; without it every refused try is in it.
        if (reset === 'caller') expect(counted).toBe(refused.length);
        else expect(counted).toBeLessThanOrEqual(refused.length);
        await Promise.all(callers.map(restore));
      }
    }
    await restore('Boss');
    expect(serverErrors).toEqual([]);
    expect(await h.count('SELECT count(*) AS n FROM supplier_payment WHERE created_by = ANY($1::uuid[])', [triers.map(t => h.users[t]!.id)])).toBe(paymentsBefore);
  }, 300_000);
});

describe('the pairs fixed in 7.1 stay fixed with the new lock on the user (criterion 2)', () => {
  it('forced: a role edit that ends two approval phones of a person against a password reset of that person: one after the other', async () => {
    serverErrors.length = 0;
    const codes = ['item.view', 'location.view', 'transfer.view', 'requisition.view', 'requisition.approve'];
    const name = uniq('Approvers');
    const created = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name, base_role: 'MANAGER', permissions: codes })).json();
    const entry = (created.role_list as RoleListEntry[]).find(r => r.name === name)!;
    await h.addUser('Phones', 'MANAGER');
    const person = h.users.Phones!.id;
    await h.ok('Owner', 'PATCH', `/api/users/${person}`, { custom_role_id: entry.key });
    // Two approval phones; the role edit takes them by id, the reset as they lie in the table: the later id is written first.
    const [first, second] = [`0${randomUUID().slice(1)}`, `f${randomUUID().slice(1)}`];
    for (const id of [second, first]) {
      await h.admin.query(`INSERT INTO user_session (id, user_id, refresh_token_hash, idle_expires_at, absolute_expires_at)
        VALUES ($1, $2, $3, now() + interval '1 hour', now() + interval '1 day')`, [id, person, hashRefreshToken(newRefreshToken())]);
    }
    for (const id of [second, first]) await h.admin.query(`UPDATE user_session SET session_class = 'APPROVAL_PHONE', class_changed_at = now() WHERE id = $1`, [id]);
    const release = await hold('SELECT 1 FROM user_session WHERE id = $1 FOR UPDATE', [first]);
    const saved = h.call('Owner', 'PUT', `/api/permissions/roles/${entry.key}`,
      { name: entry.name, description: entry.description, active: true, permissions: codes.slice(0, 4), revision: entry.revision });
    await waiting(1);
    const reset = change('reset-password', 'Owner2', 'Phones');
    await waiting(2);
    await release();
    expect([(await saved).statusCode, (await reset).statusCode, serverErrors]).toEqual([200, 200, []]);
    // The role edit was first: it ended both phones (in place), then the reset ended both logins.
    expect(await audit(`event_type = 'APPROVAL_PHONE_ENDED' AND target_user_id = $1`, [person])).toBe(2);
    expect(await h.count('SELECT count(*) AS n FROM user_session WHERE user_id = $1 AND revoked_at IS NULL', [person])).toBe(0);
  }, 60_000);

  it('forced: an edit of a person who became an Owner between its read and its lock is decided again with the Owners locked; one row in the security log', async () => {
    serverErrors.length = 0;
    await h.addUser('Rising', 'CASHIER');
    const person = h.users.Rising!.id;
    const release = await hold(`UPDATE app_user SET role = 'OWNER' WHERE id = $1`, [person]);
    const edited = h.call('Owner', 'PATCH', `/api/users/${person}`, { display_name: 'Rising Owner' });
    await waiting(1);
    await release();
    expect([(await edited).statusCode, (await edited).json().role, (await edited).json().display_name, serverErrors]).toEqual([200, 'OWNER', 'Rising Owner', []]);
    expect(await audit(`event_type = 'USER_UPDATED' AND target_user_id = $1`, [person])).toBe(1);
  }, 60_000);

  it('forced: a person who became an Owner between the read and the lock is demoted under the last-Owner rule with every Owner counted (review MINOR)', async () => {
    serverErrors.length = 0;
    await h.addUser('Risen', 'CASHIER');
    const person = h.users.Risen!.id;
    const release = await hold(`UPDATE app_user SET role = 'OWNER' WHERE id = $1`, [person]);
    // Read as a Cashier (no Owner is locked), locked as an active Owner: decided without the Owners, the rule would
    // count none and refuse with 409 LAST_OWNER although other Owners are active.
    const demoted = h.call('Owner', 'PATCH', `/api/users/${person}`, { role: 'CASHIER' });
    await waiting(1);
    await release();
    expect([(await demoted).statusCode, (await demoted).json().role, serverErrors]).toEqual([200, 'CASHIER', []]);
    expect(await audit(`event_type = 'USER_UPDATED' AND target_user_id = $1 AND details->'before'->>'role' = 'OWNER'`, [person])).toBe(1);
  }, 60_000);
});
