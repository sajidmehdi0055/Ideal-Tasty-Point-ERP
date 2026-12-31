import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { IdentityConfig } from '../../src/identity/config.js';
import { createOwnerAccount } from '../../src/identity/application/user-service.js';
import { ALL_PERMISSION_CODES, GRANTABLE_CODES, MANAGER_STARTING_CODES, STORE_KEEPER_STARTING_CODES } from '../../src/identity/domain/permissions.js';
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

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const OWNER_PASSWORD = 'first-owner-password';
const TEMP_PASSWORD = 'temporary-password';
const NEW_PASSWORD = 'my-own-new-password';
const config: IdentityConfig = {
  jwtSecret: `integration-${randomUUID()}-secret`, passwordMinLength: 8, lockoutThreshold: 5, lockoutMinutes: 15,
  accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
};

describe('Identity 1B: permission matrix (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `permissions_test_${suffix}`;
  const role = `permissions_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 12 });
  const items = new PgItemRepository(runtime);
  const brands = new PgBrandRepository(runtime);
  const packs = new PgPackVariantRepository(runtime);
  const suppliers = new PgSupplierRepository(runtime);
  const locations = new PgStockLocationRepository(runtime);
  const app = buildApp({
    repository: items, uomRepository: new PgUomRepository(runtime), brandRepository: brands, packVariantRepository: packs,
    supplierRepository: suppliers, purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: locations,
    stockRepository: new PgStockRepository(runtime), goodsReceiptRepository: new PgGoodsReceiptRepository(runtime),
    purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: new PgStockTransferRepository(runtime),
    identity: { repository: new PgIdentityRepository(runtime), config },
  });
  let ownerId = '';
  let owner: AuthContext;

  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const login = async (username: string, password: string) => {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    expect(response.statusCode).toBe(200);
    return response.json() as { access_token: string; user: { permissions: string[] } };
  };
  const ownerAuth = async () => bearer((await login('first.owner', OWNER_PASSWORD)).access_token);
  /** Creates a user through the API and replaces the temporary password. */
  const activeUser = async (username: string, userRole: string) => {
    const created = await app.inject({
      method: 'POST', url: '/api/users', headers: await ownerAuth(),
      payload: { username, display_name: `User ${username}`, role: userRole, temporary_password: TEMP_PASSWORD },
    });
    expect(created.statusCode).toBe(201);
    const first = await login(username, TEMP_PASSWORD);
    const changed = await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: bearer(first.access_token), payload: { current_password: TEMP_PASSWORD, new_password: NEW_PASSWORD } });
    expect(changed.statusCode).toBe(200);
    return { id: created.json().id as string, headers: bearer(changed.json().access_token), permissions: changed.json().user.permissions as string[] };
  };
  const permissionAudit = async () => (await admin.query(`SELECT * FROM identity_audit WHERE event_type = 'PERMISSIONS_CHANGED' ORDER BY occurred_at`)).rows;
  const businessDate = async () => (await admin.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date - 1, 'YYYY-MM-DD') AS d`)).rows[0]!.d;

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    const created = await createOwnerAccount(new PgIdentityRepository(admin), {
      username: 'first.owner', display_name: 'First Owner', branch_id: 'branch-main', password: OWNER_PASSWORD,
    }, 8, new Date());
    ownerId = created.id;
    owner = { userId: ownerId, role: 'OWNER', branchId: 'branch-main' };
  });

  afterAll(async () => { await app.close(); await runtime.end(); await admin.end(); });

  it('seeds MANAGER with every grantable code but three of Accounts (Mahir 10.1, PKQ-192) and STORE_KEEPER with its ADR-0019 OQ-5 set (S2 demand codes + S3 count codes)', async () => {
    const rows = (await admin.query('SELECT role, permission_code, granted_by FROM role_permission ORDER BY role, permission_code')).rows;
    expect(rows.filter(r => r.role === 'MANAGER').map(r => r.permission_code)).toEqual([...MANAGER_STARTING_CODES].sort());
    expect(GRANTABLE_CODES.filter(code => !MANAGER_STARTING_CODES.includes(code))).toEqual(['customer.export', 'accounts.ledger.view', 'accounts.chart.manage', 'accounts.period.lock', 'dashboard.supplier.view', 'activity.view']);
    expect(rows.filter(r => r.role === 'STORE_KEEPER').map(r => r.permission_code)).toEqual([...STORE_KEEPER_STARTING_CODES].sort());
    expect(rows.every(r => r.granted_by === null)).toBe(true);
    const matrix = await app.inject({ method: 'GET', url: '/api/permissions', headers: await ownerAuth() });
    expect(matrix.json().roles.MANAGER).toEqual([...MANAGER_STARTING_CODES]);
    expect((await login('first.owner', OWNER_PASSWORD)).user.permissions).toHaveLength(ALL_PERMISSION_CODES.length);
  });

  it('a Store Keeper with the starting values adds a stock item and cannot change one (PKQ-325)', async () => {
    const keeper = await activeUser('item.keeper', 'STORE_KEEPER');
    expect(keeper.permissions).toContain('item.create');
    expect(keeper.permissions).not.toContain('item.edit');
    const body = { item_name: 'Keeper lemon', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' };
    const created = await app.inject({ method: 'POST', url: '/api/inventory/items', headers: keeper.headers, payload: body });
    expect(created.statusCode).toBe(201);
    const url = `/api/inventory/items/${created.json().id as string}`;
    const before = (await admin.query('SELECT * FROM item_master WHERE id = $1', [created.json().id])).rows;
    for (const change of [{ item_name: 'Keeper lime' }, { default_price: '5' }, { active: false }]) {
      expect((await app.inject({ method: 'PATCH', url, headers: keeper.headers, payload: change })).statusCode).toBe(403);
    }
    // Nor a price or a kitchen approval while creating: those are not his.
    for (const extra of [{ default_price: '5' }, { needs_kitchen_approval: true }]) {
      expect((await app.inject({ method: 'POST', url: '/api/inventory/items', headers: keeper.headers, payload: { ...body, item_name: 'Keeper more', ...extra } })).statusCode).toBe(403);
    }
    expect((await admin.query('SELECT * FROM item_master')).rows).toEqual(before);
    expect((await admin.query(`SELECT actor_id, actor_role FROM inventory_audit WHERE item_id = $1`, [created.json().id])).rows).toEqual([{ actor_id: keeper.id, actor_role: 'STORE_KEEPER' }]);
  });

  it('a Store Keeper allowed receipt.create can receive goods but cannot adjust stock', async () => {
    // Start from a Store Keeper without any permission (the OQ-5 seed is removed by an Owner here).
    const cleared = await app.inject({ method: 'PUT', url: '/api/permissions/roles/STORE_KEEPER', headers: await ownerAuth(), payload: { permissions: [] } });
    expect(cleared.statusCode).toBe(200);
    const keeper = await activeUser('perm.keeper', 'STORE_KEEPER');
    expect(keeper.permissions).toEqual([]);
    const item = await items.create({ item_name: `Ghee ${suffix.slice(0, 6)}`, primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner);
    const brand = await brands.create({ name: `Brand ${suffix.slice(0, 6)}` }, owner);
    const tin = (await admin.query(`SELECT id FROM uom_master WHERE name = 'TIN'`)).rows[0].id;
    const pack = (await packs.create({ item_id: item.id, brand_id: brand.id, pack_uom_id: tin, conversion_factor: '10' }, owner))!;
    const supplier = await suppliers.create({ name: `Supplier ${suffix.slice(0, 6)}`, type: 'CASH' }, owner);
    const store = await locations.create({ name: `Store ${suffix.slice(0, 6)}`, location_type: 'STORE' }, owner);
    const receipt = {
      supplier_id: supplier.id, location_id: store.id, receipt_date: await businessDate(),
      lines: [{ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity: '2', rate: '100' }],
    };
    const refused = await app.inject({ method: 'POST', url: '/api/inventory/receipts', headers: keeper.headers, payload: receipt });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe('FORBIDDEN');

    // receipt.create alone is refused: it needs the lists the receiving screen shows.
    const incomplete = await app.inject({ method: 'PUT', url: '/api/permissions/roles/STORE_KEEPER', headers: await ownerAuth(), payload: { permissions: ['receipt.create'] } });
    expect(incomplete.statusCode).toBe(400);
    expect(incomplete.json()).toMatchObject({ error: 'PERMISSION_REQUIRES', missing: [{ code: 'receipt.create', requires: ['receipt.view', 'po.view'] }] });
    expect((await admin.query(`SELECT count(*)::int AS n FROM role_permission WHERE role = 'STORE_KEEPER'`)).rows[0].n).toBe(0);

    // Without pack_variant.view (and what it needs) the receiving list is still incomplete.
    const withoutPacks = ['receipt.create', 'receipt.view', 'po.view', 'supplier.view', 'item.view', 'location.view'];
    const noPacks = await app.inject({ method: 'PUT', url: '/api/permissions/roles/STORE_KEEPER', headers: await ownerAuth(), payload: { permissions: withoutPacks } });
    expect(noPacks.statusCode).toBe(400);
    expect(noPacks.json().missing).toEqual([
      { code: 'po.view', requires: ['pack_variant.view'] }, { code: 'receipt.view', requires: ['pack_variant.view'] },
    ]);
    const receiving = [...withoutPacks, 'pack_variant.view', 'brand.view', 'uom.view'];
    const receivingInOrder = ['item.view', 'uom.view', 'brand.view', 'pack_variant.view', 'supplier.view', 'po.view', 'receipt.view', 'receipt.create', 'location.view'];
    const edit = await app.inject({ method: 'PUT', url: '/api/permissions/roles/STORE_KEEPER', headers: await ownerAuth(), payload: { permissions: receiving } });
    expect(edit.statusCode).toBe(200);
    expect(edit.json().roles.STORE_KEEPER).toEqual(receivingInOrder);

    // Same access token: the change applies on the next request.
    const received = await app.inject({ method: 'POST', url: '/api/inventory/receipts', headers: keeper.headers, payload: receipt });
    expect(received.statusCode).toBe(201);
    const audit = (await admin.query('SELECT actor_id, actor_role FROM goods_receipt_audit WHERE goods_receipt_id = $1', [received.json().id])).rows;
    expect(audit).toEqual([{ actor_id: keeper.id, actor_role: 'STORE_KEEPER' }]);
    const movementAudit = (await admin.query(
      `SELECT DISTINCT a.actor_role FROM stock_movement_audit a JOIN stock_movement m ON m.id = a.stock_movement_id WHERE m.location_id = $1`, [store.id],
    )).rows;
    expect(movementAudit).toEqual([{ actor_role: 'STORE_KEEPER' }]);

    const adjust = await app.inject({
      method: 'POST', url: '/api/inventory/stock/adjustments', headers: keeper.headers,
      payload: { item_id: item.id, location_id: store.id, quantity_delta: '-1', reason: 'Spilled' },
    });
    expect(adjust.statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/stock/balances', headers: keeper.headers })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/receipts', headers: keeper.headers })).statusCode).toBe(200);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: keeper.headers });
    expect(me.json().permissions).toEqual(receivingInOrder);

    const rows = await permissionAudit();
    expect(rows.at(-1)).toMatchObject({
      actor_user_id: ownerId, actor_role: 'OWNER', actor_branch_id: 'branch-main', target_user_id: null,
      // The OQ-5 seed (S2 + S3) was cleared above, so everything is added.
      details: { scope: 'ROLE', role: 'STORE_KEEPER', added: receivingInOrder, removed: [] },
    });
  });

  it('a per-user DENY removes item.view for one Manager on the next request only for that Manager', async () => {
    const managerA = await activeUser('perm.manager.a', 'MANAGER');
    const managerB = await activeUser('perm.manager.b', 'MANAGER');
    for (const m of [managerA, managerB]) {
      expect((await app.inject({ method: 'GET', url: '/api/inventory/items', headers: m.headers })).statusCode).toBe(200);
    }
    const put = await app.inject({
      method: 'PUT', url: `/api/users/${managerA.id}/permissions`, headers: await ownerAuth(), payload: { overrides: [{ code: 'item.view', effect: 'DENY' }] },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().effective).not.toContain('item.view');
    const denied = await app.inject({ method: 'GET', url: '/api/inventory/items', headers: managerA.headers });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('FORBIDDEN');
    expect((await app.inject({ method: 'GET', url: '/api/inventory/items', headers: managerB.headers })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: managerA.headers })).statusCode).toBe(200);
    // Closure through the real provider: whatever needs item.view goes too.
    expect(put.json().effective).not.toEqual(expect.arrayContaining(['item.create']));
    for (const code of ['item.create', 'item.edit', 'stock.view', 'stock.adjust', 'receipt.create', 'transfer.send']) expect(put.json().effective).not.toContain(code);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/stock/balances', headers: managerA.headers })).statusCode).toBe(403);
    const meA = await app.inject({ method: 'GET', url: '/api/auth/me', headers: managerA.headers });
    // POS-1 … POS-5 codes need nothing from Inventory and stay.
    expect(meA.json().permissions).toEqual(['uom.view', 'uom.manage', 'brand.view', 'brand.manage', 'supplier.view', 'supplier.manage',
      // Mahir 4.4 (mahir-4.4-supplier-ledger-contract.md 6).
      'supplier.payment.record', 'supplier.payment.view', 'supplier.payment.clear', 'supplier.payment.reverse', 'supplier.balance.total', 'supplier.balance.view',
      'location.view', 'location.manage',
      'menu.view', 'menu.manage', 'menu.price', 'menu.availability', 'pos.setup', 'pos.order.view', 'pos.order.create', 'pos.order.done', 'pos.day.manage',
      'pos.day.close.override',
      // Mahir 9.2 (mahir-9.2-halls-bookings-contract.md 6).
      'booking.view', 'booking.manage',
      'pos.shift.own', 'pos.cash.inout', 'pos.payment.take', 'pos.payment.credit', 'pos.bill.reprint', 'pos.shift.manage', 'pos.bill.setup',
      'pos.credit.approve', 'customer.view', 'customer.credit.manage', 'customer.credit.collect',
      // CRM-3 (crm-3-follow-up-calls-contract.md 2).
      'crm.followup.view', 'crm.followup.manage',
      // Mahir 9.1 (mahir-9.1-complaints-reviews-contract.md 4).
      'complaint.view', 'complaint.manage', 'review.view', 'review.manage',
      'pos.discount.request', 'pos.discount.approve', 'pos.cancel.request', 'pos.cancel.approve', 'pos.refund.request', 'pos.refund.approve',
      'pos.rider.view', 'pos.rider.manage', 'pos.delivery.handover', 'pos.rider.receive', 'pos.rider.alert', 'pos.delivery.charge.edit',
      'pos.rider.writeoff', 'pos.report.view',
      'kds.ticket.view', 'kds.ticket.ready',
      // Mahir 10.1 (mahir-10.1-ledger-core-contract.md 7, PKQ-192): the Manager's one Accounts code.
      'accounts.entry.record', 'dashboard.view',
      // Mahir 11.5 (mahir-11.5-staff-contract.md 4).
      'staff.view', 'staff.manage']);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/stock/balances', headers: managerB.headers })).statusCode).toBe(200);
    expect((await admin.query('SELECT effect, set_by FROM user_permission_override WHERE user_id = $1', [managerA.id])).rows).toEqual([{ effect: 'DENY', set_by: ownerId }]);
    expect((await permissionAudit()).at(-1)).toMatchObject({
      target_user_id: managerA.id, details: { scope: 'USER', added: [{ code: 'item.view', effect: 'DENY' }], removed: [] },
    });

    // A repeated identical PUT writes no audit row.
    const before = (await permissionAudit()).length;
    await app.inject({ method: 'PUT', url: `/api/users/${managerA.id}/permissions`, headers: await ownerAuth(), payload: { overrides: [{ code: 'item.view', effect: 'DENY' }] } });
    expect((await permissionAudit()).length).toBe(before);
  });

  it('the Owner role and Owner-only codes cannot be edited; Owners keep everything', async () => {
    const headers = await ownerAuth();
    const ownerRole = await app.inject({ method: 'PUT', url: '/api/permissions/roles/OWNER', headers, payload: { permissions: [] } });
    expect(ownerRole.statusCode).toBe(409);
    expect(ownerRole.json().error).toBe('ROLE_NOT_EDITABLE');
    const ownerOnly = await app.inject({ method: 'PUT', url: '/api/permissions/roles/MANAGER', headers, payload: { permissions: ['supplier.deactivate'] } });
    expect(ownerOnly.statusCode).toBe(400);
    expect(ownerOnly.json()).toMatchObject({ error: 'OWNER_ONLY_PERMISSION', codes: ['supplier.deactivate'] });
    const ownerTarget = await app.inject({ method: 'PUT', url: `/api/users/${ownerId}/permissions`, headers, payload: { overrides: [] } });
    expect(ownerTarget.statusCode).toBe(409);
    expect(ownerTarget.json().error).toBe('OWNER_PERMISSIONS_FIXED');
    expect((await admin.query(`SELECT count(*)::int AS n FROM role_permission WHERE permission_code IN ('supplier.deactivate', 'location.deactivate', 'users.manage')`)).rows[0].n).toBe(0);
    // A Manager still cannot change a supplier's active status; the Owner can.
    const manager = await activeUser('perm.manager.c', 'MANAGER');
    const supplier = await suppliers.create({ name: `Deactivate ${suffix.slice(0, 6)}`, type: 'CASH' }, owner);
    expect((await app.inject({ method: 'PATCH', url: `/api/inventory/suppliers/${supplier.id}`, headers: manager.headers, payload: { active: false } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: `/api/inventory/suppliers/${supplier.id}`, headers, payload: { active: false } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/permissions', headers: manager.headers })).statusCode).toBe(403);
  });

  it('fails closed: an injected context without permissions is refused even for an Owner', async () => {
    const bare = buildApp({
      repository: items, uomRepository: new PgUomRepository(runtime), brandRepository: brands, packVariantRepository: packs,
      supplierRepository: suppliers, purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: locations,
      stockRepository: new PgStockRepository(runtime), goodsReceiptRepository: new PgGoodsReceiptRepository(runtime),
      purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: new PgStockTransferRepository(runtime),
      authProvider: async () => ({ userId: ownerId, role: 'OWNER', branchId: 'branch-main' }),
    });
    try {
      const response = await bare.inject({ method: 'GET', url: '/api/inventory/suppliers' });
      expect(response.statusCode).toBe(403);
      expect(response.json().error).toBe('FORBIDDEN');
    } finally { await bare.close(); }
  });

  it('saving drops stored codes no longer in the catalog (role and user) and audits them', async () => {
    const keeper = await activeUser('legacy.keeper', 'STORE_KEEPER');
    await admin.query(`INSERT INTO role_permission (role, permission_code) VALUES ('STORE_KEEPER', 'legacy.code')`);
    await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'legacy.other', 'GRANT', $2)`, [keeper.id, ownerId]);
    const current = (await app.inject({ method: 'GET', url: '/api/permissions', headers: await ownerAuth() })).json().roles.STORE_KEEPER as string[];
    const role = await app.inject({ method: 'PUT', url: '/api/permissions/roles/STORE_KEEPER', headers: await ownerAuth(), payload: { permissions: current } });
    expect(role.statusCode).toBe(200);
    expect((await admin.query(`SELECT count(*)::int AS n FROM role_permission WHERE permission_code = 'legacy.code'`)).rows[0].n).toBe(0);
    expect((await permissionAudit()).at(-1).details).toEqual({ scope: 'ROLE', role: 'STORE_KEEPER', added: [], removed: [], removed_unknown: ['legacy.code'] });

    const user = await app.inject({ method: 'PUT', url: `/api/users/${keeper.id}/permissions`, headers: await ownerAuth(), payload: { overrides: [] } });
    expect(user.statusCode).toBe(200);
    expect((await admin.query('SELECT count(*)::int AS n FROM user_permission_override WHERE user_id = $1', [keeper.id])).rows[0].n).toBe(0);
    expect((await permissionAudit()).at(-1)).toMatchObject({
      target_user_id: keeper.id, details: { scope: 'USER', added: [], removed: [], removed_unknown: [{ code: 'legacy.other', effect: 'GRANT' }] },
    });
  });

  it('changing a user\'s role clears their overrides in the same transaction and records it', async () => {
    const manager = await activeUser('role.change', 'MANAGER');
    const headers = await ownerAuth();
    await app.inject({ method: 'PUT', url: `/api/users/${manager.id}/permissions`, headers, payload: { overrides: [{ code: 'stock.adjust', effect: 'DENY' }] } });
    expect((await admin.query('SELECT count(*)::int AS n FROM user_permission_override WHERE user_id = $1', [manager.id])).rows[0].n).toBe(1);
    const patch = await app.inject({ method: 'PATCH', url: `/api/users/${manager.id}`, headers, payload: { role: 'STORE_KEEPER' } });
    expect(patch.statusCode).toBe(200);
    expect((await admin.query('SELECT count(*)::int AS n FROM user_permission_override WHERE user_id = $1', [manager.id])).rows[0].n).toBe(0);
    const audit = (await admin.query(`SELECT details FROM identity_audit WHERE event_type = 'USER_UPDATED' AND target_user_id = $1 ORDER BY occurred_at DESC LIMIT 1`, [manager.id])).rows[0];
    expect(audit.details).toMatchObject({ before: { role: 'MANAGER' }, after: { role: 'STORE_KEEPER' }, overrides_cleared: [{ code: 'stock.adjust', effect: 'DENY' }] });
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: manager.headers });
    expect(me.json()).toMatchObject({ role: 'STORE_KEEPER' });
  });

  it('runtime role: replaces permission rows but cannot UPDATE or TRUNCATE them, nor touch the security log', async () => {
    await expect(runtime.query(`UPDATE role_permission SET permission_code = 'item.edit' WHERE role = 'MANAGER' AND permission_code = 'item.view'`)).rejects.toThrow(/permission denied/);
    await expect(runtime.query('TRUNCATE role_permission')).rejects.toThrow(/permission denied/);
    await expect(runtime.query('TRUNCATE user_permission_override')).rejects.toThrow(/permission denied/);
    await expect(runtime.query(`DELETE FROM identity_audit WHERE event_type = 'PERMISSIONS_CHANGED'`)).rejects.toThrow(/permission denied/);
    await expect(admin.query('TRUNCATE role_permission')).rejects.toThrow(/cannot be deleted/);
    await expect(admin.query(`INSERT INTO role_permission (role, permission_code) VALUES ('OWNER', 'item.view')`)).rejects.toThrow(/check constraint/);
    await expect(admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'item.view', 'MAYBE', $1)`, [ownerId])).rejects.toThrow(/check constraint/);
    await expect(admin.query(`UPDATE identity_audit SET details = NULL WHERE event_type = 'PERMISSIONS_CHANGED'`)).rejects.toThrow(/append-only/);
  });
});
