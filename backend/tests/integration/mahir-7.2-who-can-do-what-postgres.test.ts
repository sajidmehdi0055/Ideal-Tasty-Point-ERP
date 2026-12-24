import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PersonPermissions } from '../../src/identity/application/permission-service.js';
import type { RoleListEntry } from '../../src/identity/application/role-list.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 7.2, who can do what (docs/engineering/mahir-7.2-who-can-do-what-contract.md 5, criteria 1 to 3)
 * on real PostgreSQL as the runtime role with the shipped grants, through the real login.
 */
const h = createHarness('mahir72');
const URL = '/api/permissions/who';
const people = async () => (await h.ok('Owner', 'GET', URL)).json().people as PersonPermissions[];
const person = async (who: string) => (await people()).find(p => p.id === h.users[who]!.id);

async function customUser(name: string, base_role: string, permissions: string[], overrides: [string, 'GRANT' | 'DENY'][] = []) {
  const roleName = uniq('Role');
  const answer = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name: roleName, base_role, permissions })).json();
  const entry = (answer.role_list as RoleListEntry[]).find(r => r.name === roleName)!;
  await h.addUser(name, base_role);
  await h.ok('Owner', 'PATCH', `/api/users/${h.users[name]!.id}`, { custom_role_id: entry.key });
  if (overrides.length > 0) {
    await h.ok('Owner', 'PUT', `/api/users/${h.users[name]!.id}/permissions`, { overrides: overrides.map(([code, effect]) => ({ code, effect })) });
  }
  return entry;
}

beforeAll(async () => {
  await h.setUp();
  const kitchen = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).json().id as string;
  const department = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: uniq('Pizza') })).json().id as string;
  await h.addUser('Owner2', 'OWNER');
  // item.view blocked: everything that needs it falls too.
  await h.addUser('Manager', 'MANAGER', { overrides: [['item.view', 'DENY']] });
  await h.addUser('Store', 'STORE_KEEPER', { overrides: [['receipt.create', 'GRANT'], ['wastage.record', 'DENY']] });
  await h.addUser('Cook', 'KITCHEN', { kitchen });
  await h.addUser('Cashier', 'CASHIER', { overrides: [['customer.credit.manage', 'GRANT'], ['pos.day.manage', 'DENY'], ['pos.payment.take', 'GRANT']] });
  await h.addUser('Accountant', 'ACCOUNTANT', { branch: 'branch-two' });
  await h.addUser('Screen', 'STATION', { department });
  // Stored although the API refuses them: a login that can never hold them, and codes outside the catalog.
  await h.addUser('Old', 'PURCHASER', { overrides: [['item.view', 'GRANT']] });
  await h.addUser('Legacy', 'CASHIER', { overrides: [['purchase.return', 'GRANT'], ['legacy.gone', 'GRANT'], ['legacy.blocked', 'DENY']] });
  await customUser('Rider', 'CASHIER', ['menu.view', 'pos.order.view'], [['menu.view', 'DENY'], ['item.view', 'GRANT']]);
  const seeded = await customUser('Seeded', 'MANAGER', ['menu.view', 'item.view']);
  await h.admin.query(`INSERT INTO custom_role_permission (custom_role_id, permission_code, granted_by) VALUES ($1, 'legacy.code', $2)`, [seeded.key, h.users.Owner!.id]);
  await h.addUser('Gone', 'MANAGER');
  await h.ok('Owner', 'PATCH', `/api/users/${h.users.Gone!.id}`, { active: false });
}, 180_000);
afterAll(() => h.tearDown());

