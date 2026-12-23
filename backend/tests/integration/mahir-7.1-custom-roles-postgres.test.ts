import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, notificationRuntimeOf } from '../../src/app.js';
import type { RoleListEntry } from '../../src/identity/application/role-list.js';
import { CASHIER_STARTING_CODES, closeUnderRequirements } from '../../src/identity/domain/permissions.js';
import { PgBrandRepository } from '../../src/inventory/persistence/pg-brand-repository.js';
import { PgGoodsReceiptRepository } from '../../src/inventory/persistence/pg-goods-receipt-repository.js';
import { PgItemRepository } from '../../src/inventory/persistence/pg-item-repository.js';
import { PgPackVariantRepository } from '../../src/inventory/persistence/pg-pack-variant-repository.js';
import { PgPurchaseOrderRepository } from '../../src/inventory/persistence/pg-purchase-order-repository.js';
import { PgPurchaseRecordRepository } from '../../src/inventory/persistence/pg-purchase-record-repository.js';
import { PgRequisitionRepository } from '../../src/inventory/persistence/pg-requisition-repository.js';
import { PgStockLocationRepository } from '../../src/inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from '../../src/inventory/persistence/pg-stock-repository.js';
import { PgStockTransferRepository } from '../../src/inventory/persistence/pg-stock-transfer-repository.js';
import { PgSupplierRepository } from '../../src/inventory/persistence/pg-supplier-repository.js';
import { PgUomRepository } from '../../src/inventory/persistence/pg-uom-repository.js';
import type { PushTransport } from '../../src/notifications/application/push-sender.js';
import { decryptPayload } from '../../src/notifications/push/encrypt.js';
import { generateVapidKeys } from '../../src/notifications/push/vapid.js';
import { createHarness, PASSWORD, uniq, type Method } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * Mahir parity slice 7.1, custom roles (docs/engineering/mahir-7.1-custom-roles-contract.md 9) on real PostgreSQL as
 * the runtime role with the shipped grants, through the real login: rights at every reader (criterion 3), kitchen and
 * till scope (4), the database actor check by direct SQL (5), guards and grants (2, 12), approval phones (8), and the
 * races (10), each with a transaction really held open.
 */
