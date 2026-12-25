import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { requireAuthenticated } from '../../src/auth/context.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { KITCHEN_STARTING_CODES } from '../../src/identity/domain/permissions.js';
import { addUser, identityApp } from './helpers/identity-app.js';

/** ADR-0019 D-02 (slice S1): Kitchen role and the user <-> kitchen link, through the API. */
const PASSWORD = 'good-password-1';
let passwordHash: string;
const apps: FastifyInstance[] = [];
beforeAll(async () => { passwordHash = await hashPassword(PASSWORD); });
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const UPPER = '11111111-1111-4111-8111-111111111111';
const LOWER = '22222222-2222-4222-8222-222222222222';
const STORE = '33333333-3333-4333-8333-333333333333';
const FREEZER = '44444444-4444-4444-8444-444444444444';
const OTHER_BRANCH_KITCHEN = '55555555-5555-4555-8555-555555555555';
const CLOSED_KITCHEN = '66666666-6666-4666-8666-666666666666';

async function setup() {
  const ctx = identityApp();
  apps.push(ctx.app);
  const loc = (id: string, name: string, location_type: string, branch_id = 'branch-main', active = true) =>
    ctx.repository.locations.set(id, { id, name, location_type, branch_id, active });
  loc(UPPER, 'Upper Kitchen', 'KITCHEN');
  loc(LOWER, 'Lower Kitchen', 'KITCHEN');
  loc(STORE, 'Main Store', 'STORE');
  loc(FREEZER, 'Upper Freezer', 'FREEZER');
  loc(OTHER_BRANCH_KITCHEN, 'Other Kitchen', 'KITCHEN', 'branch-other');
  loc(CLOSED_KITCHEN, 'Old Kitchen', 'KITCHEN', 'branch-main', false);
  addUser(ctx.repository, passwordHash, { username: 'owner.one' });
  const tokenFor = async (username: string) => {
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: PASSWORD } });
    expect(response.statusCode).toBe(200);
    return { headers: { authorization: `Bearer ${response.json().access_token}` }, body: response.json() };
  };
  const owner = (await tokenFor('owner.one')).headers;
  const create = (payload: Record<string, unknown>) => ctx.app.inject({
    method: 'POST', url: '/api/users', headers: owner,
    payload: { username: 'upper.kitchen', display_name: 'Upper Kitchen Login', temporary_password: 'temp-pass-1', ...payload },
  });
  const patch = (id: string, payload: Record<string, unknown>) =>
    ctx.app.inject({ method: 'PATCH', url: `/api/users/${id}`, headers: owner, payload });
  return { ...ctx, tokenFor, owner, create, patch };
}

