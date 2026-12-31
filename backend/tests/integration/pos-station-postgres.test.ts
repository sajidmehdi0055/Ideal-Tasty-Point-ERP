import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SESSION_NEVER } from '../../src/identity/domain/session-class.js';
import { BRANCH, createHarness, PASSWORD, sleep, uniq } from './helpers/pos2-harness.js';

/**
 * POS-2 STATION role and STATION_SCREEN session (docs/engineering/pos-2-contract.md
 * 4.3, 5, 9.2, 13.2 plan point 6) against a real PostgreSQL schema, through
 * the real login, refresh and stream.
 */
const clock: { now: Date | null } = { now: null };
const h = createHarness('pos2st', { clock });
let pizzaDept = '';
let drinksDept = '';
const userId = async (username: string) => (await h.admin.query('SELECT id FROM app_user WHERE username = $1', [username])).rows[0].id as string;
const sessionsOf = async (id: string) => (await h.admin.query(
  `SELECT id, session_class, idle_expires_at::text AS idle, absolute_expires_at::text AS absolute, revoked_reason
   FROM user_session WHERE user_id = $1 ORDER BY created_at, id`, [id])).rows;
const refresh = (cookie: string) => h.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: `itp_refresh=${cookie}` } });
/** Runs SQL as the schema owner and returns the error message (or null). */
async function refusedAsOwner(sql: string, params: unknown[] = []): Promise<string | null> {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql, params);
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return (error as Error).message;
  } finally {
    client.release();
  }
}
/** The same as the runtime role (the API's database role). */
async function refusedAsRuntime(sql: string, params: unknown[] = []): Promise<string | null> {
  const client = await h.runtime.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql, params);
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return (error as Error).message;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  await h.setUp();
  pizzaDept = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: uniq('Pizza') })).json().id;
  drinksDept = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: uniq('Drinks') })).json().id;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('users API: the department screen link (5.4)', () => {
  it('create: STATION needs a department (400), another role must not send one (400), unknown / switched off -> 409; the first login must change the password, then the board works', async () => {
    const base = { display_name: 'Pizza screen', temporary_password: 'temporary-pass-1' };
    const create = (body: Record<string, unknown>) => h.call('Owner', 'POST', '/api/users', { ...base, ...body });
    expect((await create({ username: `nodept.${randomUUID().slice(0, 6)}`, role: 'STATION' })).json().error).toBe('STATION_DEPARTMENT_REQUIRED');
    expect((await create({ username: `cash.${randomUUID().slice(0, 6)}`, role: 'CASHIER', pos_department_id: pizzaDept })).json().error).toBe('VALIDATION_ERROR');
    expect((await create({ username: `bad.${randomUUID().slice(0, 6)}`, role: 'STATION', pos_department_id: randomUUID() })).json().error).toBe('STATION_DEPARTMENT_INVALID');
    const off = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: uniq('Off') })).json().id;
    await h.ok('Owner', 'PATCH', `/api/pos/departments/${off}`, { active: false });
    expect((await create({ username: `off.${randomUUID().slice(0, 6)}`, role: 'STATION', pos_department_id: off })).json().error).toBe('STATION_DEPARTMENT_INVALID');
    const username = `pizza.${randomUUID().slice(0, 6)}`;
    const createdUser = await create({ username, role: 'STATION', pos_department_id: pizzaDept });
    expect(createdUser.statusCode).toBe(201);
    expect(createdUser.json()).toMatchObject({ role: 'STATION', pos_department: { id: pizzaDept, name: expect.stringMatching(/^Pizza/) }, must_change_password: true });
    const first = await h.login('NewScreen', username, 'temporary-pass-1');
    expect((await h.call('NewScreen', 'GET', '/api/kds/board')).json().error).toBe('PASSWORD_CHANGE_REQUIRED');
    const changed = await h.call('NewScreen', 'POST', '/api/auth/change-password', { current_password: 'temporary-pass-1', new_password: PASSWORD });
    expect(changed.statusCode).toBe(200);
    expect(String(changed.headers['set-cookie'])).toMatch(/Max-Age=34560000/);
    h.users.NewScreen = { ...first, token: changed.json().access_token };
    expect((await h.call('NewScreen', 'GET', '/api/kds/board')).statusCode).toBe(200);
    // A second change is refused (only at the must-change step).
    expect((await h.call('NewScreen', 'POST', '/api/auth/change-password', { current_password: PASSWORD, new_password: `${PASSWORD}-2` })).json().error)
      .toBe('STATION_NOT_ALLOWED');
    // /api/auth/me and the users list carry the department.
    expect((await h.ok('NewScreen', 'GET', '/api/auth/me')).json().pos_department.id).toBe(pizzaDept);
    const listed = (await h.ok('Owner', 'GET', '/api/users')).json().find((u: { username: string }) => u.username === username);
    expect(listed.pos_department.id).toBe(pizzaDept);
  });

  it('a department with an active screen cannot be switched off: 409 DEPARTMENT_HAS_STATION_USERS with their ids', async () => {
    const response = await h.call('Owner', 'PATCH', `/api/pos/departments/${pizzaDept}`, { active: false });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'DEPARTMENT_HAS_STATION_USERS', user_ids: [h.users.NewScreen!.id] });
  });
});