const h = createHarness('mahir71');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const roles = async () => (await h.ok('Owner', 'GET', '/api/permissions')).json().role_list as RoleListEntry[];
const role = async (roleKey: string) => (await roles()).find(r => r.key === roleKey)!;
async function newRole(base_role: string, permissions: readonly string[], label = 'Role'): Promise<RoleListEntry> {
  const name = uniq(label);
  const answer = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name, base_role, permissions })).json();
  return (answer.role_list as RoleListEntry[]).find(r => r.name === name)!;
}
const body = (entry: RoleListEntry, change: Json = {}) => ({
  name: entry.name, description: entry.description, active: entry.active, permissions: entry.permissions, revision: entry.revision, ...change,
});
const save = (entry: RoleListEntry, change: Json = {}, who = 'Owner') => h.call(who, 'PUT', `/api/permissions/roles/${entry.key}`, body(entry, change));
const give = (who: string, custom_role_id: string | null, by = 'Owner') => h.call(by, 'PATCH', `/api/users/${h.users[who]!.id}`, { custom_role_id });
async function newUser(name: string, entry: RoleListEntry, extra: Parameters<typeof h.addUser>[2] = {}) {
  await h.addUser(name, entry.base_role, extra);
  const given = await h.call('Owner', 'PATCH', `/api/users/${h.users[name]!.id}`, { custom_role_id: entry.key });
  expect([given.statusCode, given.json().custom_role]).toEqual([200, { id: entry.key, name: entry.name }]);
  return h.users[name]!;
}
const status = async (who: string, method: Method, url: string, payload?: unknown) => (await h.call(who, method, url, payload)).statusCode;
const rows = async (sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows as Json[];
const roleAudit = (id: string) => rows(`SELECT actor_user_id, actor_role, target_user_id, details FROM identity_audit
  WHERE event_type = 'PERMISSIONS_CHANGED' AND details->>'role_id' = $1 ORDER BY occurred_at, id`, [id]);

/** Runs `work` in a transaction that stays open until `finish`. */
async function open(pool: Pool, work: (c: PoolClient) => Promise<unknown>) {
  const client = await pool.connect();
  await client.query('BEGIN');
  await work(client);
  return async (end: 'COMMIT' | 'ROLLBACK' = 'COMMIT') => { await client.query(end); client.release(); };
}
/** Waits until another connection waits for a row lock, so the race is real (test files run one after the other). */
async function someoneWaits() {
  for (let i = 0; i < 400; i += 1) {
    const n = await h.count(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%custom_role%'`);
    if (n > 0) return;
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('nobody waits for a lock: the race did not happen');
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Owner2', 'OWNER');
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
}, 180_000);
afterAll(() => h.tearDown());

describe('roles in the database (criteria 2, 6, 7, 12)', () => {
  it('create, rename, edit, off, on through the runtime role; rows, last change and the security log agree', async () => {
    const created = await newRole('CASHIER', ['menu.view', 'item.view']);
    expect(created).toMatchObject({ kind: 'CUSTOM', last_changed_by_name: 'Owner Person', staff_active: 0 });
    const changed = await save(created, { name: `${created.name} B`, permissions: ['menu.view', 'brand.view'] }, 'Owner2');
    expect(changed.statusCode).toBe(200);
    const now = (changed.json().role_list as RoleListEntry[]).find(r => r.key === created.key)!;
    expect(now).toMatchObject({ name: `${created.name} B`, permissions: ['brand.view', 'menu.view'], last_changed_by_name: 'Owner2 Person' });
    expect((await save(now)).statusCode).toBe(200);
    expect((await save(now, { active: false })).statusCode).toBe(200);
    expect((await save(await role(now.key), { active: true })).statusCode).toBe(200);
    const audit = await roleAudit(created.key);
    expect(audit.map(a => a.details.action)).toEqual(['CREATED', 'UPDATED', 'SWITCHED_OFF', 'SWITCHED_ON']);
    expect(audit[1]).toMatchObject({
      actor_user_id: h.users.Owner2!.id, actor_role: 'OWNER', target_user_id: null,
      details: {
        scope: 'CUSTOM_ROLE', base_role: 'CASHIER', added: ['brand.view'], removed: ['item.view'],
        before: { name: created.name, active: true, description: null, permissions: ['item.view', 'menu.view'] },
        after: { name: `${created.name} B`, active: true, description: null, permissions: ['brand.view', 'menu.view'] },
      },
    });
    expect(await rows('SELECT permission_code, granted_by FROM custom_role_permission WHERE custom_role_id = $1 ORDER BY 1', [created.key])).toEqual([
      { permission_code: 'brand.view', granted_by: h.users.Owner2!.id }, { permission_code: 'menu.view', granted_by: h.users.Owner!.id },
    ]);
    // The name is taken, whatever its case, by both writers at once.
    const names = await Promise.all(['Owner', 'Owner2'].map((who, i) =>
      h.call(who, 'POST', '/api/permissions/roles', { name: i ? 'NIGHT till' : 'Night Till', base_role: 'CASHIER', permissions: [] })));
    expect(names.map(r => r.statusCode).sort()).toEqual([201, 409]);
    expect(names.find(r => r.statusCode === 409)!.json().error).toBe('ROLE_NAME_TAKEN');
  });

  it('guards: base, id and creation fixed; no DELETE / TRUNCATE; base and kind of login cannot disagree; the log stays unreadable', async () => {
    const entry = await newRole('CASHIER', ['menu.view']);
    const user = await newUser('Guarded', entry);
    for (const base of ['OWNER', 'STATION', 'PURCHASER']) {
      await expect(h.admin.query(`INSERT INTO custom_role (id, name, base_role, created_by, updated_by) VALUES ($1, $2, $3, $4, $4)`,
        [randomUUID(), uniq('Bad'), base, user.id])).rejects.toThrow(/custom_role_base_role_check/);
    }
    for (const change of [`base_role = 'MANAGER'`, 'id = gen_random_uuid()', 'created_at = now()', `created_by = '${h.users.Manager!.id}'`]) {
      await expect(h.admin.query(`UPDATE custom_role SET ${change} WHERE id = $1`, [entry.key])).rejects.toThrow(/immutable/);
      await expect(h.runtime.query(`UPDATE custom_role SET ${change} WHERE id = $1`, [entry.key])).rejects.toThrow(/permission denied/);
    }
    await expect(h.admin.query('DELETE FROM custom_role WHERE id = $1', [entry.key])).rejects.toThrow(/cannot be deleted/);
    for (const table of ['custom_role', 'custom_role_permission', 'role_permission_change']) {
      await expect(h.admin.query(`TRUNCATE ${table} CASCADE`)).rejects.toThrow(/cannot be deleted/);
      await expect(h.runtime.query(`TRUNCATE ${table}`)).rejects.toThrow(/permission denied/);
    }
    await expect(h.runtime.query('DELETE FROM custom_role')).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query('DELETE FROM role_permission_change')).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query(`UPDATE custom_role_permission SET permission_code = 'item.view'`)).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query('SELECT 1 FROM identity_audit')).rejects.toThrow(/permission denied/);
    // A writer that forgets the custom role fails instead of mixing two kinds.
    await expect(h.admin.query(`UPDATE app_user SET role = 'MANAGER' WHERE id = $1`, [user.id])).rejects.toThrow(/app_user_custom_role_fkey/);
    await expect(h.admin.query('UPDATE app_user SET custom_role_id = $2 WHERE id = $1', [h.users.Manager!.id, entry.key])).rejects.toThrow(/app_user_custom_role_fkey/);
    // Switched off and active never meet, in either direction.
    await expect(h.admin.query('UPDATE custom_role SET active = false WHERE id = $1', [entry.key])).rejects.toThrow(/active users/);
    const refused = await save(await role(entry.key), { active: false });
    expect([refused.statusCode, refused.json().error, refused.json().users]).toEqual([409, 'ROLE_IN_USE', ['Guarded Person']]);
    expect((await h.call('Owner', 'PATCH', `/api/users/${user.id}`, { active: false })).statusCode).toBe(200);
    expect((await save(await role(entry.key), { active: false })).statusCode).toBe(200);
    await expect(h.admin.query('UPDATE app_user SET active = true WHERE id = $1', [user.id])).rejects.toThrow(/switched-off/);
    expect((await h.call('Owner', 'PATCH', `/api/users/${user.id}`, { active: true })).json().error).toBe('ROLE_INACTIVE');
    expect((await give('Cashier', entry.key)).json().error).toBe('ROLE_INACTIVE');
    // Still editable apart from that.
    expect((await h.call('Owner', 'PATCH', `/api/users/${user.id}`, { display_name: 'Guarded Two' })).statusCode).toBe(200);
  });

  it('a refusal saves nothing; editing the base and a code seeded by an update change no custom role; the seed makes an open editor stale', async () => {
    const entry = await newRole('CASHIER', ['menu.view']);
    const before = await rows('SELECT * FROM custom_role_permission WHERE custom_role_id = $1', [entry.key]);
    for (const [permissions, error] of [[['users.manage'], 'OWNER_ONLY_PERMISSION'], [['item.create'], 'PERMISSION_REQUIRES'], [['no.such'], 'UNKNOWN_PERMISSION'],
      [['purchase.return'], 'MANAGER_ONLY_PERMISSION']] as const) {
      expect((await save(entry, { permissions, name: uniq('Not saved') })).json().error).toBe(error);
    }
    const cashier = await role('CASHIER');
    expect((await h.call('Owner', 'PUT', '/api/permissions/roles/CASHIER', { permissions: [...cashier.permissions, 'item.view'], revision: cashier.revision })).statusCode).toBe(200);
    const opened = await role('CASHIER');
    expect(opened.last_changed_by_name).toBe('Owner Person');
    await h.admin.query(`INSERT INTO role_permission (role, permission_code) VALUES ('CASHIER', 'uom.view')`);
    expect(await role(entry.key)).toEqual(entry);
    expect(await rows('SELECT * FROM custom_role_permission WHERE custom_role_id = $1', [entry.key])).toEqual(before);
    const stale = await h.call('Owner', 'PUT', '/api/permissions/roles/CASHIER', { permissions: cashier.permissions, revision: opened.revision });
    expect([stale.statusCode, stale.json().error]).toEqual([409, 'ROLE_CHANGED']);
    const fresh = await role('CASHIER');
    expect((await h.call('Owner', 'PUT', '/api/permissions/roles/CASHIER', { permissions: cashier.permissions, revision: fresh.revision })).statusCode).toBe(200);
    // A stored code that left the catalog: revision and save cope with it.
    await h.admin.query(`INSERT INTO custom_role_permission (custom_role_id, permission_code, granted_by) VALUES ($1, 'legacy.code', $2)`, [entry.key, h.users.Owner!.id]);
    expect((await save(entry)).json().error).toBe('ROLE_CHANGED');
    expect((await save(await role(entry.key))).statusCode).toBe(200);
    expect((await roleAudit(entry.key)).at(-1)!.details).toMatchObject({ action: 'UPDATED', added: [], removed: [], removed_unknown: ['legacy.code'] });
  });
});

