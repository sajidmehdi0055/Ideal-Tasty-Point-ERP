import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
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
import { appendDataChanges } from '../../src/platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../src/platform/outbox/record-locks.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { removeClosingRowsForDownTest } from './helpers/notification-rows.js';
import { countErrorReasons } from './helpers/count-reasons.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const L1_MIGRATION = '202612110010_platform_live_data';
const MIGRATIONS = readdirSync(resolve('migrations')).filter(f => f.endsWith('.sql')).sort();
const BRANCH = 'branch-main';
const PASSWORD = 'live-data-password-1';
const TOPICS = 'TRANSFER,REQUISITION';
const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * 0.95) - 1)]!;

interface SseEvent { id: string | undefined; event: string; data: Record<string, unknown>; at: number }

describe('Live data L1: transfers and demands (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `live_l1_${suffix}`;
  const role = `live_l1_app_${suffix}`;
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
  const config: IdentityConfig = {
    jwtSecret: 'l1-integration-secret-0123456789abcdefghijklmnop', passwordMinLength: 8, lockoutThreshold: 3, lockoutMinutes: 15,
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
      stream: { recheckMs: 60_000, pollMs: 30_000, pingMs: 5000, dataCatchUpLimit: 20 },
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
    const user = (await admin.query('SELECT id, role, branch_id, kitchen_location_id, custom_role_id FROM app_user WHERE id = $1', [id])).rows[0];
    const grants = await identityRepository.findPermissionGrants(user);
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

  describe('producing changes in the business transaction', () => {
    it('every L1 write route writes its change rows in the same transaction (rollback leaves none) and bumps live_version; the answer carries it', async () => {
      const chicken = await newItem('Chicken', true);
      const onion = await newItem('Onion', false);
      const rows = async () => Number((await admin.query('SELECT count(*) FROM data_change')).rows[0].count);
      const seqNow = async () => Number((await admin.query(`SELECT coalesce(max(last_seq), 0) AS s FROM data_change_cursor`)).rows[0].s);
      const rollback = async (work: () => Promise<unknown>) => {
        const [r, s] = [await rows(), await seqNow()];
        await expect(runInSharedTransaction(runtime, async () => { await work(); throw new Error('forced rollback'); })).rejects.toThrow('forced rollback');
        expect([await rows(), await seqNow()]).toEqual([r, s]);
      };
      const expectSynced = async (type: string, table: string, id: string, answerVersion?: string) => {
        const row = await change(type, id);
        expect(row).toBeTruthy();
        expect(row.live_version).toBe(await header(table, id));
        expect(row.fields.live_version).toBe(row.live_version);
        if (answerVersion !== undefined) expect(answerVersion).toBe(row.live_version);
        return row;
      };
      // demand create
      const lines = [{ item_id: chicken.id, quantity: '2' }, { item_id: onion.id, quantity: '3' }];
      await rollback(() => createDemand('UpperCook', lines));
      const demand = await createDemand('UpperCook', lines);
      const created = await expectSynced('REQUISITION', 'stock_requisition', demand.id, demand.live_version);
      expect(created).toMatchObject({ view_permission: 'requisition.view', location_ids: [place.upper] });
      expect(created.fields).toMatchObject({ id: demand.id, status: 'OPEN', lines_waiting: 1, lines_ready: 1, line_count: 2 });
      // decide
      const chickenLine = demand.lines.find(l => l.item_id === chicken.id)!;
      await rollback(() => requisitions.decide(demand.id, { lines: [{ line_id: chickenLine.id, decision: 'APPROVE' }] }, users.Manager!.ctx));
      const decided = (await requisitions.decide(demand.id, { lines: [{ line_id: chickenLine.id, decision: 'APPROVE' }] }, users.Manager!.ctx))!;
      const afterDecide = await expectSynced('REQUISITION', 'stock_requisition', demand.id, decided.live_version);
      expect(BigInt(afterDecide.live_version)).toBeGreaterThan(BigInt(created.live_version));
      expect(afterDecide.seq).toBeGreaterThan(created.seq);
      expect(afterDecide.fields).toMatchObject({ lines_waiting: 0, lines_ready: 2 });
      // send from the demand: REQUISITION and the new TRANSFER
      const sendInput = { from_location_id: place.store, lines: [{ line_id: chickenLine.id, quantity: '2' }] };
      await rollback(() => requisitions.send(demand.id, sendInput, users.Keeper!.ctx));
      const sent = (await requisitions.send(demand.id, sendInput, users.Keeper!.ctx))!;
      await expectSynced('REQUISITION', 'stock_requisition', demand.id, sent.requisition.live_version);
      const trf = await expectSynced('TRANSFER', 'stock_transfer', sent.transfer.id, sent.transfer.live_version);
      expect(trf).toMatchObject({ view_permission: 'transfer.view', location_ids: [place.store, place.upper] });
      expect(trf.fields).toMatchObject({ status: 'SENT', requisition_number: demand.requisition_number, line_count: 1 });
      // close the rest of the onion line
      const onionLine = demand.lines.find(l => l.item_id === onion.id)!;
      await rollback(() => requisitions.closeLines(demand.id, { lines: [{ line_id: onionLine.id, reason: 'not needed' }] }, users.Keeper!.ctx));
      const closed = (await requisitions.closeLines(demand.id, { lines: [{ line_id: onionLine.id, reason: 'not needed' }] }, users.Keeper!.ctx))!;
      await expectSynced('REQUISITION', 'stock_requisition', demand.id, closed.live_version);
      // cancel the demand-linked transfer: TRANSFER and REQUISITION (Q-047)
      await rollback(() => transfers.cancel(sent.transfer.id, 'wrong van', users.Manager!.ctx));
      const before = (await change('REQUISITION', demand.id)).live_version;
      const cancelled = (await transfers.cancel(sent.transfer.id, 'wrong van', users.Manager!.ctx))!;
      expect((await expectSynced('TRANSFER', 'stock_transfer', sent.transfer.id, cancelled.live_version)).fields.status).toBe('CANCELLED');
      expect(BigInt((await change('REQUISITION', demand.id)).live_version)).toBeGreaterThan(BigInt(before));
      // direct send, receive
      const direct = { from_location_id: place.store, to_location_id: place.lower, lines: [{ item_id: onion.id, quantity: '1' }] };
      await rollback(() => transfers.send(direct, users.Keeper!.ctx));
      const directSent = (await transfers.send(direct, users.Keeper!.ctx))!;
      await expectSynced('TRANSFER', 'stock_transfer', directSent.id, directSent.live_version);
      const receive = { lines: directSent.lines.map(l => ({ line_id: l.id, received_quantity: l.sent_quantity })) };
      await rollback(() => transfers.receive(directSent.id, receive, users.LowerCook!.ctx));
      const received = (await transfers.receive(directSent.id, receive, users.LowerCook!.ctx))!;
      expect((await expectSynced('TRANSFER', 'stock_transfer', directSent.id, received.live_version)).fields.status).toBe('RECEIVED');
      // cancel a demand
      const other = await createDemand('UpperCook', [{ item_id: onion.id, quantity: '1' }]);
      await rollback(() => requisitions.cancel(other.id, 'twice', users.UpperCook!.ctx, false));
      const otherCancelled = (await requisitions.cancel(other.id, 'twice', users.UpperCook!.ctx, false))!;
      expect((await expectSynced('REQUISITION', 'stock_requisition', other.id, otherCancelled.live_version)).fields.status).toBe('CANCELLED');
      // the item setting: every affected open demand
      const paneer = await newItem('Paneer', false);
      const d1 = await createDemand('UpperCook', [{ item_id: paneer.id, quantity: '1' }]);
      const d2 = await createDemand('LowerCook', [{ item_id: paneer.id, quantity: '1' }]);
      await items.update(paneer.id, { needs_kitchen_approval: true }, users.Owner!.ctx);
      for (const d of [d1, d2]) expect((await expectSynced('REQUISITION', 'stock_requisition', d.id)).fields).toMatchObject({ lines_waiting: 1, lines_ready: 0 });
      // a list row and a change row are the same shape
      const list = (await call('Owner', 'GET', `/api/inventory/requisitions?limit=50`)).json();
      const listRow = (list.rows ?? list).find((r: { id: string }) => r.id === d1.id);
      expect(Object.keys(listRow).sort()).toEqual(Object.keys((await change('REQUISITION', d1.id)).fields).sort());
      const tList = (await call('Owner', 'GET', `/api/inventory/transfers?limit=50`)).json();
      const tRow = (tList.rows ?? tList).find((r: { id: string }) => r.id === directSent.id);
      // Mahir 4.5: the list row also has created_by_name, status_reason and settled_at, which are not live fields (no reason in events).
      const { created_by_name: _by, status_reason: _reason, settled_at: _settled, ...tLive } = tRow;
      expect([_by, _reason, typeof _settled]).toEqual(['Keeper', null, 'string']);
      expect(tLive).toEqual((await change('TRANSFER', directSent.id)).fields);
    });

    it('fields never carry a balance, price or reason (strict schemas); only STOCK_POSITION has a balance, for stock.view', async () => {
      const all = (await admin.query("SELECT fields FROM data_change WHERE entity_type <> 'STOCK_POSITION'")).rows;
      for (const row of all) {
        expect(Object.keys(row.fields).filter(k => /balance|price|rate|cost|reason|quantity/.test(k))).toEqual([]);
      }
      const positions = (await admin.query("SELECT view_permission, fields FROM data_change WHERE entity_type = 'STOCK_POSITION'")).rows;
      expect(positions.length).toBeGreaterThan(0);
      for (const row of positions) {
        expect(row.view_permission).toBe('stock.view');
        expect(Object.keys(row.fields).sort()).toEqual(['item_id', 'ledger_seq', 'live_version', 'location_id', 'quantity']);
      }
    });

    it('the writer refuses a record this transaction did not lock, and a header held elsewhere fails at once (NOWAIT)', async () => {
      const onion = await newItem('Garlic', false);
      const demand = await createDemand('UpperCook', [{ item_id: onion.id, quantity: '1' }]);
      const input = { entityType: 'REQUISITION' as const, entityId: demand.id, locationIds: [place.upper], viewPermission: 'requisition.view', fields: {} };
      await expect(withTransaction(runtime, client => appendDataChanges(client, BRANCH, [input]))).rejects.toThrow('DATA_CHANGE_RECORD_NOT_LOCKED');
      const holder = await admin.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM stock_requisition WHERE id = $1 FOR UPDATE', [demand.id]);
        const t0 = performance.now();
        await expect(withTransaction(runtime, async client => {
          markRecordLocked(client, 'REQUISITION', demand.id); // a lying lock helper: the backstop still holds
          return appendDataChanges(client, BRANCH, [input]);
        })).rejects.toMatchObject({ code: '55P03' });
        expect(performance.now() - t0).toBeLessThan(1000);
      } finally { await holder.query('ROLLBACK'); holder.release(); }
    });

    it('data seq follows commit order: a writer that draws later waits, and a reader never sees a later seq before an earlier one', async () => {
      const item = await newItem('Lemon', false);
      const x = await createDemand('UpperCook', [{ item_id: item.id, quantity: '1' }]);
      const y = await createDemand('UpperCook', [{ item_id: item.id, quantity: '2' }]);
      const start = Number((await admin.query('SELECT last_seq FROM data_change_cursor WHERE branch_id = $1', [BRANCH])).rows[0].last_seq);
      const a = await runtime.connect();
      const b = await runtimeB.connect();
      try {
        await b.query('BEGIN');
        await b.query('SELECT 1 FROM stock_requisition WHERE id = $1 FOR UPDATE', [y.id]); // B started first
        markRecordLocked(b, 'REQUISITION', y.id);
        await a.query('BEGIN');
        await a.query('SELECT 1 FROM stock_requisition WHERE id = $1 FOR UPDATE', [x.id]);
        markRecordLocked(a, 'REQUISITION', x.id);
        const fields = (id: string) => ({ entityType: 'REQUISITION' as const, entityId: id, locationIds: [place.upper], viewPermission: 'requisition.view', fields: { id } });
        await appendDataChanges(a, BRANCH, [fields(x.id)]); // A draws start + 1 and holds the counter
        let bDone = false;
        const bWrite = appendDataChanges(b, BRANCH, [fields(y.id)]).then(() => { bDone = true; });
        await sleep(150);
        expect(bDone).toBe(false); // B waits on the counter
        const visible = async () => (await admin.query(`SELECT seq::int AS seq FROM data_change WHERE branch_id = $1 AND seq > $2 ORDER BY seq`, [BRANCH, start])).rows.map(r => r.seq);
        expect(await visible()).toEqual([]);
        await a.query('COMMIT');
        await bWrite;
        expect(await visible()).toEqual([start + 1]);
        await b.query('COMMIT');
        expect(await visible()).toEqual([start + 1, start + 2]);
        expect((await change('REQUISITION', x.id)).seq).toBe(start + 1);
        expect((await change('REQUISITION', y.id)).seq).toBe(start + 2);
      } finally {
        a.release();
        b.release();
      }
    });
  });

  describe('header guards: a bump changes live_version only, upward only, in every status', () => {
    let ids: Record<string, string> = {};
    beforeAll(async () => {
      const item = await newItem('Bread', false);
      const mk = async (to = place.lower) => (await transfers.send({ from_location_id: place.store, to_location_id: to, lines: [{ item_id: item.id, quantity: '1' }] }, users.Keeper!.ctx))!;
      const sentT = await mk();
      const receivedT = await mk();
      await transfers.receive(receivedT.id, { lines: receivedT.lines.map(l => ({ line_id: l.id, received_quantity: '1' })) }, users.LowerCook!.ctx);
      const cancelledT = await mk();
      await transfers.cancel(cancelledT.id, 'no', users.Manager!.ctx);
      const openD = await createDemand('UpperCook', [{ item_id: item.id, quantity: '1' }]);
      const cancelledD = await createDemand('UpperCook', [{ item_id: item.id, quantity: '1' }]);
      await requisitions.cancel(cancelledD.id, 'no', users.UpperCook!.ctx, false);
      const count = (await counts.start({ location_id: place.store, item_ids: [item.id] }, users.Keeper!.ctx))!;
      const cancelledC = count.id;
      await counts.cancel(cancelledC, 'no', users.Manager!.ctx);
      const finalC = (await counts.start({ location_id: place.store, item_ids: [item.id] }, users.Keeper!.ctx))!;
      await counts.saveEntries(finalC.id, { entries: [{ line_id: finalC.lines[0]!.id, counted_quantity: '999' }] }, users.Keeper!.ctx);
      await counts.submit(finalC.id, users.Keeper!.ctx);
      await counts.finalise(finalC.id, { round: 1, ...(await countErrorReasons(admin, finalC.id)) }, users.Manager!.ctx);
      const countingC = (await counts.start({ location_id: place.store, item_ids: [item.id] }, users.Keeper!.ctx))!;
      ids = { sentT: sentT.id, receivedT: receivedT.id, cancelledT: cancelledT.id, openD: openD.id, cancelledD: cancelledD.id,
        cancelledC, finalC: finalC.id, countingC: countingC.id };
    });
    const cases: [string, string, string[]][] = [
      ['stock_transfer', 'sentT', ['status', 'status_reason', 'updated_at', 'created_at', 'from_location_id']],
      ['stock_transfer', 'receivedT', ['status', 'status_reason', 'updated_at']],
      ['stock_transfer', 'cancelledT', ['status', 'status_reason', 'updated_at']],
      ['stock_requisition', 'openD', ['status', 'status_reason', 'updated_at', 'needed_by', 'note']],
      ['stock_requisition', 'cancelledD', ['status', 'status_reason', 'updated_at']],
      ['stock_count', 'countingC', ['status', 'round', 'recount_reason', 'updated_at', 'submitted_at']],
      ['stock_count', 'finalC', ['status', 'round', 'finalised_at', 'updated_at']],
      ['stock_count', 'cancelledC', ['status', 'status_reason', 'updated_at']],
    ];
    const newValue: Record<string, string> = {
      status: `'CANCELLED'`, status_reason: `'sneaky'`, updated_at: `updated_at + interval '1 second'`, created_at: `created_at + interval '1 second'`,
      from_location_id: 'to_location_id', needed_by: `clock_timestamp()`, note: `'changed'`, round: 'round + 1', recount_reason: `'again'`,
      submitted_at: 'clock_timestamp()', finalised_at: 'clock_timestamp()',
    };
    for (const [table, key, columns] of cases) {
      it(`${table} (${key}): bump-only passes; lower / equal refused; bump with any other column refused, also for the schema owner`, async () => {
        const id = ids[key]!;
        const pools = [admin, runtime];
        await admin.query(`UPDATE ${table} SET live_version = live_version + 5 WHERE id = $1`, [id]);
        await runtime.query(`UPDATE ${table} SET live_version = live_version + 1 WHERE id = $1`, [id]);
        for (const pool of pools) {
          await expect(pool.query(`UPDATE ${table} SET live_version = live_version - 1 WHERE id = $1`, [id])).rejects.toThrow(/only grows/);
        }
        for (const column of columns) {
          const value = column === 'status'
            ? `CASE WHEN status = 'CANCELLED' THEN '${table === 'stock_transfer' ? 'SENT' : table === 'stock_count' ? 'COUNTING' : 'OPEN'}' ELSE 'CANCELLED' END`
            : newValue[column];
          await expect(admin.query(`UPDATE ${table} SET live_version = live_version + 1, ${column} = ${value} WHERE id = $1`, [id]))
            .rejects.toThrow(/changes nothing else|only grows/);
        }
      });
    }

    it('the deferred demand status check still runs at COMMIT after a bump', async () => {
      const client = await admin.connect();
      try {
        await client.query('BEGIN');
        await client.query(`UPDATE stock_requisition SET status = 'SENT', updated_at = clock_timestamp() WHERE id = $1`, [ids.openD]);
        await client.query('UPDATE stock_requisition SET live_version = live_version + 1 WHERE id = $1', [ids.openD]);
        await expect(client.query('COMMIT')).rejects.toThrow();
      } finally { client.release(); }
      const ok = await admin.connect();
      try {
        await ok.query('BEGIN');
        await ok.query('UPDATE stock_requisition SET live_version = live_version + 1 WHERE id = $1', [ids.openD]);
        await ok.query('COMMIT');
      } finally { ok.release(); }
    });

    it('data_change: seq and live_version cannot go down, keys are fixed, no DELETE / TRUNCATE', async () => {
      await expect(admin.query('UPDATE data_change SET seq = seq - 1000000')).rejects.toThrow(/only grows/);
      await expect(admin.query(`UPDATE data_change SET entity_key = 'x'`)).rejects.toThrow(/keeps its branch/);
      await expect(admin.query('DELETE FROM data_change')).rejects.toThrow(/never deleted/);
      await expect(admin.query('TRUNCATE data_change')).rejects.toThrow(/never deleted/);
      await expect(admin.query('UPDATE data_change_cursor SET last_seq = 0')).rejects.toThrow(/only grows/);
      await expect(runtime.query('DELETE FROM data_change')).rejects.toThrow(/permission denied/);
    });
  });

  describe('the stream', () => {
    it('T4: a transfer send and a demand change reach another device\'s stream in well under a second (p95 from commit)', async () => {
      const stream = await openStream(users.Manager2!.token);
      const hello = await stream.waitFor(e => e.event === 'hello');
      expect(hello.data).toMatchObject({ topics: ['TRANSFER', 'REQUISITION'], data_seq: expect.any(Number) });
      const item = await newItem('Salt', false);
      const samples: number[] = [];
      for (let i = 0; i < 10; i += 1) {
        const sent = (await transfers.send({ from_location_id: place.store, to_location_id: place.lower, lines: [{ item_id: item.id, quantity: '1' }] }, users.Keeper!.ctx))!;
        const committed = performance.now();
        const got = await stream.waitFor(e => e.event === 'data' && e.data.id === sent.id, 2000);
        samples.push(got.at - committed);
        expect(got.data).toMatchObject({ type: 'TRANSFER', version: sent.live_version, op: 'UPSERT', fields: { id: sent.id, status: 'SENT' } });
        expect(got.id).toMatch(/^v2:main:\d+:\d+$/);
      }
      const demand = await createDemand('UpperCook', [{ item_id: item.id, quantity: '1' }]);
      const committed = performance.now();
      samples.push((await stream.waitFor(e => e.event === 'data' && e.data.id === demand.id)).at - committed);
      stream.close();
      process.stderr.write(`L1 latency commit -> stream (ms): p95 ${p95(samples).toFixed(1)}, max ${Math.max(...samples).toFixed(1)}\n`);
      expect(p95(samples)).toBeLessThan(300);
    });

    it('a P1a client (no X-Live-Topics) gets no data and v1 ids, exactly as before', async () => {
      const stream = await openStream(users.Manager2!.token, { topics: null });
      const hello = await stream.waitFor(e => e.event === 'hello');
      expect(hello.data).not.toHaveProperty('data_seq');
      const item = await newItem('Pepper', true);
      const demand = await createDemand('UpperCook', [{ item_id: item.id, quantity: '1' }]);
      const n = await stream.waitFor(e => e.event === 'notification' && e.data.entity_id === demand.id);
      expect(n.id).toMatch(/^v1:main:\d+$/);
      await sleep(150);
      expect(stream.received.filter(e => e.event === 'data' || e.event === 'data_reset')).toEqual([]);
      stream.close();
    });

    it('scope: a Kitchen login gets only its kitchen set; another branch nothing; topics limit the types; a change reaches a stream on another process', async () => {
      const upper = await openStream(users.UpperCook!.token);
      const far = await openStream(users.Far!.token);
      const transfersOnly = await openStream(users.Manager!.token, { topics: 'TRANSFER' });
      const onB = await openStream(users.Manager2!.token, { base: baseUrlB });
      for (const s of [upper, far, transfersOnly, onB]) await s.waitFor(e => e.event === 'hello');
      const item = await newItem('Oil', false);
      const toUpper = (await transfers.send({ from_location_id: place.store, to_location_id: place.upperFreezer, lines: [{ item_id: item.id, quantity: '1' }] }, users.Keeper!.ctx))!;
      const toLower = (await transfers.send({ from_location_id: place.store, to_location_id: place.lower, lines: [{ item_id: item.id, quantity: '1' }] }, users.Keeper!.ctx))!;
      const lowerDemand = await createDemand('LowerCook', [{ item_id: item.id, quantity: '1' }]);
      await upper.waitFor(e => e.event === 'data' && e.data.id === toUpper.id);
      await transfersOnly.waitFor(e => e.event === 'data' && e.data.id === toLower.id);
      await onB.waitFor(e => e.event === 'data' && e.data.id === lowerDemand.id); // through process A, seen on process B
      await sleep(200);
      expect(upper.data(undefined, toLower.id)).toEqual([]);
      expect(upper.data(undefined, lowerDemand.id)).toEqual([]);
      expect(far.received.filter(e => e.event === 'data')).toEqual([]);
      expect(transfersOnly.data('REQUISITION')).toEqual([]);
      for (const s of [upper, far, transfersOnly, onB]) s.close();
    });

    it('catch-up after a disconnect: each changed entity once at its latest version; beyond the limit a data_reset', async () => {
      const first = await openStream(users.Manager!.token);
      await first.waitFor(e => e.event === 'hello');
      const item = await newItem('Rice', false);
      const t = (await transfers.send({ from_location_id: place.store, to_location_id: place.lower, lines: [{ item_id: item.id, quantity: '1' }] }, users.Keeper!.ctx))!;
      const last = await first.waitFor(e => e.event === 'data' && e.data.id === t.id);
      first.close();
      // While away: the demand changes three times, the transfer is received.
      const demand = await createDemand('UpperCook', [{ item_id: item.id, quantity: '5' }]);
      await requisitions.closeLines(demand.id, { lines: [{ line_id: demand.lines[0]!.id, reason: 'later' }] }, users.Keeper!.ctx);
      const received = (await transfers.receive(t.id, { lines: t.lines.map(l => ({ line_id: l.id, received_quantity: '1' })) }, users.LowerCook!.ctx))!;
      const again = await openStream(users.Manager!.token, { lastEventId: last.id });
      await again.waitFor(e => e.event === 'data' && e.data.id === t.id);
      await again.waitFor(e => e.event === 'data' && e.data.id === demand.id);
      await sleep(200);
      expect(again.data('TRANSFER', t.id).map(e => e.data.version)).toEqual([received.live_version]);
      expect(again.data('REQUISITION', demand.id)).toHaveLength(1);
      expect((again.data('REQUISITION', demand.id)[0]!.data.fields as { status: string }).status).toBe('CLOSED');
      expect(again.received.some(e => e.event === 'data_reset')).toBe(false);
      const resumeAt = again.received.filter(e => e.id).at(-1)!.id!;
      again.close();
      for (let i = 0; i < 25; i += 1) await createDemand('UpperCook', [{ item_id: item.id, quantity: '1' }]);
      const third = await openStream(users.Manager!.token, { lastEventId: resumeAt });
      const reset = await third.waitFor(e => e.event === 'data_reset');
      expect(reset.data).toEqual({ types: ['TRANSFER', 'REQUISITION'] });
      third.close();
    });

    it('removing transfer.view (per-user Block) stops TRANSFER changes within a second; the role matrix too', async () => {
      const stream = await openStream(users.Manager!.token);
      await stream.waitFor(e => e.event === 'hello');
      const blocked = await call('Owner', 'PUT', `/api/users/${users.Manager!.id}/permissions`, { overrides: [{ code: 'transfer.view', effect: 'DENY' }] });
      expect(blocked.statusCode).toBe(200);
      await sleep(1000);
      const item = await newItem('Sugar', false);
      const t = (await transfers.send({ from_location_id: place.store, to_location_id: place.lower, lines: [{ item_id: item.id, quantity: '1' }] }, users.Keeper!.ctx))!;
      const demand = await createDemand('UpperCook', [{ item_id: item.id, quantity: '1' }]);
      await stream.waitFor(e => e.event === 'data' && e.data.id === demand.id);
      expect(stream.data('TRANSFER', t.id)).toEqual([]);
      await call('Owner', 'PUT', `/api/users/${users.Manager!.id}/permissions`, { overrides: [] });
      stream.close();
      // Role matrix: Store Keeper loses transfer.view (and what requires it).
      const keeperStream = await openStream(users.Keeper!.token);
      await keeperStream.waitFor(e => e.event === 'hello');
      const matrix = (await call('Owner', 'GET', '/api/permissions')).json();
      const keeperCodes: string[] = matrix.roles.STORE_KEEPER;
      const without = keeperCodes.filter(c => !c.startsWith('transfer.') && c !== 'requisition.fulfil');
      expect((await call('Owner', 'PUT', '/api/permissions/roles/STORE_KEEPER', { permissions: without })).statusCode).toBe(200);
      await sleep(1000);
      const t2 = (await transfers.send({ from_location_id: place.store, to_location_id: place.lower, lines: [{ item_id: item.id, quantity: '1' }] }, users.Manager!.ctx))!;
      const d2 = await createDemand('UpperCook', [{ item_id: item.id, quantity: '1' }]);
      await keeperStream.waitFor(e => e.event === 'data' && e.data.id === d2.id);
      expect(keeperStream.data('TRANSFER', t2.id)).toEqual([]);
      expect((await call('Owner', 'PUT', '/api/permissions/roles/STORE_KEEPER', { permissions: keeperCodes })).statusCode).toBe(200);
      keeperStream.close();
    });

    it('ending a session (logout, revoke all, password change, password reset, account lock) sends revoked within 1 s; another session keeps streaming; nothing arrives afterwards', async () => {
      const temp = async (label: string) => {
        const id = randomUUID();
        const username = `${label}.${suffix.slice(0, 6)}`;
        await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
          VALUES ($1, $2, $3, 'MANAGER', $4, $5, false)`, [id, username, label, BRANCH, await hashPassword(PASSWORD)]);
        return { id, username, tokens: [await login(username), await login(username)] };
      };
      const timed = async (u: { tokens: string[] }, act: () => Promise<unknown>, otherSurvives: boolean) => {
        const a = await openStream(u.tokens[0]!);
        const b = await openStream(u.tokens[1]!);
        await a.waitFor(e => e.event === 'hello');
        await b.waitFor(e => e.event === 'hello');
        const t0 = performance.now();
        await act();
        const revoked = await a.waitFor(e => e.event === 'revoked', 1500);
        expect(revoked.at - t0).toBeLessThan(1000);
        await sleep(100);
        expect(a.ended()).toBe(true);
        const before = a.received.length;
        const item = await newItem('Flour', false);
        const d = await createDemand('UpperCook', [{ item_id: item.id, quantity: '1' }]);
        if (otherSurvives) await b.waitFor(e => e.event === 'data' && e.data.id === d.id);
        else await b.waitFor(e => e.event === 'revoked', 1500);
        expect(a.received.length).toBe(before);
        a.close();
        b.close();
      };
      const u1 = await temp('logout');
      await timed(u1, () => app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: `Bearer ${u1.tokens[0]}` } }), true);
      const u2 = await temp('revokeall');
      await timed(u2, () => call('Owner', 'POST', `/api/users/${u2.id}/revoke-sessions`), false);
      const u3 = await temp('pwchange');
      await timed(u3, () => app.inject({ method: 'POST', url: '/api/auth/change-password', headers: { authorization: `Bearer ${u3.tokens[1]}` },
        payload: { current_password: PASSWORD, new_password: 'a-new-password-2' } }), true);
      const u4 = await temp('pwreset');
      await timed(u4, () => call('Owner', 'POST', `/api/users/${u4.id}/reset-password`, { temporary_password: 'temporary-pass-9' }), false);
      const u5 = await temp('locked');
      await timed(u5, async () => {
        for (let i = 0; i < 3; i += 1) {
          await app.inject({ method: 'POST', url: '/api/auth/change-password', headers: { authorization: `Bearer ${u5.tokens[0]}` },
            payload: { current_password: 'wrong-password-x', new_password: 'whatever-new-1' } });
        }
      }, false);
    });
  });

  describe('migration proof', () => {
    it('re-run is a no-op; Down refuses while live data exists; clean Down when empty, then Up again', async () => {
      expect((await runAuthoritativeMigrate(connectionString, schema)).stdout).toMatch(/No migrations to run/);
      // Mahir 4.7 (newer) refuses its Down while typed counts exist; its history goes first so L1's own Down is tested.
      await removeClosingRowsForDownTest(admin);
      await runAuthoritativeMigrateDownTo(connectionString, schema, L1_MIGRATION);
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/live data refused/);
      expect(Number((await admin.query('SELECT count(*) FROM pgmigrations WHERE name = $1', [L1_MIGRATION])).rows[0].count)).toBe(1);
      const other = `live_l1_up_${suffix}`;
      const otherAdmin = new Pool({ connectionString, options: `-c search_path=${other}`, max: 2 });
      try {
        await otherAdmin.query(`CREATE SCHEMA ${other}`);
        await runAuthoritativeMigrate(connectionString, other, String(MIGRATIONS.indexOf(`${L1_MIGRATION}.sql`)));
        await otherAdmin.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, $2, 'Old Store', 'STORE')`, [randomUUID(), BRANCH]);
        await runAuthoritativeMigrate(connectionString, other);
        expect((await otherAdmin.query(`SELECT to_regclass('data_change') AS t`)).rows[0].t).not.toBeNull();
        await runAuthoritativeMigrateDownTo(connectionString, other, L1_MIGRATION);
        await runAuthoritativeMigrateDown(connectionString, other);
        expect((await otherAdmin.query(`SELECT to_regclass('data_change') AS t`)).rows[0].t).toBeNull();
        expect((await otherAdmin.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'live_version'`, [other])).rows[0].n).toBe(0);
        await runAuthoritativeMigrate(connectionString, other);
      } finally {
        await otherAdmin.query(`DROP SCHEMA ${other} CASCADE`);
        await otherAdmin.end();
      }
      // RCP-1 (rcp-1-prd-0-contract.md 13.2 item 18, RP-18): one more later migration to roll back one CLI process at a time.
    }, 180_000);
  });
});
