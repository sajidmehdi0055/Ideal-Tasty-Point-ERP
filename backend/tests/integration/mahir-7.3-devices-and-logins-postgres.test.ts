import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RoleListEntry } from '../../src/identity/application/role-list.js';
import type { SessionView, UserSessionRow } from '../../src/identity/application/user-service.js';
import { createHarness, uniq, type User } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 7.3, devices and logins of all users (docs/engineering/mahir-7.3-devices-and-logins-contract.md 5,
 * criteria 1 to 5) on real PostgreSQL as the runtime role with the shipped grants, through the real login.
 */
const h = createHarness('mahir73');
const URL = '/api/users/sessions';
const all = async (who = 'Owner') => (await h.ok(who, 'GET', URL)).json().sessions as UserSessionRow[];
const sidOf = (user: User) => JSON.parse(Buffer.from(user.token.split('.')[1]!, 'base64url').toString()).sid as string;
const sessionOf = (who: string) => sidOf(h.users[who]!);
const again = (key: string, who: string) => h.login(key, h.users[who]!.username);
/** A phone that receives alerts on this login (what the subscribe route stores). */
const alerts = (who: string, label: string) => h.admin.query(
  `INSERT INTO push_subscription (id, user_id, session_id, endpoint, p256dh, auth_secret, device_label, lock_screen_ack_at)
   SELECT $1, user_id, id, $2, $3, $4, $5, now() FROM user_session WHERE id = $6`,
  [randomUUID(), `https://push.stub.test/${randomUUID()}`, 'B'.repeat(87), 'A'.repeat(22), label, sessionOf(who)]);
const expire = (who: string) => h.admin.query(`UPDATE user_session SET idle_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1`, [sessionOf(who)]);

beforeAll(async () => {
  await h.setUp();
  const kitchen = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).json().id as string;
  const department = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: uniq('Pizza') })).json().id as string;
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Store', 'STORE_KEEPER');
  await h.addUser('Cook', 'KITCHEN', { kitchen });
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Accountant', 'ACCOUNTANT', { branch: 'branch-two' });
  await h.addUser('Screen', 'STATION', { department });
  await h.addUser('Old', 'PURCHASER');
  const name = uniq('Role');
  const answer = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name, base_role: 'CASHIER', permissions: ['menu.view'] })).json();
  await h.addUser('Rider', 'CASHIER');
  await h.ok('Owner', 'PATCH', `/api/users/${h.users.Rider!.id}`, { custom_role_id: (answer.role_list as RoleListEntry[]).find(r => r.name === name)!.key });
  await h.login('Rider', h.users.Rider!.username);
  // The Owner has a second login, the Manager three: a phone, an expired one with alerts and an expired one without.
  await again('OwnerPhone', 'Owner');
  await again('ManagerPhone', 'Manager');
  await alerts('ManagerPhone', 'Manager phone');
  await h.admin.query(`UPDATE user_session SET session_class = 'APPROVAL_PHONE', class_changed_at = now() WHERE id = $1`, [sessionOf('ManagerPhone')]);
  await again('ManagerTablet', 'Manager');
  await alerts('ManagerTablet', 'Old tablet');
  await expire('ManagerTablet');
  await again('ManagerDesk', 'Manager');
  await expire('ManagerDesk');
  await again('CashierGone', 'Cashier');
  await h.ok('Owner', 'POST', `/api/users/${h.users.Cashier!.id}/sessions/${sessionOf('CashierGone')}/revoke`, undefined, 204);
  // Switched off through the API (his logins end), and one that is off in the database only: both follow the per-user list.
  await h.addUser('Off', 'MANAGER');
  await h.ok('Owner', 'PATCH', `/api/users/${h.users.Off!.id}`, { active: false });
  await h.addUser('OffWithLogin', 'MANAGER');
  await h.admin.query('UPDATE app_user SET active = false WHERE id = $1', [h.users.OffWithLogin!.id]);
}, 180_000);
afterAll(() => h.tearDown());