describe('POST /api/users with role KITCHEN', () => {
  it('creates a Kitchen user linked to an active KITCHEN location of the branch; the link is in the summary and the audit', async () => {
    const ctx = await setup();
    const response = await ctx.create({ role: 'KITCHEN', kitchen_location_id: UPPER });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ role: 'KITCHEN', kitchen_location: { id: UPPER, name: 'Upper Kitchen' } });
    const audit = ctx.repository.audit.find(e => e.event_type === 'USER_CREATED' && e.target_user_id === response.json().id);
    expect(audit?.details).toMatchObject({ role: 'KITCHEN', kitchen_location_id: UPPER });
    const list = await ctx.app.inject({ method: 'GET', url: '/api/users', headers: ctx.owner });
    expect(list.json().find((u: { role: string }) => u.role === 'KITCHEN').kitchen_location).toEqual({ id: UPPER, name: 'Upper Kitchen' });
  });

  it('400 KITCHEN_LOCATION_REQUIRED without a kitchen (absent or null); nothing is created', async () => {
    const ctx = await setup();
    for (const extra of [{}, { kitchen_location_id: null }]) {
      const response = await ctx.create({ role: 'KITCHEN', ...extra });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('KITCHEN_LOCATION_REQUIRED');
    }
    expect([...ctx.repository.users.values()].some(u => u.role === 'KITCHEN')).toBe(false);
  });

  it('409 KITCHEN_LOCATION_INVALID for a store, a freezer, another branch\'s kitchen or an unknown id', async () => {
    const ctx = await setup();
    for (const id of [STORE, FREEZER, OTHER_BRANCH_KITCHEN, '77777777-7777-4777-8777-777777777777']) {
      const response = await ctx.create({ role: 'KITCHEN', kitchen_location_id: id });
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe('KITCHEN_LOCATION_INVALID');
    }
    expect(ctx.repository.users.size).toBe(1);
  });

  it('409 LOCATION_INACTIVE for an inactive kitchen', async () => {
    const ctx = await setup();
    const response = await ctx.create({ role: 'KITCHEN', kitchen_location_id: CLOSED_KITCHEN });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('LOCATION_INACTIVE');
  });

  it('400 KITCHEN_LOCATION_NOT_ALLOWED when another role sends a kitchen; null is accepted as "no kitchen"', async () => {
    const ctx = await setup();
    const refused = await ctx.create({ role: 'MANAGER', kitchen_location_id: UPPER });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toBe('KITCHEN_LOCATION_NOT_ALLOWED');
    const ok = await ctx.create({ role: 'MANAGER', kitchen_location_id: null });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().kitchen_location).toBeNull();
  });

  it('400 VALIDATION_ERROR for a malformed kitchen id', async () => {
    const ctx = await setup();
    const response = await ctx.create({ role: 'KITCHEN', kitchen_location_id: 'upper' });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('VALIDATION_ERROR');
  });
});

describe('PATCH /api/users/:id and the kitchen link', () => {
  it('changing the role to KITCHEN needs a kitchen; with one, the link is set and audited before/after', async () => {
    const ctx = await setup();
    const keeper = addUser(ctx.repository, passwordHash, { username: 'keeper.one', role: 'STORE_KEEPER' });
    const refused = await ctx.patch(keeper.id, { role: 'KITCHEN' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toBe('KITCHEN_LOCATION_REQUIRED');
    const done = await ctx.patch(keeper.id, { role: 'KITCHEN', kitchen_location_id: LOWER });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ role: 'KITCHEN', kitchen_location: { id: LOWER, name: 'Lower Kitchen' } });
    const audit = ctx.repository.audit.filter(e => e.event_type === 'USER_UPDATED').at(-1);
    expect(audit?.details).toMatchObject({
      before: { role: 'STORE_KEEPER', kitchen_location_id: null }, after: { role: 'KITCHEN', kitchen_location_id: LOWER },
    });
  });

  it('moves a Kitchen user to another kitchen; refuses null, a store and an inactive kitchen', async () => {
    const ctx = await setup();
    const id = (await ctx.create({ role: 'KITCHEN', kitchen_location_id: UPPER })).json().id;
    expect((await ctx.patch(id, { kitchen_location_id: null })).json().error).toBe('KITCHEN_LOCATION_REQUIRED');
    expect((await ctx.patch(id, { kitchen_location_id: STORE })).json().error).toBe('KITCHEN_LOCATION_INVALID');
    expect((await ctx.patch(id, { kitchen_location_id: CLOSED_KITCHEN })).json().error).toBe('LOCATION_INACTIVE');
    const moved = await ctx.patch(id, { kitchen_location_id: LOWER });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().kitchen_location).toEqual({ id: LOWER, name: 'Lower Kitchen' });
  });

  it('changing the role away from KITCHEN clears the link; sending a kitchen with another role is refused', async () => {
    const ctx = await setup();
    const id = (await ctx.create({ role: 'KITCHEN', kitchen_location_id: UPPER })).json().id;
    expect((await ctx.patch(id, { role: 'MANAGER', kitchen_location_id: UPPER })).json().error).toBe('KITCHEN_LOCATION_NOT_ALLOWED');
    const changed = await ctx.patch(id, { role: 'MANAGER' });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ role: 'MANAGER', kitchen_location: null });
    expect(ctx.repository.users.get(id)?.kitchen_location_id).toBeNull();
  });

  it('reactivating a Kitchen user whose kitchen is now inactive answers 409 LOCATION_INACTIVE', async () => {
    const ctx = await setup();
    const kitchenUser = addUser(ctx.repository, passwordHash, {
      username: 'old.kitchen', role: 'KITCHEN', kitchen_location_id: CLOSED_KITCHEN, kitchen_location_name: 'Old Kitchen', active: false,
    });
    const response = await ctx.patch(kitchenUser.id, { active: true });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('LOCATION_INACTIVE');
    expect(ctx.repository.users.get(kitchenUser.id)?.active).toBe(false);
    // Moving them to an active kitchen in the same request is fine.
    const moved = await ctx.patch(kitchenUser.id, { active: true, kitchen_location_id: UPPER });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ active: true, kitchen_location: { id: UPPER } });
  });
});

