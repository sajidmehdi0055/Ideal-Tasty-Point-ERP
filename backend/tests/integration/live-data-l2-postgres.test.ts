import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { IdentityConfig } from '../../src/identity/config.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { effectivePermissions } from '../../src/identity/domain/permissions.js';
import { PgIdentityRepository } from '../../src/identity/persistence/pg-identity-repository.js';
import type { Requisition } from '../../src/inventory/domain/requisition.js';
import { PgBrandRepository } from '../../src/inventory/persistence/pg-brand-repository.js';
import { PgGoodsReceiptRepository } from '../../src/inventory/persistence/pg-goods-receipt-repository.js';
import { PgItemRepository } from '../../src/inventory/persistence/pg-item-repository.js';
import { PgPackVariantRepository } from '../../src/inventory/persistence/pg-pack-variant-repository.js';
import { PgPurchaseOrderRepository } from '../../src/inventory/persistence/pg-purchase-order-repository.js';
import { PgPurchaseRecordRepository } from '../../src/inventory/persistence/pg-purchase-record-repository.js';
import { PgRequisitionRepository } from '../../src/inventory/persistence/pg-requisition-repository.js';
import { PgStockCountRepository } from '../../src/inventory/persistence/pg-stock-count-repository.js';
import { PgStockLocationRepository } from '../../src/inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from '../../src/inventory/persistence/pg-stock-repository.js';
import { PgStockTransferRepository } from '../../src/inventory/persistence/pg-stock-transfer-repository.js';
import { PgSupplierRepository } from '../../src/inventory/persistence/pg-supplier-repository.js';
import { PgUomRepository } from '../../src/inventory/persistence/pg-uom-repository.js';
import { runInSharedTransaction, withTransaction } from '../../src/inventory/persistence/transaction.js';
import { stockPositionLiveFields } from '../../src/inventory/domain/live-rows.js';
import { appendDataChanges } from '../../src/platform/outbox/data-change-writer.js';
import { markPairLocked } from '../../src/platform/outbox/record-locks.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const BRANCH = 'branch-main';
const PASSWORD = 'live-data-password-1';
const TOPICS = 'TRANSFER,REQUISITION,COUNT,STOCK_POSITION';
const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * 0.95) - 1)]!;

interface SseEvent { id: string | undefined; event: string; data: Record<string, unknown>; at: number }