describe('GET /api/users/sessions (Mahir 7.3)', () => {
  it('the rows of each person equal GET /api/users/:id/sessions; people by name, the current login first (criterion 1)', async () => {
    const answer = await all();
    const users = (await h.ok('Owner', 'GET', '/api/users')).json() as { id: string; display_name: string; role: string; custom_role: unknown }[];
    let seen = 0;
    for (const user of users) {
      const mine = answer.filter(row => row.user.id === user.id);
      seen += mine.length;
      const own = (await h.ok('Owner', 'GET', `/api/users/${user.id}/sessions`)).json() as SessionView[];
      const expected = [...own].sort((a, b) => Number(b.id === sessionOf('Owner')) - Number(a.id === sessionOf('Owner')));
      // Asking is itself a use of the current login, so its own time moves on.
      const still = (row: SessionView) => (row.id === sessionOf('Owner') ? { ...row, last_used_at: '', idle_expires_at: '' } : row);
      expect(mine.map(({ user: _user, current: _current, ...view }) => { void _user; void _current; return still(view); })).toEqual(expected.map(still));
      for (const row of mine) expect(row.user).toEqual({ id: user.id, display_name: user.display_name, role: user.role, custom_role: user.custom_role });
    }
    expect(answer).toHaveLength(seen);
    expect(answer.map(row => row.user.display_name)).toEqual([...answer.map(row => row.user.display_name)].sort((a, b) => a.localeCompare(b)));

    const ids = answer.map(row => row.id);
    for (const who of ['Owner', 'OwnerPhone', 'Manager', 'ManagerPhone', 'ManagerTablet', 'Accountant', 'Screen', 'Old', 'Rider']) expect(ids, who).toContain(sessionOf(who));
    for (const who of ['ManagerDesk', 'CashierGone', 'Off']) expect(ids, who).not.toContain(sessionOf(who));
    const row = (who: string) => answer.find(entry => entry.id === sessionOf(who))!;
    expect(row('ManagerPhone')).toMatchObject({ session_class: 'APPROVAL_PHONE', device_label: 'Manager phone', push_on: true, login_expired: false });
    expect(row('ManagerTablet')).toMatchObject({ device_label: 'Old tablet', push_on: true, login_expired: true });
    expect(row('Screen')).toMatchObject({ session_class: 'STATION_SCREEN', idle_expires_at: null, absolute_expires_at: null });
    expect(row('Rider').user.custom_role).toEqual({ id: expect.any(String), name: expect.stringMatching(/^Role /) });
  });

  it('403 / 401 for everyone else; no token, hash or address; /api/users/:id still works (criterion 2)', async () => {
    for (const who of ['Manager', 'Cashier', 'Rider', 'Accountant', 'Screen']) expect((await h.call(who, 'GET', URL)).statusCode, who).toBe(403);
    expect((await h.app.inject({ method: 'GET', url: URL })).statusCode).toBe(401);
    const answer = await h.ok('Owner', 'GET', URL);
    expect([answer.headers['cache-control'], answer.headers.etag]).toEqual(['no-store', undefined]);
    expect(Object.keys(answer.json())).toEqual(['sessions']);
    for (const row of answer.json().sessions as UserSessionRow[]) {
      expect(Object.keys(row).sort()).toEqual(['absolute_expires_at', 'created_at', 'current', 'device_label', 'id', 'idle_expires_at', 'last_used_at',
        'lock_screen_ack', 'login_expired', 'push_on', 'session_class', 'user', 'user_agent']);
      expect(Object.keys(row.user).sort()).toEqual(['custom_role', 'display_name', 'id', 'role']);
    }
    expect(answer.body).not.toMatch(/token|hash|127\.0\.0\.1|push\.stub/i);
    expect((await h.call('Owner', 'PATCH', `/api/users/${h.users.Store!.id}`, { display_name: 'Store Person' })).statusCode).toBe(200);
  });

  it('`current` is the login that asks, for two logins of the same Owner (criterion 3)', async () => {
    for (const who of ['Owner', 'OwnerPhone']) {
      const answer = await all(who);
      expect(answer.filter(row => row.current).map(row => row.id)).toEqual([sessionOf(who)]);
      expect(answer.filter(row => row.user.id === h.users.Owner!.id)[0]!.id).toBe(sessionOf(who));
    }
  });

  it('the number of queries does not grow with users or logins (criterion 4)', async () => {
    const measure = async () => {
      const query = vi.spyOn(h.runtime, 'query');
      const connect = vi.spyOn(h.runtime, 'connect');
      try {
        const logins = (await all()).length;
        return { logins, queries: Math.max(query.mock.calls.length, connect.mock.calls.length) };
      } finally {
        query.mockRestore();
        connect.mockRestore();
      }
    };
    const first = await measure();
    for (let i = 0; i < 8; i += 1) {
      await h.addUser(`More${i}`, 'CASHIER');
      await again(`More${i}b`, `More${i}`);
    }
    const second = await measure();
    expect(second.logins).toBe(first.logins + 16);
    expect(first.queries).toBeGreaterThan(0);
    expect(second.queries).toBe(first.queries);
  });

  it('sign out ends that login only, everywhere all of that person; in the list and in the security log (criterion 5)', async () => {
    const log = async (who: string) => (await h.admin.query(
      `SELECT event_type, actor_user_id, details->>'session_id' AS session_id FROM identity_audit
       WHERE target_user_id = $1 AND event_type IN ('SESSION_REVOKED', 'SESSIONS_REVOKED') ORDER BY occurred_at, id`, [h.users[who]!.id])).rows;
    await h.addUser('Leaver', 'CASHIER');
    await again('LeaverPhone', 'Leaver');
    await again('LeaverTablet', 'Leaver');
    const others = async () => (await all()).filter(row => row.user.id !== h.users.Leaver!.id).map(row => row.id);
    const mine = async () => (await all()).filter(row => row.user.id === h.users.Leaver!.id).map(row => row.id).sort();
    const before = await others();
    await h.ok('Owner', 'POST', `/api/users/${h.users.Leaver!.id}/sessions/${sessionOf('LeaverPhone')}/revoke`, undefined, 204);
    expect(await mine()).toEqual([sessionOf('Leaver'), sessionOf('LeaverTablet')].sort());
    expect((await h.call('LeaverPhone', 'GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await h.call('Leaver', 'GET', '/api/auth/me')).statusCode).toBe(200);
    expect(await log('Leaver')).toEqual([{ event_type: 'SESSION_REVOKED', actor_user_id: h.users.Owner!.id, session_id: sessionOf('LeaverPhone') }]);
    const second = await h.call('Owner', 'POST', `/api/users/${h.users.Leaver!.id}/sessions/${sessionOf('LeaverPhone')}/revoke`);
    expect([second.statusCode, second.json().error]).toEqual([404, 'SESSION_NOT_FOUND']);

    await h.ok('Owner', 'POST', `/api/users/${h.users.Leaver!.id}/revoke-sessions`, undefined, 204);
    expect(await mine()).toEqual([]);
    expect((await h.call('Leaver', 'GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await log('Leaver')).map(row => row.event_type)).toEqual(['SESSION_REVOKED', 'SESSIONS_REVOKED']);
    expect(await others()).toEqual(before);
  });
});
