import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { BUILT_IN_ROLE_LABELS, CUSTOM_ROLE_BASES } from '../../src/identity/domain/custom-role.js';
import { ALL_PERMISSION_CODES, CASHIER_STARTING_CODES, EDITABLE_ROLES, OWNER_MANAGER_ONLY_CODES, OWNER_ONLY_CODES } from '../../src/identity/domain/permissions.js';
import type { RoleListEntry } from '../../src/identity/application/role-list.js';
import { addUser, identityApp } from './helpers/identity-app.js';

/**
 * Mahir parity slice 7.1, custom roles (docs/engineering/mahir-7.1-custom-roles-contract.md 5, 9): the API with the
 * fake identity repository. Locks, races, SQL guards and the database actor check are in
 * tests/integration/mahir-7.1-custom-roles-postgres.test.ts.
 */
const PASSWORD = 'good-password-1';
let passwordHash: string;
const apps: FastifyInstance[] = [];
beforeAll(async () => { passwordHash = await hashPassword(PASSWORD); });
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const MENU = { name: 'Menu Admin', base_role: 'MANAGER', permissions: ['menu.view', 'menu.manage'] };

async function setup() {
  const ctx = identityApp();
  apps.push(ctx.app);
  const owner = addUser(ctx.repository, passwordHash, { username: 'owner.one', display_name: 'Owner One' });
  const manager = addUser(ctx.repository, passwordHash, { username: 'manager.one', role: 'MANAGER' });
  const cashier = addUser(ctx.repository, passwordHash, { username: 'cashier.one', role: 'CASHIER', display_name: 'Cashier One' });
  const login = async (username: string) => {
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: PASSWORD } });
    expect(response.statusCode).toBe(200);
    return { headers: { authorization: `Bearer ${response.json().access_token}` }, user: response.json().user as Json };
  };
  const { headers } = await login('owner.one');
  const as = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) =>
    ctx.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  const roles = async () => (await as('GET', '/api/permissions')).json().role_list as RoleListEntry[];
  const role = async (name: string) => (await roles()).find(r => r.name === name)!;
  const create = async (body: Json) => {
    const response = await as('POST', '/api/permissions/roles', body);
    expect({ status: response.statusCode, body: response.statusCode === 201 ? '' : response.body }).toEqual({ status: 201, body: '' });
    return (response.json().role_list as RoleListEntry[]).find(r => r.name === body.name)!;
  };
  const save = (entry: RoleListEntry, change: Json = {}) => as('PUT', `/api/permissions/roles/${entry.key}`, {
    name: entry.name, description: entry.description, active: entry.active, permissions: entry.permissions, revision: entry.revision, ...change,
  });
  const audits = (type = 'PERMISSIONS_CHANGED') => ctx.repository.audit.filter(e => e.event_type === type);
  return { ...ctx, owner, manager, cashier, login, as, roles, role, create, save, audits };
}

