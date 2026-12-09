import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { IdentityConfig } from '../../src/identity/config.js';
import { createOwnerAccount } from '../../src/identity/application/user-service.js';
import { KITCHEN_STARTING_CODES } from '../../src/identity/domain/permissions.js';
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
import type { StockTransfer } from '../../src/inventory/domain/stock-transfer.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { removeNotificationRowsForDownTest } from './helpers/notification-rows.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const KITCHEN_MIGRATION = '202612090020_identity_kitchen_role';
/** node-pg-migrate's `up N` counts migrations: N = migrations up to and including ADR-0018. */
const UP_TO_ADR18 = String(readdirSync(resolve('migrations')).filter(f => f.endsWith('.sql')).sort()
  .indexOf('202612090010_inventory_negative_stock_transfers.sql') + 1);
/** N = migrations up to and including S1, so a Down targets S1 itself (later slices are not applied). */
const UP_TO_KITCHEN = String(readdirSync(resolve('migrations')).filter(f => f.endsWith('.sql')).sort()
  .indexOf(`${KITCHEN_MIGRATION}.sql`) + 1);
const AUDIT_TABLES = [
  'inventory_audit', 'uom_audit', 'brand_audit', 'pack_variant_audit', 'supplier_audit', 'purchase_record_audit',
  'stock_location_audit', 'stock_movement_audit', 'goods_receipt_audit', 'purchase_order_audit', 'stock_transfer_audit',
];
const OWNER_PASSWORD = 'first-owner-password';
const TEMP_PASSWORD = 'temporary-password';
const NEW_PASSWORD = 'my-own-new-password';
const BRANCH = 'branch-main';
const config: IdentityConfig = {
  jwtSecret: `integration-${randomUUID()}-secret`, passwordMinLength: 8, lockoutThreshold: 5, lockoutMinutes: 15,
  accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
};
const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;