describe('GET /api/permissions/who (Mahir 7.2)', () => {
  it('every active user, by name, equal to GET /api/users/:id/permissions; no login data (criterion 1)', async () => {
    const answer = await people();
    const users = (await h.ok('Owner', 'GET', '/api/users')).json() as { id: string; display_name: string; active: boolean }[];
    expect(answer.map(p => p.id).sort()).toEqual(users.filter(u => u.active).map(u => u.id).sort());
    expect(answer.map(p => p.display_name)).toEqual([...answer.map(p => p.display_name)].sort((a, b) => a.localeCompare(b)));
    expect(new Set(answer.map(p => p.role)).size).toBe(8);
    for (const { id, display_name, ...rights } of answer) {
      expect(display_name).toBe(users.find(u => u.id === id)!.display_name);
      expect({ user_id: id, ...rights }).toEqual((await h.ok('Owner', 'GET', `/api/users/${id}/permissions`)).json());
    }
    for (const entry of answer) {
      expect(Object.keys(entry).sort()).toEqual(['custom_role', 'display_name', 'effective', 'id', 'overrides', 'role', 'role_permissions']);
    }
  });

  it('the mixed cases are really there: Allow, Block, a missing needed code, a code nobody of that kind can hold, a code outside the catalog', async () => {
    const manager = (await person('Manager'))!;
    expect(manager.role_permissions).toContain('item.create');
    expect(manager.effective).not.toContain('item.create');
    expect((await person('Cashier'))!.effective).toContain('customer.credit.manage');
    expect((await person('Cashier'))!.effective).not.toContain('pos.day.manage');
    expect((await person('Screen'))!.effective).toEqual(['kds.ticket.view', 'kds.ticket.ready']);
    expect((await person('Old'))!.effective).toEqual([]);
    expect((await person('Legacy'))!.overrides.map(o => o.code)).toEqual(expect.arrayContaining(['legacy.gone', 'legacy.blocked']));
    expect((await person('Legacy'))!.effective).not.toContain('purchase.return');
    expect((await person('Seeded'))!.role_permissions).toEqual(['item.view', 'menu.view']);
    const rider = (await person('Rider'))!;
    expect([rider.custom_role?.name, rider.effective]).toEqual([expect.stringMatching(/^Role /), ['item.view', 'pos.order.view']]);
  });

  it('the people under a code are those the server itself names for it (criterion 5)', async () => {
    const answer = await people();
    for (const code of ['menu.view', 'item.view', 'pos.payment.take', 'kds.ticket.view']) {
      const branch = await h.identityRepository.listUsersWithPermission('branch-main', code);
      const accountant = h.users.Accountant!.id;
      expect(answer.filter(p => p.effective.includes(code) && p.id !== accountant).map(p => p.id).sort()).toEqual(branch.map(u => u.userId).sort());
    }
  });

  it('switched-off users are absent; 401 / 403 for everyone else; nothing is written (criterion 2)', async () => {
    expect(await person('Gone')).toBeUndefined();
    const state = async () => (await h.admin.query(`SELECT
      (SELECT count(*)::int FROM identity_audit) AS audit,
      (SELECT md5(string_agg(u::text, '|' ORDER BY id)) FROM app_user u) AS users,
      (SELECT md5(string_agg(o::text, '|' ORDER BY user_id, permission_code)) FROM user_permission_override o) AS overrides,
      (SELECT md5(string_agg(r::text, '|' ORDER BY role, permission_code)) FROM role_permission r) AS role_codes,
      (SELECT md5(string_agg(c::text, '|' ORDER BY custom_role_id, permission_code)) FROM custom_role_permission c) AS custom_codes`)).rows[0];
    // A department screen is refused by its own guard, which logs the attempt (POS-2 6.13), so it goes first.
    const screen = await h.call('Screen', 'GET', URL);
    expect([screen.statusCode, screen.json().error]).toEqual([403, 'STATION_NOT_ALLOWED']);
    const before = await state();
    for (const who of ['Manager', 'Store', 'Cook', 'Cashier', 'Accountant', 'Old', 'Rider', 'Seeded']) {
      const refused = await h.call(who, 'GET', URL);
      expect({ who, status: refused.statusCode, error: refused.json().error }).toEqual({ who, status: 403, error: 'FORBIDDEN' });
    }
    expect((await h.app.inject({ method: 'GET', url: URL })).statusCode).toBe(401);
    const answer = await h.ok('Owner', 'GET', URL);
    expect([answer.headers['cache-control'], answer.headers.etag]).toEqual(['no-store', undefined]);
    expect(await state()).toEqual(before);
  });

  it('the number of queries does not grow with the number of users (criterion 3)', async () => {
    const queries = async () => {
      const query = vi.spyOn(h.runtime, 'query');
      const connect = vi.spyOn(h.runtime, 'connect');
      try {
        const count = (await people()).length;
        // Pool.query itself takes a connection, so the greater of the two counts everything.
        return { count, queries: Math.max(query.mock.calls.length, connect.mock.calls.length) };
      } finally {
        query.mockRestore();
        connect.mockRestore();
      }
    };
    const first = await queries();
    for (let i = 0; i < 15; i += 1) await h.addUser(`More${i}`, 'CASHIER', { overrides: [['customer.credit.manage', 'GRANT']] });
    const second = await queries();
    expect(second.count).toBe(first.count + 15);
    expect(first.queries).toBeGreaterThan(0);
    expect(second.queries).toBe(first.queries);
  });
});
