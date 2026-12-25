import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import {
  KITCHEN_STARTING_CODES, MANAGER_STARTING_CODES, missingRequirements, STORE_KEEPER_STARTING_CODES,
} from '../../src/identity/domain/permissions.js';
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
import { PgRequisitionRepository } from '../../src/inventory/persistence/pg-requisition-repository.js';
import type { Requisition } from '../../src/inventory/domain/requisition.js';
import type { StockTransfer } from '../../src/inventory/domain/stock-transfer.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { insertUserRow } from './helpers/user-row.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { removeNotificationRowsForDownTest } from './helpers/notification-rows.js';
import { removeItemCostRowsForDownTest } from './helpers/item-cost-rows.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';
import { hashPassword } from '../../src/identity/crypto/password.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const S2_MIGRATION = '202612090050_inventory_kitchen_demand';
const MIGRATIONS = readdirSync(resolve('migrations')).filter(f => f.endsWith('.sql')).sort();
/** node-pg-migrate's `up N`: every migration up to and including S1 (the one before S2). */
const UP_TO_S1 = String(MIGRATIONS.indexOf('202612090020_identity_kitchen_role.sql') + 1);
/** Down of S2 itself: later slices (no data of their own in these tests) roll back first. */
async function migrateDownS2(url: string, schema: string) {
  await runAuthoritativeMigrateDownTo(url, schema, S2_MIGRATION);
  return runAuthoritativeMigrateDown(url, schema);
}
const BRANCH = 'branch-main';
const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;
const settle = <T>(promise: Promise<T>) => promise.then(value => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
const codeOf = (error: unknown) => (error as { code?: string }).code;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('ADR-0019 S2: approval setting and kitchen demand (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `kitchen_s2_${suffix}`;
  const role = `kitchen_s2_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 6 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 16 });
  const items = new PgItemRepository(runtime);
  const locations = new PgStockLocationRepository(runtime);
  const stock = new PgStockRepository(runtime);
  const transfers = new PgStockTransferRepository(runtime);
  const requisitions = new PgRequisitionRepository(runtime);
  const brands = new PgBrandRepository(runtime);
  const packs = new PgPackVariantRepository(runtime);
  const suppliers = new PgSupplierRepository(runtime);
  const receipts = new PgGoodsReceiptRepository(runtime);

  const owner = withRoleDefaults({ userId: 'owner-1', role: 'OWNER', branchId: BRANCH });
  const manager = withRoleDefaults({ userId: 'manager-1', role: 'MANAGER', branchId: BRANCH });
  const keeper = withRoleDefaults({ userId: 'keeper-1', role: 'STORE_KEEPER', branchId: BRANCH });
  const place = { store: '', storeFreezer: '', store2: '', upper: '', upperFreezer: '', lower: '', lowerFreezer: '' };
  let upperCook: AuthContext;
  let lowerCook: AuthContext;
  const as: Record<string, AuthContext> = {};
  const app = buildApp({
    repository: items, uomRepository: new PgUomRepository(runtime), brandRepository: brands,
    packVariantRepository: packs, supplierRepository: suppliers,
    purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: locations,
    stockRepository: stock, goodsReceiptRepository: receipts,
    purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: transfers,
    requisitionRepository: requisitions,
    // Trusted test composition: the caller is chosen by name from the fixed contexts above.
    authProvider: async (request: FastifyRequest) => as[String(request.headers['x-test-as'])] ?? null,
  });
  const call = (who: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
    app.inject({ method, url, headers: { 'x-test-as': who }, ...(payload ? { payload } : {}) });
  const count = async (table: string, where = 'true', params: unknown[] = []) =>
    Number((await admin.query(`SELECT count(*) FROM ${table} WHERE ${where}`, params)).rows[0].count);

  /** A fresh item (optionally needing approval) with opening stock at the store. */
  async function newItem(name: string, approval: boolean, storeQty = '100') {
    const item = await items.create({ item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand',
      needs_kitchen_approval: approval }, owner);
    if (storeQty !== '0') await stock.createOpening({ item_id: item.id, location_id: place.store, quantity: storeQty }, owner);
    return item;
  }
  const createDemand = (auth: AuthContext, lines: { item_id: string; quantity: string }[], kitchen?: string) =>
    requisitions.create({ ...(kitchen ? { kitchen_location_id: kitchen } : {}), lines }, auth) as Promise<Requisition>;
  const lineFor = (r: Requisition, itemId: string) => r.lines.find(l => l.item_id === itemId)!;
  const sendFrom = (r: Requisition, lines: { line_id: string; quantity: string }[], extra: { from?: string; to?: string; confirm?: boolean } = {}, auth = keeper) =>
    requisitions.send(r.id, {
      from_location_id: extra.from ?? place.store, ...(extra.to ? { to_location_id: extra.to } : {}),
      ...(extra.confirm ? { confirmNegative: true } : {}), lines,
    }, auth);
  const reload = async (r: Requisition) => (await requisitions.get(r.id, owner))!;

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    place.store = (await locations.create({ name: uniq('Main Store'), location_type: 'STORE' }, owner)).id;
    place.store2 = (await locations.create({ name: uniq('Dry Store'), location_type: 'STORE' }, owner)).id;
    place.storeFreezer = (await locations.create({ name: uniq('Store Freezer'), location_type: 'FREEZER', parent_id: place.store }, owner)).id;
    place.upper = (await locations.create({ name: uniq('Upper Kitchen'), location_type: 'KITCHEN' }, owner)).id;
    place.upperFreezer = (await locations.create({ name: uniq('Upper Freezer'), location_type: 'FREEZER', parent_id: place.upper }, owner)).id;
    place.lower = (await locations.create({ name: uniq('Lower Kitchen'), location_type: 'KITCHEN' }, owner)).id;
    place.lowerFreezer = (await locations.create({ name: uniq('Lower Freezer'), location_type: 'FREEZER', parent_id: place.lower }, owner)).id;
    upperCook = withRoleDefaults({ userId: 'cook-upper', role: 'KITCHEN', branchId: BRANCH, kitchenLocationId: place.upper });
    lowerCook = withRoleDefaults({ userId: 'cook-lower', role: 'KITCHEN', branchId: BRANCH, kitchenLocationId: place.lower });
    Object.assign(as, { owner, manager, keeper, upperCook, lowerCook });
    // Mahir 4.6 (contract 8): an adjustment is a document written and decided by a real Owner / Manager user row.
    for (const [key, ctx] of [['ownerRow', owner], ['managerRow', manager]] as const) {
      const row = { ...ctx, userId: randomUUID() };
      as[key] = row;
      await insertUserRow(admin, row.userId, ctx.role, BRANCH);
    }
  });
  afterAll(async () => { await app.close(); await runtime.end(); await admin.end(); });

  describe('D-01 the item setting', () => {
    it('defaults to No, needs item.edit to change, and every change is in inventory_audit with old and new values', async () => {
      const created = await call('owner', 'POST', '/api/inventory/items', { item_name: uniq('Chicken'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' });
      expect(created.statusCode).toBe(201);
      expect(created.json().needs_kitchen_approval).toBe(false);
      const id = created.json().id as string;
      expect((await call('keeper', 'PATCH', `/api/inventory/items/${id}`, { needs_kitchen_approval: true })).statusCode).toBe(403);
      const on = await call('manager', 'PATCH', `/api/inventory/items/${id}`, { needs_kitchen_approval: true });
      expect(on.statusCode).toBe(200);
      expect(on.json().needs_kitchen_approval).toBe(true);
      const audit = (await admin.query(`SELECT actor_id, actor_role, before_data, after_data FROM inventory_audit WHERE item_id = $1 AND action = 'UPDATE'`, [id])).rows;
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actor_id: 'manager-1', actor_role: 'MANAGER',
        before_data: { needs_kitchen_approval: false }, after_data: { needs_kitchen_approval: true } });
      expect((await call('keeper', 'GET', `/api/inventory/items/${id}`)).json().needs_kitchen_approval).toBe(true);
    });

    it('the runtime role can write the setting only through the item columns it is granted', async () => {
      const client = await runtime.connect();
      try {
        await expect(client.query('UPDATE item_master SET item_code = item_code')).rejects.toThrow(/permission denied/);
        await client.query('BEGIN');
        await client.query('UPDATE item_master SET needs_kitchen_approval = needs_kitchen_approval WHERE false');
        await client.query('ROLLBACK');
      } finally { client.release(); }
    });
  });

  describe('approval guard on every way into a kitchen', () => {
    it('a direct transfer of an approval item into a kitchen answers 409 APPROVAL_REQUIRED, also for an Owner, before any minus-stock question', async () => {
      const chicken = await newItem('Chicken', true);
      await stock.createOpening({ item_id: chicken.id, location_id: place.upper, quantity: '10' }, owner);
      const before = [await count('stock_transfer'), await count('stock_movement')];
      for (const [from, to] of [[place.store, place.upper], [place.store, place.upperFreezer], [place.upper, place.lower],
        [place.upper, place.lowerFreezer], [place.storeFreezer, place.upper]]) {
        const response = await call('owner', 'POST', '/api/inventory/transfers',
          { from_location_id: from, to_location_id: to, lines: [{ item_id: chicken.id, quantity: '5000' }] });
        expect({ from, to, status: response.statusCode, error: response.json().error }).toEqual({ from, to, status: 409, error: 'APPROVAL_REQUIRED' });
        expect(response.json().lines).toEqual([{ line_no: 1, item_id: chicken.id, item_code: chicken.item_code, item_name: chicken.item_name }]);
        expect(response.json().message).toBe(`${chicken.item_name} needs approval before it can be sent to a kitchen. Send it from an approved demand.`);
      }
      expect([await count('stock_transfer'), await count('stock_movement')]).toEqual(before);
    });

    it('the same item store -> store / store freezer, kitchen <-> own freezer and kitchen -> store is accepted (D-01 DEFAULT, OQ-1)', async () => {
      const chicken = await newItem('Chicken', true);
      await stock.createOpening({ item_id: chicken.id, location_id: place.upper, quantity: '10' }, owner);
      await stock.createOpening({ item_id: chicken.id, location_id: place.upperFreezer, quantity: '10' }, owner);
      for (const [from, to] of [[place.store, place.store2], [place.store, place.storeFreezer], [place.upper, place.upperFreezer],
        [place.upperFreezer, place.upper], [place.upper, place.store]]) {
        const response = await call('owner', 'POST', '/api/inventory/transfers',
          { from_location_id: from, to_location_id: to, lines: [{ item_id: chicken.id, quantity: '1' }] });
        expect({ from, to, status: response.statusCode }).toEqual({ from, to, status: 201 });
      }
      // A normal item goes straight to a kitchen as before.
      const onion = await newItem('Onion', false);
      expect((await call('keeper', 'POST', '/api/inventory/transfers',
        { from_location_id: place.store, to_location_id: place.upper, lines: [{ item_id: onion.id, quantity: '1' }] })).statusCode).toBe(201);
    });

    it('database backstop: a direct transfer line of an approval item into a kitchen is refused by the trigger (schema owner, no API)', async () => {
      const ghee = await newItem('Ghee', true);
      const client = await admin.connect();
      try {
        await client.query('BEGIN');
        const t = (await client.query(`INSERT INTO stock_transfer (id, from_location_id, to_location_id) VALUES ($1, $2, $3) RETURNING id`,
          [randomUUID(), place.store, place.upperFreezer])).rows[0].id;
        const mv = (await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'TRANSFER_OUT', -1) RETURNING id`,
          [randomUUID(), ghee.id, place.store])).rows[0].id;
        await expect(client.query(`INSERT INTO stock_transfer_line (id, stock_transfer_id, line_no, item_id, sent_quantity, out_movement_id) VALUES ($1, $2, 1, $3, 1, $4)`,
          [randomUUID(), t, ghee.id, mv])).rejects.toThrow(/APPROVAL_REQUIRED/);
      } finally { await client.query('ROLLBACK'); client.release(); }
    });

    it('Q-037: a supplier delivery of an approval item cannot be received at a kitchen or a kitchen freezer (API 409 and trigger)', async () => {
      const chicken = await newItem('Chicken', true, '0');
      const onion = await newItem('Onion', false, '0');
      const brand = await brands.create({ name: uniq('Brand') }, owner);
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name = 'TIN'`)).rows[0].id;
      const supplier = await suppliers.create({ name: uniq('Al-Rehman Traders'), type: 'CASH' }, owner);
      const chickenPack = (await packs.create({ item_id: chicken.id, brand_id: brand.id, pack_uom_id: tin, conversion_factor: '10' }, owner))!;
      const onionPack = (await packs.create({ item_id: onion.id, brand_id: brand.id, pack_uom_id: tin, conversion_factor: '10' }, owner))!;
      const receiptAt = (location: string, item: string, pack: string) => call('manager', 'POST', '/api/inventory/receipts', {
        supplier_id: supplier.id, location_id: location, receipt_date: '2026-12-01',
        lines: [{ item_id: item, brand_id: brand.id, pack_variant_id: pack, pack_quantity: '1', rate: '100' }],
      });
      for (const location of [place.upper, place.upperFreezer]) {
        const refused = await receiptAt(location, chicken.id, chickenPack.id);
        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toMatchObject({ error: 'APPROVAL_REQUIRED', lines: [{ line_no: 1, item_id: chicken.id }] });
      }
      expect((await receiptAt(place.store, chicken.id, chickenPack.id)).statusCode).toBe(201);
      expect((await receiptAt(place.storeFreezer, chicken.id, chickenPack.id)).statusCode).toBe(201);
      const atKitchen = await receiptAt(place.upper, onion.id, onionPack.id);
      expect(atKitchen.statusCode).toBe(201);
      // Trigger backstop: a line of the approval item added to that kitchen receipt by the schema owner.
      await expect(admin.query(
        `INSERT INTO goods_receipt_line (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor, base_quantity, rate, purchase_record_id, stock_movement_id)
         VALUES ($1, $2, 9, $3, $4, $5, 1, 10, 10, 100, $6, $7)`,
        [randomUUID(), atKitchen.json().id, chicken.id, brand.id, chickenPack.id, randomUUID(), randomUUID()],
      )).rejects.toThrow(/APPROVAL_REQUIRED/);
    });
  });

  describe('Q-046: stock of an approval item at a kitchen goes up only by Owner / Manager', () => {
    const Q046 = 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY';
    const Q046_MESSAGE = 'Only an Owner or Manager can add stock of an item that needs approval at a kitchen or a kitchen freezer';
    const opening = (who: string, item: string, location: string) =>
      call(who, 'POST', '/api/inventory/stock/opening', { item_id: item, location_id: location, quantity: '5' });
    const adjust = (who: string, item: string, location: string, delta: string) =>
      call(who, 'POST', '/api/inventory/stock/adjustments', { item_id: item, location_id: location, quantity_delta: delta, reason: 'Physical check' });
    beforeAll(() => {
      // Even with stock.opening / stock.adjust granted (Q-046: the role decides, not the permission).
      const granted = (ctx: AuthContext): AuthContext =>
        ({ ...ctx, permissions: new Set([...(ctx.permissions ?? []), 'stock.view', 'stock.opening', 'stock.adjust']) });
      Object.assign(as, { keeperStock: granted(keeper), cookStock: granted(upperCook) });
    });

    it('opening or a positive adjustment at a kitchen or its freezer: 403 for Store Keeper / Kitchen with the permissions, nothing written', async () => {
      const chicken = await newItem('Chicken', true);
      await stock.createOpening({ item_id: chicken.id, location_id: place.upper, quantity: '10' }, manager);
      await stock.createOpening({ item_id: chicken.id, location_id: place.upperFreezer, quantity: '10' }, owner);
      const fresh = await newItem('Mutton', true, '0');
      const before = [await count('stock_movement'), await count('stock_movement_audit')];
      for (const [who, location] of [['keeperStock', place.upper], ['keeperStock', place.upperFreezer], ['cookStock', place.upper], ['cookStock', place.upperFreezer]]) {
        const open = await opening(who!, fresh.id, location!);
        expect({ who, location, status: open.statusCode, error: open.json().error, message: open.json().message })
          .toEqual({ who, location, status: 403, error: Q046, message: Q046_MESSAGE });
        // Mahir 4.6 D-4: a login that is not Owner / Manager never adjusts at once, whatever it holds (it writes for approval).
        const up = await adjust(who!, chicken.id, location!, '1');
        expect({ who, location, status: up.statusCode, error: up.json().error }).toEqual({ who, location, status: 403, error: 'ADJUSTMENT_DECIDER_NOT_MANAGER' });
      }
      expect([await count('stock_movement'), await count('stock_movement_audit')]).toEqual(before);
    });

    it('Owner and Manager may; a negative adjustment, a normal item, or a store location are unchanged for the Store Keeper', async () => {
      const chicken = await newItem('Chicken', true);
      const onion = await newItem('Onion', false, '0');
      expect((await opening('manager', chicken.id, place.upper)).statusCode).toBe(201);
      expect((await opening('owner', chicken.id, place.upperFreezer)).statusCode).toBe(201);
      expect((await adjust('managerRow', chicken.id, place.upperFreezer, '2')).statusCode).toBe(201);
      expect((await adjust('ownerRow', chicken.id, place.upper, '2')).statusCode).toBe(201);
      // Mahir 4.6 D-4: the old adjustment endpoint is for Owner / Manager logins only, also downwards, for a normal item and at a store.
      expect((await adjust('keeperStock', chicken.id, place.upper, '-1')).json().error).toBe('ADJUSTMENT_DECIDER_NOT_MANAGER');
      expect((await adjust('cookStock', chicken.id, place.upperFreezer, '-1')).json().error).toBe('ADJUSTMENT_DECIDER_NOT_MANAGER');
      expect((await opening('keeperStock', onion.id, place.upper)).statusCode).toBe(201);
      expect((await adjust('keeperStock', onion.id, place.upper, '1')).json().error).toBe('ADJUSTMENT_DECIDER_NOT_MANAGER');
      expect((await opening('keeperStock', chicken.id, place.store2)).statusCode).toBe(201);
      expect((await adjust('keeperStock', chicken.id, place.store, '1')).json().error).toBe('ADJUSTMENT_DECIDER_NOT_MANAGER');
      expect((await opening('keeperStock', chicken.id, place.storeFreezer)).statusCode).toBe(201);
      const roles = (await admin.query(`SELECT a.actor_role, m.location_id, m.quantity_delta::text AS q FROM stock_movement_audit a
        JOIN stock_movement m ON m.id = a.stock_movement_id WHERE m.item_id = $1 AND m.location_id = ANY($2::uuid[]) AND m.quantity_delta > 0
        ORDER BY a.occurred_at`, [chicken.id, [place.upper, place.upperFreezer]])).rows.map(r => r.actor_role);
      expect(roles).toEqual(['MANAGER', 'OWNER', 'MANAGER', 'OWNER']);
    });

    it('database backstop: the audit row of such a movement by another role is refused by the trigger (schema owner, no API)', async () => {
      const chicken = await newItem('Chicken', true, '0');
      const onion = await newItem('Onion', false, '0');
      const client = await admin.connect();
      const audit = (movementId: string, actorRole: string) => client.query(`INSERT INTO stock_movement_audit
        (id, stock_movement_id, branch_id, actor_id, actor_role, action, before_data, after_data) VALUES ($1, $2, $3, 'x', $4, 'CREATE', NULL, '{}'::jsonb)`,
      [randomUUID(), movementId, BRANCH, actorRole]);
      const movement = async (item: string, location: string, type: string, delta: string, reason: string | null) =>
        (await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [randomUUID(), item, location, type, delta, reason])).rows[0].id as string;
      const attempt = async (body: () => Promise<unknown>) => {
        await client.query('BEGIN');
        try { await body(); return 'ok'; } catch (error) { return (error as Error).message; } finally { await client.query('ROLLBACK'); }
      };
      try {
        expect(await attempt(async () => audit(await movement(chicken.id, place.upperFreezer, 'OPENING', '3', null), 'STORE_KEEPER'))).toMatch(new RegExp(`^${Q046}:`));
        expect(await attempt(async () => audit(await movement(chicken.id, place.upper, 'OPENING', '3', null), 'KITCHEN'))).toMatch(new RegExp(`^${Q046}:`));
        expect(await attempt(async () => {
          await audit(await movement(chicken.id, place.upper, 'OPENING', '3', null), 'MANAGER');
          await audit(await movement(chicken.id, place.upper, 'ADJUSTMENT', '1', 'Found'), 'STORE_KEEPER');
        })).toMatch(new RegExp(`^${Q046}:`));
        // A count-reason gain is covered too (the audit trigger fires before the count-link check at commit).
        expect(await attempt(async () => {
          await audit(await movement(chicken.id, place.upper, 'OPENING', '3', null), 'MANAGER');
          await audit(await movement(chicken.id, place.upper, 'ADJUSTMENT', '1', 'Stock count CNT-999999'), 'STORE_KEEPER');
        })).toMatch(new RegExp(`^${Q046}:`));
        for (const ok of [
          async () => audit(await movement(chicken.id, place.upper, 'OPENING', '3', null), 'OWNER'),
          async () => audit(await movement(chicken.id, place.store, 'OPENING', '3', null), 'STORE_KEEPER'),
          async () => audit(await movement(onion.id, place.upper, 'OPENING', '3', null), 'KITCHEN'),
          async () => {
            await audit(await movement(chicken.id, place.upper, 'OPENING', '3', null), 'MANAGER');
            await audit(await movement(chicken.id, place.upper, 'ADJUSTMENT', '-1', 'Spoilt'), 'STORE_KEEPER');
          },
        ]) expect(await attempt(ok)).toBe('ok');
      } finally { client.release(); }
    });
  });

  describe('D-03 demand: create, scope, decide, send, close, cancel', () => {
    it('a Kitchen user creates REQ-… for their own kitchen only; normal lines are ready, approval lines wait', async () => {
      const onion = await newItem('Onion', false);
      const chicken = await newItem('Chicken', true);
      const response = await call('upperCook', 'POST', '/api/inventory/requisitions', {
        needed_by: '2026-12-10T06:00:00+05:00', note: 'Dinner rush',
        lines: [{ item_id: onion.id, quantity: '20' }, { item_id: chicken.id, quantity: '12', note: 'boneless' }],
      });
      expect(response.statusCode).toBe(201);
      const r = response.json() as Requisition;
      expect(r).toMatchObject({ requisition_number: expect.stringMatching(/^REQ-\d{6}$/), kitchen_location_id: place.upper, status: 'OPEN',
        needed_by: '2026-12-10T01:00:00.000Z', note: 'Dinner rush', created_by: 'cook-upper', branch_id: BRANCH, transfers: [] });
      expect(lineFor(r, onion.id)).toMatchObject({ line_no: 1, approval_state: 'NOT_NEEDED', requested_quantity: '20.000000',
        allowed_quantity: '20.000000', can_send_quantity: '20.000000', open_quantity: '20.000000', sent_quantity: '0.000000' });
      expect(lineFor(r, chicken.id)).toMatchObject({ line_no: 2, approval_state: 'WAITING', note: 'boneless', allowed_quantity: '0.000000',
        can_send_quantity: '0.000000', open_quantity: '12.000000' });
      expect(await count('stock_requisition_audit', `stock_requisition_id = $1 AND action = 'CREATE' AND actor_role = 'KITCHEN'`, [r.id])).toBe(1);

      const other = await call('upperCook', 'POST', '/api/inventory/requisitions', { kitchen_location_id: place.lower, lines: [{ item_id: onion.id, quantity: '1' }] });
      expect(other.statusCode).toBe(403);
      expect(other.json().error).toBe('NOT_YOUR_KITCHEN');
      const unlinked = withRoleDefaults({ userId: 'k-x', role: 'KITCHEN', branchId: BRANCH });
      await expect(createDemand(unlinked, [{ item_id: onion.id, quantity: '1' }])).rejects.toMatchObject({ code: 'NOT_YOUR_KITCHEN' });
      const ownExplicit = await call('upperCook', 'POST', '/api/inventory/requisitions', { kitchen_location_id: place.upper, lines: [{ item_id: onion.id, quantity: '1' }] });
      expect(ownExplicit.statusCode).toBe(201);
    });

    it('a Manager creates on behalf of a kitchen: kitchen required, must be an active KITCHEN of the branch', async () => {
      const onion = await newItem('Onion', false);
      const lines = [{ item_id: onion.id, quantity: '2' }];
      expect((await call('manager', 'POST', '/api/inventory/requisitions', { lines })).json().error).toBe('KITCHEN_LOCATION_REQUIRED');
      for (const id of [place.store, place.upperFreezer]) {
        const r = await call('manager', 'POST', '/api/inventory/requisitions', { kitchen_location_id: id, lines });
        expect(r.statusCode).toBe(409);
        expect(r.json().error).toBe('KITCHEN_LOCATION_INVALID');
      }
      expect((await call('manager', 'POST', '/api/inventory/requisitions', { kitchen_location_id: randomUUID(), lines })).statusCode).toBe(404);
      expect((await call('manager', 'POST', '/api/inventory/requisitions', { kitchen_location_id: place.lower, lines: [{ item_id: randomUUID(), quantity: '1' }] })).statusCode).toBe(404);
      const ok = await call('manager', 'POST', '/api/inventory/requisitions', { kitchen_location_id: place.lower, lines });
      expect(ok.statusCode).toBe(201);
      expect(ok.json().kitchen_location_id).toBe(place.lower);
    });

    it('Kitchen scoping: another kitchen\'s demand is 404 for get and every action, and absent from the list', async () => {
      const onion = await newItem('Onion', false);
      const lowerDemand = await createDemand(lowerCook, [{ item_id: onion.id, quantity: '3' }]);
      const upperDemand = await createDemand(upperCook, [{ item_id: onion.id, quantity: '3' }]);
      for (const [method, url, payload] of [
        ['GET', `/api/inventory/requisitions/${lowerDemand.id}`, undefined],
        ['POST', `/api/inventory/requisitions/${lowerDemand.id}/cancel`, { reason: 'Not mine' }],
      ] as const) {
        const response = await call('upperCook', method, url, payload);
        expect({ url, status: response.statusCode, error: response.json().error }).toEqual({ url, status: 404, error: 'REQUISITION_NOT_FOUND' });
      }
      const listed = (await call('upperCook', 'GET', '/api/inventory/requisitions')).json() as { id: string; kitchen_location_id: string }[];
      expect(listed.some(r => r.id === upperDemand.id)).toBe(true);
      expect(listed.every(r => r.kitchen_location_id === place.upper)).toBe(true);
      const ownerList = (await call('owner', 'GET', '/api/inventory/requisitions')).json() as { id: string }[];
      expect(ownerList.map(r => r.id)).toEqual(expect.arrayContaining([lowerDemand.id, upperDemand.id]));
      // Fail closed: a Kitchen context without a link sees nothing.
      expect((await requisitions.list({}, withRoleDefaults({ userId: 'k-x', role: 'KITCHEN', branchId: BRANCH }))).rows).toEqual([]);
    });

    it('approve full / lower / reject; decisions are final; lines that need no approval cannot be decided', async () => {
      const onion = await newItem('Onion', false);
      const [chicken, ghee, mutton] = [await newItem('Chicken', true), await newItem('Ghee', true), await newItem('Mutton', true)];
      const r = await createDemand(upperCook, [{ item_id: onion.id, quantity: '5' }, { item_id: chicken.id, quantity: '12' },
        { item_id: ghee.id, quantity: '4' }, { item_id: mutton.id, quantity: '3' }]);
      const decide = (lines: object[], who = 'manager') => call(who, 'POST', `/api/inventory/requisitions/${r.id}/decisions`, { lines });
      expect((await decide([{ line_id: lineFor(r, chicken.id).id, decision: 'APPROVE' }], 'upperCook')).statusCode).toBe(403);
      expect((await decide([{ line_id: lineFor(r, chicken.id).id, decision: 'APPROVE' }], 'keeper')).statusCode).toBe(403);
      const notNeeded = await decide([{ line_id: lineFor(r, onion.id).id, decision: 'APPROVE' }]);
      expect([notNeeded.statusCode, notNeeded.json().error]).toEqual([409, 'APPROVAL_NOT_NEEDED']);
      for (const qty of ['13', '0']) {
        const bad = await decide([{ line_id: lineFor(r, chicken.id).id, decision: 'APPROVE', approved_quantity: qty }]);
        expect([bad.statusCode, bad.json().error]).toEqual([400, 'APPROVED_QUANTITY_INVALID']);
      }
      const noReason = await decide([{ line_id: lineFor(r, mutton.id).id, decision: 'REJECT' }]);
      expect([noReason.statusCode, noReason.json().error]).toEqual([400, 'REJECT_REASON_REQUIRED']);
      const foreign = await decide([{ line_id: randomUUID(), decision: 'APPROVE' }]);
      expect([foreign.statusCode, foreign.json().error]).toEqual([400, 'LINE_NOT_ON_REQUISITION']);

      const decided = await decide([
        { line_id: lineFor(r, chicken.id).id, decision: 'APPROVE', approved_quantity: '8', reason: 'Only 8 needed today' },
        { line_id: lineFor(r, ghee.id).id, decision: 'APPROVE' },
        { line_id: lineFor(r, mutton.id).id, decision: 'REJECT', reason: 'Not on the menu' },
      ]);
      expect(decided.statusCode).toBe(200);
      const after = decided.json() as Requisition;
      expect(lineFor(after, chicken.id)).toMatchObject({ approval_state: 'APPROVED', approved_quantity: '8.000000', decision_reason: 'Only 8 needed today',
        decided_by: 'manager-1', allowed_quantity: '8.000000', can_send_quantity: '8.000000', open_quantity: '8.000000' });
      expect(lineFor(after, ghee.id)).toMatchObject({ approval_state: 'APPROVED', approved_quantity: '4.000000', can_send_quantity: '4.000000' });
      expect(lineFor(after, mutton.id)).toMatchObject({ approval_state: 'REJECTED', approved_quantity: null, allowed_quantity: '0.000000',
        can_send_quantity: '0.000000', open_quantity: '0.000000' });
      const again = await decide([{ line_id: lineFor(r, chicken.id).id, decision: 'REJECT', reason: 'Changed my mind' }], 'owner');
      expect([again.statusCode, again.json().error]).toEqual([409, 'ALREADY_DECIDED']);
      expect(await count('stock_requisition_audit', `stock_requisition_id = $1 AND action = 'DECIDE'`, [r.id])).toBe(1);
      // The decision table refuses a second row and any change, also for the schema owner.
      await expect(admin.query(`INSERT INTO stock_requisition_decision (id, stock_requisition_line_id, decision, approved_quantity, decided_by)
        VALUES ($1, $2, 'APPROVE', 1, 'x')`, [randomUUID(), lineFor(r, chicken.id).id])).rejects.toThrow();
      await expect(admin.query(`UPDATE stock_requisition_decision SET approved_quantity = 12`)).rejects.toThrow(/immutable/);
    });

    it('send from a demand: linked transfer, pre-filled maximum, Waiting / Rejected refused, destination kitchen or own freezer only', async () => {
      const onion = await newItem('Onion', false);
      const chicken = await newItem('Chicken', true);
      const ghee = await newItem('Ghee', true);
      const mutton = await newItem('Mutton', true);
      const r = await createDemand(upperCook, [{ item_id: onion.id, quantity: '20' }, { item_id: chicken.id, quantity: '12' },
        { item_id: ghee.id, quantity: '2' }, { item_id: mutton.id, quantity: '1' }]);
      await requisitions.decide(r.id, { lines: [{ line_id: lineFor(r, chicken.id).id, decision: 'APPROVE', approved_quantity: '8' },
        { line_id: lineFor(r, mutton.id).id, decision: 'REJECT', reason: 'No' }] }, manager);
      const send = (lines: object[], extra: object = {}, who = 'keeper') =>
        call(who, 'POST', `/api/inventory/requisitions/${r.id}/send`, { from_location_id: place.store, lines, ...extra });

      const waiting = await send([{ line_id: lineFor(r, ghee.id).id, quantity: '1' }, { line_id: lineFor(r, mutton.id).id, quantity: '1' }]);
      expect(waiting.statusCode).toBe(409);
      expect(waiting.json()).toMatchObject({ error: 'APPROVAL_REQUIRED', lines: [
        { line_id: lineFor(r, ghee.id).id, item_code: ghee.item_code, approval_state: 'WAITING' },
        { line_id: lineFor(r, mutton.id).id, approval_state: 'REJECTED' }] });
      const over = await send([{ line_id: lineFor(r, chicken.id).id, quantity: '8.000001' }]);
      expect(over.json()).toEqual({ error: 'QUANTITY_EXCEEDS_OPEN', message: expect.any(String),
        lines: [{ line_id: lineFor(r, chicken.id).id, can_send_quantity: '8.000000' }] });
      for (const to of [place.lower, place.lowerFreezer, place.storeFreezer]) {
        const wrong = await send([{ line_id: lineFor(r, onion.id).id, quantity: '1' }], { to_location_id: to });
        expect([wrong.statusCode, wrong.json().error]).toEqual([409, 'DESTINATION_NOT_IN_KITCHEN']);
      }
      for (const from of [place.upper, place.upperFreezer]) {
        const wrong = await send([{ line_id: lineFor(r, onion.id).id, quantity: '1' }], { from_location_id: from, to_location_id: place.upperFreezer });
        expect([wrong.statusCode, wrong.json().error]).toEqual([409, 'SOURCE_IN_SAME_KITCHEN']);
      }
      expect((await send([{ line_id: lineFor(r, onion.id).id, quantity: '1' }], {}, 'upperCook')).statusCode).toBe(403);
      expect(await count('stock_transfer', 'stock_requisition_id = $1', [r.id])).toBe(0);

      const sent = await send([{ line_id: lineFor(r, onion.id).id, quantity: '15' }, { line_id: lineFor(r, chicken.id).id, quantity: '8' }]);
      expect(sent.statusCode).toBe(201);
      const { requisition, transfer } = sent.json() as { requisition: Requisition; transfer: StockTransfer };
      expect(transfer).toMatchObject({ stock_requisition_id: r.id, requisition_number: r.requisition_number, from_location_id: place.store,
        to_location_id: place.upper, status: 'SENT' });
      expect(transfer.lines.map(l => l.stock_requisition_line_id)).toEqual([lineFor(r, onion.id).id, lineFor(r, chicken.id).id]);
      expect(requisition.status).toBe('PARTLY_SENT');
      expect(lineFor(requisition, onion.id)).toMatchObject({ sent_quantity: '15.000000', can_send_quantity: '5.000000', open_quantity: '5.000000' });
      expect(lineFor(requisition, chicken.id)).toMatchObject({ sent_quantity: '8.000000', can_send_quantity: '0.000000', open_quantity: '0.000000' });
      expect(requisition.transfers).toEqual([expect.objectContaining({ id: transfer.id, transfer_number: transfer.transfer_number, status: 'SENT' })]);
      expect(await count('stock_requisition_audit', `stock_requisition_id = $1 AND action = 'SEND' AND actor_role = 'STORE_KEEPER'`, [r.id])).toBe(1);
      expect(await count('stock_transfer_audit', `stock_transfer_id = $1 AND action = 'CREATE' AND after_data->>'stock_requisition_id' = $2`, [transfer.id, r.id])).toBe(1);
      // The transfer list filters by demand and shows the number.
      const byDemand = (await call('keeper', 'GET', `/api/inventory/transfers?requisition_id=${r.id}`)).json();
      expect(byDemand).toEqual([expect.objectContaining({ id: transfer.id, requisition_number: r.requisition_number })]);

      // To the kitchen's own freezer is allowed.
      const toFreezer = await send([{ line_id: lineFor(r, onion.id).id, quantity: '2' }], { to_location_id: place.upperFreezer });
      expect(toFreezer.statusCode).toBe(201);
      expect(toFreezer.json().transfer.to_location_id).toBe(place.upperFreezer);
    });

    it('ADR-0018 on a demand send: NO_STOCK_RECORD, STOCK_WILL_GO_NEGATIVE without balances for a Store Keeper, then confirm; status SENT / CLOSED', async () => {
      const onion = await newItem('Onion', false);
      const rice = await newItem('Rice', false, '0');
      const r = await createDemand(upperCook, [{ item_id: onion.id, quantity: '4' }, { item_id: rice.id, quantity: '2' }]);
      const noRecord = await call('keeper', 'POST', `/api/inventory/requisitions/${r.id}/send`,
        { from_location_id: place.store, lines: [{ line_id: lineFor(r, rice.id).id, quantity: '2' }] });
      expect([noRecord.statusCode, noRecord.json().error]).toEqual([409, 'NO_STOCK_RECORD']);
      await stock.createOpening({ item_id: rice.id, location_id: place.store2, quantity: '1' }, owner);
      const warn = await call('keeper', 'POST', `/api/inventory/requisitions/${r.id}/send`,
        { from_location_id: place.store2, lines: [{ line_id: lineFor(r, rice.id).id, quantity: '2' }] });
      expect(warn.statusCode).toBe(409);
      expect(warn.json().error).toBe('STOCK_WILL_GO_NEGATIVE');
      expect(JSON.stringify(warn.json())).not.toMatch(/current_balance|balance_after/);
      expect(warn.json().lines[0]).toMatchObject({ will_go_negative: true, item_id: rice.id });
      expect((await reload(r)).status).toBe('OPEN');
      const confirmed = await sendFrom(r, [{ line_id: lineFor(r, rice.id).id, quantity: '2' }], { from: place.store2, confirm: true });
      expect(confirmed!.requisition.status).toBe('PARTLY_SENT');
      const audit = (await admin.query(`SELECT after_data FROM stock_transfer_audit WHERE stock_transfer_id = $1`, [confirmed!.transfer.id])).rows[0];
      expect(audit.after_data.negative_stock_confirmation).toMatchObject({ confirmed_by: 'keeper-1', lines: [{ balance_after: '-1.000000' }] });
      const done = await sendFrom(r, [{ line_id: lineFor(r, onion.id).id, quantity: '4' }]);
      expect(done!.requisition.status).toBe('SENT');
      // Anything on a SENT demand is refused.
      const more = await call('keeper', 'POST', `/api/inventory/requisitions/${r.id}/send`,
        { from_location_id: place.store, lines: [{ line_id: lineFor(r, onion.id).id, quantity: '1' }] });
      expect([more.statusCode, more.json().error]).toEqual([409, 'REQUISITION_STATUS_CONFLICT']);
    });

    it('OQ-3: cancelling a demand transfer gives the quantity back (SENT -> OPEN, CLOSED -> PARTLY_SENT); audit TRANSFER_CANCELLED', async () => {
      const onion = await newItem('Onion', false);
      const chicken = await newItem('Chicken', true);
      const r = await createDemand(upperCook, [{ item_id: onion.id, quantity: '6' }]);
      const all = await sendFrom(r, [{ line_id: lineFor(r, onion.id).id, quantity: '6' }]);
      expect(all!.requisition.status).toBe('SENT');
      const cancelled = await call('owner', 'POST', `/api/inventory/transfers/${all!.transfer.id}/cancel`, { reason: 'Truck broke down' });
      expect(cancelled.statusCode).toBe(200);
      let now = await reload(r);
      expect(now.status).toBe('OPEN');
      expect(lineFor(now, onion.id)).toMatchObject({ sent_quantity: '0.000000', can_send_quantity: '6.000000' });
      expect(now.transfers[0]!.status).toBe('CANCELLED');
      const audit = (await admin.query(`SELECT before_data, after_data, actor_role FROM stock_requisition_audit WHERE stock_requisition_id = $1 AND action = 'TRANSFER_CANCELLED'`, [r.id])).rows;
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actor_role: 'OWNER', before_data: { status: 'SENT' }, after_data: { status: 'OPEN',
        cancelled_transfer: { id: all!.transfer.id, reason: 'Truck broke down' } } });

      // CLOSED (approved lower, all of it sent) goes back to PARTLY_SENT when one of two transfers is cancelled.
      const r2 = await createDemand(upperCook, [{ item_id: onion.id, quantity: '5' }, { item_id: chicken.id, quantity: '10' }]);
      await requisitions.decide(r2.id, { lines: [{ line_id: lineFor(r2, chicken.id).id, decision: 'APPROVE', approved_quantity: '4' }] }, manager);
      const first = await sendFrom(r2, [{ line_id: lineFor(r2, onion.id).id, quantity: '5' }]);
      const second = await sendFrom(r2, [{ line_id: lineFor(r2, chicken.id).id, quantity: '4' }]);
      expect(second!.requisition.status).toBe('CLOSED');
      await transfers.cancel(second!.transfer.id, 'Wrong freezer', owner);
      now = await reload(r2);
      expect(now.status).toBe('PARTLY_SENT');
      expect(lineFor(now, chicken.id)).toMatchObject({ sent_quantity: '0.000000', can_send_quantity: '4.000000' });
      // A received transfer is final; a short receipt does not reopen the demand (OQ-4).
      await transfers.receive(first!.transfer.id, { lines: [{ line_id: first!.transfer.lines[0]!.id, received_quantity: '3', variance_reason: 'Spilled' }] }, upperCook);
      expect(lineFor(await reload(r2), onion.id)).toMatchObject({ sent_quantity: '5.000000', open_quantity: '0.000000' });
    });

    it('Q-047: cancelling a transfer after the remainder was closed opens the cancelled quantity again ("4 kg dobara khula ho"); closed stays closed', async () => {
      const chicken = await newItem('Chicken', true);
      const onion = await newItem('Onion', false);
      const r = await createDemand(upperCook, [{ item_id: chicken.id, quantity: '6' }, { item_id: onion.id, quantity: '2' }]);
      const line = lineFor(r, chicken.id).id;
      await requisitions.decide(r.id, { lines: [{ line_id: line, decision: 'APPROVE', approved_quantity: '6' }] }, manager);
      const sent = await sendFrom(r, [{ line_id: line, quantity: '4' }]);
      const close = (reason: string) => call('keeper', 'POST', `/api/inventory/requisitions/${r.id}/close-lines`, { lines: [{ line_id: line, reason }] });
      expect((await close('Rest not coming')).statusCode).toBe(200);
      // The onion line is still fully open, so the demand is PARTLY_SENT; the chicken line: sent 4, closed 2, open 0.
      expect(lineFor(await reload(r), chicken.id)).toMatchObject({ sent_quantity: '4.000000', closed_quantity: '2.000000', closed: true,
        open_quantity: '0.000000', can_send_quantity: '0.000000' });
      await transfers.cancel(sent!.transfer.id, 'Wrong truck', owner);
      let now = await reload(r);
      expect(lineFor(now, chicken.id)).toMatchObject({ sent_quantity: '0.000000', closed_quantity: '2.000000', closed: false,
        close_reason: 'Rest not coming', open_quantity: '4.000000', can_send_quantity: '4.000000' });
      expect(now.status).toBe('OPEN');
      // The send cap follows: at most the 4 that are open again.
      const tooMuch = await call('keeper', 'POST', `/api/inventory/requisitions/${r.id}/send`,
        { from_location_id: place.store, lines: [{ line_id: line, quantity: '5' }] });
      expect([tooMuch.statusCode, tooMuch.json().error]).toEqual([409, 'QUANTITY_EXCEEDS_OPEN']);
      const again = await sendFrom(r, [{ line_id: line, quantity: '4' }, { line_id: lineFor(r, onion.id).id, quantity: '1' }]);
      expect(again!.requisition.status).toBe('PARTLY_SENT');
      // Cancel again, then close the reopened 4 with a second closure record.
      await transfers.cancel(again!.transfer.id, 'Wrong truck again', owner);
      expect((await reload(r)).status).toBe('OPEN');
      const closedAgain = await close('Kitchen bought it locally');
      expect(closedAgain.statusCode, closedAgain.body).toBe(200);
      expect(lineFor(closedAgain.json(), chicken.id)).toMatchObject({ sent_quantity: '0.000000', closed_quantity: '6.000000', closed: true,
        close_reason: 'Kitchen bought it locally', open_quantity: '0.000000' });
      expect(closedAgain.json().status).toBe('OPEN'); // the onion line is still open
      const records = (await admin.query(`SELECT closed_quantity::text AS q, reason FROM stock_requisition_line_closure
        WHERE stock_requisition_line_id = $1 ORDER BY created_at`, [line])).rows;
      expect(records).toEqual([{ q: '2.000000', reason: 'Rest not coming' }, { q: '4.000000', reason: 'Kitchen bought it locally' }]);
      const twice = await close('again');
      expect([twice.statusCode, twice.json().error]).toEqual([409, 'LINE_ALREADY_CLOSED']);
      now = await reload(r);
      expect(now.lines).toHaveLength(2);
      // The stored status always equals the derived one (deferred check passed at every commit).
      expect((await admin.query('SELECT status = inventory_requisition_derived_status(id) AS same FROM stock_requisition WHERE id = $1', [r.id])).rows[0].same).toBe(true);
    });

    it('close remainder needs a reason; closed / nothing open are refused; the line is final', async () => {
      const onion = await newItem('Onion', false);
      const chicken = await newItem('Chicken', true);
      const rice = await newItem('Rice', false);
      const r = await createDemand(upperCook, [{ item_id: onion.id, quantity: '10' }, { item_id: chicken.id, quantity: '3' }, { item_id: rice.id, quantity: '1' }]);
      await sendFrom(r, [{ line_id: lineFor(r, onion.id).id, quantity: '6' }, { line_id: lineFor(r, rice.id).id, quantity: '1' }]);
      const close = (lines: object[], who = 'keeper') => call(who, 'POST', `/api/inventory/requisitions/${r.id}/close-lines`, { lines });
      expect((await close([{ line_id: lineFor(r, onion.id).id }])).statusCode).toBe(400);
      expect((await close([{ line_id: lineFor(r, onion.id).id, reason: 'x' }], 'upperCook')).statusCode).toBe(403);
      const nothing = await close([{ line_id: lineFor(r, rice.id).id, reason: 'Done' }]);
      expect([nothing.statusCode, nothing.json().error]).toEqual([409, 'NOTHING_OPEN']);
      const closed = await close([{ line_id: lineFor(r, onion.id).id, reason: 'Onion finished in store' }]);
      expect(closed.statusCode).toBe(200);
      expect(lineFor(closed.json(), onion.id)).toMatchObject({ closed_quantity: '4.000000', close_reason: 'Onion finished in store',
        open_quantity: '0.000000', can_send_quantity: '0.000000' });
      expect(closed.json().status).toBe('PARTLY_SENT');
      const twice = await close([{ line_id: lineFor(r, onion.id).id, reason: 'again' }]);
      expect([twice.statusCode, twice.json().error]).toEqual([409, 'LINE_ALREADY_CLOSED']);
      // A waiting line can be closed too ("not coming"); then it can no longer be decided. All closed -> CLOSED.
      const last = await close([{ line_id: lineFor(r, chicken.id).id, reason: 'Kitchen bought locally' }]);
      expect(last.json().status).toBe('CLOSED');
      const decide = await call('manager', 'POST', `/api/inventory/requisitions/${r.id}/decisions`, { lines: [{ line_id: lineFor(r, chicken.id).id, decision: 'APPROVE' }] });
      expect([decide.statusCode, decide.json().error]).toEqual([409, 'REQUISITION_STATUS_CONFLICT']);
    });

    it('cancel only while nothing is sent: the creator (requisition.create) or requisition.cancel; CANCELLED is frozen', async () => {
      const onion = await newItem('Onion', false);
      const mine = await createDemand(upperCook, [{ item_id: onion.id, quantity: '1' }]);
      const byManager = await createDemand(manager, [{ item_id: onion.id, quantity: '1' }], place.upper);
      expect((await call('keeper', 'POST', `/api/inventory/requisitions/${mine.id}/cancel`, { reason: 'x' })).statusCode).toBe(403);
      const notCreator = await call('upperCook', 'POST', `/api/inventory/requisitions/${byManager.id}/cancel`, { reason: 'x' });
      expect([notCreator.statusCode, notCreator.json().error]).toEqual([403, 'FORBIDDEN']);
      const own = await call('upperCook', 'POST', `/api/inventory/requisitions/${mine.id}/cancel`, { reason: 'Ordered twice' });
      expect(own.statusCode).toBe(200);
      expect(own.json()).toMatchObject({ status: 'CANCELLED', status_reason: 'Ordered twice' });
      expect((await call('owner', 'POST', `/api/inventory/requisitions/${byManager.id}/cancel`, { reason: 'Menu changed' })).json().status).toBe('CANCELLED');
      for (const [url, payload] of [[`send`, { from_location_id: place.store, lines: [{ line_id: mine.lines[0]!.id, quantity: '1' }] }],
        [`close-lines`, { lines: [{ line_id: mine.lines[0]!.id, reason: 'x' }] }], ['cancel', { reason: 'again' }]] as const) {
        const response = await call('owner', 'POST', `/api/inventory/requisitions/${mine.id}/${url}`, payload);
        expect([url, response.statusCode, response.json().error]).toEqual([url, 409, 'REQUISITION_STATUS_CONFLICT']);
      }
      await expect(admin.query(`UPDATE stock_requisition SET status = 'OPEN', status_reason = NULL WHERE id = $1`, [mine.id])).rejects.toThrow(/final/);
      const sent = await createDemand(upperCook, [{ item_id: onion.id, quantity: '2' }]);
      await sendFrom(sent, [{ line_id: sent.lines[0]!.id, quantity: '1' }]);
      const late = await call('upperCook', 'POST', `/api/inventory/requisitions/${sent.id}/cancel`, { reason: 'x' });
      expect([late.statusCode, late.json().error]).toEqual([409, 'REQUISITION_STATUS_CONFLICT']);
      await expect(admin.query(`UPDATE stock_requisition SET status = 'CANCELLED', status_reason = 'x' WHERE id = $1`, [sent.id])).rejects.toThrow(/Only an OPEN demand/);
    });

    it('OQ-2: switching the setting on makes undecided lines wait at once; switching it off does not release a waiting line', async () => {
      const salt = await newItem('Salt', false);
      const saffron = await newItem('Saffron', true);
      const r = await createDemand(upperCook, [{ item_id: salt.id, quantity: '5' }, { item_id: saffron.id, quantity: '1' }]);
      await items.update(salt.id, { needs_kitchen_approval: true }, owner);
      await items.update(saffron.id, { needs_kitchen_approval: false }, owner);
      const now = await reload(r);
      expect(lineFor(now, salt.id)).toMatchObject({ approval_state: 'WAITING', can_send_quantity: '0.000000', open_quantity: '5.000000' });
      expect(lineFor(now, saffron.id)).toMatchObject({ approval_state: 'WAITING', can_send_quantity: '0.000000' });
      await expect(sendFrom(r, [{ line_id: lineFor(r, salt.id).id, quantity: '1' }])).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
      const approved = await requisitions.decide(r.id, { lines: [{ line_id: lineFor(r, salt.id).id, decision: 'APPROVE' }] }, manager);
      expect(lineFor(approved!, salt.id).can_send_quantity).toBe('5.000000');
    });

    it('a demand list summary counts waiting and ready lines, and filters by tab', async () => {
      const onion = await newItem('Onion', false);
      const chicken = await newItem('Chicken', true);
      const r = await createDemand(lowerCook, [{ item_id: onion.id, quantity: '2' }, { item_id: chicken.id, quantity: '1' }]);
      const find = async (query: string) => ((await call('manager', 'GET', `/api/inventory/requisitions${query}`)).json() as { id: string }[]).find(s => s.id === r.id);
      expect(await find('')).toMatchObject({ line_count: 2, lines_waiting: 1, lines_ready: 1, status: 'OPEN', kitchen_location_id: place.lower });
      expect(await find('?waiting_approval=true')).toBeDefined();
      expect(await find('?can_send=true')).toBeDefined();
      expect(await find('?status=OPEN,PARTLY_SENT')).toBeDefined();
      expect(await find('?status=SENT')).toBeUndefined();
      expect(await find(`?kitchen_location_id=${place.upper}`)).toBeUndefined();
      await requisitions.decide(r.id, { lines: [{ line_id: lineFor(r, chicken.id).id, decision: 'REJECT', reason: 'No' }] }, manager);
      await sendFrom(r, [{ line_id: lineFor(r, onion.id).id, quantity: '2' }]);
      expect(await find('')).toMatchObject({ lines_waiting: 0, lines_ready: 0, status: 'CLOSED' });
      expect(await find('?waiting_approval=true')).toBeUndefined();
      expect(await find('?can_send=true')).toBeUndefined();
    });
  });

  describe('excess on receive (1.4a, Q-038)', () => {
    it('an approval item going into a kitchen: 409 EXCESS_NOT_ALLOWED_APPROVAL_ITEM for an Owner; 403 EXCESS_NOT_ALLOWED first for a Kitchen user', async () => {
      const chicken = await newItem('Chicken', true);
      const r = await createDemand(upperCook, [{ item_id: chicken.id, quantity: '5' }]);
      await requisitions.decide(r.id, { lines: [{ line_id: r.lines[0]!.id, decision: 'APPROVE' }] }, manager);
      const { transfer } = (await sendFrom(r, [{ line_id: r.lines[0]!.id, quantity: '5' }]))!;
      const body = { confirmNegative: true, lines: [{ line_id: transfer.lines[0]!.id, received_quantity: '6', variance_reason: 'One extra bag' }] };
      const before = [await count('stock_movement'), await count('stock_transfer_settlement')];
      const cook = await call('upperCook', 'POST', `/api/inventory/transfers/${transfer.id}/receive`, body);
      expect([cook.statusCode, cook.json().error]).toEqual([403, 'EXCESS_NOT_ALLOWED']);
      const ownerTry = await call('owner', 'POST', `/api/inventory/transfers/${transfer.id}/receive`, body);
      expect(ownerTry.statusCode).toBe(409);
      expect(ownerTry.json()).toMatchObject({ error: 'EXCESS_NOT_ALLOWED_APPROVAL_ITEM',
        lines: [{ line_id: transfer.lines[0]!.id, item_code: chicken.item_code, item_name: chicken.item_name, sent_quantity: '5.000000' }] });
      expect([await count('stock_movement'), await count('stock_transfer_settlement')]).toEqual(before);
      // The same or less is fine (less is a variance).
      const exact = await call('upperCook', 'POST', `/api/inventory/transfers/${transfer.id}/receive`,
        { lines: [{ line_id: transfer.lines[0]!.id, received_quantity: '5' }] });
      expect(exact.statusCode).toBe(200);
    });

    it('a normal item, or an approval item kitchen -> own freezer, keeps the S1 rule (excess with the permission)', async () => {
      const onion = await newItem('Onion', false);
      const t = await transfers.send({ from_location_id: place.store, to_location_id: place.upper, lines: [{ item_id: onion.id, quantity: '2' }] }, owner);
      const ok = await transfers.receive(t!.id, { confirmNegative: true, lines: [{ line_id: t!.lines[0]!.id, received_quantity: '3', variance_reason: 'Extra' }] }, manager);
      expect(ok!.lines[0]!.excess_quantity).toBe('1.000000');
      const chicken = await newItem('Chicken', true);
      await stock.createOpening({ item_id: chicken.id, location_id: place.upper, quantity: '5' }, owner);
      const internal = await transfers.send({ from_location_id: place.upper, to_location_id: place.upperFreezer, lines: [{ item_id: chicken.id, quantity: '2' }] }, owner);
      const received = await transfers.receive(internal!.id, { confirmNegative: true, lines: [{ line_id: internal!.lines[0]!.id, received_quantity: '2.5', variance_reason: 'Extra' }] }, owner);
      expect(received!.status).toBe('RECEIVED');
    });

    it('database backstop: an excess settlement of an approval item into a kitchen is refused by the trigger', async () => {
      const ghee = await newItem('Ghee', true);
      const r = await createDemand(upperCook, [{ item_id: ghee.id, quantity: '2' }]);
      await requisitions.decide(r.id, { lines: [{ line_id: r.lines[0]!.id, decision: 'APPROVE' }] }, manager);
      const { transfer } = (await sendFrom(r, [{ line_id: r.lines[0]!.id, quantity: '2' }]))!;
      const client = await admin.connect();
      try {
        await client.query('BEGIN');
        const inMv = (await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'TRANSFER_IN', 3) RETURNING id`,
          [randomUUID(), ghee.id, place.upper])).rows[0].id;
        const exMv = (await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'TRANSFER_EXCESS_OUT', -1) RETURNING id`,
          [randomUUID(), ghee.id, place.store])).rows[0].id;
        await expect(client.query(`INSERT INTO stock_transfer_settlement (id, stock_transfer_line_id, kind, received_quantity, variance_quantity, variance_reason, movement_id, excess_quantity, excess_movement_id)
          VALUES ($1, $2, 'RECEIVE', 3, 0, 'x', $3, 1, $4)`, [randomUUID(), transfer.lines[0]!.id, inMv, exMv])).rejects.toThrow(/EXCESS_NOT_ALLOWED_APPROVAL_ITEM/);
      } finally { await client.query('ROLLBACK'); client.release(); }
    });
  });

  describe('S1 review: Kitchen transfer scope (source or destination for list / open)', () => {
    it('a Kitchen user granted transfer.send sees what they sent, but receives only into their kitchen set', async () => {
      const onion = await newItem('Onion', false);
      await stock.createOpening({ item_id: onion.id, location_id: place.upper, quantity: '5' }, owner);
      const sender: AuthContext = { ...upperCook, permissions: new Set([...KITCHEN_STARTING_CODES, 'transfer.send']) };
      const out = (await transfers.send({ from_location_id: place.upper, to_location_id: place.store, lines: [{ item_id: onion.id, quantity: '1' }] }, sender))!;
      expect((await transfers.list({}, sender)).rows.map(t => t.id)).toContain(out.id);
      expect((await transfers.get(out.id, sender))!.id).toBe(out.id);
      expect(await transfers.receive(out.id, { lines: [{ line_id: out.lines[0]!.id, received_quantity: '1' }] }, sender)).toBeNull();
      expect(await transfers.cancel(out.id, 'x', { ...sender, permissions: new Set([...sender.permissions!, 'transfer.cancel']) })).toBeNull();
      // Lower Kitchen sees none of it.
      expect(await transfers.get(out.id, lowerCook)).toBeNull();
      expect((await transfers.list({}, lowerCook)).rows.map(t => t.id)).not.toContain(out.id);
    });
  });

  describe('races (two connections)', () => {
    /** Holds the demand row lock on its own connection so the racing calls queue behind it, then releases it. */
    async function holdDemand(id: string) {
      const client = await admin.connect();
      await client.query('BEGIN');
      await client.query('SELECT 1 FROM stock_requisition WHERE id = $1 FOR UPDATE', [id]);
      return async () => { await client.query('COMMIT'); client.release(); };
    }

    it('two Store Keepers sending the same line never send more than allowed', async () => {
      const onion = await newItem('Onion', false);
      const r = await createDemand(upperCook, [{ item_id: onion.id, quantity: '10' }]);
      const release = await holdDemand(r.id);
      const a = settle(sendFrom(r, [{ line_id: r.lines[0]!.id, quantity: '7' }]));
      const b = settle(sendFrom(r, [{ line_id: r.lines[0]!.id, quantity: '7' }]));
      await sleep(200);
      await release();
      const results = await Promise.all([a, b]);
      expect(results.filter(x => x.ok)).toHaveLength(1);
      const loser = results.find(x => !x.ok) as { error: unknown };
      expect(codeOf(loser.error)).toBe('QUANTITY_EXCEEDS_OPEN');
      expect(lineFor(await reload(r), onion.id)).toMatchObject({ sent_quantity: '7.000000', can_send_quantity: '3.000000' });
    });

    it('send racing an approve: the send sees the decision or is refused; never more than approved', async () => {
      for (let round = 0; round < 3; round += 1) {
        const chicken = await newItem('Chicken', true);
        const r = await createDemand(upperCook, [{ item_id: chicken.id, quantity: '10' }]);
        const release = await holdDemand(r.id);
        const send = settle(sendFrom(r, [{ line_id: r.lines[0]!.id, quantity: '6' }]));
        const approve = settle(requisitions.decide(r.id, { lines: [{ line_id: r.lines[0]!.id, decision: 'APPROVE', approved_quantity: '6' }] }, manager));
        await sleep(150);
        await release();
        const [s, d] = await Promise.all([send, approve]);
        expect(d.ok).toBe(true);
        if (!s.ok) expect(codeOf(s.error)).toBe('APPROVAL_REQUIRED');
        const line = (await reload(r)).lines[0]!;
        expect(line.approval_state).toBe('APPROVED');
        expect(line.sent_quantity).toBe(s.ok ? '6.000000' : '0.000000');
      }
    });

    it('cancel racing a send: exactly one wins', async () => {
      const onion = await newItem('Onion', false);
      const r = await createDemand(upperCook, [{ item_id: onion.id, quantity: '3' }]);
      const release = await holdDemand(r.id);
      const send = settle(sendFrom(r, [{ line_id: r.lines[0]!.id, quantity: '1' }]));
      const cancel = settle(requisitions.cancel(r.id, 'Not needed', upperCook, false));
      await sleep(150);
      await release();
      const [s, c] = await Promise.all([send, cancel]);
      expect([s.ok, c.ok].filter(Boolean)).toHaveLength(1);
      const loser = s.ok ? (c as { error: unknown }).error : (s as { error: unknown }).error;
      expect(codeOf(loser)).toBe('REQUISITION_STATUS_CONFLICT');
      const now = await reload(r);
      expect(now.status).toBe(s.ok ? 'PARTLY_SENT' : 'CANCELLED');
      expect(await count('stock_transfer', 'stock_requisition_id = $1', [r.id])).toBe(s.ok ? 1 : 0);
    });

    it('approve racing a cancel: the demand ends CANCELLED or decided, never both changed after a cancel', async () => {
      const chicken = await newItem('Chicken', true);
      const r = await createDemand(upperCook, [{ item_id: chicken.id, quantity: '2' }]);
      const release = await holdDemand(r.id);
      const cancel = settle(requisitions.cancel(r.id, 'Not needed', manager, true));
      const approve = settle(requisitions.decide(r.id, { lines: [{ line_id: r.lines[0]!.id, decision: 'APPROVE' }] }, manager));
      await sleep(150);
      await release();
      const [c, d] = await Promise.all([cancel, approve]);
      expect(c.ok).toBe(true);
      if (!d.ok) expect(codeOf(d.error)).toBe('REQUISITION_STATUS_CONFLICT');
      expect((await reload(r)).status).toBe('CANCELLED');
    });

    it('a demand transfer cancelled by direct SQL (no API) locks the demand before the transfer, and the status is right at commit', async () => {
      const onion = await newItem('Onion', false);
      const r = await createDemand(upperCook, [{ item_id: onion.id, quantity: '4' }]);
      const { transfer } = (await sendFrom(r, [{ line_id: r.lines[0]!.id, quantity: '4' }]))!;
      expect((await reload(r)).status).toBe('SENT');
      const release = await holdDemand(r.id);
      const bypass = await admin.connect();
      const probe = await admin.connect();
      try {
        await bypass.query('BEGIN');
        const ret = (await bypass.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'TRANSFER_RETURN', 4) RETURNING id`,
          [randomUUID(), onion.id, place.store])).rows[0].id;
        const settlement = settle(bypass.query(`INSERT INTO stock_transfer_settlement (id, stock_transfer_line_id, kind, movement_id) VALUES ($1, $2, 'CANCEL', $3)`,
          [randomUUID(), transfer.lines[0]!.id, ret]));
        await sleep(200);
        // The settlement waits for the demand, and has not locked the transfer yet.
        await probe.query('BEGIN');
        await expect(probe.query('SELECT 1 FROM stock_transfer WHERE id = $1 FOR UPDATE NOWAIT', [transfer.id])).resolves.toBeDefined();
        await probe.query('ROLLBACK');
        await release();
        expect((await settlement).ok).toBe(true);
        await bypass.query(`UPDATE stock_transfer SET status = 'CANCELLED', status_reason = 'by hand', updated_at = clock_timestamp() WHERE id = $1`, [transfer.id]);
        await bypass.query('COMMIT');
      } finally { bypass.release(); probe.release(); }
      expect((await reload(r)).status).toBe('OPEN');
    });

    it('receive locks the items before the approval check: a setting switched on while the receive waits is seen (409, not excess of an approval item)', async () => {
      const onion = await newItem('Onion', false);
      const transfer = (await transfers.send({ from_location_id: place.store, to_location_id: place.upper,
        lines: [{ item_id: onion.id, quantity: '2' }] }, owner))!;
      // An item edit (switching approval on) holds the item row, as the item API does (FOR UPDATE), not yet committed.
      const editor = await admin.connect();
      try {
        await editor.query('BEGIN');
        await editor.query('SELECT 1 FROM item_master WHERE id = $1 FOR UPDATE', [onion.id]);
        await editor.query('UPDATE item_master SET needs_kitchen_approval = true WHERE id = $1', [onion.id]);
        const receiving = settle(transfers.receive(transfer.id, { confirmNegative: true,
          lines: [{ line_id: transfer.lines[0]!.id, received_quantity: '3', variance_reason: 'One extra bag' }] }, owner));
        let done = false;
        void receiving.then(() => { done = true; });
        await sleep(300);
        expect(done).toBe(false); // waits for the item row
        await editor.query('COMMIT');
        const result = await receiving;
        expect(result.ok).toBe(false);
        expect(codeOf(!result.ok && result.error)).toBe('EXCESS_NOT_ALLOWED_APPROVAL_ITEM');
      } finally {
        editor.release();
        await admin.query('UPDATE item_master SET needs_kitchen_approval = false WHERE id = $1', [onion.id]);
      }
      expect((await transfers.get(transfer.id, owner))!.status).toBe('SENT');
    });

    it('the commit-time check refuses a stored status that does not match the lines, and a demand without lines', async () => {
      const onion = await newItem('Onion', false);
      const r = await createDemand(upperCook, [{ item_id: onion.id, quantity: '4' }]);
      await expect(admin.query(`UPDATE stock_requisition SET status = 'SENT' WHERE id = $1`, [r.id])).rejects.toThrow(/stored as SENT but its lines say OPEN/);
      await expect(admin.query(`INSERT INTO stock_requisition (id, kitchen_location_id, created_by) VALUES ($1, $2, 'x')`, [randomUUID(), place.upper]))
        .rejects.toThrow(/has no lines/);
      await expect(admin.query(`INSERT INTO stock_requisition (id, kitchen_location_id, created_by) VALUES ($1, $2, 'x')`, [randomUUID(), place.store]))
        .rejects.toThrow(/KITCHEN location/);
      await expect(admin.query(`INSERT INTO stock_requisition_line (id, stock_requisition_id, line_no, item_id, requested_quantity) VALUES ($1, $2, 9, $3, 1)`,
        [randomUUID(), r.id, onion.id])).rejects.toThrow(/while creating the demand/);
    });
  });

  describe('database guards and grants', () => {
    it('ledger backstops (security review): RECEIPT of an approval item at a kitchen, unlinked RECEIPT, and an unaudited stock-up are refused', async () => {
      const chicken = await newItem('Chicken', true, '0');
      const onion = await newItem('Onion', false, '0');
      const insertMovement = (client: { query: Pool['query'] }, item: string, location: string, type: string, delta: string) =>
        client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [randomUUID(), item, location, type, delta, type === 'ADJUSTMENT' ? 'Physical check' : null]);
      // Each case in its own transaction, committed: the deferred checks run at COMMIT.
      const inTransaction = async (pool: Pool, body: (client: { query: Pool['query'] }) => Promise<unknown>) => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await body(client);
          await client.query('COMMIT');
          return 'committed';
        } catch (error) {
          await client.query('ROLLBACK');
          return (error as Error).message;
        } finally { client.release(); }
      };
      const before = await count('stock_movement');
      // 20a: immediate, even for the schema owner, at a kitchen and at a kitchen freezer.
      for (const location of [place.upper, place.upperFreezer]) {
        expect(await inTransaction(admin, c => insertMovement(c, chicken.id, location, 'RECEIPT', '1'))).toMatch(/^APPROVAL_REQUIRED:/);
      }
      // 20b: a RECEIPT without its goods receipt line, at commit.
      expect(await inTransaction(runtime, c => insertMovement(c, onion.id, place.store, 'RECEIPT', '1'))).toMatch(/^RECEIPT_NOT_LINKED:/);
      // 20c: the runtime role writes an OPENING / positive ADJUSTMENT of an approval item at a kitchen without any audit row.
      expect(await inTransaction(runtime, c => insertMovement(c, chicken.id, place.upperFreezer, 'OPENING', '2')))
        .toMatch(/^APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY:/);
      expect(await count('stock_movement')).toBe(before);
      // With an Owner / Manager audit row it commits; a normal item or a store needs none.
      const audited = async (c: { query: Pool['query'] }, item: string, location: string, type: string, delta: string, role: string) => {
        const id = (await insertMovement(c, item, location, type, delta)).rows[0].id;
        await c.query(`INSERT INTO stock_movement_audit (id, stock_movement_id, branch_id, actor_id, actor_role, action, before_data, after_data)
          VALUES ($1, $2, $3, 'x', $4, 'CREATE', NULL, '{}'::jsonb)`, [randomUUID(), id, BRANCH, role]);
      };
      expect(await inTransaction(runtime, c => audited(c, chicken.id, place.upperFreezer, 'OPENING', '2', 'MANAGER'))).toBe('committed');
      // Mahir 4.6 (contract 4, 8): an ADJUSTMENT row commits only as the posting of an approved stock adjustment, audited by its
      // decider (an Owner or Manager), so a free one is refused whatever its audit row says; the document path with an approval
      // item at a kitchen is covered by mahir-4.6-adjustment-postgres.test.ts (D-7).
      expect(await inTransaction(runtime, c => insertMovement(c, chicken.id, place.upperFreezer, 'ADJUSTMENT', '1'))).toMatch(/^ADJUSTMENT_NOT_LINKED:/);
      expect(await inTransaction(runtime, c => audited(c, chicken.id, place.upperFreezer, 'ADJUSTMENT', '1', 'OWNER'))).toMatch(/^ADJUSTMENT_NOT_LINKED:/);
      expect(await inTransaction(runtime, c => insertMovement(c, chicken.id, place.upperFreezer, 'ADJUSTMENT', '-1'))).toMatch(/^ADJUSTMENT_NOT_LINKED:/);
      expect(await inTransaction(runtime, c => insertMovement(c, onion.id, place.upper, 'OPENING', '1'))).toBe('committed');
      expect(await inTransaction(runtime, c => insertMovement(c, chicken.id, place.store2, 'OPENING', '1'))).toBe('committed');
      // The runtime role still cannot read the audit table; the checking function is SECURITY DEFINER with a fixed search_path.
      await expect(runtime.query('SELECT 1 FROM stock_movement_audit LIMIT 1')).rejects.toThrow(/permission denied/);
      const fn = (await admin.query(`SELECT p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) AS owner, has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname = 'inventory_check_approval_item_kitchen_stock_up_audited'`, [schema])).rows[0];
      expect(fn).toEqual({ prosecdef: true, proconfig: [`search_path=${schema}, pg_temp`], owner: (await admin.query('SELECT current_user AS u')).rows[0].u, public_exec: false });
    });

    it('needs_approval is set by the trigger from the item whatever the writer sends; the runtime role cannot write it', async () => {
      const chicken = await newItem('Chicken', true);
      const client = await admin.connect();
      const id = randomUUID();
      try {
        await client.query('BEGIN');
        await client.query(`INSERT INTO stock_requisition (id, kitchen_location_id, created_by) VALUES ($1, $2, 'x')`, [id, place.upper]);
        await client.query(`INSERT INTO stock_requisition_line (id, stock_requisition_id, line_no, item_id, requested_quantity, needs_approval) VALUES ($1, $2, 1, $3, 1, false)`,
          [randomUUID(), id, chicken.id]);
        expect((await client.query('SELECT needs_approval FROM stock_requisition_line WHERE stock_requisition_id = $1', [id])).rows[0].needs_approval).toBe(true);
      } finally { await client.query('ROLLBACK'); client.release(); }
      const rt = await runtime.connect();
      try {
        for (const sql of [
          `INSERT INTO stock_requisition_line (id, stock_requisition_id, line_no, item_id, requested_quantity, needs_approval) VALUES (gen_random_uuid(), gen_random_uuid(), 1, gen_random_uuid(), 1, false)`,
          `INSERT INTO stock_requisition_line_closure (id, stock_requisition_line_id, reason, closed_by, closed_quantity) VALUES (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 1)`,
          `UPDATE stock_requisition_line SET requested_quantity = 1`, `DELETE FROM stock_requisition_line`, `DELETE FROM stock_requisition`,
          `UPDATE stock_requisition SET kitchen_location_id = kitchen_location_id`, `SELECT * FROM stock_requisition_audit`,
        ]) await expect(rt.query(sql)).rejects.toThrow(/permission denied/);
      } finally { rt.release(); }
    });

    it('settlement triggers fire in the pinned order: demand lock, approval excess, then ADR-0018 validate', async () => {
      const rows = (await admin.query(`SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = 'stock_transfer_settlement' AND NOT t.tgisinternal AND (t.tgtype & 2) = 2 AND (t.tgtype & 4) = 4
        ORDER BY t.tgname`, [schema])).rows.map(r => r.tgname);
      expect(rows).toEqual(['stock_transfer_settlement_a_lock_requisition', 'stock_transfer_settlement_approval_excess', 'stock_transfer_settlement_validate']);
    });

    it('a kitchen with an open demand cannot be deactivated (API 409 and trigger)', async () => {
      const spare = (await locations.create({ name: uniq('Spare Kitchen'), location_type: 'KITCHEN' }, owner)).id;
      const onion = await newItem('Onion', false);
      const r = await createDemand(manager, [{ item_id: onion.id, quantity: '1' }], spare);
      await expect(locations.update(spare, { active: false }, owner)).rejects.toMatchObject({ code: 'LOCATION_HAS_OPEN_REQUISITIONS' });
      await expect(admin.query('UPDATE stock_location SET active = false WHERE id = $1', [spare])).rejects.toThrow(/open demands/);
      await requisitions.cancel(r.id, 'Kitchen closed', manager, true);
      expect((await locations.update(spare, { active: false }, owner))!.active).toBe(false);
      await expect(createDemand(manager, [{ item_id: onion.id, quantity: '1' }], spare)).rejects.toMatchObject({ code: 'LOCATION_INACTIVE' });
    });

    it('the import log accepts KITCHEN as actor role (S1 review consistency)', async () => {
      const def = (await admin.query(`SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = $1 AND c.conname = 'import_batch_actor_role_check'`, [schema])).rows[0].def as string;
      expect(def).toContain("'KITCHEN'");
    });

    it('migration Down refuses while demands exist and changes nothing', async () => {
      // P1a (newer) holds outbox events written by the producer hooks here; remove them so its Down passes and this one is tested.
      await removeNotificationRowsForDownTest(admin);
      // Mahir 4.1 (newer) holds average cost rows of the receipts made here; remove them so its Down passes.
      await removeItemCostRowsForDownTest(admin);
      await expect(migrateDownS2(connectionString, schema)).rejects.toThrow(/demands exist/);
      expect(await count('pgmigrations', 'name = $1', [S2_MIGRATION])).toBe(1);
      expect(await count('role_permission', `permission_code LIKE 'requisition.%'`)).toBeGreaterThan(0);
    }, 120_000);
  });
});