describe('GET /api/permissions role_list', () => {
  it('lists Owner and the six built-in roles, then the custom ones, with counts, staff and last change; catalog and roles stay', async () => {
    const ctx = await setup();
    addUser(ctx.repository, passwordHash, { username: 'old.cashier', role: 'CASHIER', active: false });
    await ctx.create(MENU);
    const body = (await ctx.as('GET', '/api/permissions')).json();
    expect(Object.keys(body).sort()).toEqual(['catalog', 'role_list', 'roles']);
    expect(body.role_list.map((r: Json) => r.key).slice(0, 7)).toEqual(['OWNER', ...EDITABLE_ROLES]);
    expect(body.role_list[0]).toMatchObject({ editable: false, permission_count: ALL_PERMISSION_CODES.length, staff_active: 1, last_changed_at: null });
    const cashier = body.role_list.find((r: Json) => r.key === 'CASHIER');
    expect(cashier).toEqual({
      key: 'CASHIER', kind: 'BUILT_IN', name: 'Cashier', description: null, base_role: 'CASHIER', active: true, editable: true,
      permissions: body.roles.CASHIER, permission_count: CASHIER_STARTING_CODES.length, staff_active: 1, staff_inactive: 1,
      last_changed_at: null, last_changed_by_name: null, revision: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
    expect(body.role_list[7]).toMatchObject({
      kind: 'CUSTOM', name: 'Menu Admin', description: null, base_role: 'MANAGER', active: true, editable: true, permissions: ['menu.view', 'menu.manage'],
      permission_count: 2, staff_active: 0, staff_inactive: 0, last_changed_at: ctx.clock.now.toISOString(), last_changed_by_name: 'Owner One',
    });
  });

  it('a built-in save records who changed the role last', async () => {
    const ctx = await setup();
    expect((await ctx.as('PUT', '/api/permissions/roles/STORE_KEEPER', { permissions: ['item.view'] })).statusCode).toBe(200);
    expect(await ctx.role('Store Keeper')).toMatchObject({ last_changed_by_name: 'Owner One', last_changed_at: ctx.clock.now.toISOString() });
    expect((await ctx.role('Cashier')).last_changed_at).toBeNull();
  });
});

describe('POST /api/permissions/roles', () => {
  it.each(CUSTOM_ROLE_BASES.map(base => [base]))('creates on the base %s', async base => {
    const ctx = await setup();
    expect(await ctx.create({ name: 'Two words', base_role: base, permissions: ['item.view'], description: ' For the trial ' }))
      .toMatchObject({ base_role: base, description: 'For the trial' });
  });

  it.each([
    ['base OWNER', { base_role: 'OWNER' }, 400, 'VALIDATION_ERROR'],
    ['base STATION', { base_role: 'STATION' }, 400, 'VALIDATION_ERROR'],
    ['base PURCHASER', { base_role: 'PURCHASER' }, 400, 'VALIDATION_ERROR'],
    ['no name', { name: '   ' }, 400, 'VALIDATION_ERROR'],
    ['a long name', { name: 'x'.repeat(61) }, 400, 'VALIDATION_ERROR'],
    ['a long note', { description: 'x'.repeat(301) }, 400, 'VALIDATION_ERROR'],
    ['an unknown field', { active: false }, 400, 'VALIDATION_ERROR'],
    ['a code twice', { permissions: ['menu.view', 'menu.view'] }, 400, 'VALIDATION_ERROR'],
    ['an unknown code', { permissions: ['item.fly'] }, 400, 'UNKNOWN_PERMISSION'],
    ['an open list', { permissions: ['menu.manage'] }, 400, 'PERMISSION_REQUIRES'],
    ['a built-in label, other case and spaces', { name: ' store   KEEPER ' }, 409, 'ROLE_NAME_TAKEN'],
    ['the name of a switched-off role', { name: 'TAKEN name' }, 409, 'ROLE_NAME_TAKEN'],
  ])('refuses %s and saves nothing', async (_label, change, status, error) => {
    const ctx = await setup();
    const taken = await ctx.create({ ...MENU, name: 'Taken Name' });
    expect((await ctx.save(taken, { active: false })).statusCode).toBe(200);
    const before = [await ctx.roles(), ctx.repository.audit.length];
    const response = await ctx.as('POST', '/api/permissions/roles', { ...MENU, ...change });
    expect([response.statusCode, response.json().error]).toEqual([status, error]);
    expect([await ctx.roles(), ctx.repository.audit.length]).toEqual(before);
  });

  it('caps: Owner-only codes on no base; Owner-and-Manager codes only on MANAGER', async () => {
    const ctx = await setup();
    const closed: Record<string, string[]> = {
      'purchase.return': ALL_PERMISSION_CODES.filter(c => !OWNER_ONLY_CODES.has(c)) as string[],
      'supplier.price.manage': ALL_PERMISSION_CODES.filter(c => !OWNER_ONLY_CODES.has(c)) as string[],
      'crm.followup.manage': ALL_PERMISSION_CODES.filter(c => !OWNER_ONLY_CODES.has(c)) as string[],
      'staff.view': ['staff.view'],
      'staff.manage': ['staff.view', 'staff.manage'],
    };
    for (const base of CUSTOM_ROLE_BASES) {
      for (const code of OWNER_ONLY_CODES) {
        const r = await ctx.as('POST', '/api/permissions/roles', { name: 'Capped', base_role: base, permissions: [code] });
        expect({ base, code, error: r.json().error }).toEqual({ base, code, error: 'OWNER_ONLY_PERMISSION' });
      }
      for (const code of OWNER_MANAGER_ONLY_CODES) {
        const r = await ctx.as('POST', '/api/permissions/roles', { name: `Capped ${base} ${code}`, base_role: base, permissions: closed[code] });
        expect({ base, code, error: r.json().error }).toEqual({ base, code, error: base === 'MANAGER' ? undefined : 'MANAGER_ONLY_PERMISSION' });
      }
    }
  });
});

describe('PUT /api/permissions/roles/:role', () => {
  it('renames, edits, switches off and on; each step has a full before / after row; a save without a change has none', async () => {
    const ctx = await setup();
    let entry = await ctx.create(MENU);
    const step = async (change: Json, expected: Json) => {
      const response = await ctx.save(entry, change);
      expect(response.statusCode).toBe(200);
      const before = { name: entry.name, description: entry.description, active: entry.active, permissions: entry.permissions };
      entry = (response.json().role_list as RoleListEntry[]).find(r => r.key === entry.key)!;
      const after = { name: entry.name, description: entry.description, active: entry.active, permissions: entry.permissions };
      expect(ctx.audits().at(-1)!.details).toEqual({ scope: 'CUSTOM_ROLE', role_id: entry.key, base_role: 'MANAGER', before, after, added: [], removed: [], ...expected });
    };
    expect(ctx.audits().at(-1)!.details).toEqual({
      scope: 'CUSTOM_ROLE', action: 'CREATED', role_id: entry.key, base_role: 'MANAGER', before: null,
      after: { name: 'Menu Admin', description: null, active: true, permissions: ['menu.view', 'menu.manage'] }, added: ['menu.view', 'menu.manage'], removed: [],
    });
    await step({ name: 'Menu Boss', description: 'Rates' }, { action: 'UPDATED' });
    await step({ permissions: ['menu.view', 'menu.price'] }, { action: 'UPDATED', added: ['menu.price'], removed: ['menu.manage'] });
    await step({ active: false }, { action: 'SWITCHED_OFF' });
    await step({ active: true }, { action: 'SWITCHED_ON' });
    // Case only: still his own name.
    await step({ name: 'MENU BOSS' }, { action: 'UPDATED' });
    const rows = ctx.repository.audit.length;
    expect((await ctx.save(entry)).statusCode).toBe(200);
    expect(ctx.repository.audit.length).toBe(rows);
  });

  it('needs the complete body with a revision, refuses base_role, and answers 404 / ROLE_NOT_EDITABLE / ROLE_NAME_TAKEN', async () => {
    const ctx = await setup();
    const entry = await ctx.create(MENU);
    await ctx.create({ ...MENU, name: 'Second' });
    const complete = { name: 'Menu Admin', description: null, active: true, permissions: ['menu.view'], revision: entry.revision };
    for (const missing of Object.keys(complete)) {
      const body = Object.fromEntries(Object.entries(complete).filter(([key]) => key !== missing));
      expect({ missing, status: (await ctx.as('PUT', `/api/permissions/roles/${entry.key}`, body)).statusCode }).toEqual({ missing, status: 400 });
    }
    expect((await ctx.save(entry, { base_role: 'CASHIER' })).json().error).toBe('VALIDATION_ERROR');
    expect((await ctx.save(entry, { name: 'second' })).json().error).toBe('ROLE_NAME_TAKEN');
    expect((await ctx.save(entry, { name: 'Cashier' })).json().error).toBe('ROLE_NAME_TAKEN');
    const unknown = await ctx.as('PUT', `/api/permissions/roles/${randomUUID()}`, complete);
    expect([unknown.statusCode, unknown.json().error]).toEqual([404, 'ROLE_NOT_FOUND']);
    for (const name of ['OWNER', 'PURCHASER', 'Cashier', 'nobody']) {
      for (const [method, url] of [['PUT', ''], ['POST', '/preview']] as const) {
        const response = await ctx.as(method, `/api/permissions/roles/${name}${url}`, { permissions: [] });
        expect({ name, status: response.statusCode, error: response.json().error }).toEqual({ name, status: 409, error: 'ROLE_NOT_EDITABLE' });
      }
    }
    expect((await ctx.role('Menu Admin')).permissions).toEqual(['menu.view', 'menu.manage']);
  });

  it('a stale editor gets 409 ROLE_CHANGED (custom and built-in), also after a rename or a seeded code; an old client without a revision still saves a built-in role', async () => {
    const ctx = await setup();
    const opened = await ctx.create(MENU);
    expect((await ctx.save(opened, { name: 'Menu Boss' })).statusCode).toBe(200);
    const stale = await ctx.save(opened, { permissions: [] });
    expect([stale.statusCode, stale.json().error]).toEqual([409, 'ROLE_CHANGED']);
    expect(await ctx.role('Menu Boss')).toMatchObject({ permissions: ['menu.view', 'menu.manage'] });

    const cashier = await ctx.role('Cashier');
    ctx.repository.rolePermissions.CASHIER.add('item.view');
    const url = '/api/permissions/roles/CASHIER';
    expect((await ctx.as('PUT', url, { permissions: cashier.permissions, revision: cashier.revision })).json().error).toBe('ROLE_CHANGED');
    expect(ctx.repository.rolePermissions.CASHIER.has('item.view')).toBe(true);
    const fresh = await ctx.role('Cashier');
    expect((await ctx.as('PUT', url, { permissions: cashier.permissions, revision: fresh.revision })).statusCode).toBe(200);
    expect((await ctx.as('PUT', url, { permissions: [] })).statusCode).toBe(200);
  });

  it('a role an active user has cannot be switched off (names in `users`); with inactive ones only it can', async () => {
    const ctx = await setup();
    const entry = await ctx.create({ ...MENU, name: 'Till', base_role: 'CASHIER' });
    ctx.repository.users.set(ctx.cashier.id, { ...ctx.cashier, custom_role_id: entry.key });
    const refused = await ctx.save(entry, { active: false });
    expect([refused.statusCode, refused.json().error, refused.json().users]).toEqual([409, 'ROLE_IN_USE', ['Cashier One']]);
    ctx.repository.users.set(ctx.cashier.id, { ...ctx.cashier, custom_role_id: entry.key, active: false });
    expect((await ctx.save(entry, { active: false })).statusCode).toBe(200);
    const back = await ctx.as('PATCH', `/api/users/${ctx.cashier.id}`, { active: true });
    expect([back.statusCode, back.json().error]).toEqual([409, 'ROLE_INACTIVE']);
    // Another role in the same save brings him back.
    expect((await ctx.as('PATCH', `/api/users/${ctx.cashier.id}`, { active: true, custom_role_id: null })).json()).toMatchObject({ active: true, custom_role: null });
  });

  it('editing the base changes no custom role, and the other way round', async () => {
    const ctx = await setup();
    const copy = await ctx.create({ name: 'Copy', base_role: 'CASHIER', permissions: (await ctx.role('Cashier')).permissions });
    expect((await ctx.as('PUT', '/api/permissions/roles/CASHIER', { permissions: ['menu.view'] })).statusCode).toBe(200);
    expect((await ctx.role('Copy')).permissions).toEqual(copy.permissions);
    expect((await ctx.save(copy, { permissions: [] })).statusCode).toBe(200);
    expect((await ctx.role('Cashier')).permissions).toEqual(['menu.view']);
  });
});

describe('POST /api/permissions/roles/:role/preview', () => {
  it('per person: gains, loses, a kept Allow, an Allow that stops working; writes nothing and equals the real result', async () => {
    const ctx = await setup();
    const entry = await ctx.create({ name: 'Till', base_role: 'CASHIER', permissions: ['menu.view', 'item.view', 'uom.view'] });
    const person = (username: string, active = true) =>
      addUser(ctx.repository, passwordHash, { username, display_name: username, role: 'CASHIER', custom_role_id: entry.key, active });
    const plain = person('a.plain');
    const keeps = person('b.keeps');
    const falls = person('c.falls');
    const gone = person('d.gone', false);
    ctx.repository.overrides.set(keeps.id, [{ code: 'uom.view', effect: 'GRANT' }, { code: 'brand.view', effect: 'DENY' }]);
    ctx.repository.overrides.set(falls.id, [{ code: 'item.create', effect: 'GRANT' }]);
    const permissions = ['menu.view', 'brand.view'];
    const before = [structuredClone(ctx.repository.customRoles.get(entry.key)), ctx.repository.audit.length];
    const response = await ctx.as('POST', `/api/permissions/roles/${entry.key}/preview`, { permissions });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      added: ['brand.view'], removed: ['item.view', 'uom.view'], revision: entry.revision,
      staff: [
        { id: plain.id, display_name: 'a.plain', active: true, gains: ['brand.view'], loses: ['item.view', 'uom.view'], keeps_by_allow: [] },
        { id: keeps.id, display_name: 'b.keeps', active: true, gains: [], loses: ['item.view'], keeps_by_allow: ['uom.view'] },
        { id: falls.id, display_name: 'c.falls', active: true, gains: ['brand.view'], loses: ['item.view', 'item.create', 'uom.view'], keeps_by_allow: [] },
        { id: gone.id, display_name: 'd.gone', active: false, gains: ['brand.view'], loses: ['item.view', 'uom.view'], keeps_by_allow: [] },
      ],
    });
    expect([ctx.repository.customRoles.get(entry.key), ctx.repository.audit.length]).toEqual(before);
    const effective = async (id: string) => (await ctx.as('GET', `/api/users/${id}/permissions`)).json().effective as string[];
    const people = response.json().staff as Json[];
    const was = await Promise.all(people.map(p => effective(p.id)));
    expect((await ctx.save(entry, { permissions })).statusCode).toBe(200);
    for (const [i, p] of people.entries()) {
      const now = await effective(p.id);
      expect(now.filter(c => !was[i]!.includes(c))).toEqual(p.gains);
      expect(was[i]!.filter(c => !now.includes(c))).toEqual(p.loses);
    }
  });

  it('a built-in preview lists only people without a custom role; the same caps apply', async () => {
    const ctx = await setup();
    const entry = await ctx.create({ ...MENU, base_role: 'CASHIER' });
    addUser(ctx.repository, passwordHash, { username: 'on.custom', role: 'CASHIER', custom_role_id: entry.key });
    const preview = (key: string, permissions: string[]) => ctx.as('POST', `/api/permissions/roles/${key}/preview`, { permissions });
    const ok = await preview('CASHIER', []);
    expect(ok.json().staff.map((s: Json) => s.id)).toEqual([ctx.cashier.id]);
    expect(ok.json().revision).toBe((await ctx.role('Cashier')).revision);
    expect((await preview(entry.key, ['users.manage'])).json().error).toBe('OWNER_ONLY_PERMISSION');
    expect((await preview(entry.key, ['menu.manage'])).json().error).toBe('PERMISSION_REQUIRES');
    expect((await preview('STATION', ['item.view'])).json().error).toBe('STATION_KDS_ONLY');
    expect((await preview(randomUUID(), [])).json().error).toBe('ROLE_NOT_FOUND');
  });
});