describe('Kitchen login and permissions', () => {
  it('a Kitchen user signs in with exactly the seeded Kitchen permissions and their kitchen', async () => {
    const ctx = await setup();
    addUser(ctx.repository, passwordHash, {
      username: 'upper.kitchen', role: 'KITCHEN', kitchen_location_id: UPPER, kitchen_location_name: 'Upper Kitchen',
    });
    const { body, headers } = await ctx.tokenFor('upper.kitchen');
    expect(body.user).toMatchObject({ role: 'KITCHEN', kitchen_location: { id: UPPER, name: 'Upper Kitchen' } });
    expect(body.user.permissions).toEqual([...KITCHEN_STARTING_CODES]);
    expect(body.user.permissions).not.toContain('transfer.receive_excess');
    const me = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers });
    expect(me.json().kitchen_location).toEqual({ id: UPPER, name: 'Upper Kitchen' });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/users', headers })).statusCode).toBe(403);
  });

  it('the matrix has a KITCHEN column; KITCHEN is editable and requires work as in 1B', async () => {
    const ctx = await setup();
    const matrix = await ctx.app.inject({ method: 'GET', url: '/api/permissions', headers: ctx.owner });
    expect(matrix.json().roles.KITCHEN).toEqual([...KITCHEN_STARTING_CODES]);
    const missing = await ctx.app.inject({
      method: 'PUT', url: '/api/permissions/roles/KITCHEN', headers: ctx.owner, payload: { permissions: ['transfer.receive'] },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ error: 'PERMISSION_REQUIRES', missing: [{ code: 'transfer.receive', requires: ['transfer.view'] }] });
    const saved = await ctx.app.inject({
      method: 'PUT', url: '/api/permissions/roles/KITCHEN', headers: ctx.owner,
      payload: { permissions: [...KITCHEN_STARTING_CODES, 'transfer.receive_excess'] },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().roles.KITCHEN).toEqual(['item.view', 'location.view', 'stock.adjust.request', 'transfer.view', 'transfer.receive', 'transfer.receive_excess',
      'requisition.view', 'requisition.create', 'count.view', 'count.enter', 'production.batch.view', 'wastage.view', 'wastage.record']);
    expect(ctx.repository.audit.at(-1)).toMatchObject({ event_type: 'PERMISSIONS_CHANGED', details: { scope: 'ROLE', role: 'KITCHEN', added: ['transfer.receive_excess'] } });
    const owner = await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/OWNER', headers: ctx.owner, payload: { permissions: [] } });
    expect(owner.json().error).toBe('ROLE_NOT_EDITABLE');
  });

  it('AuthContext carries kitchenLocationId through requireAuthenticated', () => {
    const context = { userId: 'k', role: 'KITCHEN', branchId: 'b', permissions: new Set<string>(), kitchenLocationId: UPPER };
    expect(requireAuthenticated(context)).toEqual(context);
    expect(requireAuthenticated({ userId: 'm', role: 'MANAGER', branchId: 'b', kitchenLocationId: null })).toEqual({ userId: 'm', role: 'MANAGER', branchId: 'b', kitchenLocationId: null });
  });
});