describe('the STATION_SCREEN session (5.2)', () => {
  it('login: class STATION_SCREEN with idle = absolute = infinity in the database, SESSION_NEVER in memory, a 400-day cookie; the session list says null', async () => {
    const user = await h.addUser('Pizza', 'STATION', { department: pizzaDept });
    const [session] = await sessionsOf(user.id);
    expect(session).toMatchObject({ session_class: 'STATION_SCREEN', idle: 'infinity', absolute: 'infinity', revoked_reason: null });
    const found = await h.identityRepository.findSessionWithUser(session.id);
    expect(found!.session.absolute_expires_at).toEqual(SESSION_NEVER);
    expect(found!.session.idle_expires_at).toEqual(SESSION_NEVER);
    const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: user.username, password: PASSWORD } });
    expect(String(login.headers['set-cookie'])).toMatch(/Max-Age=34560000/);
    h.users.Pizza = { ...user, token: login.json().access_token, cookie: /itp_refresh=([^;]*)/.exec(String(login.headers['set-cookie']))![1]! };
    const list = (await h.ok('Owner', 'GET', `/api/users/${user.id}/sessions`)).json();
    expect(list).toEqual([expect.objectContaining({ session_class: 'STATION_SCREEN', idle_expires_at: null, absolute_expires_at: null })]);
    // A Cashier keeps the standard session.
    const cashier = await h.addUser('Cashier', 'CASHIER');
    expect((await sessionsOf(cashier.id))[0]).toMatchObject({ session_class: 'STANDARD' });
    expect((await sessionsOf(cashier.id))[0].absolute).not.toBe('infinity');
  });

  it('no logout by time: 31 minutes, 17 hours and 400 days later the screen still refreshes and works (rotation without limit; the expiry stays infinity)', async () => {
    let cookie = h.users.Pizza!.cookie;
    const start = Date.now();
    try {
      for (const minutes of [31, 17 * 60, 400 * 24 * 60]) {
        clock.now = new Date(start + minutes * 60_000);
        const refreshed = await refresh(cookie);
        expect({ minutes, status: refreshed.statusCode }).toEqual({ minutes, status: 200 });
        cookie = /itp_refresh=([^;]*)/.exec(String(refreshed.headers['set-cookie']))![1]!;
        const me = await h.app.inject({ method: 'GET', url: '/api/kds/board', headers: { authorization: `Bearer ${refreshed.json().access_token}` } });
        expect(me.statusCode).toBe(200);
      }
    } finally {
      clock.now = null;
    }
    const sessions = await sessionsOf(h.users.Pizza!.id);
    expect(sessions.filter(s => s.revoked_reason === null)).toEqual([expect.objectContaining({ idle: 'infinity', absolute: 'infinity' })]);
    expect(await h.count('SELECT count(*) AS n FROM user_session_refresh_history WHERE session_id = $1', [sessions.at(-1)!.id])).toBeGreaterThanOrEqual(3);
    // Reuse detection still works: an old cookie past the grace ends the whole session.
    clock.now = new Date(start + 400 * 24 * 60 * 60_000 + 120_000);
    try {
      expect((await refresh(h.users.Pizza!.cookie)).statusCode).toBe(401);
    } finally {
      clock.now = null;
    }
    expect((await sessionsOf(h.users.Pizza!.id)).at(-1)!.revoked_reason).toBe('REFRESH_REUSE');
  });

  it('a second login of the same screen replaces the first (REPLACED_BY_LOGIN, audited, its stream revoked within 1 s, its refresh 401); two screens stay signed in together', async () => {
    const first = await h.login('Pizza', h.users.Pizza!.username);
    const drinks = await h.addUser('Drinks', 'STATION', { department: drinksDept });
    const stream = await h.openStream(first.token, 'KDS_TICKET');
    await stream.waitFor(e => e.event === 'hello');
    const drinksStream = await h.openStream(drinks.token, 'KDS_TICKET');
    await drinksStream.waitFor(e => e.event === 'hello');
    const firstSession = (await sessionsOf(first.id)).find(s => s.revoked_reason === null)!.id;
    const sent = performance.now();
    await h.login('Pizza', first.username);
    const revoked = await stream.waitFor(e => e.event === 'revoked', 1000);
    expect(revoked.at - sent).toBeLessThan(1000);
    expect((await refresh(first.cookie)).statusCode).toBe(401);
    const sessions = await sessionsOf(first.id);
    expect(sessions.filter(s => s.revoked_reason === null)).toHaveLength(1);
    expect(sessions.find(s => s.id === firstSession)!.revoked_reason).toBe('REPLACED_BY_LOGIN');
    const audit = (await h.admin.query(`SELECT actor_role, details FROM identity_audit WHERE event_type = 'SESSIONS_REVOKED' AND target_user_id = $1
      ORDER BY occurred_at DESC LIMIT 1`, [first.id])).rows;
    expect(audit).toEqual([{ actor_role: 'STATION', details: { reason: 'REPLACED_BY_LOGIN', session_ids: [firstSession], new_session_id: sessions.at(-1)!.id } }]);
    await sleep(100);
    expect(drinksStream.received.some(e => e.event === 'revoked')).toBe(false);
    expect((await h.call('Drinks', 'GET', '/api/kds/board')).statusCode).toBe(200);
    expect((await h.call('Pizza', 'GET', '/api/kds/board')).statusCode).toBe(200);
    stream.close();
    drinksStream.close();
  });

  it('the Owner\'s "End session" ends it and closes its stream; Owner "Revoke all" too', async () => {
    const stream = await h.openStream(h.users.Pizza!.token, 'KDS_TICKET');
    await stream.waitFor(e => e.event === 'hello');
    const session = (await sessionsOf(h.users.Pizza!.id)).find(s => s.revoked_reason === null)!;
    await h.ok('Owner', 'POST', `/api/users/${h.users.Pizza!.id}/sessions/${session.id}/revoke`, undefined, 204);
    await stream.waitFor(e => e.event === 'revoked', 1000);
    expect((await h.call('Pizza', 'GET', '/api/kds/board')).statusCode).toBe(401);
    stream.close();
    await h.login('Pizza', h.users.Pizza!.username);
    await h.ok('Owner', 'POST', `/api/users/${h.users.Pizza!.id}/revoke-sessions`, undefined, 204);
    expect((await h.call('Pizza', 'GET', '/api/kds/board')).statusCode).toBe(401);
  });

  it('a department change and a role change end every session (STATION_CHANGED) and revoke the stream; away from STATION clears the link', async () => {
    await h.login('Pizza', h.users.Pizza!.username);
    const stream = await h.openStream(h.users.Pizza!.token, 'KDS_TICKET');
    await stream.waitFor(e => e.event === 'hello');
    const moved = await h.call('Owner', 'PATCH', `/api/users/${h.users.Pizza!.id}`, { pos_department_id: drinksDept });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().pos_department.id).toBe(drinksDept);
    await stream.waitFor(e => e.event === 'revoked', 1000);
    expect((await sessionsOf(h.users.Pizza!.id)).at(-1)!.revoked_reason).toBe('STATION_CHANGED');
    await h.login('Pizza', h.users.Pizza!.username);
    const changed = await h.call('Owner', 'PATCH', `/api/users/${h.users.Pizza!.id}`, { role: 'CASHIER' });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ role: 'CASHIER', pos_department: null });
    expect((await sessionsOf(h.users.Pizza!.id)).every(s => s.revoked_reason !== null)).toBe(true);
    const audit = (await h.admin.query(`SELECT details FROM identity_audit WHERE event_type = 'USER_UPDATED' AND target_user_id = $1 ORDER BY occurred_at DESC LIMIT 1`,
      [h.users.Pizza!.id])).rows[0].details;
    expect(audit.sessions_revoked).toBe(1);
    // Back to STATION needs a department again.
    expect((await h.call('Owner', 'PATCH', `/api/users/${h.users.Pizza!.id}`, { role: 'STATION' })).json().error).toBe('STATION_DEPARTMENT_REQUIRED');
    expect((await h.call('Owner', 'PATCH', `/api/users/${h.users.Pizza!.id}`, { role: 'STATION', pos_department_id: pizzaDept })).statusCode).toBe(200);
    stream.close();
  });

  it('a class / role mismatch (forced with the guard disabled) is refused by verifyAccess, refresh and the stream re-check', async () => {
    const user = await h.login('Pizza', h.users.Pizza!.username);
    const stream = await h.openStream(user.token, 'KDS_TICKET');
    await stream.waitFor(e => e.event === 'hello');
    const session = (await sessionsOf(user.id)).find(s => s.revoked_reason === null)!;
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(`UPDATE user_session SET session_class = 'STANDARD', idle_expires_at = now() + interval '1 hour',
        absolute_expires_at = now() + interval '2 hours' WHERE id = $1`, [session.id]);
      await client.query("SELECT pg_notify('identity_changed', $1)", [`session:${session.id}`]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    await stream.waitFor(e => e.event === 'revoked', 1000);
    expect((await h.call('Pizza', 'GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await refresh(user.cookie)).statusCode).toBe(401);
    stream.close();
  });
});

describe('the STATION stream (9.2)', () => {
  it('KDS_TICKET only: hello with zeros; refused (403, logged) without KDS_TICKET; a must-change screen cannot open it', async () => {
    const user = await h.login('Pizza', h.users.Pizza!.username);
    const stream = await h.openStream(user.token, 'KDS_TICKET,POS_ORDER,MENU,TRANSFER');
    const hello = await stream.waitFor(e => e.event === 'hello');
    expect(hello.data).toEqual({ node: 'main', last_seq: 0, unread_count: 0, action_count: 0, data_seq: expect.any(Number), topics: ['KDS_TICKET'] });
    stream.close();
    const refused = await h.openStream(user.token, 'POS_ORDER');
    expect(refused.response.status).toBe(403);
    expect((await refused.response.json()).error).toBe('STATION_NOT_ALLOWED');
    const row = (await h.admin.query(`SELECT details FROM identity_audit WHERE event_type = 'STATION_ACCESS_REFUSED' AND details->>'route' = '/api/notifications/stream'`)).rows;
    expect(row).toHaveLength(1);
    expect(row[0].details).toMatchObject({ method: 'GET', reason: 'ROUTE_NOT_ALLOWED', refused_count: 1 });
    const fresh = await h.addUser('Fresh', 'STATION', { department: drinksDept, mustChange: true });
    expect((await h.openStream(fresh.token, 'KDS_TICKET')).response.status).toBe(403);
  });
});

describe('STATION permissions: only kds.* (4.3)', () => {
  it('matrix PUT and per-user overrides with a non-kds.* code -> 400 STATION_KDS_ONLY, nothing saved; kds.* codes are fine', async () => {
    const before = (await h.ok('Owner', 'GET', '/api/permissions')).json().roles.STATION;
    expect(before).toEqual(['kds.ticket.view', 'kds.ticket.ready']);
    const refused = await h.call('Owner', 'PUT', '/api/permissions/roles/STATION', { permissions: ['kds.ticket.view', 'menu.view'] });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ error: 'STATION_KDS_ONLY', codes: ['menu.view'] });
    expect((await h.ok('Owner', 'GET', '/api/permissions')).json().roles.STATION).toEqual(before);
    expect((await h.call('Owner', 'PUT', '/api/permissions/roles/STATION', { permissions: ['kds.ticket.view'] })).statusCode).toBe(200);
    expect((await h.call('Owner', 'PUT', '/api/permissions/roles/STATION', { permissions: ['kds.ticket.view', 'kds.ticket.ready'] })).statusCode).toBe(200);
    for (const effect of ['GRANT', 'DENY']) {
      const override = await h.call('Owner', 'PUT', `/api/users/${h.users.Pizza!.id}/permissions`, { overrides: [{ code: 'pos.order.view', effect }] });
      expect(override.json().error).toBe('STATION_KDS_ONLY');
    }
    expect((await h.call('Owner', 'PUT', `/api/users/${h.users.Pizza!.id}/permissions`, { overrides: [{ code: 'kds.ticket.ready', effect: 'DENY' }] })).statusCode).toBe(200);
    expect((await h.ok('Pizza', 'GET', '/api/auth/me')).json().permissions).toEqual(['kds.ticket.view']);
    await h.ok('Owner', 'PUT', `/api/users/${h.users.Pizza!.id}/permissions`, { overrides: [] });
    // The Cashier column is editable like any role.
    expect((await h.ok('Owner', 'GET', '/api/permissions')).json().roles.CASHIER).toEqual([
      // Mahir 4.4 (contract 6, migration 202612310390).
      'supplier.payment.record', 'supplier.balance.total',
      'menu.view', 'pos.order.view', 'pos.order.create', 'pos.order.done', 'pos.day.manage',
      // Mahir 9.2 (contract 6, migration 202612310610).
      'booking.view', 'booking.manage',
      // POS-3 (pos-3-contract.md 4.1, migration 202612140010 part 16).
      'pos.shift.own', 'pos.cash.inout', 'pos.payment.take', 'pos.payment.credit', 'pos.bill.reprint',
      'customer.view', 'customer.credit.collect',
      // CRM-3 (contract 2, migration 202612310760).
      'crm.followup.view',
      // Mahir 9.1 (contract 4, migration 202612310600).
      'complaint.view', 'complaint.manage', 'review.view', 'review.manage',
      // POS-5 (pos-5-contract.md 4.1, migration 202612200010 part 15).
      'pos.discount.request', 'pos.cancel.request', 'pos.refund.request',
      // POS-4 (pos-4-contract.md 4.1, migration 202612150010 part 14).
      'pos.rider.view', 'pos.delivery.handover', 'pos.rider.receive', 'pos.delivery.charge.edit']);
  });

  it('database backstops: role row CHECK, the override trigger, and a user turned STATION with a non-kds.* override fails at COMMIT', async () => {
    expect(await refusedAsOwner(`INSERT INTO role_permission (role, permission_code) VALUES ('STATION', 'menu.view')`)).toMatch(/role_permission_station_kds_only/);
    expect(await refusedAsOwner(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'menu.view', 'GRANT', $1)`,
      [h.users.Pizza!.id])).toMatch(/only have kds/);
    const cashier = h.users.Cashier!.id;
    await h.admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'menu.view', 'DENY', $1)`, [cashier]);
    await h.admin.query(`UPDATE user_session SET revoked_at = now(), revoked_reason = 'LOGOUT' WHERE user_id = $1 AND revoked_at IS NULL`, [cashier]);
    expect(await refusedAsOwner(`UPDATE app_user SET role = 'STATION', pos_department_id = $2 WHERE id = $1`, [cashier, pizzaDept])).toMatch(/only have kds/);
    await h.admin.query(`DELETE FROM user_permission_override WHERE user_id = $1`, [cashier]);
  });

  it('the override race (security review MINOR 2): a role -> STATION change and a non-kds.* override cannot both commit', async () => {
    const cashier = await h.addUser('Racer', 'CASHIER');
    await h.admin.query(`UPDATE user_session SET revoked_at = now(), revoked_reason = 'LOGOUT' WHERE user_id = $1 AND revoked_at IS NULL`, [cashier.id]);
    const first = await h.admin.connect();
    const second = await h.admin.connect();
    try {
      await first.query('BEGIN');
      await first.query(`UPDATE app_user SET role = 'STATION', pos_department_id = $2 WHERE id = $1`, [cashier.id, pizzaDept]);
      await second.query('BEGIN');
      const insert = second.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'menu.view', 'GRANT', $1)`, [cashier.id])
        .then(() => null, (error: Error) => error.message);
      await sleep(200);
      await first.query('COMMIT');
      const outcome = await insert;
      if (outcome === null) await second.query('COMMIT').catch(() => undefined);
      else await second.query('ROLLBACK');
      expect(outcome).toMatch(/only have kds/);
    } finally {
      first.release();
      second.release();
    }
    expect(await h.count(`SELECT count(*) AS n FROM user_permission_override WHERE user_id = $1`, [cashier.id])).toBe(0);
  });
});

describe('database guards of the session class (2.2 part 3) and of the ticket audit', () => {
  const sessionInsert = `INSERT INTO user_session (id, user_id, refresh_token_hash, created_at, last_used_at, idle_expires_at, absolute_expires_at, session_class)
    VALUES ($1, $2, $3, $4, $4, $5, $6, $7)`;
  const hash = () => randomUUID().replaceAll('-', '').padEnd(64, '0');
  it('refused: a STATION session of class STANDARD, a Cashier session STATION_SCREEN, a finite screen expiry, an infinite standard absolute expiry, a future start, a second open screen session', async () => {
    const screen = await userId(h.users.Drinks!.username);
    const cashier = h.users.Cashier!.id;
    const now = new Date();
    const later = new Date(now.getTime() + 3_600_000);
    const cases: [unknown[], RegExp][] = [
      [[randomUUID(), screen, hash(), now, later, later, 'STANDARD'], /always STATION_SCREEN/],
      [[randomUUID(), cashier, hash(), now, 'infinity', 'infinity', 'STATION_SCREEN'], /always STATION_SCREEN/],
      [[randomUUID(), screen, hash(), now, later, 'infinity', 'STATION_SCREEN'], /no idle or absolute expiry/],
      [[randomUUID(), cashier, hash(), now, later, 'infinity', 'STANDARD'], /Only a department screen session/],
      [[randomUUID(), screen, hash(), new Date(now.getTime() + 600_000), 'infinity', 'infinity', 'STATION_SCREEN'], /cannot start in the future/],
      [[randomUUID(), screen, hash(), now, 'infinity', 'infinity', 'STATION_SCREEN'], /user_session_station_one_open/],
    ];
    for (const [params, message] of cases) {
      expect(await refusedAsRuntime(sessionInsert, params)).toMatch(message);
    }
    const open = (await sessionsOf(screen)).find(s => s.revoked_reason === null)!;
    expect(await refusedAsOwner(`UPDATE user_session SET session_class = 'STANDARD', class_changed_at = now() WHERE id = $1`, [open.id])).toMatch(/set at login only/);
    expect(await refusedAsOwner(`UPDATE user_session SET idle_expires_at = now() + interval '1 hour' WHERE id = $1`, [open.id])).toMatch(/keeps no idle or absolute expiry/);
    expect(await refusedAsRuntime(`UPDATE user_session SET session_class = 'STANDARD', class_changed_at = now() WHERE id = $1`, [open.id])).toMatch(/set at login only/);
    expect(await refusedAsRuntime(`UPDATE user_session SET idle_expires_at = now() WHERE id = $1`, [open.id])).toMatch(/keeps no idle or absolute expiry/);
  });

  it('a ticket audit row of a screen names its own session: another user\'s session is refused, its own is accepted (security re-review)', async () => {
    // A minimal ticket, written as the runtime role through the API path's tables is long; the schema owner sets one up.
    const day = randomUUID();
    const order = randomUUID();
    const ticket = randomUUID();
    const counter = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: uniq('C') })).json().id;
    const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Cat') })).json().id;
    const item = (await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Pepsi'), category_id: category, department_id: drinksDept, price: '100' })).json();
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO pos_business_day (id, branch_id, business_date, opened_by) VALUES ($1, $2, (now() AT TIME ZONE 'Asia/Karachi')::date, $3)`, [day, BRANCH, h.users.Owner!.id]);
      await client.query(`INSERT INTO pos_order_counter (branch_id, last_order_number) VALUES ($1, 1)`, [BRANCH]);
      await client.query(`INSERT INTO pos_order (id, branch_id, order_number, business_day_id, order_type, pos_table_id, pos_counter_id, taken_by, items_total, token_no)
        VALUES ($1, $2, 1, $3, 'TAKEAWAY', NULL, $4, $5, 100, 1)`, [order, BRANCH, day, counter, h.users.Owner!.id]);
      await client.query(`UPDATE pos_business_day SET last_token = 1 WHERE id = $1`, [day]);
      await client.query(`INSERT INTO kds_ticket (id, branch_id, order_id, department_id, batch_no) VALUES ($1, $2, $3, $4, 1)`, [ticket, BRANCH, order, drinksDept]);
      await client.query(`INSERT INTO pos_order_line (id, branch_id, order_id, batch_no, line_no, line_kind, menu_item_id, menu_item_size_id, department_id, ticket_id,
        item_name, size_name, quantity, unit_price, line_total, status) VALUES ($1, $2, $3, 1, 1, 'ITEM', $4, $5, $6, $7, 'Pepsi', 'Regular', 1, 100, 100, 'NEW')`,
      [randomUUID(), BRANCH, order, item.id, item.sizes[0].id, drinksDept, ticket]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const drinks = h.users.Drinks!;
    const drinksSession = (await sessionsOf(drinks.id)).find(s => s.revoked_reason === null)!.id;
    const ownerSession = (await sessionsOf(h.users.Owner!.id))[0].id;
    const line = (await h.admin.query('SELECT id FROM pos_order_line WHERE ticket_id = $1', [ticket])).rows[0].id;
    const audit = `INSERT INTO kds_ticket_audit (id, branch_id, ticket_id, order_id, action, line_ids, actor_id, actor_role, session_id)
      VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $8, $9)`;
    expect(await refusedAsRuntime(audit, [randomUUID(), BRANCH, ticket, order, 'READY', [line], drinks.id, 'STATION', ownerSession])).toMatch(/session of its own actor/);
    expect(await refusedAsRuntime(audit, [randomUUID(), BRANCH, ticket, order, 'READY', [line], h.users.Owner!.id, 'OWNER', drinksSession])).toMatch(/session of its own actor/);
    expect(await refusedAsRuntime(audit, [randomUUID(), BRANCH, ticket, order, 'READY', [line], drinks.id, 'STATION', null])).toMatch(/kds_ticket_audit_station/);
    expect(await refusedAsRuntime(audit, [randomUUID(), BRANCH, ticket, order, 'HANDOVER_READY', [line], drinks.id, 'STATION', drinksSession])).toMatch(/kds_ticket_audit_station/);
    expect(await refusedAsRuntime(audit, [randomUUID(), BRANCH, ticket, order, 'READY', [line], h.users.Pizza!.id, 'STATION',
      (await sessionsOf(h.users.Pizza!.id)).find(s => s.revoked_reason === null)?.id ?? null])).toMatch(/own department|kds_ticket_audit_station/);
    expect(await refusedAsRuntime(audit, [randomUUID(), BRANCH, ticket, order, 'READY', [line], drinks.id, 'STATION', drinksSession])).toBeNull();
    // A data change scoped to another department than its ticket's, and a KDS_TICKET without department, are refused.
    const change = `INSERT INTO data_change (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op, fields, home_node, department_id)
      VALUES ($1, $2, $3::text, $4::uuid, '{}', $5, 1, 999999, 'UPSERT', '{}'::jsonb, 'main', $6::uuid)`;
    expect(await refusedAsRuntime(change, [BRANCH, 'KDS_TICKET', ticket, ticket, 'kds.ticket.view', pizzaDept])).toMatch(/its ticket's department/);
    expect(await refusedAsRuntime(change, [BRANCH, 'KDS_TICKET', ticket, ticket, 'kds.ticket.view', null])).toMatch(/data_change_department_scope|scoped to its ticket's department/);
    expect(await refusedAsRuntime(change, [BRANCH, 'POS_ORDER', order, order, 'menu.view', null])).toMatch(/data_change_pos_order_permission/);
    expect(await refusedAsRuntime(change, [BRANCH, 'KDS_TICKET', ticket, ticket, 'menu.view', drinksDept])).toMatch(/data_change_kds_ticket_permission/);
  });
});