describe('users with a custom role', () => {
  it('login answer, /me, GET /api/users and the per-user permissions carry the role and its list', async () => {
    const ctx = await setup();
    const entry = await ctx.create({ ...MENU, base_role: 'CASHIER' });
    expect((await ctx.as('PATCH', `/api/users/${ctx.cashier.id}`, { custom_role_id: entry.key })).json())
      .toMatchObject({ role: 'CASHIER', custom_role: { id: entry.key, name: 'Menu Admin' } });
    const { headers, user } = await ctx.login('cashier.one');
    expect(user).toMatchObject({ role: 'CASHIER', custom_role: { id: entry.key, name: 'Menu Admin' }, permissions: ['menu.view', 'menu.manage'] });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers })).json()).toEqual(user);
    const list = (await ctx.as('GET', '/api/users')).json() as Json[];
    expect(list.map(u => [u.username, u.custom_role?.name ?? null])).toContainEqual(['cashier.one', 'Menu Admin']);
    expect((await ctx.as('GET', `/api/users/${ctx.cashier.id}/permissions`)).json()).toEqual({
      user_id: ctx.cashier.id, role: 'CASHIER', custom_role: { id: entry.key, name: 'Menu Admin' }, role_permissions: ['menu.view', 'menu.manage'],
      overrides: [], effective: ['menu.view', 'menu.manage'],
    });
    // The caps of a personal Allow follow the base.
    expect((await ctx.as('PUT', `/api/users/${ctx.cashier.id}/permissions`, { overrides: [{ code: 'purchase.return', effect: 'GRANT' }] })).json().error)
      .toBe('MANAGER_ONLY_PERMISSION');
  });

  it('creates with custom_role_id: the base is set by the server; a different role, an unknown or switched-off role is refused', async () => {
    const ctx = await setup();
    const entry = await ctx.create({ ...MENU, base_role: 'CASHIER' });
    const kitchenRole = await ctx.create({ name: 'Cold side', base_role: 'KITCHEN', permissions: ['item.view'] });
    const post = (body: Json) => ctx.as('POST', '/api/users', { display_name: 'New', temporary_password: 'temporary-1', ...body });
    const made = await post({ username: 'new.one', custom_role_id: entry.key });
    expect([made.statusCode, made.json().role, made.json().custom_role]).toEqual([201, 'CASHIER', { id: entry.key, name: 'Menu Admin' }]);
    expect(ctx.audits('USER_CREATED').at(-1)!.details).toMatchObject({ role: 'CASHIER', custom_role_id: entry.key, custom_role_name: 'Menu Admin' });
    expect((await post({ username: 'new.two', custom_role_id: entry.key, role: 'CASHIER' })).statusCode).toBe(201);
    for (const [body, status, error] of [
      [{ custom_role_id: entry.key, role: 'MANAGER' }, 400, 'VALIDATION_ERROR'], [{}, 400, 'VALIDATION_ERROR'], [{ custom_role_id: null }, 400, 'VALIDATION_ERROR'],
      [{ custom_role_id: randomUUID() }, 404, 'ROLE_NOT_FOUND'], [{ custom_role_id: kitchenRole.key }, 400, 'KITCHEN_LOCATION_REQUIRED'],
      [{ custom_role_id: entry.key, kitchen_location_id: randomUUID() }, 400, 'KITCHEN_LOCATION_NOT_ALLOWED'],
    ] as const) {
      const response = await post({ username: 'new.bad', ...body });
      expect({ body, status: response.statusCode, error: response.json().error }).toEqual({ body, status, error });
    }
    expect((await ctx.save(kitchenRole, { active: false })).statusCode).toBe(200);
    const stored = ctx.repository.customRoles.get(entry.key)!;
    ctx.repository.customRoles.set(entry.key, { ...stored, active: false });
    expect((await post({ username: 'new.bad', custom_role_id: entry.key })).json().error).toBe('ROLE_INACTIVE');
  });

  it('PATCH: the same role alone keeps the custom role; another role or null clears it; every change of list clears Allow / Block', async () => {
    const ctx = await setup();
    const one = await ctx.create({ ...MENU, name: 'One', base_role: 'CASHIER' });
    const two = await ctx.create({ ...MENU, name: 'Two', base_role: 'CASHIER' });
    const id = ctx.cashier.id;
    const patch = async (body: Json) => (await ctx.as('PATCH', `/api/users/${id}`, body)).json();
    const allow = () => ctx.repository.overrides.set(id, [{ code: 'item.view', effect: 'GRANT' }]);
    const overrides = () => ctx.repository.overrides.get(id) ?? [];
    allow();
    expect((await patch({ custom_role_id: one.key })).custom_role.name).toBe('One');
    expect(overrides()).toEqual([]);
    expect(ctx.audits('USER_UPDATED').at(-1)!.details).toEqual({
      before: { custom_role_id: null, custom_role_name: null }, after: { custom_role_id: one.key, custom_role_name: 'One' }, sessions_revoked: 0,
      overrides_cleared: [{ code: 'item.view', effect: 'GRANT' }],
    });
    allow();
    const rows = ctx.repository.audit.length;
    expect((await patch({ role: 'CASHIER' })).custom_role.name).toBe('One');
    expect((await patch({ role: 'CASHIER', custom_role_id: one.key })).custom_role.name).toBe('One');
    expect([overrides().length, ctx.repository.audit.length]).toEqual([1, rows]);
    expect((await patch({ custom_role_id: two.key })).custom_role.name).toBe('Two');
    expect(overrides()).toEqual([]);
    allow();
    expect(await patch({ custom_role_id: null })).toMatchObject({ role: 'CASHIER', custom_role: null });
    expect(overrides()).toEqual([]);
    await patch({ custom_role_id: one.key });
    expect(await patch({ role: 'MANAGER' })).toMatchObject({ role: 'MANAGER', custom_role: null });
    expect(await patch({ custom_role_id: one.key })).toMatchObject({ role: 'CASHIER', custom_role: { name: 'One' } });
    expect(await patch({ custom_role_id: two.key, role: 'MANAGER' })).toMatchObject({ error: 'VALIDATION_ERROR' });
    const own = await ctx.as('PATCH', `/api/users/${ctx.owner.id}`, { custom_role_id: one.key });
    expect([own.statusCode, own.json().error]).toEqual([409, 'CANNOT_CHANGE_SELF']);
  });
});