describe('the rights of a custom-role user at every reader (criteria 3, 4, 8, 9, 11)', () => {
  it('login, /me, a request, refresh and an open stream follow the list and Allow / Block; nobody is signed out', async () => {
    const entry = await newRole('CASHIER', ['item.view', 'brand.view', 'uom.view', 'pos.order.view']);
    await newUser('Reader', entry);
    const user = await h.login('Reader', h.users.Reader!.username);
    expect((await h.call('Owner', 'PUT', `/api/users/${user.id}/permissions`,
      { overrides: [{ code: 'uom.view', effect: 'DENY' }, { code: 'supplier.view', effect: 'GRANT' }] })).json()).toMatchObject({
      custom_role: { id: entry.key }, role_permissions: ['item.view', 'uom.view', 'brand.view', 'pos.order.view'], effective: ['item.view', 'brand.view', 'supplier.view', 'pos.order.view'],
    });
    const mine = ['item.view', 'brand.view', 'supplier.view', 'pos.order.view'];
    const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: user.username, password: PASSWORD } });
    expect(login.json().user).toMatchObject({ role: 'CASHIER', custom_role: { id: entry.key, name: entry.name }, permissions: mine });
    expect((await h.call('Reader', 'GET', '/api/auth/me')).json().permissions).toEqual(mine);
    expect([await status('Reader', 'GET', '/api/inventory/items'), await status('Reader', 'GET', '/api/inventory/uoms'), await status('Reader', 'GET', '/api/pos/menu')])
      .toEqual([200, 403, 403]);
    const [stream, manager] = [await h.openStream(user.token, 'POS_ORDER,MENU'), await h.openStream(h.users.Manager!.token, 'POS_ORDER')];
    expect((await stream.waitFor(e => e.event === 'hello')).data.topics).toEqual(['POS_ORDER']);
    await manager.waitFor(e => e.event === 'hello');

    // The preview, then the same save by another Owner: equal, and it applies to the open logins at once.
    const permissions = ['brand.view', 'uom.view', 'menu.view'];
    const preview = (await h.ok('Owner', 'POST', `/api/permissions/roles/${entry.key}/preview`, { permissions }, 200)).json();
    expect(preview.staff).toEqual([{ id: user.id, display_name: 'Reader Person', active: true, gains: ['menu.view'], loses: ['item.view', 'pos.order.view'], keeps_by_allow: [] }]);
    expect(await role(entry.key)).toMatchObject({ permissions: entry.permissions, revision: preview.revision });
    expect((await save(entry, { permissions }, 'Owner2')).statusCode).toBe(200);
    expect((await h.call('Reader', 'GET', '/api/auth/me')).json().permissions).toEqual(['brand.view', 'supplier.view', 'menu.view']);
    expect([await status('Reader', 'GET', '/api/inventory/items'), await status('Reader', 'GET', '/api/pos/menu')]).toEqual([403, 200]);
    const refresh = await h.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: `itp_refresh=${user.cookie}` } });
    expect([refresh.statusCode, refresh.json().user.permissions]).toEqual([200, ['brand.view', 'supplier.view', 'menu.view']]);
    // The open stream (its timed re-check is 60 s away): the new type is added at once, the lost one no longer arrives.
    expect((await stream.waitFor(e => e.event === 'data_reset')).data.types).toEqual(['MENU']);
    await f.send('Cashier', f.takeaway(f.burger(), '850.00'));
    await manager.waitFor(e => e.event === 'data' && e.data.type === 'POS_ORDER');
    expect(stream.data('POS_ORDER')).toEqual([]);
    expect(stream.ended()).toBe(false);
    manager.close();
    expect(await h.count('SELECT count(*)::int AS n FROM user_session WHERE user_id = $1 AND revoked_at IS NOT NULL', [user.id])).toBe(0);
    stream.close();
  });

  it('PATCH rules on real rows: the same role keeps it, null and another role clear it, each change of list clears Allow / Block', async () => {
    const [one, two] = [await newRole('CASHIER', ['menu.view']), await newRole('CASHIER', ['item.view'])];
    await newUser('Mover', one);
    const id = h.users.Mover!.id;
    const patch = async (change: Json) => (await h.ok('Owner', 'PATCH', `/api/users/${id}`, change, 200)).json();
    const overrides = () => h.count('SELECT count(*)::int AS n FROM user_permission_override WHERE user_id = $1', [id]);
    const allow = () => h.ok('Owner', 'PUT', `/api/users/${id}/permissions`, { overrides: [{ code: 'uom.view', effect: 'GRANT' }] });
    await allow();
    expect((await patch({ role: 'CASHIER' })).custom_role.id).toBe(one.key);
    expect(await overrides()).toBe(1);
    expect((await patch({ custom_role_id: two.key })).custom_role.id).toBe(two.key);
    expect(await overrides()).toBe(0);
    expect((await rows(`SELECT details FROM identity_audit WHERE event_type = 'USER_UPDATED' AND target_user_id = $1 ORDER BY occurred_at DESC LIMIT 1`, [id]))[0]!.details)
      .toEqual({
        before: { custom_role_id: one.key, custom_role_name: one.name }, after: { custom_role_id: two.key, custom_role_name: two.name },
        sessions_revoked: 0, overrides_cleared: [{ code: 'uom.view', effect: 'GRANT' }],
      });
    expect(await patch({ custom_role_id: null })).toMatchObject({ role: 'CASHIER', custom_role: null });
    await patch({ custom_role_id: one.key });
    expect(await patch({ role: 'STORE_KEEPER' })).toMatchObject({ role: 'STORE_KEEPER', custom_role: null });
    expect(await status('Mover', 'GET', '/api/pos/menu')).toBe(403);
  });

  it('Kitchen-based: the kitchen is required and is the only one seen', async () => {
    const entry = await newRole('KITCHEN', ['item.view', 'location.view', 'transfer.view', 'requisition.view', 'requisition.create']);
    const kitchen = async () => (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).json().id as string;
    const [mine, other] = [await kitchen(), await kitchen()];
    const create = (extra: Json) => h.call('Owner', 'POST', '/api/users', { username: `cook.${randomUUID().slice(0, 6)}`, display_name: 'Cook', custom_role_id: entry.key,
      temporary_password: PASSWORD, ...extra });
    expect((await create({})).json().error).toBe('KITCHEN_LOCATION_REQUIRED');
    expect((await create({ kitchen_location_id: mine })).json()).toMatchObject({ role: 'KITCHEN', kitchen_location: { id: mine }, custom_role: { id: entry.key } });
    await newUser('ColdCook', entry, { kitchen: mine });
    await h.addUser('OtherCook', 'KITCHEN', { kitchen: other });
    const item = (await h.ok('Owner', 'POST', '/api/inventory/items', { item_name: uniq('Salt'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' })).json();
    const demand = async (who: string) => {
      const response = await h.call(who, 'POST', '/api/inventory/requisitions', { lines: [{ item_id: item.id, quantity: '1' }] }, key2());
      expect(response.statusCode).toBe(201);
      return response.json().id as string;
    };
    const [own, foreign] = [await demand('ColdCook'), await demand('OtherCook')];
    expect(await status('ColdCook', 'GET', `/api/inventory/requisitions/${own}`)).toBe(200);
    expect(await status('ColdCook', 'GET', `/api/inventory/requisitions/${foreign}`)).toBe(404);
  });

  it('Cashier-based: shift and payment follow the ticks', async () => {
    const full = await newRole('CASHIER', CASHIER_STARTING_CODES);
    const view = await newRole('CASHIER', ['menu.view', 'pos.order.view', 'pos.order.create']);
    await newUser('FullTill', full);
    await newUser('OrderTaker', view);
    expect((await h.call('OrderTaker', 'POST', '/api/pos/shifts', { pos_counter_id: m.counter2, opening_float: '0' })).statusCode).toBe(403);
    await f.openShift('FullTill', m.counter2, '0');
    const order = f.takeaway(f.burger(), '850.00', m.counter2);
    expect((await f.payAndSend('OrderTaker', order, f.payment('850.00', [f.cash('850.00')]))).statusCode).toBe(403);
    expect((await f.payAndSend('FullTill', order, f.payment('850.00', [f.cash('850.00')]))).statusCode).toBe(201);
    const without = closeUnderRequirements(full.permissions.filter(code => code !== 'pos.payment.take'));
    expect((await save(full, { permissions: without })).statusCode).toBe(200);
    expect((await f.payAndSend('FullTill', order, f.payment('850.00', [f.cash('850.00')]))).statusCode).toBe(403);
  });

  it('approver on another screen, and who gets a notification, follow the custom list', async () => {
    const approver = await newRole('MANAGER', ['menu.view', 'pos.order.view', 'pos.discount.request', 'pos.discount.approve']);
    const none = await newRole('MANAGER', ['menu.view']);
    await newUser('Approves', approver);
    await newUser('Nothing', none);
    await h.addUser('Asks', 'CASHIER');
    await f.openShift('Asks', m.counter3, '0');
    const discount = async (who: string) => {
      const order = await f.send('Asks', f.takeaway([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00', m.counter3));
      return h.call('Asks', 'POST', `/api/pos/orders/${order.id}/discounts`, {
        line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '240',
        approver: { username: h.users[who]!.username, password: PASSWORD },
      }, { 'idempotency-key': key() });
    };
    const refused = await discount('Nothing');
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'APPROVER_NOT_ACCEPTED']);
    expect((await discount('Approves')).statusCode).toBe(201);
    const recipients = async (code: string) => (await h.identityRepository.listUsersWithPermission('branch-main', code)).map(u => u.userId);
    const both = [h.users.Approves!.id, h.users.Nothing!.id];
    expect((await recipients('pos.discount.approve')).filter(id => both.includes(id))).toEqual([both[0]]);
    expect((await recipients('requisition.approve')).filter(id => both.includes(id))).toEqual([]);
    expect(await recipients('requisition.approve')).toContain(h.users.Manager!.id);
  });
});

const key2 = () => ({ 'idempotency-key': key() });

describe('push re-check, lock-screen Approve and approval phones (criteria 3, 8)', () => {
  const STUB_HOST = 'push.stub.test';
  interface Device { endpoint: string; keys: { p256dh: string; auth: string }; privateKey: Buffer; auth: Buffer }
  const devices = new Map<string, Device>();
  const pushed: { url: string; payload: Json }[] = [];
  const transport: PushTransport = async (url, init) => {
    const device = devices.get(url)!;
    pushed.push({ url, payload: JSON.parse(decryptPayload(Buffer.from(init.body as Uint8Array), device.privateKey, device.auth).toString('utf8')) as Json });
    return new Response(null, { status: 201 });
  };
  /** The same schema and runtime role, with push on (the shared harness runs without). */
  const pushApp = buildApp({
    repository: new PgItemRepository(h.runtime), uomRepository: new PgUomRepository(h.runtime), brandRepository: new PgBrandRepository(h.runtime),
    packVariantRepository: new PgPackVariantRepository(h.runtime), supplierRepository: new PgSupplierRepository(h.runtime),
    purchaseRecordRepository: new PgPurchaseRecordRepository(h.runtime), stockLocationRepository: new PgStockLocationRepository(h.runtime),
    stockRepository: new PgStockRepository(h.runtime), goodsReceiptRepository: new PgGoodsReceiptRepository(h.runtime),
    purchaseOrderRepository: new PgPurchaseOrderRepository(h.runtime), stockTransferRepository: new PgStockTransferRepository(h.runtime),
    requisitionRepository: new PgRequisitionRepository(h.runtime),
    identity: {
      repository: h.identityRepository, config: {
        jwtSecret: `mahir71-${randomUUID()}-secret-0123456789`, passwordMinLength: 8, lockoutThreshold: 50, lockoutMinutes: 15,
        accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
      },
    },
    notifications: {
      pool: h.runtime, directory: h.identityRepository, node: 'main', worker: false, stream: { recheckMs: 60_000, pollMs: 30_000, pingMs: 5000 },
      push: {
        config: {
          enabled: true, vapid: generateVapidKeys(), subject: 'mailto:owner@example.com', hosts: [STUB_HOST], tokenMinutes: 15, delaySeconds: 0,
          ratePerMinute: 20, invalidPer10Minutes: 10,
        }, transport,
      },
    },
  });
  afterAll(() => pushApp.close());

  async function login(who: string) {
    const response = await pushApp.inject({ method: 'POST', url: '/api/auth/login', payload: { username: h.users[who]!.username, password: PASSWORD } });
    expect(response.statusCode).toBe(200);
    const token = response.json().access_token as string;
    return {
      token, cookie: String(response.headers['set-cookie']).split(';')[0]!,
      sessionId: JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()).sid as string,
    };
  }
  type Login = Awaited<ReturnType<typeof login>>;
  async function subscribe(l: Login): Promise<Device> {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const auth = randomBytes(16);
    const device = { endpoint: `https://${STUB_HOST}/send/${randomUUID()}`, auth, privateKey: ecdh.getPrivateKey(),
      keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
    devices.set(device.endpoint, device);
    const response = await pushApp.inject({ method: 'POST', url: '/api/notifications/push/subscriptions', headers: { authorization: `Bearer ${l.token}` },
      payload: { endpoint: device.endpoint, keys: device.keys, lock_screen_ack: true } });
    expect(response.statusCode).toBe(201);
    return device;
  }
  const approvalPhone = (l: Login) => pushApp.inject({ method: 'POST', url: '/api/auth/session/approval-phone',
    headers: { authorization: `Bearer ${l.token}`, cookie: l.cookie } });
  const classOf = async (l: Login) => (await rows('SELECT session_class, revoked_at FROM user_session WHERE id = $1', [l.sessionId]))[0];
  const APPROVER = ['item.view', 'location.view', 'transfer.view', 'requisition.view', 'requisition.approve'];
  const WITHOUT = APPROVER.slice(0, 4);

  it('a push is sent, skipped at send time, and its Approve accepted or refused by the custom list', async () => {
    const entry = await newRole('MANAGER', APPROVER);
    await newUser('Phone', entry);
    const kitchen = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).json().id as string;
    await h.addUser('AskingCook', 'KITCHEN', { kitchen });
    const item = (await h.ok('Owner', 'POST', '/api/inventory/items', { item_name: uniq('Mutton'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg',
      brand: 'Generic / No Brand', needs_kitchen_approval: true })).json();
    const device = await subscribe(await login('Phone'));
    const runtime = notificationRuntimeOf(pushApp)!;
    const demand = async () => {
      expect((await h.call('AskingCook', 'POST', '/api/inventory/requisitions', { lines: [{ item_id: item.id, quantity: '1' }] }, key2())).statusCode).toBe(201);
      while (await runtime.processor.processOne()) { /* drain */ }
    };
    const send = async () => { while (await runtime.pushSender!.processOne()) { /* drain */ } return pushed.filter(p => p.url === device.endpoint).length; };
    const redeem = async () => (await pushApp.inject({ method: 'POST', url: '/api/notifications/push-actions',
      payload: { token: pushed.filter(p => p.url === device.endpoint).at(-1)!.payload.action_token, endpoint: device.endpoint } })).json().outcome as string;
    await demand();
    expect(await send()).toBe(1);
    expect(await redeem()).toBe('APPLIED');
    await demand();
    expect(await send()).toBe(2);
    // The right goes between the alert and the tap.
    expect((await save(await role(entry.key), { permissions: WITHOUT })).statusCode).toBe(200);
    expect(await redeem()).toBe('REFUSED');
    // Queued while he holds it, gone when it is due.
    expect((await save(await role(entry.key), { permissions: APPROVER })).statusCode).toBe(200);
    await demand();
    expect((await save(await role(entry.key), { permissions: WITHOUT })).statusCode).toBe(200);
    expect(await send()).toBe(2);
  });

  it('losing the last approver code, by the role or by another role of the same base, ends the approval phone in place; others keep theirs', async () => {
    const entry = await newRole('MANAGER', APPROVER);
    await newUser('PhoneA', entry);
    await newUser('PhoneB', await newRole('MANAGER', APPROVER));
    const plain = await newRole('MANAGER', ['menu.view']);
    const [a, b, manager] = [await login('PhoneA'), await login('PhoneB'), await login('Manager')];
    for (const l of [a, b, manager]) {
      await subscribe(l);
      expect((await approvalPhone(l)).statusCode).toBe(200);
    }
    expect((await save(await role(entry.key), { permissions: ['menu.view'] })).statusCode).toBe(200);
    expect(await classOf(a)).toEqual({ session_class: 'STANDARD', revoked_at: null });
    expect(await classOf(b)).toMatchObject({ session_class: 'APPROVAL_PHONE' });
    expect((await give('PhoneB', plain.key)).statusCode).toBe(200);
    expect(await classOf(b)).toEqual({ session_class: 'STANDARD', revoked_at: null });
    expect(await classOf(manager)).toMatchObject({ session_class: 'APPROVAL_PHONE' });
    const reasons = await rows(`SELECT details->>'session_id' AS s, details->>'reason' AS r FROM identity_audit WHERE event_type = 'APPROVAL_PHONE_ENDED'
      AND details->>'session_id' = ANY($1) ORDER BY occurred_at`, [[a.sessionId, b.sessionId, manager.sessionId]]);
    expect(reasons).toEqual([{ s: a.sessionId, r: 'PERMISSION_CHANGED' }, { s: b.sessionId, r: 'ROLE_CHANGED' }]);
  });

  it('a personal Allow of an approver code that falls with a code it requires ends the phone too', async () => {
    const entry = await newRole('MANAGER', WITHOUT);
    await newUser('PhoneC', entry);
    await h.ok('Owner', 'PUT', `/api/users/${h.users.PhoneC!.id}/permissions`, { overrides: [{ code: 'requisition.approve', effect: 'GRANT' }] });
    const l = await login('PhoneC');
    await subscribe(l);
    expect((await approvalPhone(l)).statusCode).toBe(200);
    expect((await save(entry, { permissions: ['item.view'] })).statusCode).toBe(200);
    expect(await classOf(l)).toEqual({ session_class: 'STANDARD', revoked_at: null });
  });

  it('a role edit that ends a phone against a password reset of the same person: both finish (no deadlock)', async () => {
    for (let i = 0; i < 6; i += 1) {
      const entry = await newRole('MANAGER', APPROVER);
      await newUser(`Race${i}`, entry);
      const l = await login(`Race${i}`);
      await subscribe(l);
      expect((await approvalPhone(l)).statusCode).toBe(200);
      const answers = await Promise.all([
        save(entry, { permissions: WITHOUT }),
        h.call('Owner2', 'POST', `/api/users/${h.users[`Race${i}`]!.id}/reset-password`, { temporary_password: 'temporary-1' }),
      ]);
      expect(answers.map(r => r.statusCode)).toEqual([200, 200]);
    }
  });
});

describe('the database actor check (criterion 5)', () => {
  /** A direct INSERT as the runtime role, as a buggy or bypassed service would do it. */
  async function consume(o: Json, actor: string, cause: 'READY' | 'HANDOVER'): Promise<string | null> {
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE pos_order_line SET status = 'READY', ready_seq = ready_seq + 1, ready_at = clock_timestamp(), ready_by = $2 WHERE order_id = $1`, [o.id, actor]);
      await client.query(`UPDATE kds_ticket SET status = 'READY', ready_at = clock_timestamp(), ready_by = $2 WHERE order_id = $1`, [o.id, actor]);
      await client.query(`UPDATE pos_order SET kitchen_status = 'READY', ready_at = clock_timestamp() WHERE id = $1`, [o.id]);
      await client.query(`INSERT INTO sale_consumption (id, branch_id, order_line_id, ready_seq, kind, cause, location_id, menu_item_size_id, quantity, actor_id)
        SELECT $1, 'branch-main', l.id, l.ready_seq, 'NO_LOCATION', $3, NULL, $4, 1, $5 FROM pos_order_line l WHERE l.order_id = $2`,
      [randomUUID(), o.id, cause, m.burger, actor]);
      await client.query('ROLLBACK');
      return null;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      return (error as Error).message;
    } finally {
      client.release();
    }
  }
  const order = () => f.send('Cashier', f.takeaway(f.burger(), '850.00')) as Promise<Json>;

  it('by direct SQL: the custom list decides, never the base\'s; Allow and Block on top', async () => {
    const o = await order();
    const cases: [string, string, string[], [string, 'GRANT' | 'DENY'][], 'READY' | 'HANDOVER', boolean][] = [
      ['SqlA', 'CASHIER', ['pos.order.view', 'menu.view'], [], 'HANDOVER', false], // the base has pos.order.done
      ['SqlB', 'CASHIER', ['pos.order.view', 'menu.view'], [['pos.order.done', 'GRANT']], 'HANDOVER', true],
      ['SqlC', 'STORE_KEEPER', ['pos.order.view', 'pos.order.done'], [], 'HANDOVER', true], // the base lacks it
      ['SqlD', 'STORE_KEEPER', ['pos.order.view', 'pos.order.done'], [['pos.order.done', 'DENY']], 'HANDOVER', false],
      ['SqlE', 'CASHIER', ['kds.ticket.view', 'kds.ticket.ready'], [], 'READY', true], // the base lacks it
      ['SqlF', 'MANAGER', ['menu.view'], [], 'READY', false], // the base has it
    ];
    for (const [who, base, permissions, overrides, cause, allowed] of cases) {
      const user = await newUser(who, await newRole(base, permissions));
      for (const [code, effect] of overrides) {
        await h.admin.query('INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, $2, $3, $1)', [user.id, code, effect]);
      }
      const message = await consume(o, user.id, cause);
      if (allowed) expect({ who, message }).toEqual({ who, message: null });
      else expect({ who, message }).toEqual({ who, message: expect.stringMatching(/^SALE_ACTOR_INVALID: user .* may not do/) });
    }
    // Built-in users as before.
    expect(await consume(o, h.users.Cashier!.id, 'HANDOVER')).toBeNull();
    expect(await consume(o, h.users.Cashier!.id, 'READY')).toMatch(/^SALE_ACTOR_INVALID/);
  });

  it('through the API: Ready and Done by custom roles whose base lacks the code take the stock record; without the code 403', async () => {
    const kitchen = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Pizza'), location_type: 'KITCHEN' })).json().id as string;
    const item = (await h.ok('Owner', 'POST', '/api/inventory/items', { item_name: uniq('Bun'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' })).json();
    await h.ok('Owner', 'PATCH', `/api/pos/departments/${m.pizzaDept}`, { stock_location_id: kitchen }, 200);
    const recipe = await h.call('Owner', 'PUT', `/api/inventory/recipes/${m.burger}`,
      { base_version_id: null, lines: [{ item_id: item.id, pack_variant_id: null, quantity: '0.2' }] }, key2());
    expect(recipe.statusCode).toBeLessThan(300);
    await newUser('Marks', await newRole('CASHIER', ['kds.ticket.view', 'kds.ticket.ready']));
    await newUser('Hands', await newRole('STORE_KEEPER', ['pos.order.view', 'pos.order.done']));
    const sold = async () => (await rows(`SELECT coalesce(sum(quantity_delta), 0)::text AS q FROM stock_movement WHERE item_id = $1`, [item.id]))[0]!.q as string;
    const one = await order();
    const ticket = one.tickets[0].id as string;
    expect(await status('Hands', 'POST', `/api/kds/tickets/${ticket}/ready`, {})).toBe(403);
    expect(await status('Marks', 'POST', `/api/kds/tickets/${ticket}/ready`, {})).toBe(200);
    expect(Number(await sold())).toBeCloseTo(-0.2);
    const two = await order();
    expect(await status('Marks', 'POST', `/api/pos/orders/${two.id}/done`, { confirm_not_ready: true })).toBe(403);
    expect(await status('Hands', 'POST', `/api/pos/orders/${two.id}/done`, { confirm_not_ready: true })).toBe(200);
    expect(Number(await sold())).toBeCloseTo(-0.4);
    const actors = await rows('SELECT actor_id, actor_role, cause FROM sale_consumption WHERE actor_id = ANY($1) ORDER BY created_at', [[h.users.Marks!.id, h.users.Hands!.id]]);
    // History keeps the kind of login.
    expect(actors).toEqual([{ actor_id: h.users.Marks!.id, actor_role: 'CASHIER', cause: 'READY' },
      { actor_id: h.users.Hands!.id, actor_role: 'STORE_KEEPER', cause: 'HANDOVER' }]);
  });
});

describe('races (criterion 10)', () => {
  it('two editors: exactly one saves, the other gets ROLE_CHANGED, for a custom and a built-in role', async () => {
    const entry = await newRole('CASHIER', ['menu.view']);
    const custom = await Promise.all([save(entry, { permissions: ['menu.view', 'item.view'] }), save(entry, { permissions: ['menu.view', 'uom.view'] }, 'Owner2')]);
    expect(custom.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(custom.find(r => r.statusCode === 409)!.json().error).toBe('ROLE_CHANGED');
    const winner = custom[0]!.statusCode === 200 ? 'item.view' : 'uom.view';
    expect((await role(entry.key)).permissions.sort()).toEqual(['menu.view', winner].sort());
    expect(await roleAudit(entry.key)).toHaveLength(2);

    const keeper = await role('STORE_KEEPER');
    const put = (who: string, extra: string) => h.call(who, 'PUT', '/api/permissions/roles/STORE_KEEPER', { permissions: [...keeper.permissions, extra], revision: keeper.revision });
    const builtIn = await Promise.all([put('Owner', 'menu.view'), put('Owner2', 'uom.view')]);
    expect(builtIn.map(r => r.statusCode).sort()).toEqual([200, 409]);
  });

  it('assign against switch-off: whoever comes second is refused, never both', async () => {
    // 1. An uncommitted assignment: the switch-off waits, then sees the user.
    let entry = await newRole('CASHIER', ['menu.view']);
    await h.addUser('AssignA', 'CASHIER');
    let finish = await open(h.runtime, c => c.query('UPDATE app_user SET custom_role_id = $2 WHERE id = $1', [h.users.AssignA!.id, entry.key]));
    let pending = save(entry, { active: false });
    await someoneWaits();
    await finish();
    expect((await pending).json()).toMatchObject({ error: 'ROLE_IN_USE', users: ['AssignA Person'] });
    // 2. An uncommitted switch-off: the assignment waits, then finds it off.
    entry = await newRole('CASHIER', ['menu.view']);
    finish = await open(h.runtime, c => c.query('UPDATE custom_role SET active = false WHERE id = $1', [entry.key]));
    pending = give('AssignA', entry.key);
    await someoneWaits();
    await finish();
    expect((await pending).json().error).toBe('ROLE_INACTIVE');
    // 3. Free running.
    for (let i = 0; i < 10; i += 1) {
      entry = await newRole('CASHIER', ['menu.view']);
      await give('AssignA', null);
      const [off, given] = await Promise.all([save(entry, { active: false }), give('AssignA', entry.key, 'Owner2')]);
      expect([[200, 409], [409, 200]]).toContainEqual([off.statusCode, given.statusCode]);
    }
    expect(await h.count(`SELECT count(*)::int AS n FROM app_user u JOIN custom_role r ON r.id = u.custom_role_id WHERE u.active AND NOT r.active`)).toBe(0);
  });

  it('assign against an edit: the assignment waits and the person gets the new list', async () => {
    const entry = await newRole('CASHIER', ['menu.view']);
    await h.addUser('AssignB', 'CASHIER');
    // granted_by is not an Owner here, so the assignment gets as far as the role row and waits there.
    const finish = await open(h.runtime, async c => {
      await c.query('SELECT 1 FROM custom_role WHERE id = $1 FOR UPDATE', [entry.key]);
      await c.query('DELETE FROM custom_role_permission WHERE custom_role_id = $1', [entry.key]);
      await c.query(`INSERT INTO custom_role_permission (custom_role_id, permission_code, granted_by) VALUES ($1, 'item.view', $2)`, [entry.key, h.users.Cashier!.id]);
    });
    const pending = give('AssignB', entry.key);
    await someoneWaits();
    await finish();
    expect((await pending).statusCode).toBe(200);
    expect((await h.call('AssignB', 'GET', '/api/auth/me')).json().permissions).toEqual(['item.view']);
  });

  it('Allow / Block, password reset and sign-out against an edit of the same person: none ends in a deadlock (review MINOR 1)', async () => {
    const entry = await newRole('CASHIER', ['menu.view']);
    const user = await newUser('SamePerson', entry);
    const seen: number[] = [];
    for (let round = 0; round < 30; round += 1) {
      const edit = () => h.call('Owner2', 'PATCH', `/api/users/${user.id}`, { display_name: `Same ${randomUUID().slice(0, 6)}` });
      const others = [
        () => h.call('Owner', 'PUT', `/api/users/${user.id}/permissions`, { overrides: round % 2 ? [] : [{ code: 'menu.view', effect: 'DENY' }] }),
        () => h.call('Owner', 'POST', `/api/users/${user.id}/reset-password`, { temporary_password: 'temporary-1' }),
        () => h.call('Owner', 'POST', `/api/users/${user.id}/revoke-sessions`, {}),
      ];
      for (const other of others) seen.push(...(await Promise.all([other(), edit()])).map(r => r.statusCode));
      // "End session" of one login, against each of the four.
      for (const other of [...others, edit]) {
        const sessionId = randomUUID();
        await h.admin.query(`INSERT INTO user_session (id, user_id, refresh_token_hash, idle_expires_at, absolute_expires_at)
          VALUES ($1, $2, $3, now() + interval '1 hour', now() + interval '1 day')`, [sessionId, user.id, sessionId.replaceAll('-', '').repeat(2)]);
        const [ended, answered] = await Promise.all([h.call('Owner2', 'POST', `/api/users/${user.id}/sessions/${sessionId}/revoke`, {}), other()]);
        seen.push(answered.statusCode);
        // 404: the password reset or sign-out ended it first.
        expect([204, 404]).toContain(ended.statusCode);
      }
    }
    expect([...new Set(seen)].sort()).toEqual([200, 204]);
  });

  it('PATCH with the current custom role id in capitals changes nothing: a Block stays (review MINOR 2)', async () => {
    const entry = await newRole('CASHIER', ['menu.view', 'item.view']);
    const user = await newUser('Capitals', entry);
    const url = `/api/users/${user.id}`;
    expect((await h.call('Owner', 'PUT', `${url}/permissions`, { overrides: [{ code: 'item.view', effect: 'DENY' }] })).statusCode).toBe(200);
    expect((await h.call('Owner', 'PATCH', url, { custom_role_id: entry.key.toUpperCase() })).statusCode).toBe(200);
    expect((await h.call('Owner', 'GET', `${url}/permissions`)).json()).toMatchObject({
      overrides: [{ code: 'item.view', effect: 'DENY' }], effective: ['menu.view'],
    });
  });

  it('role edits against user edits by two Owners, many at once: every request is answered, none with a deadlock', async () => {
    const pair = [await newRole('CASHIER', ['menu.view'], 'Pair'), await newRole('CASHIER', ['item.view'], 'Pair')] as const;
    for (const who of ['BusyA', 'BusyB']) await h.addUser(who, 'CASHIER');
    const seen: number[] = [];
    for (let round = 0; round < 12; round += 1) {
      const [a, b] = [await role(pair[0].key), await role(pair[1].key)];
      const answers = await Promise.all([
        save(a, { permissions: round % 2 ? ['menu.view'] : ['menu.view', 'uom.view'] }), save(b, { description: `Round ${round}` }, 'Owner2'),
        give('BusyA', pair[round % 2]!.key, 'Owner2'), give('BusyB', pair[(round + 1) % 2]!.key),
        h.call('Owner', 'PATCH', `/api/users/${h.users.Owner2!.id}`, { display_name: `Owner2 ${round}` }),
        h.call('Owner2', 'POST', '/api/users', { username: `busy.${round}.${randomUUID().slice(0, 6)}`, display_name: 'Busy', custom_role_id: pair[0].key, temporary_password: PASSWORD }),
        h.call('Owner2', 'PUT', '/api/permissions/roles/ACCOUNTANT', { permissions: round % 2 ? [] : ['item.view'] }),
      ]);
      seen.push(...answers.map(r => r.statusCode));
    }
    // A deadlock would abort one of them: 500.
    expect([...new Set(seen)].sort()).toEqual([200, 201]);
  });
});