describe('Live data L2: counts and stock positions (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `live_l2_${suffix}`;
  const role = `live_l2_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 6 });
  const runtimeOptions = { connectionString, options: `-c search_path=${schema} -c role=${role}` };
  const runtime = new Pool({ ...runtimeOptions, max: 20 });
  const runtimeB = new Pool({ ...runtimeOptions, max: 6 });
  const identityRepository = new PgIdentityRepository(runtime);
  const items = new PgItemRepository(runtime);
  const locations = new PgStockLocationRepository(runtime);
  const stock = new PgStockRepository(runtime);
  const transfers = new PgStockTransferRepository(runtime);
  const requisitions = new PgRequisitionRepository(runtime);
  const counts = new PgStockCountRepository(runtime);
  const brands = new PgBrandRepository(runtime);
  const uoms = new PgUomRepository(runtime);
  const packs = new PgPackVariantRepository(runtime);
  const suppliers = new PgSupplierRepository(runtime);
  const receipts = new PgGoodsReceiptRepository(runtime);
  const config: IdentityConfig = {
    jwtSecret: 'l2-integration-secret-0123456789abcdefghijklmnop', passwordMinLength: 8, lockoutThreshold: 3, lockoutMinutes: 15,
    accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
  };
  /** One API process; `b` is a second process (own pool, own LISTEN connection) on the same database. */
  const makeApp = (pool: Pool, idRepo: PgIdentityRepository, worker: boolean) => buildApp({
    repository: new PgItemRepository(pool), uomRepository: new PgUomRepository(pool), brandRepository: new PgBrandRepository(pool),
    packVariantRepository: new PgPackVariantRepository(pool), supplierRepository: new PgSupplierRepository(pool),
    purchaseRecordRepository: new PgPurchaseRecordRepository(pool), stockLocationRepository: new PgStockLocationRepository(pool),
    stockRepository: new PgStockRepository(pool), goodsReceiptRepository: new PgGoodsReceiptRepository(pool),
    purchaseOrderRepository: new PgPurchaseOrderRepository(pool), stockTransferRepository: new PgStockTransferRepository(pool),
    requisitionRepository: new PgRequisitionRepository(pool), stockCountRepository: new PgStockCountRepository(pool),
    identity: { repository: idRepo, config },
    notifications: {
      pool, directory: idRepo, node: 'main', worker, workerPollMs: 200,
      stream: { recheckMs: 60_000, pollMs: 30_000, pingMs: 5000, dataCatchUpLimit: 50, resetThreshold: 6 },
    },
  });
  const app = makeApp(runtime, identityRepository, true);
  const appB = makeApp(runtimeB, new PgIdentityRepository(runtimeB), false);
  let baseUrl = '';
  let baseUrlB = '';

  const place = { store: '', upper: '', upperFreezer: '', lower: '', otherStore: '' };
  interface User { id: string; username: string; ctx: AuthContext; token: string }
  const users: Record<string, User> = {};

  async function contextOf(id: string): Promise<AuthContext> {
    const user = (await admin.query('SELECT id, role, branch_id, kitchen_location_id FROM app_user WHERE id = $1', [id])).rows[0];
    const grants = await identityRepository.findPermissionGrants(id, user.role);
    return {
      userId: user.id, role: user.role, branchId: user.branch_id, kitchenLocationId: user.kitchen_location_id,
      permissions: new Set(effectivePermissions(user.role, grants.rolePermissions, grants.overrides)),
    };
  }
  async function login(username: string, password = PASSWORD): Promise<string> {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    expect(response.statusCode).toBe(200);
    return response.json().access_token as string;
  }
  async function addUser(key: string, userRole: string, kitchen: string | null = null, branch = BRANCH) {
    const id = randomUUID();
    const username = `${key.toLowerCase()}.${suffix.slice(0, 6)}`;
    await admin.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, kitchen_location_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, $7, false)`,
      [id, username, key, userRole, branch, kitchen, await hashPassword(PASSWORD)],
    );
    users[key] = { id, username, ctx: await contextOf(id), token: await login(username) };
    return users[key]!;
  }
  const call = (who: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: object, token?: string) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token ?? users[who]!.token}` }, ...(payload ? { payload } : {}) });

  async function newItem(name: string, approval: boolean) {
    const item = await items.create({ item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand',
      needs_kitchen_approval: approval }, users.Owner!.ctx);
    await stock.createOpening({ item_id: item.id, location_id: place.store, quantity: '1000' }, users.Owner!.ctx);
    return item;
  }
  const createDemand = (who: string, lines: { item_id: string; quantity: string }[], kitchen?: string) =>
    requisitions.create({ ...(kitchen ? { kitchen_location_id: kitchen } : {}), lines }, users[who]!.ctx) as Promise<Requisition>;
  const change = async (type: string, id: string) => (await admin.query(
    `SELECT entity_type, entity_id, location_ids, view_permission, live_version::text AS live_version, seq::int AS seq, fields
     FROM data_change WHERE entity_type = $1 AND entity_key = $2`, [type, id])).rows[0];
  const header = async (table: string, id: string) => (await admin.query(`SELECT live_version::text AS v FROM ${table} WHERE id = $1`, [id])).rows[0].v as string;

  async function openStream(token: string, options: { topics?: string | null; lastEventId?: string | undefined; base?: string } = {}) {
    const controller = new AbortController();
    const topics = options.topics === undefined ? TOPICS : options.topics;
    const response = await fetch(`${options.base ?? baseUrl}/api/notifications/stream`, {
      headers: { authorization: `Bearer ${token}`, ...(topics ? { 'x-live-topics': topics } : {}),
        ...(options.lastEventId ? { 'last-event-id': options.lastEventId } : {}) },
      signal: controller.signal,
    });
    const received: SseEvent[] = [];
    let ended = false;
    if (response.ok && response.body) {
      void (async () => {
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index;
            while ((index = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, index);
              buffer = buffer.slice(index + 2);
              const fields: Record<string, string> = {};
              for (const line of frame.split('\n')) {
                if (line.startsWith(':')) continue;
                const colon = line.indexOf(': ');
                if (colon > 0) fields[line.slice(0, colon)] = line.slice(colon + 2);
              }
              if (fields.event) received.push({ id: fields.id, event: fields.event, data: JSON.parse(fields.data ?? '{}'), at: performance.now() });
            }
          }
        } catch { /* aborted */ }
        ended = true;
      })();
    }
    const waitFor = async (predicate: (e: SseEvent) => boolean, timeoutMs = 3000) => {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        const found = received.find(predicate);
        if (found) return found;
        await sleep(5);
      }
      throw new Error(`stream event not received; got ${received.map(e => `${e.event}:${String(e.data.type ?? '')}`).join(',')}`);
    };
    const data = (type?: string, id?: string) => received.filter(e => e.event === 'data' && (!type || e.data.type === type) && (!id || e.data.id === id));
    return { response, received, waitFor, data, ended: () => ended, close: () => controller.abort() };
  }

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    await addUser('Owner', 'OWNER');
    const owner = users.Owner!.ctx;
    place.store = (await locations.create({ name: uniq('Main Store'), location_type: 'STORE' }, owner)).id;
    place.upper = (await locations.create({ name: uniq('Upper Kitchen'), location_type: 'KITCHEN' }, owner)).id;
    place.upperFreezer = (await locations.create({ name: uniq('Upper Freezer'), location_type: 'FREEZER', parent_id: place.upper }, owner)).id;
    place.lower = (await locations.create({ name: uniq('Lower Kitchen'), location_type: 'KITCHEN' }, owner)).id;
    await addUser('Manager', 'MANAGER');
    await addUser('Manager2', 'MANAGER');
    await addUser('Keeper', 'STORE_KEEPER');
    await addUser('UpperCook', 'KITCHEN', place.upper);
    await addUser('LowerCook', 'KITCHEN', place.lower);
    const other = { userId: users.Owner!.id, role: 'OWNER', branchId: 'branch-other', permissions: owner.permissions! };
    place.otherStore = (await locations.create({ name: uniq('Far Store'), location_type: 'STORE' }, other)).id;
    const farId = randomUUID();
    await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
      VALUES ($1, $2, 'Far', 'MANAGER', 'branch-other', $3, false)`, [farId, `far.${suffix.slice(0, 6)}`, await hashPassword(PASSWORD)]);
    users.Far = { id: farId, username: `far.${suffix.slice(0, 6)}`, ctx: await contextOf(farId), token: await login(`far.${suffix.slice(0, 6)}`) };
    await app.listen({ host: '127.0.0.1', port: 0 });
    await appB.listen({ host: '127.0.0.1', port: 0 });
    const port = (a: typeof app) => { const address = a.server.address(); return typeof address === 'object' && address ? address.port : 0; };
    baseUrl = `http://127.0.0.1:${port(app)}`;
    baseUrlB = `http://127.0.0.1:${port(appB)}`;
  });
  afterAll(async () => {
    await app.close();
    await appB.close();
    await runtimeB.end();
    await runtime.end();
    await admin.end();
  });

  const owner = () => users.Owner!.ctx;
  let date = '';
  const positionRow = async (itemId: string, locationId: string) => (await admin.query(
    `SELECT entity_id, location_ids, view_permission, live_version::text AS live_version, seq::int AS seq, fields
     FROM data_change WHERE entity_type = 'STOCK_POSITION' AND entity_key = $1`, [`${itemId}:${locationId}`])).rows[0];
  const ledgerTruth = async (itemId: string, locationId: string) => (await admin.query(
    `SELECT sum(quantity_delta)::text AS quantity, max(ledger_seq)::text AS seq, count(*)::int AS n
     FROM stock_movement WHERE item_id = $1 AND location_id = $2`, [itemId, locationId])).rows[0] as { quantity: string; seq: string; n: number };
  /** The STOCK_POSITION is the pair's final state: the balance after all movements, version = the highest ledger number. */
  async function expectPosition(itemId: string, locationId: string) {
    const row = await positionRow(itemId, locationId);
    const truth = await ledgerTruth(itemId, locationId);
    expect(row).toBeTruthy();
    expect(row.fields).toEqual({ item_id: itemId, location_id: locationId, quantity: truth.quantity, ledger_seq: truth.seq, live_version: truth.seq });
    expect(stockPositionLiveFields.parse(row.fields)).toEqual(row.fields);
    expect(row).toMatchObject({ entity_id: null, view_permission: 'stock.view', location_ids: [locationId], live_version: truth.seq });
    return row;
  }
  const countRow = async (id: string) => (await admin.query(
    `SELECT location_ids, view_permission, live_version::text AS live_version, fields FROM data_change WHERE entity_type = 'COUNT' AND entity_key = $1`,
    [id])).rows[0];
  const rowCount = async () => Number((await admin.query('SELECT count(*) FROM data_change')).rows[0].count);
  const seqNow = async () => Number((await admin.query('SELECT coalesce(max(last_seq), 0) AS s FROM data_change_cursor')).rows[0].s);
  async function rollsBackCleanly(work: () => Promise<unknown>) {
    const [r, s] = [await rowCount(), await seqNow()];
    await expect(runInSharedTransaction(runtime, async () => { await work(); throw new Error('forced rollback'); })).rejects.toThrow('forced rollback');
    expect([await rowCount(), await seqNow()]).toEqual([r, s]);
  }
  const newStore = async () => (await locations.create({ name: uniq('Count Store'), location_type: 'STORE' }, owner())).id;
  /** A key (or nested key) that could carry a figure of a count. */
  const FIGURE = /quantity|book|difference|balance|counted(?!_line_count)/;
  const figureKeys = (value: unknown): string[] => {
    if (!value || typeof value !== 'object') return [];
    return Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) => [...(FIGURE.test(key) ? [key] : []), ...figureKeys(inner)]);
  };

  beforeAll(async () => {
    date = (await admin.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date - 1, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
  });

  describe('producing changes in the business transaction', () => {
    it('opening, adjustment and receipt write one STOCK_POSITION per pair after all movements (rollback leaves none)', async () => {
      const item = await items.create({ item_name: uniq('Rice'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner());
      await rollsBackCleanly(() => stock.createOpening({ item_id: item.id, location_id: place.store, quantity: '50' }, owner()));
      await stock.createOpening({ item_id: item.id, location_id: place.store, quantity: '50' }, owner());
      const opened = await expectPosition(item.id, place.store);
      expect(Number(opened.fields.quantity)).toBe(50);
      await stock.createAdjustment({ item_id: item.id, location_id: place.store, quantity_delta: '-5', reason: 'Spoilt' }, owner());
      const adjusted = await expectPosition(item.id, place.store);
      expect(Number(adjusted.fields.quantity)).toBe(45);
      expect(BigInt(adjusted.live_version) > BigInt(opened.live_version)).toBe(true);
      expect(adjusted.seq).toBeGreaterThan(opened.seq);

      // Two lines of one item in one receipt: ONE change, the sum after both, the higher ledger number.
      const brand = await brands.create({ name: uniq('Brand') }, owner());
      const unit = await uoms.create({ name: uniq('Bag'), unit_type: 'PACKAGING' }, owner());
      const ghee = await items.create({ item_name: uniq('Ghee'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner());
      const pack = (await packs.create({ item_id: ghee.id, brand_id: brand.id, pack_uom_id: unit.id, conversion_factor: '10' }, owner()))!;
      const supplier = await suppliers.create({ name: uniq('Supplier'), type: 'CASH' }, owner());
      const line = (n: string) => ({ item_id: ghee.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity: n, rate: '100' });
      const before = await rowCount();
      await receipts.create({ supplier_id: supplier.id, location_id: place.store, receipt_date: date, lines: [line('2'), line('3')] }, owner());
      expect(await rowCount()).toBe(before + 1);
      const received = await expectPosition(ghee.id, place.store);
      expect(Number(received.fields.quantity)).toBe(50);
      expect((await ledgerTruth(ghee.id, place.store)).n).toBe(2);
    });

    it('transfer send / receive / cancel and a demand send write STOCK_POSITION for every moved pair with their document', async () => {
      const item = await newItem('Onion', false);
      const sent = (await transfers.send({ from_location_id: place.store, to_location_id: place.lower, lines: [{ item_id: item.id, quantity: '4' }] }, users.Keeper!.ctx))!;
      expect(await change('TRANSFER', sent.id)).toBeTruthy();
      expect(Number((await expectPosition(item.id, place.store)).fields.quantity)).toBe(996);
      expect(await positionRow(item.id, place.lower)).toBeUndefined();
      await transfers.receive(sent.id, { lines: [{ line_id: sent.lines[0]!.id, received_quantity: '4' }] }, users.LowerCook!.ctx);
      expect(Number((await expectPosition(item.id, place.lower)).fields.quantity)).toBe(4);
      const second = (await transfers.send({ from_location_id: place.store, to_location_id: place.lower, lines: [{ item_id: item.id, quantity: '6' }] }, users.Keeper!.ctx))!;
      expect(Number((await expectPosition(item.id, place.store)).fields.quantity)).toBe(990);
      await rollsBackCleanly(() => transfers.cancel(second.id, 'wrong van', users.Manager!.ctx));
      await transfers.cancel(second.id, 'wrong van', users.Manager!.ctx);
      expect(Number((await expectPosition(item.id, place.store)).fields.quantity)).toBe(996);
      const demand = await createDemand('UpperCook', [{ item_id: item.id, quantity: '3' }]);
      const result = (await requisitions.send(demand.id, { from_location_id: place.store, lines: [{ line_id: demand.lines[0]!.id, quantity: '3' }] }, users.Keeper!.ctx))!;
      expect(await change('REQUISITION', demand.id)).toBeTruthy();
      expect(await change('TRANSFER', result.transfer.id)).toBeTruthy();
      expect(Number((await expectPosition(item.id, place.store)).fields.quantity)).toBe(993);
    });

    it('every count route writes COUNT (its list row, no quantity) in the same transaction; finalise adds STOCK_POSITION for adjusted pairs', async () => {
      const store = await newStore();
      const a = await items.create({ item_name: uniq('Flour'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner());
      const b = await items.create({ item_name: uniq('Sugar'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner());
      await stock.createOpening({ item_id: a.id, location_id: store, quantity: '10' }, owner());
      await stock.createOpening({ item_id: b.id, location_id: store, quantity: '20' }, owner());
      const keeper = users.Keeper!.ctx;
      await rollsBackCleanly(() => counts.start({ location_id: store }, keeper));
      const started = (await counts.start({ location_id: store }, keeper))!;
      const expectCount = async (answerVersion: string, fields: Record<string, unknown>) => {
        const row = await countRow(started.id);
        expect(row).toMatchObject({ view_permission: 'count.view', location_ids: [store], live_version: answerVersion });
        expect(row.fields).toMatchObject({ id: started.id, live_version: answerVersion, ...fields });
        expect(figureKeys(row.fields)).toEqual([]);
        expect(row.live_version).toBe((await admin.query('SELECT live_version::text AS v FROM stock_count WHERE id = $1', [started.id])).rows[0].v);
        // The same row as the Counts list.
        const listed = (await counts.list({}, owner())).find(c => c.id === started.id)!;
        expect(row.fields).toEqual(listed);
        return row;
      };
      await expectCount(started.live_version, { status: 'COUNTING', round: 1, line_count: 2, counted_line_count: 0 });
      const lineA = started.lines.find(l => l.item_id === a.id)!;
      const lineB = started.lines.find(l => l.item_id === b.id)!;
      const saved = (await counts.saveEntries(started.id, { entries: [{ line_id: lineA.id, counted_quantity: '7' }] }, keeper))!;
      await expectCount(saved.live_version, { counted_line_count: 1 });
      const both = (await counts.saveEntries(started.id, { entries: [{ line_id: lineB.id, counted_quantity: '20' }] }, keeper))!;
      const submitted = (await counts.submit(started.id, keeper))!;
      expect(BigInt(submitted.live_version) > BigInt(both.live_version)).toBe(true);
      await expectCount(submitted.live_version, { status: 'SUBMITTED', counted_line_count: 2 });
      const sentBack = (await counts.sendBack(started.id, { reason: 'Check flour', line_ids: [lineA.id] }, users.Manager!.ctx))!;
      await expectCount(sentBack.live_version, { status: 'COUNTING', round: 2 });
      await counts.saveEntries(started.id, { entries: [{ line_id: lineA.id, counted_quantity: '8' }] }, keeper);
      await counts.submit(started.id, keeper);
      const posB = await positionRow(b.id, store);
      const finalised = (await counts.finalise(started.id, { round: 2 }, users.Manager!.ctx))!;
      await expectCount(finalised.live_version, { status: 'FINALISED' });
      // Flour adjusted 10 -> 8: its position; sugar had no difference: no new movement, no new position.
      expect(Number((await expectPosition(a.id, store)).fields.quantity)).toBe(8);
      expect(await positionRow(b.id, store)).toEqual(posB);

      const other = (await counts.start({ location_id: store, item_ids: [a.id] }, keeper))!;
      const cancelled = (await counts.cancel(other.id, 'Wrong day', users.Manager!.ctx))!;
      const row = await countRow(other.id);
      expect(row.fields).toMatchObject({ status: 'CANCELLED', live_version: cancelled.live_version });
    });

    it('the writer refuses a moved pair the transaction did not lock, and one another transaction holds fails at once', async () => {
      const item = await newItem('Salt', false);
      await expect(withTransaction(runtime, client => appendDataChanges(client, BRANCH, [], [{ itemId: item.id, locationId: place.store }])))
        .rejects.toThrow('DATA_CHANGE_RECORD_NOT_LOCKED');
      const holder = await admin.connect();
      try {
        await holder.query('BEGIN');
        await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))", [item.id, place.store]);
        const t0 = performance.now();
        await expect(withTransaction(runtime, client => {
          markPairLocked(client, item.id, place.store);
          return appendDataChanges(client, BRANCH, [], [{ itemId: item.id, locationId: place.store }]);
        })).rejects.toThrow('DATA_CHANGE_RECORD_NOT_LOCKED');
        expect(performance.now() - t0).toBeLessThan(1000);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
    });

    it('an import (shared transaction) writes ONE BULK row per type and draws the counter once', async () => {
      const made = await Promise.all([1, 2, 3].map(n => items.create({ item_name: uniq(`Spice ${n}`), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner())));
      const manager = await openStream(users.Manager!.token);
      await manager.waitFor(e => e.event === 'hello');
      const [r, s] = [await rowCount(), await seqNow()];
      await runInSharedTransaction(runtime, async () => {
        for (const item of made) await stock.createOpening({ item_id: item.id, location_id: place.store, quantity: '5' }, owner());
      });
      expect(await seqNow()).toBe(s + 1);
      for (const item of made) expect(await positionRow(item.id, place.store)).toBeUndefined();
      const bulk = (await admin.query("SELECT entity_key, op, fields, location_ids, view_permission FROM data_change WHERE entity_type = 'BULK'")).rows;
      expect(bulk).toEqual([{ entity_key: 'STOCK_POSITION', op: 'BULK', fields: { entity_type: 'STOCK_POSITION' }, location_ids: [], view_permission: 'stock.view' }]);
      expect(await rowCount()).toBeLessThanOrEqual(r + 1);
      const reset = await manager.waitFor(e => e.event === 'data_reset', 2500);
      expect(reset.data).toEqual({ types: ['STOCK_POSITION'] });
      expect(manager.data('STOCK_POSITION')).toEqual([]);
      manager.close();
    });
  });

  describe('the stream', () => {
    it('blind count: a counter\'s stream through a whole count has COUNT changes without any figure and never a STOCK_POSITION', async () => {
      const store = await newStore();
      const item = await items.create({ item_name: uniq('Lentils'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner());
      await stock.createOpening({ item_id: item.id, location_id: store, quantity: '12' }, owner());
      const counter = await openStream(users.Keeper!.token);
      const finaliser = await openStream(users.Manager!.token);
      const hello = await counter.waitFor(e => e.event === 'hello');
      expect(hello.data.topics).toEqual(['TRANSFER', 'REQUISITION', 'COUNT']);
      await finaliser.waitFor(e => e.event === 'hello');
      const keeper = users.Keeper!.ctx;
      const count = (await counts.start({ location_id: store }, keeper))!;
      await counts.saveEntries(count.id, { entries: [{ line_id: count.lines[0]!.id, counted_quantity: '9' }] }, keeper);
      await counts.submit(count.id, keeper);
      const done = (await counts.finalise(count.id, { round: 1 }, users.Manager!.ctx))!;
      await counter.waitFor(e => e.event === 'data' && e.data.type === 'COUNT' && e.data.version === done.live_version);
      await finaliser.waitFor(e => e.event === 'data' && e.data.type === 'STOCK_POSITION' && (e.data.fields as { item_id: string }).item_id === item.id);
      await sleep(200);
      const seen = counter.received.filter(e => e.event === 'data');
      expect(seen.length).toBeGreaterThanOrEqual(4);
      expect(seen.every(e => e.data.type === 'COUNT' || e.data.type === 'TRANSFER' || e.data.type === 'REQUISITION')).toBe(true);
      expect(seen.flatMap(e => figureKeys(e.data))).toEqual([]);
      expect(counter.received.some(e => e.data.type === 'STOCK_POSITION')).toBe(false);
      counter.close();
      finaliser.close();
    });

    it('minus stock: a pair going below zero reaches another device in under a second; back at zero or above it follows', async () => {
      const item = await items.create({ item_name: uniq('Oil'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner());
      await stock.createOpening({ item_id: item.id, location_id: place.store, quantity: '2' }, owner());
      const watcher = await openStream(users.Manager2!.token);
      await watcher.waitFor(e => e.event === 'hello');
      const t0 = performance.now();
      await transfers.send({ from_location_id: place.store, to_location_id: place.lower, confirmNegative: true, lines: [{ item_id: item.id, quantity: '5' }] }, users.Owner!.ctx);
      const negative = await watcher.waitFor(e => e.event === 'data' && e.data.type === 'STOCK_POSITION' && e.data.id === `${item.id}:${place.store}`);
      expect(negative.at - t0).toBeLessThan(1000);
      expect(Number((negative.data.fields as { quantity: string }).quantity)).toBe(-3);
      // The REST rows carry the same version, and the minus list reads one pair again.
      const pair = { item_id: item.id, location_id: place.store };
      const [minusRow] = await stock.listNegativeBalances(users.Manager2!.ctx, pair);
      expect(minusRow).toMatchObject({ ...pair, live_version: negative.data.version, quantity: (negative.data.fields as { quantity: string }).quantity });
      expect((await stock.listBalances(pair, users.Manager2!.ctx))[0]).toMatchObject({ live_version: negative.data.version });
      expect(await stock.listNegativeBalances(users.Manager2!.ctx, { item_id: item.id, location_id: place.lower })).toEqual([]);
      await stock.createAdjustment({ item_id: item.id, location_id: place.store, quantity_delta: '3', reason: 'Found' }, owner());
      const back = await watcher.waitFor(e => e.event === 'data' && e.data.type === 'STOCK_POSITION' && e.data.id === `${item.id}:${place.store}` && e !== negative);
      expect(Number((back.data.fields as { quantity: string }).quantity)).toBe(0);
      expect(BigInt(back.data.version as string) > BigInt(negative.data.version as string)).toBe(true);
      expect(await stock.listNegativeBalances(users.Manager2!.ctx, pair)).toEqual([]);
      watcher.close();
    });

    it('T4 for positions: commit -> another device\'s stream, p95 well under a second', async () => {
      const item = await newItem('Pepper', false);
      const watcher = await openStream(users.Manager2!.token);
      await watcher.waitFor(e => e.event === 'hello');
      const times: number[] = [];
      for (let i = 0; i < 15; i += 1) {
        const before = watcher.data('STOCK_POSITION').length;
        const t0 = performance.now();
        await stock.createAdjustment({ item_id: item.id, location_id: place.store, quantity_delta: '1', reason: `Round ${i}` }, owner());
        while (watcher.data('STOCK_POSITION').length === before) await sleep(1);
        // From the start of the save (so it includes the save and its COMMIT) to the event on the other stream.
        times.push(watcher.data('STOCK_POSITION').at(-1)!.at - t0);
      }
      console.log(`L2 latency save start -> other stream (ms): p95 ${p95(times).toFixed(1)}, max ${Math.max(...times).toFixed(1)}`);
      expect(p95(times)).toBeLessThan(1000);
      watcher.close();
    });

    it('a finalise adjusting more pairs than the reset threshold gives each ledger stream ONE data_reset, not one event per pair', async () => {
      const store = await newStore();
      const many = await Promise.all(Array.from({ length: 8 }, (_, i) => items.create({ item_name: uniq(`Bulk ${i}`), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner())));
      for (const item of many) await stock.createOpening({ item_id: item.id, location_id: store, quantity: '10' }, owner());
      const watcher = await openStream(users.Manager2!.token);
      await watcher.waitFor(e => e.event === 'hello');
      const keeper = users.Keeper!.ctx;
      const count = (await counts.start({ location_id: store }, keeper))!;
      await counts.saveEntries(count.id, { entries: count.lines.map(l => ({ line_id: l.id, counted_quantity: '9' })) }, keeper);
      await counts.submit(count.id, keeper);
      const startData = watcher.data('STOCK_POSITION').length;
      await counts.finalise(count.id, { round: 1 }, users.Manager!.ctx);
      const reset = await watcher.waitFor(e => e.event === 'data_reset', 2500);
      expect(reset.data.types).toContain('STOCK_POSITION');
      await sleep(1200);
      expect(watcher.received.filter(e => e.event === 'data_reset')).toHaveLength(1);
      expect(watcher.data('STOCK_POSITION').length).toBe(startData);
      expect(watcher.data('COUNT', count.id).length).toBeGreaterThan(0);
      watcher.close();
    });

    it('scope: a user without stock.view (a Kitchen login receiving the transfer) never gets a STOCK_POSITION', async () => {
      const item = await newItem('Tea', false);
      const plain = await openStream(users.LowerCook!.token);
      await plain.waitFor(e => e.event === 'hello');
      await transfers.send({ from_location_id: place.store, to_location_id: place.lower, lines: [{ item_id: item.id, quantity: '1' }] }, users.Keeper!.ctx);
      await plain.waitFor(e => e.event === 'data' && e.data.type === 'TRANSFER');
      await sleep(150);
      expect(plain.received.some(e => e.data.type === 'STOCK_POSITION')).toBe(false);
      plain.close();
    });
  });
});