describe('who may do it', () => {
  it('every role route: 401 without a login, 403 for a Manager; a Manager may not assign either', async () => {
    const ctx = await setup();
    const entry = await ctx.create(MENU);
    const { headers } = await ctx.login('manager.one');
    for (const [method, url] of [
      ['GET', '/api/permissions'], ['POST', '/api/permissions/roles'], ['PUT', `/api/permissions/roles/${entry.key}`], ['PUT', '/api/permissions/roles/CASHIER'],
      ['POST', `/api/permissions/roles/${entry.key}/preview`], ['POST', '/api/permissions/roles/CASHIER/preview'], ['GET', '/api/users'], ['POST', '/api/users'],
      ['PATCH', `/api/users/${ctx.cashier.id}`], ['GET', `/api/users/${ctx.cashier.id}/permissions`],
    ] as const) {
      const payload = method === 'GET' ? {} : { payload: {} };
      expect({ url, status: (await ctx.app.inject({ method, url, ...payload })).statusCode }).toEqual({ url, status: 401 });
      const refused = await ctx.app.inject({ method, url, headers, ...payload });
      expect({ url, status: refused.statusCode, error: refused.json().error }).toEqual({ url, status: 403, error: 'FORBIDDEN' });
    }
  });
});

describe('GET /api/permissions/who (Mahir 7.2)', () => {
  it('Owner only; active users by name, the same answer as per user; no login data', async () => {
    const ctx = await setup();
    addUser(ctx.repository, passwordHash, { username: 'gone.one', role: 'MANAGER', active: false });
    ctx.repository.overrides.set(ctx.cashier.id, [{ code: 'customer.credit.manage', effect: 'GRANT' }, { code: 'pos.day.manage', effect: 'DENY' }]);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/permissions/who' })).statusCode).toBe(401);
    for (const username of ['manager.one', 'cashier.one']) {
      const { headers } = await ctx.login(username);
      expect((await ctx.app.inject({ method: 'GET', url: '/api/permissions/who', headers })).statusCode).toBe(403);
    }
    const response = await ctx.as('GET', '/api/permissions/who');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const { people } = response.json() as { people: Json[] };
    expect(people.map(p => p.id).sort()).toEqual([ctx.owner.id, ctx.manager.id, ctx.cashier.id].sort());
    expect(people.map(p => p.display_name)).toEqual(people.map(p => p.display_name as string).sort((a, b) => a.localeCompare(b)));
    for (const { id, display_name: _name, ...rights } of people) {
      void _name;
      expect({ user_id: id, ...rights }).toEqual((await ctx.as('GET', `/api/users/${id}/permissions`)).json());
    }
  });
});

describe('fixed facts', () => {
  it('the built-in labels equal those the screens show', () => {
    const source = readFileSync(resolve('../frontend/src/lib/auth-types.ts'), 'utf8');
    for (const [role, label] of Object.entries(BUILT_IN_ROLE_LABELS)) expect(source).toContain(`${role}: '${label}'`);
  });

  it('a later migration may not write into custom_role_permission unless it is named here (contract 6)', () => {
    const allowed = new Set<string>([]);
    const own = '202612310410_identity_custom_roles.sql';
    const writes = /(insert\s+into|update|delete\s+from|merge\s+into|truncate(\s+table)?|copy)\s+(only\s+)?("?\w+"?\.)?"?custom_role_permission\b/i;
    expect(writes.test("INSERT INTO custom_role_permission (custom_role_id) VALUES ('x')")).toBe(true);
    const found = readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql') && !allowed.has(name))
      .filter(name => writes.test(readFileSync(resolve('migrations', name), 'utf8')));
    expect(readdirSync(resolve('migrations'))).toContain(own);
    expect(found).toEqual([]);
  });
});