describe('ADR-0019 S1: Kitchen login, link and scoping (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `kitchen_s1_${suffix}`;
  const role = `kitchen_s1_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 12 });
  const items = new PgItemRepository(runtime);
  const locations = new PgStockLocationRepository(runtime);
  const stock = new PgStockRepository(runtime);
  const transfers = new PgStockTransferRepository(runtime);
  const app = buildApp({
    repository: items, uomRepository: new PgUomRepository(runtime), brandRepository: new PgBrandRepository(runtime),
    packVariantRepository: new PgPackVariantRepository(runtime), supplierRepository: new PgSupplierRepository(runtime),
    purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: locations,
    stockRepository: stock, goodsReceiptRepository: new PgGoodsReceiptRepository(runtime),
    purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: transfers,
    identity: { repository: new PgIdentityRepository(runtime), config },
  });
  let owner: AuthContext;
  let ownerHeaders: { authorization: string };
  const place = { store: '', upper: '', upperFreezer: '', lower: '', storeFreezer: '' };
  let itemId = '';

  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const login = async (username: string, password: string) => {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    expect(response.statusCode).toBe(200);
    return response.json() as { access_token: string; user: { permissions: string[]; kitchen_location: unknown } };
  };
  const createUser = (payload: Record<string, unknown>) => app.inject({
    method: 'POST', url: '/api/users', headers: ownerHeaders,
    payload: { display_name: `User ${String(payload.username)}`, temporary_password: TEMP_PASSWORD, ...payload },
  });
  /** Creates a user through the API and replaces the temporary password. */
  const activeUser = async (username: string, userRole: string, kitchen?: string) => {
    const created = await createUser({ username, role: userRole, ...(kitchen ? { kitchen_location_id: kitchen } : {}) });
    expect(created.statusCode).toBe(201);
    const first = await login(username, TEMP_PASSWORD);
    const changed = await app.inject({
      method: 'POST', url: '/api/auth/change-password', headers: bearer(first.access_token),
      payload: { current_password: TEMP_PASSWORD, new_password: NEW_PASSWORD },
    });
    expect(changed.statusCode).toBe(200);
    return { id: created.json().id as string, headers: bearer(changed.json().access_token), user: changed.json().user };
  };
  const setRole = async (roleName: string, permissions: string[]) => {
    const response = await app.inject({ method: 'PUT', url: `/api/permissions/roles/${roleName}`, headers: ownerHeaders, payload: { permissions } });
    expect(response.statusCode).toBe(200);
  };
  const send = (from: string, to: string, quantity = '2', auth: AuthContext = owner) =>
    transfers.send({ from_location_id: from, to_location_id: to, confirmNegative: true, lines: [{ item_id: itemId, quantity }] }, auth) as Promise<StockTransfer>;
  const count = async (table: string, where = 'true', params: unknown[] = []) =>
    Number((await admin.query(`SELECT count(*) FROM ${table} WHERE ${where}`, params)).rows[0].count);

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    // Upgrade path: first the ADR-0018 head, with a Store Keeper who may receive, then S1 on top.
    await runAuthoritativeMigrate(connectionString, schema, UP_TO_ADR18);
    await admin.query(`INSERT INTO role_permission (role, permission_code) VALUES
      ('STORE_KEEPER', 'item.view'), ('STORE_KEEPER', 'location.view'), ('STORE_KEEPER', 'transfer.view'), ('STORE_KEEPER', 'transfer.receive')`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    const created = await createOwnerAccount(new PgIdentityRepository(admin), {
      username: 'first.owner', display_name: 'First Owner', branch_id: BRANCH, password: OWNER_PASSWORD,
    }, 8, new Date());
    owner = withRoleDefaults({ userId: created.id, role: 'OWNER', branchId: BRANCH });
    ownerHeaders = bearer((await login('first.owner', OWNER_PASSWORD)).access_token);
    place.store = (await locations.create({ name: uniq('Main Store'), location_type: 'STORE' }, owner)).id;
    place.upper = (await locations.create({ name: uniq('Upper Kitchen'), location_type: 'KITCHEN' }, owner)).id;
    place.upperFreezer = (await locations.create({ name: uniq('Upper Freezer'), location_type: 'FREEZER', parent_id: place.upper }, owner)).id;
    place.lower = (await locations.create({ name: uniq('Lower Kitchen'), location_type: 'KITCHEN' }, owner)).id;
    place.storeFreezer = (await locations.create({ name: uniq('Store Freezer'), location_type: 'FREEZER', parent_id: place.store }, owner)).id;
    const item = await items.create({ item_name: uniq('Ghee'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner);
    itemId = item.id;
    await stock.createOpening({ item_id: itemId, location_id: place.store, quantity: '100' }, owner);
  });
  afterAll(async () => { await app.close(); await runtime.end(); await admin.end(); });

  it('upgrade from the ADR-0018 head seeds Kitchen and transfer.receive_excess (Manager; Store Keeper only where it may receive)', async () => {
    const rows = (await admin.query(`SELECT role, permission_code FROM role_permission
      WHERE role = 'KITCHEN' OR permission_code = 'transfer.receive_excess' ORDER BY role, permission_code`)).rows;
    expect(rows).toEqual([
      ...[...KITCHEN_STARTING_CODES].sort().map(code => ({ role: 'KITCHEN', permission_code: code })),
      { role: 'MANAGER', permission_code: 'transfer.receive_excess' },
      { role: 'STORE_KEEPER', permission_code: 'transfer.receive_excess' },
    ]);
  });

  it('every audit table and the security log accept KITCHEN as actor role', async () => {
    for (const table of [...AUDIT_TABLES, 'identity_audit']) {
      const def = (await admin.query(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = $1 AND t.relname = $2 AND c.conname = $3`,
        [schema, table, `${table}_actor_role_check`])).rows[0]?.def as string;
      expect({ table, ok: def.includes("'KITCHEN'") && def.includes("'STORE_KEEPER'") }).toEqual({ table, ok: true });
    }
  });

  it('creating a Kitchen user: 400 without a kitchen, 409 for a store / freezer, 201 with an active kitchen', async () => {
    const missing = await createUser({ username: 'no.kitchen', role: 'KITCHEN' });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe('KITCHEN_LOCATION_REQUIRED');
    for (const id of [place.store, place.upperFreezer]) {
      const invalid = await createUser({ username: 'bad.kitchen', role: 'KITCHEN', kitchen_location_id: id });
      expect(invalid.statusCode).toBe(409);
      expect(invalid.json().error).toBe('KITCHEN_LOCATION_INVALID');
    }
    expect(await count('app_user', "role = 'KITCHEN'")).toBe(0);
    const kitchen = await activeUser('upper.kitchen', 'KITCHEN', place.upper);
    expect(kitchen.user).toMatchObject({ role: 'KITCHEN', kitchen_location: { id: place.upper } });
    expect(kitchen.user.permissions).toEqual([...KITCHEN_STARTING_CODES]);
    const audit = (await admin.query(`SELECT details FROM identity_audit WHERE event_type = 'USER_CREATED' AND target_user_id = $1`, [kitchen.id])).rows[0];
    expect(audit.details).toMatchObject({ role: 'KITCHEN', kitchen_location_id: place.upper });
    // The security log accepts the Kitchen user as actor (login, change-password).
    expect(await count('identity_audit', "actor_role = 'KITCHEN'")).toBeGreaterThan(0);
  });

  it('database backstops: link type/branch check, role <-> link check', async () => {
    const hash = (await admin.query(`SELECT password_hash FROM app_user WHERE username = 'first.owner'`)).rows[0].password_hash;
    const insert = (roleName: string, kitchen: string | null, branch = BRANCH) => admin.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, kitchen_location_id, password_hash) VALUES ($1, $2, 'X', $3, $4, $5, $6)`,
      [randomUUID(), `db.${randomUUID().slice(0, 8)}`, roleName, branch, kitchen, hash]);
    await expect(insert('KITCHEN', null)).rejects.toThrow(/app_user_kitchen_link_check/);
    await expect(insert('MANAGER', place.upper)).rejects.toThrow(/app_user_kitchen_link_check/);
    await expect(insert('KITCHEN', place.store)).rejects.toThrow(/KITCHEN location of the same branch/);
    await expect(insert('KITCHEN', place.upperFreezer)).rejects.toThrow(/KITCHEN location of the same branch/);
    await expect(insert('KITCHEN', place.upper, 'branch-other')).rejects.toThrow(/KITCHEN location of the same branch/);
  });

  it('a Kitchen user sees and receives only transfers to their kitchen and its freezers; others answer 404', async () => {
    const kitchen = await login('upper.kitchen', NEW_PASSWORD);
    const headers = bearer(kitchen.access_token);
    const toUpper = await send(place.store, place.upper);
    const toUpperFreezer = await send(place.store, place.upperFreezer);
    const toLower = await send(place.store, place.lower);
    const toStoreFreezer = await send(place.store, place.storeFreezer);

    const list = await app.inject({ method: 'GET', url: '/api/inventory/transfers', headers });
    expect(list.statusCode).toBe(200);
    expect(list.json().map((t: { id: string }) => t.id).sort()).toEqual([toUpper.id, toUpperFreezer.id].sort());
    const ownerList = await app.inject({ method: 'GET', url: '/api/inventory/transfers', headers: ownerHeaders });
    expect(ownerList.json().map((t: { id: string }) => t.id)).toEqual(expect.arrayContaining([toLower.id, toStoreFreezer.id]));

    for (const other of [toLower, toStoreFreezer]) {
      const get = await app.inject({ method: 'GET', url: `/api/inventory/transfers/${other.id}`, headers });
      expect(get.statusCode).toBe(404);
      expect(get.json().error).toBe('TRANSFER_NOT_FOUND');
      const receive = await app.inject({
        method: 'POST', url: `/api/inventory/transfers/${other.id}/receive`, headers,
        payload: { lines: [{ line_id: other.lines[0]!.id, received_quantity: '2' }] },
      });
      expect(receive.statusCode).toBe(404);
      expect(receive.json().error).toBe('TRANSFER_NOT_FOUND');
    }
    expect((await app.inject({ method: 'GET', url: `/api/inventory/transfers/${toUpper.id}`, headers })).statusCode).toBe(200);

    for (const own of [toUpper, toUpperFreezer]) {
      const received = await app.inject({
        method: 'POST', url: `/api/inventory/transfers/${own.id}/receive`, headers,
        payload: { lines: [{ line_id: own.lines[0]!.id, received_quantity: '2' }] },
      });
      expect(received.statusCode).toBe(200);
      expect(received.json().status).toBe('RECEIVED');
    }
    // Audit rows written by the Kitchen user are accepted (transfer and ledger audit).
    expect(await count('stock_transfer_audit', "actor_role = 'KITCHEN' AND action = 'RECEIVE'")).toBe(2);
    expect(await count('stock_movement_audit', "actor_role = 'KITCHEN'")).toBe(2);
    // Lower's transfer is untouched.
    expect((await admin.query('SELECT status FROM stock_transfer WHERE id = $1', [toLower.id])).rows[0].status).toBe('SENT');
  });

  it('receiving more than was sent needs transfer.receive_excess: 403 EXCESS_NOT_ALLOWED for the Kitchen user, nothing written', async () => {
    const headers = bearer((await login('upper.kitchen', NEW_PASSWORD)).access_token);
    const t = await send(place.store, place.upper, '3');
    const before = [await count('stock_movement'), await count('stock_transfer_settlement'), await count('stock_transfer_audit')];
    const payload = { confirmNegative: true, lines: [{ line_id: t.lines[0]!.id, received_quantity: '4', variance_reason: 'One extra bag' }] };
    const refused = await app.inject({ method: 'POST', url: `/api/inventory/transfers/${t.id}/receive`, headers, payload });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({
      error: 'EXCESS_NOT_ALLOWED',
      message: 'Receiving more than was sent needs a Manager; enter the quantity sent and report the difference',
    });
    expect([await count('stock_movement'), await count('stock_transfer_settlement'), await count('stock_transfer_audit')]).toEqual(before);
    // A shortage stays allowed.
    const short = await app.inject({
      method: 'POST', url: `/api/inventory/transfers/${t.id}/receive`, headers,
      payload: { lines: [{ line_id: t.lines[0]!.id, received_quantity: '2.5', variance_reason: 'Bag torn' }] },
    });
    expect(short.statusCode).toBe(200);
    // A Manager (seeded with the code) may receive more than was sent.
    const manager = await activeUser('kitchen.manager', 'MANAGER');
    const t2 = await send(place.store, place.lower, '1');
    const excess = await app.inject({
      method: 'POST', url: `/api/inventory/transfers/${t2.id}/receive`, headers: manager.headers,
      payload: { confirmNegative: true, lines: [{ line_id: t2.lines[0]!.id, received_quantity: '1.5', variance_reason: 'Extra' }] },
    });
    expect(excess.statusCode).toBe(200);
    expect(excess.json().lines[0].excess_quantity).toBe('0.500000');
  });

  it('stock views granted to a Kitchen user show only their kitchen set (balances, movements, negative balances)', async () => {
    const kitchenSet = [place.upper, place.upperFreezer];
    await setRole('KITCHEN', [...KITCHEN_STARTING_CODES, 'stock.view', 'stock.negative.view']);
    // A negative balance in Lower Kitchen and in Upper Kitchen.
    for (const kitchenPlace of [place.lower, place.upper]) {
      const oil = await items.create({ item_name: uniq('Oil'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner);
      await stock.createOpening({ item_id: oil.id, location_id: kitchenPlace, quantity: '1' }, owner);
      await transfers.send({ from_location_id: kitchenPlace, to_location_id: place.store, confirmNegative: true, lines: [{ item_id: oil.id, quantity: '5' }] }, owner);
    }
    const headers = bearer((await login('upper.kitchen', NEW_PASSWORD)).access_token);
    for (const url of ['/api/inventory/stock/balances', '/api/inventory/stock/movements', '/api/stock/negative-balances']) {
      const response = await app.inject({ method: 'GET', url, headers });
      expect(response.statusCode).toBe(200);
      const seen = new Set<string>(response.json().map((row: { location_id: string }) => row.location_id));
      expect({ url, seen: [...seen].every(id => kitchenSet.includes(id)), any: seen.size > 0 }).toEqual({ url, seen: true, any: true });
    }
    const ownerNegative = await app.inject({ method: 'GET', url: '/api/stock/negative-balances', headers: ownerHeaders });
    expect(ownerNegative.json().map((row: { location_id: string }) => row.location_id)).toEqual(expect.arrayContaining([place.lower, place.upper]));
    const filtered = await app.inject({ method: 'GET', url: `/api/inventory/stock/balances?location_id=${place.store}`, headers });
    expect(filtered.json()).toEqual([]);
    await setRole('KITCHEN', [...KITCHEN_STARTING_CODES]);
  });

  it('STOCK_WILL_GO_NEGATIVE hides balances from a caller without stock.view; a Kitchen user sends only from their kitchen set', async () => {
    await setRole('KITCHEN', [...KITCHEN_STARTING_CODES, 'transfer.send']);
    let headers = bearer((await login('upper.kitchen', NEW_PASSWORD)).access_token);
    const payload = (from: string) => ({ from_location_id: from, to_location_id: place.store, lines: [{ item_id: itemId, quantity: '500' }] });
    const outside = await app.inject({ method: 'POST', url: '/api/inventory/transfers', headers, payload: payload(place.lower) });
    expect(outside.statusCode).toBe(404);
    const hidden = await app.inject({ method: 'POST', url: '/api/inventory/transfers', headers, payload: payload(place.upper) });
    expect(hidden.statusCode).toBe(409);
    expect(hidden.json().error).toBe('STOCK_WILL_GO_NEGATIVE');
    expect(hidden.json().lines).toEqual([{
      line_no: 1, item_id: itemId, item_code: expect.any(String), item_name: expect.any(String), base_uom: 'KG',
      location_id: place.upper, location_name: expect.stringContaining('Upper Kitchen'), will_go_negative: true,
    }]);
    expect(JSON.stringify(hidden.json())).not.toMatch(/current_balance|balance_after/);

    await setRole('KITCHEN', [...KITCHEN_STARTING_CODES, 'transfer.send', 'stock.view']);
    headers = bearer((await login('upper.kitchen', NEW_PASSWORD)).access_token);
    const shown = await app.inject({ method: 'POST', url: '/api/inventory/transfers', headers, payload: payload(place.upper) });
    expect(shown.statusCode).toBe(409);
    expect(shown.json().lines[0]).toMatchObject({ current_balance: expect.any(String), balance_after: expect.any(String) });
    expect(shown.json().lines[0].will_go_negative).toBeUndefined();
    await setRole('KITCHEN', [...KITCHEN_STARTING_CODES]);
  });

  it('fails closed: a Kitchen context without a kitchen link sees no transfers', async () => {
    const unlinked = withRoleDefaults({ userId: 'k-x', role: 'KITCHEN', branchId: BRANCH });
    expect((await transfers.list({}, unlinked)).rows).toEqual([]);
    expect(await stock.listBalances({}, { ...unlinked, permissions: new Set(['stock.view']) })).toEqual([]);
    expect((await transfers.list({}, owner)).rows.length).toBeGreaterThan(0);
  });

  it('a kitchen with an active Kitchen user cannot be deactivated (API 409 and trigger); reactivation needs an active kitchen', async () => {
    const spare = (await locations.create({ name: uniq('Spare Kitchen'), location_type: 'KITCHEN' }, owner)).id;
    const user = await activeUser('spare.kitchen', 'KITCHEN', spare);
    const refused = await app.inject({ method: 'PATCH', url: `/api/inventory/locations/${spare}`, headers: ownerHeaders, payload: { active: false } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('LOCATION_HAS_KITCHEN_USERS');
    await expect(admin.query('UPDATE stock_location SET active = false WHERE id = $1', [spare])).rejects.toThrow(/active Kitchen users/);

    const off = await app.inject({ method: 'PATCH', url: `/api/users/${user.id}`, headers: ownerHeaders, payload: { active: false } });
    expect(off.statusCode).toBe(200);
    const deactivated = await app.inject({ method: 'PATCH', url: `/api/inventory/locations/${spare}`, headers: ownerHeaders, payload: { active: false } });
    expect(deactivated.statusCode).toBe(200);

    const back = await app.inject({ method: 'PATCH', url: `/api/users/${user.id}`, headers: ownerHeaders, payload: { active: true } });
    expect(back.statusCode).toBe(409);
    expect(back.json().error).toBe('LOCATION_INACTIVE');
    await expect(admin.query('UPDATE app_user SET active = true WHERE id = $1', [user.id])).rejects.toThrow(/inactive kitchen location/);
    const moved = await app.inject({ method: 'PATCH', url: `/api/users/${user.id}`, headers: ownerHeaders, payload: { active: true, kitchen_location_id: place.lower } });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ active: true, kitchen_location: { id: place.lower } });
  });

  it('role change away from KITCHEN clears the link in the database', async () => {
    const user = await activeUser('temp.kitchen', 'KITCHEN', place.upper);
    const changed = await app.inject({ method: 'PATCH', url: `/api/users/${user.id}`, headers: ownerHeaders, payload: { role: 'STORE_KEEPER' } });
    expect(changed.statusCode).toBe(200);
    expect((await admin.query('SELECT role, kitchen_location_id FROM app_user WHERE id = $1', [user.id])).rows[0]).toEqual({ role: 'STORE_KEEPER', kitchen_location_id: null });
  });

  it('migration Down refuses while a Kitchen user exists and changes nothing', async () => {
    // Later slices (no data of their own here) roll back first.
    // P1a (newer) holds outbox events written by the producer hooks here; remove them so its Down passes and this one is tested.
    await removeNotificationRowsForDownTest(admin);
    await runAuthoritativeMigrateDownTo(connectionString, schema, KITCHEN_MIGRATION);
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Kitchen users exist/);
    expect(await count('pgmigrations', 'name = $1', [KITCHEN_MIGRATION])).toBe(1);
    // The four S1 starting codes (S2's requisition codes went with the S2 Down).
    expect(await count('role_permission', "role = 'KITCHEN'")).toBe(4);
  });
});

describe('ADR-0019 S1 migration Down on other data (real PostgreSQL)', () => {
  const created: string[] = [];
  const pools: Pool[] = [];
  async function freshSchema() {
    const schema = `kitchen_s1_down_${randomUUID().replaceAll('-', '')}`;
    const bootstrap = new Pool({ connectionString });
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    await bootstrap.end();
    created.push(schema);
    await runAuthoritativeMigrate(connectionString!, schema, UP_TO_KITCHEN);
    const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
    pools.push(pool);
    return { schema, pool };
  }
  afterAll(async () => { await Promise.all(pools.map(pool => pool.end())); });

  it('refuses while an audit row was written by a Kitchen user (security log or an Inventory audit table)', async () => {
    const { schema, pool } = await freshSchema();
    const owner = await createOwnerAccount(new PgIdentityRepository(pool), {
      username: 'down.owner', display_name: 'Owner', branch_id: BRANCH, password: OWNER_PASSWORD,
    }, 8, new Date());
    const logRow = randomUUID();
    await pool.query(`INSERT INTO identity_audit (id, event_type, actor_user_id, actor_role, actor_branch_id) VALUES ($1, 'LOGOUT', $2, 'KITCHEN', $3)`,
      [logRow, owner.id, BRANCH]);
    await expect(runAuthoritativeMigrateDown(connectionString!, schema)).rejects.toThrow(/security log has rows written by a Kitchen user/);

    const { schema: schema2, pool: pool2 } = await freshSchema();
    const location = randomUUID();
    await pool2.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, $2, 'K', 'KITCHEN')`, [location, BRANCH]);
    await pool2.query(`INSERT INTO stock_location_audit (id, location_id, branch_id, actor_id, actor_role, action, after_data)
      VALUES ($1, $2, $3, 'k', 'KITCHEN', 'CREATE', '{}')`, [randomUUID(), location, BRANCH]);
    await expect(runAuthoritativeMigrateDown(connectionString!, schema2)).rejects.toThrow(/stock_location_audit has rows written by a Kitchen user/);
    for (const p of [pool, pool2]) {
      expect(Number((await p.query(`SELECT count(*) FROM pgmigrations WHERE name = $1`, [KITCHEN_MIGRATION])).rows[0].count)).toBe(1);
    }
  });

  it('refuses while a per-user override of transfer.receive_excess exists', async () => {
    const { schema, pool } = await freshSchema();
    const owner = await createOwnerAccount(new PgIdentityRepository(pool), {
      username: 'down.owner', display_name: 'Owner', branch_id: BRANCH, password: OWNER_PASSWORD,
    }, 8, new Date());
    const hash = (await pool.query('SELECT password_hash FROM app_user WHERE id = $1', [owner.id])).rows[0].password_hash;
    const keeper = randomUUID();
    await pool.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'k.one', 'K', 'STORE_KEEPER', $2, $3)`, [keeper, BRANCH, hash]);
    await pool.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'transfer.receive_excess', 'DENY', $2)`, [keeper, owner.id]);
    await expect(runAuthoritativeMigrateDown(connectionString!, schema)).rejects.toThrow(/overrides of transfer.receive_excess/);
  });

  it('without Kitchen data, Down restores the previous checks and removes the column and seeds; Up applies again', async () => {
    const { schema, pool } = await freshSchema();
    await runAuthoritativeMigrateDown(connectionString!, schema);
    expect(Number((await pool.query(`SELECT count(*) FROM pgmigrations WHERE name = $1`, [KITCHEN_MIGRATION])).rows[0].count)).toBe(0);
    expect((await pool.query(`SELECT count(*) FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'kitchen_location_id'`, [schema])).rows[0].count).toBe('0');
    expect(Number((await pool.query(`SELECT count(*) FROM role_permission WHERE role = 'KITCHEN' OR permission_code = 'transfer.receive_excess'`)).rows[0].count)).toBe(0);
    await expect(pool.query(`INSERT INTO role_permission (role, permission_code) VALUES ('KITCHEN', 'item.view')`)).rejects.toThrow(/check constraint/);
    const def = (await pool.query(`SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = $1 AND c.conname = 'stock_transfer_audit_actor_role_check'`, [schema])).rows[0].def as string;
    expect(def).not.toContain('KITCHEN');
    await runAuthoritativeMigrate(connectionString!, schema);
    expect(Number((await pool.query(`SELECT count(*) FROM role_permission WHERE role = 'KITCHEN'`)).rows[0].count)).toBe(KITCHEN_STARTING_CODES.length);
  });
});