describe('ADR-0019 S2 migration: seeds and Down on other data (real PostgreSQL)', () => {
  const pools: Pool[] = [];
  async function freshSchema(upTo?: string, migrationsDir?: string) {
    const schema = `kitchen_s2_m_${randomUUID().replaceAll('-', '')}`;
    const bootstrap = new Pool({ connectionString });
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    await bootstrap.end();
    await runAuthoritativeMigrate(connectionString!, schema, upTo, migrationsDir);
    const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
    pools.push(pool);
    return { schema, pool };
  }
  const roleCodes = async (pool: Pool, roleName: string) =>
    (await pool.query('SELECT permission_code FROM role_permission WHERE role = $1 ORDER BY permission_code', [roleName])).rows.map(r => r.permission_code as string);
  afterAll(async () => { await Promise.all(pools.map(pool => pool.end())); });

  it('upgrade from main (S3 head …0040, no S2) to this branch applies S2 after S3; node-pg-migrate order check passes', async () => {
    // main's migration files at that time: everything before S2 except S2 (main had none of
    // S2's files; later slices such as P1a 202612100010 did not exist yet).
    const mainDir = mkdtempSync(join(tmpdir(), 'erp-main-migrations-'));
    try {
      // (Later migrations, e.g. the perf indexes …0060, did not exist at that main either.)
      const mainFiles = MIGRATIONS.filter(f => f < `${S2_MIGRATION}.sql`);
      expect(mainFiles.at(-1)).toBe('202612090040_inventory_stock_count.sql');
      for (const f of mainFiles) copyFileSync(resolve('migrations', f), join(mainDir, f));
      // A database migrated at main: `npm run migrate` with main's directory.
      const { schema, pool } = await freshSchema(undefined, mainDir);
      const atMain = (await pool.query('SELECT name FROM pgmigrations ORDER BY run_on, id')).rows.map(r => r.name as string);
      expect(atMain.at(-1)).toBe('202612090040_inventory_stock_count');
      expect(atMain).not.toContain(S2_MIGRATION);
      const uom = (await pool.query(`SELECT id FROM uom_master LIMIT 1`)).rows[0].id;
      await pool.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, $2, 'Main item', 'RAW_MATERIAL', $3, 'Generic / No Brand')`,
        [randomUUID(), BRANCH, uom]);
      // The upgrade: this branch's directory. With S2 numbered before …0040 this failed with
      // "Not run migration … is preceding already run migration".
      await runAuthoritativeMigrate(connectionString!, schema);
      const after = (await pool.query('SELECT name FROM pgmigrations ORDER BY run_on, id')).rows.map(r => r.name as string);
      expect(after).toEqual([...atMain, S2_MIGRATION, ...MIGRATIONS.filter(f => f > `${S2_MIGRATION}.sql`).map(f => f.replace(/\.sql$/, ''))]);
      expect((await pool.query(`SELECT needs_kitchen_approval FROM item_master`)).rows).toEqual([{ needs_kitchen_approval: false }]);
      expect(await roleCodes(pool, 'STORE_KEEPER')).toEqual([...STORE_KEEPER_STARTING_CODES].sort());
      expect(await roleCodes(pool, 'MANAGER')).toEqual([...MANAGER_STARTING_CODES].sort());
      // Down order is now S2, then S3: one step down (after the newer slices) removes S2 only.
      await runAuthoritativeMigrateDownTo(connectionString!, schema, S2_MIGRATION);
      await runAuthoritativeMigrateDown(connectionString!, schema);
      const downOne = (await pool.query('SELECT name FROM pgmigrations ORDER BY run_on, id')).rows.map(r => r.name as string);
      expect(downOne).toEqual(atMain);
      expect((await pool.query(`SELECT to_regclass('stock_requisition') IS NULL AS gone, to_regclass('stock_count') IS NOT NULL AS kept`)).rows[0])
        .toEqual({ gone: true, kept: true });
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('upgrade from S1: seeds Kitchen, Store Keeper (OQ-5) and Manager, each closed under requires; existing items stay No', async () => {
    const { schema, pool } = await freshSchema(UP_TO_S1);
    const uom = (await pool.query(`SELECT id FROM uom_master LIMIT 1`)).rows[0].id;
    await pool.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, $2, 'Old item', 'RAW_MATERIAL', $3, 'Generic / No Brand')`,
      [randomUUID(), BRANCH, uom]);
    await runAuthoritativeMigrate(connectionString!, schema);
    expect((await pool.query(`SELECT needs_kitchen_approval FROM item_master`)).rows).toEqual([{ needs_kitchen_approval: false }]);
    expect(await roleCodes(pool, 'KITCHEN')).toEqual([...KITCHEN_STARTING_CODES].sort());
    expect(await roleCodes(pool, 'STORE_KEEPER')).toEqual([...STORE_KEEPER_STARTING_CODES].sort());
    expect(await roleCodes(pool, 'MANAGER')).toEqual([...MANAGER_STARTING_CODES].sort());
    for (const roleName of ['KITCHEN', 'STORE_KEEPER', 'MANAGER']) expect(missingRequirements(await roleCodes(pool, roleName))).toEqual([]);
    // Re-running changes nothing.
    await runAuthoritativeMigrate(connectionString!, schema);
    expect(await roleCodes(pool, 'STORE_KEEPER')).toEqual([...STORE_KEEPER_STARTING_CODES].sort());
  });

  it('a code is never seeded without its requirements (Manager without transfer.send gets no requisition.fulfil)', async () => {
    const { schema, pool } = await freshSchema(UP_TO_S1);
    await pool.query(`DELETE FROM role_permission WHERE role = 'MANAGER' AND permission_code = 'transfer.send'`);
    await runAuthoritativeMigrate(connectionString!, schema);
    const codes = await roleCodes(pool, 'MANAGER');
    expect(codes.filter(c => c.startsWith('requisition.')).sort()).toEqual(['requisition.approve', 'requisition.cancel', 'requisition.create', 'requisition.view']);
    expect(missingRequirements(codes)).toEqual([]);
  });

  it('Down refuses while an item needs approval, or an override of a requisition code exists', async () => {
    const { schema, pool } = await freshSchema();
    const uom = (await pool.query(`SELECT id FROM uom_master LIMIT 1`)).rows[0].id;
    const item = randomUUID();
    await pool.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand, needs_kitchen_approval)
      VALUES ($1, $2, 'Chicken', 'RAW_MATERIAL', $3, 'Generic / No Brand', true)`, [item, BRANCH, uom]);
    await expect(migrateDownS2(connectionString!, schema)).rejects.toThrow(/need approval before sending to a kitchen/);
    await pool.query('UPDATE item_master SET needs_kitchen_approval = false');
    const hash = await hashPassword('down-test-password');
    const ownerId = randomUUID();
    const userId = randomUUID();
    await pool.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'down.owner', 'O', 'OWNER', $3, $4), ($2, 'down.keeper', 'K', 'STORE_KEEPER', $3, $4)`,
      [ownerId, userId, BRANCH, hash]);
    await pool.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'requisition.view', 'DENY', $2)`, [userId, ownerId]);
    await expect(migrateDownS2(connectionString!, schema)).rejects.toThrow(/overrides of requisition codes/);
    expect(Number((await pool.query(`SELECT count(*) FROM pgmigrations WHERE name = $1`, [S2_MIGRATION])).rows[0].count)).toBe(1);
  }, 120_000);

  it('the import log accepts a KITCHEN actor after Up; Down refuses while such a row exists (history is never deleted)', async () => {
    const { schema, pool } = await freshSchema();
    await pool.query(`INSERT INTO import_batch (id, branch_id, kind, file_name, file_sha256, rows_total, rows_new, rows_skipped, actor_user_id, actor_role)
      VALUES ($1, $2, 'units', 'units.csv', $3, 1, 1, 0, 'cook-1', 'KITCHEN')`, [randomUUID(), BRANCH, 'a'.repeat(64)]);
    await expect(migrateDownS2(connectionString!, schema)).rejects.toThrow(/import log has rows written by a Kitchen user/);
    expect(Number((await pool.query(`SELECT count(*) FROM pgmigrations WHERE name = $1`, [S2_MIGRATION])).rows[0].count)).toBe(1);
  }, 120_000);

  // Steps every later migration down and up again, one CLI call each: longer than the 15 s default as migrations are added (Mahir 10.1).
  it('without S2 data, Down removes the S2 objects and requisition codes, restores the transfer functions; Up applies again', async () => {
    const { schema, pool } = await freshSchema();
    const fnBefore = (await pool.query(`SELECT md5(prosrc) AS h FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1 AND proname = 'inventory_validate_stock_transfer_line'`, [schema])).rows[0].h;
    await migrateDownS2(connectionString!, schema);
    const exists = async (name: string) => (await pool.query(`SELECT to_regclass($1) IS NOT NULL AS present`, [`${schema}.${name}`])).rows[0].present;
    for (const name of ['stock_requisition', 'stock_requisition_line', 'stock_requisition_decision', 'stock_requisition_line_closure',
      'stock_requisition_audit', 'stock_requisition_line_progress']) expect({ name, present: await exists(name) }).toEqual({ name, present: false });
    const columns = (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = $1
      AND column_name IN ('needs_kitchen_approval', 'stock_requisition_id', 'stock_requisition_line_id')`, [schema])).rows;
    expect(columns).toEqual([]);
    expect(Number((await pool.query(`SELECT count(*) FROM role_permission WHERE permission_code LIKE 'requisition.%'`)).rows[0].count)).toBe(0);
    const s1Line = (await pool.query(`SELECT prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1 AND proname = 'inventory_validate_stock_transfer_line'`, [schema])).rows[0].prosrc as string;
    expect(s1Line).not.toMatch(/requisition|APPROVAL_REQUIRED/);
    const importCheck = (await pool.query(`SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = $1 AND c.conname = 'import_batch_actor_role_check'`, [schema])).rows[0].def as string;
    expect(importCheck).not.toContain("'KITCHEN'");
    expect(importCheck).toContain("'STORE_KEEPER'");
    await runAuthoritativeMigrate(connectionString!, schema);
    const fnAfter = (await pool.query(`SELECT md5(prosrc) AS h FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1 AND proname = 'inventory_validate_stock_transfer_line'`, [schema])).rows[0].h;
    expect(fnAfter).toBe(fnBefore);
    expect(Number((await pool.query(`SELECT count(*) FROM role_permission WHERE permission_code LIKE 'requisition.%'`)).rows[0].count)).toBe(9);
  }, 120_000);
});
