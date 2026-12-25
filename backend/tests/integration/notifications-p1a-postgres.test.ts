import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, notificationRuntimeOf } from '../../src/app.js';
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
import { runInSharedTransaction } from '../../src/inventory/persistence/transaction.js';
import { linkSchema } from '../../src/notifications/domain/templates.js';
import { lockCursors } from '../../src/notifications/persistence/cursor.js';
import { NotificationEventProcessor, type ClaimedEvent } from '../../src/notifications/persistence/notification-worker.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { removeLiveDataRowsForDownTest } from './helpers/notification-rows.js';
import { countErrorReasons } from './helpers/count-reasons.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const P1A_MIGRATION = '202612100010_platform_notifications';
const MIGRATIONS = readdirSync(resolve('migrations')).filter(f => f.endsWith('.sql')).sort();
const BRANCH = 'branch-main';
const PASSWORD = 'notify-password-1';
const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const silentLog = { warn: () => {}, error: () => {} };
/** Keys that would carry a balance, a book or counted quantity or a count difference (2.3). */
const FORBIDDEN_KEY = /balance|book|counted|difference|variance|price|rate|cost|reason|token/i;

function forbiddenKeys(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => forbiddenKeys(v, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => [...(FORBIDDEN_KEY.test(k) ? [`${path}.${k}`] : []), ...forbiddenKeys(v, `${path}.${k}`)]);
  }
  return [];
}

interface SseEvent { id: string | undefined; event: string; data: Record<string, unknown>; at: number }

describe('P1a live notifications (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `notify_p1a_${suffix}`;
  const role = `notify_p1a_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 6 });
  const runtimeOptions = { connectionString, options: `-c search_path=${schema} -c role=${role}` };
  const runtime = new Pool({ ...runtimeOptions, max: 20 });
  const runtime2 = new Pool({ ...runtimeOptions, max: 6 });
  const identityRepository = new PgIdentityRepository(runtime);
  const items = new PgItemRepository(runtime);
  const locations = new PgStockLocationRepository(runtime);
  const stock = new PgStockRepository(runtime);
  const transfers = new PgStockTransferRepository(runtime);
  const requisitions = new PgRequisitionRepository(runtime);
  const counts = new PgStockCountRepository(runtime);
  let skewMs = 0;
  const config: IdentityConfig = {
    jwtSecret: 'p1a-integration-secret-0123456789abcdefghijklmnop', passwordMinLength: 8, lockoutThreshold: 50, lockoutMinutes: 15,
    accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
  };
  const app = buildApp({
    repository: items, uomRepository: new PgUomRepository(runtime), brandRepository: new PgBrandRepository(runtime),
    packVariantRepository: new PgPackVariantRepository(runtime), supplierRepository: new PgSupplierRepository(runtime),
    purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: locations,
    stockRepository: stock, goodsReceiptRepository: new PgGoodsReceiptRepository(runtime),
    purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: transfers,
    requisitionRepository: requisitions, stockCountRepository: counts,
    identity: { repository: identityRepository, config, clock: () => new Date(Date.now() + skewMs) },
    notifications: {
      pool: runtime, directory: identityRepository, node: 'main', workerPollMs: 200,
      stream: { recheckMs: 300, pollMs: 1000, pingMs: 1000 },
    },
  });
  const runtimeState = () => notificationRuntimeOf(app)!;
  let baseUrl = '';

  const place = { store: '', upper: '', upperFreezer: '', lower: '' };
  interface User { id: string; username: string; role: string; kitchen: string | null; ctx: AuthContext; token: string }
  const users: Record<string, User> = {};

  const count = async (table: string, where = 'true', params: unknown[] = []) =>
    Number((await admin.query(`SELECT count(*) FROM ${table} WHERE ${where}`, params)).rows[0].count);

  async function contextOf(id: string): Promise<AuthContext> {
    const user = (await admin.query('SELECT id, role, branch_id, kitchen_location_id, custom_role_id FROM app_user WHERE id = $1', [id])).rows[0];
    const grants = await identityRepository.findPermissionGrants(user);
    return {
      userId: user.id, role: user.role, branchId: user.branch_id, kitchenLocationId: user.kitchen_location_id,
      permissions: new Set(effectivePermissions(user.role, grants.rolePermissions, grants.overrides)),
    };
  }

  async function login(username: string): Promise<string> {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: PASSWORD } });
    expect(response.statusCode).toBe(200);
    return response.json().access_token as string;
  }

  async function addUser(key: string, userRole: string, kitchen: string | null = null, branch = BRANCH) {
    const id = randomUUID();
    const username = `${key.toLowerCase()}.${suffix.slice(0, 6)}`;
    await admin.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, kitchen_location_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, $7, false)`,
      [id, username, key.charAt(0).toUpperCase() + key.slice(1), userRole, branch, kitchen, await hashPassword(PASSWORD)],
    );
    const user: User = { id, username, role: userRole, kitchen, ctx: await contextOf(id), token: '' };
    if (branch === BRANCH) user.token = await login(username);
    users[key] = user;
    return user;
  }

  const call = (who: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${users[who]!.token}`, ...headers }, ...(payload ? { payload } : {}) });

  async function newItem(name: string, approval: boolean, storeQty = '100') {
    const item = await items.create({ item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand',
      needs_kitchen_approval: approval }, users.owner!.ctx);
    if (storeQty !== '0') await stock.createOpening({ item_id: item.id, location_id: place.store, quantity: storeQty }, users.owner!.ctx);
    return item;
  }
  const createDemand = (who: string, lines: { item_id: string; quantity: string }[], kitchen?: string) =>
    requisitions.create({ ...(kitchen ? { kitchen_location_id: kitchen } : {}), lines }, users[who]!.ctx) as Promise<Requisition>;
  const events = async (entityId: string, type?: string) => (await admin.query(
    `SELECT id, event_type, entity_seq::int AS entity_seq, facts, actor_id, location_id, processed_at, resolved_at, dedupe_key
     FROM outbox_event WHERE entity_id = $1 AND ($2::text IS NULL OR event_type = $2) ORDER BY entity_seq`, [entityId, type ?? null])).rows;
  const notificationsOf = async (entityId: string, type?: string) => (await admin.query(
    `SELECT n.*, u.username FROM notification n JOIN app_user u ON u.id = n.recipient_user_id
     WHERE n.entity_id = $1 AND ($2::text IS NULL OR n.event_type = $2) ORDER BY n.change_seq`, [entityId, type ?? null])).rows;
  const recipientsOf = async (entityId: string, type: string) =>
    (await notificationsOf(entityId, type)).map(n => n.recipient_user_id as string).sort();
  const idsOf = (...keys: string[]) => keys.map(k => users[k]!.id).sort();

  /** Waits until the background worker has processed every due event. */
  async function drained(timeoutMs = 5000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (await count('outbox_event', 'processed_at IS NULL AND next_attempt_at <= clock_timestamp()') === 0) {
        await runtimeState().runner.idle();
        return;
      }
      runtimeState().runner.wake();
      await sleep(20);
    }
    throw new Error('outbox not drained');
  }

  async function openStream(token: string | null, lastEventId?: string) {
    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/notifications/stream`, {
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(lastEventId ? { 'last-event-id': lastEventId } : {}),
        'accept-encoding': 'gzip, br' },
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
      throw new Error(`stream event not received; got ${received.map(e => e.event).join(',')}`);
    };
    return { response, received, waitFor, ended: () => ended, close: () => controller.abort() };
  }

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    await addUser('owner', 'OWNER');
    const ownerCtx = users.owner!.ctx;
    place.store = (await locations.create({ name: uniq('Main Store'), location_type: 'STORE' }, ownerCtx)).id;
    place.upper = (await locations.create({ name: uniq('Upper Kitchen'), location_type: 'KITCHEN' }, ownerCtx)).id;
    place.upperFreezer = (await locations.create({ name: uniq('Upper Freezer'), location_type: 'FREEZER', parent_id: place.upper }, ownerCtx)).id;
    place.lower = (await locations.create({ name: uniq('Lower Kitchen'), location_type: 'KITCHEN' }, ownerCtx)).id;
    await addUser('owner2', 'OWNER');
    await addUser('manager', 'MANAGER');
    await addUser('manager2', 'MANAGER');
    await addUser('keeper', 'STORE_KEEPER');
    await addUser('upperCook', 'KITCHEN', place.upper);
    await addUser('lowerCook', 'KITCHEN', place.lower);
    await addUser('farManager', 'MANAGER', null, 'branch-other');
    await addUser('retired', 'MANAGER');
    await admin.query('UPDATE app_user SET active = false WHERE id = $1', [users.retired!.id]);
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });
  afterAll(async () => {
    await app.close();
    await runtime2.end();
    await runtime.end();
    await admin.end();
  });

  describe('1. events are written in the same transaction as the business change', () => {
    it('a forced rollback of each business call leaves no event; the same call committed leaves its events', async () => {
      const chicken = await newItem('Chicken', true);
      const onion = await newItem('Onion', false);
      const typesOf = async (entityId: string) => (await events(entityId)).map(e => e.event_type).sort();
      const rollback = async (work: () => Promise<unknown>) => {
        const before = await count('outbox_event');
        await expect(runInSharedTransaction(runtime, async () => { await work(); throw new Error('forced rollback'); })).rejects.toThrow('forced rollback');
        expect(await count('outbox_event')).toBe(before);
      };
      // Demand create: approval_needed + ready_to_send.
      await rollback(() => createDemand('upperCook', [{ item_id: chicken.id, quantity: '2' }, { item_id: onion.id, quantity: '3' }]));
      const demand = await createDemand('upperCook', [{ item_id: chicken.id, quantity: '2' }, { item_id: onion.id, quantity: '3' }]);
      expect(await typesOf(demand.id)).toEqual(['requisition.approval_needed', 'requisition.ready_to_send']);
      // Decide: approval_resolved (+ ready_to_send for the newly approved line).
      const chickenLine = demand.lines.find(l => l.item_id === chicken.id)!;
      await rollback(() => requisitions.decide(demand.id, { lines: [{ line_id: chickenLine.id, decision: 'APPROVE' }] }, users.manager!.ctx));
      await requisitions.decide(demand.id, { lines: [{ line_id: chickenLine.id, decision: 'APPROVE' }] }, users.manager!.ctx);
      expect(await typesOf(demand.id)).toEqual(['requisition.approval_needed', 'requisition.approval_resolved', 'requisition.ready_to_send', 'requisition.ready_to_send']);
      // Send (everything): ready_resolved on the demand; transfer.arrived on the transfer.
      const sendInput = { from_location_id: place.store, lines: demand.lines.map(l => ({ line_id: l.id, quantity: l.requested_quantity })) };
      await rollback(() => requisitions.send(demand.id, sendInput, users.keeper!.ctx));
      const sent = (await requisitions.send(demand.id, sendInput, users.keeper!.ctx))!;
      expect((await typesOf(demand.id)).filter(t => t === 'requisition.ready_resolved')).toHaveLength(1);
      expect(await typesOf(sent.transfer.id)).toEqual(['transfer.arrived']);
      // Receive with more than sent: excess_received + arrival_resolved.
      const receiveInput = { lines: sent.transfer.lines.map(l => ({ line_id: l.id, received_quantity: l.item_id === onion.id ? '4' : l.sent_quantity,
        ...(l.item_id === onion.id ? { variance_reason: 'one more bag' } : {}) })) };
      await rollback(() => transfers.receive(sent.transfer.id, receiveInput, users.manager!.ctx));
      await transfers.receive(sent.transfer.id, receiveInput, users.manager!.ctx);
      expect(await typesOf(sent.transfer.id)).toEqual(['transfer.arrival_resolved', 'transfer.arrived', 'transfer.excess_received']);
      // A direct transfer that takes a balance below zero: stock.went_negative (crossing only).
      const ghee = await newItem('Ghee', false, '1');
      const direct = { from_location_id: place.store, to_location_id: place.lower, confirmNegative: true, lines: [{ item_id: ghee.id, quantity: '3' }] };
      await rollback(() => transfers.send(direct, users.manager!.ctx));
      await transfers.send(direct, users.manager!.ctx);
      expect(await typesOf(ghee.id)).toEqual(['stock.went_negative']);
      await transfers.send({ ...direct, lines: [{ item_id: ghee.id, quantity: '1' }] }, users.manager!.ctx);
      expect(await typesOf(ghee.id)).toEqual(['stock.went_negative']);
      // Count submit: count.submitted; finalise: count.review_resolved.
      const counted = await newItem('Salt', false, '5');
      const started = (await counts.start({ location_id: place.store, item_ids: [counted.id] }, users.keeper!.ctx))!;
      await counts.saveEntries(started.id, { entries: [{ line_id: started.lines[0]!.id, counted_quantity: '5' }] }, users.keeper!.ctx);
      await rollback(() => counts.submit(started.id, users.keeper!.ctx));
      await counts.submit(started.id, users.keeper!.ctx);
      const reasons = await countErrorReasons(admin, started.id);
      await rollback(() => counts.finalise(started.id, { round: 1, ...reasons }, users.manager!.ctx));
      await counts.finalise(started.id, { round: 1, ...reasons }, users.manager!.ctx);
      expect(await typesOf(started.id)).toEqual(['count.review_resolved', 'count.submitted']);
      // A repeated producer call with the same dedupe key adds nothing (2.5).
      const dup = (await events(started.id, 'count.submitted'))[0];
      const client = await runtime.connect();
      try {
        const { appendOutboxEvent } = await import('../../src/platform/outbox/outbox-writer.js');
        expect(await appendOutboxEvent(client, { eventType: 'count.submitted', branchId: BRANCH, entityType: 'COUNT', entityId: started.id,
          locationId: place.store, facts: dup.facts, dedupeKey: dup.dedupe_key, actorId: null })).toBe(false);
      } finally { client.release(); }
      expect(await events(started.id, 'count.submitted')).toHaveLength(1);
      await drained();
    });

    it('facts never carry a balance, book quantity, counted quantity or difference (2.3)', async () => {
      const all = (await admin.query('SELECT event_type, facts FROM outbox_event')).rows;
      expect(new Set(all.map(e => e.event_type)).size).toBeGreaterThanOrEqual(10);
      for (const event of all) expect({ type: event.event_type, keys: forbiddenKeys(event.facts) }).toEqual({ type: event.event_type, keys: [] });
    });
  });

  describe('2. recipients at processing time', () => {
    it('approval alerts: active users of the branch holding requisition.approve, without the actor, Kitchen not (no permission)', async () => {
      const mutton = await newItem('Mutton', true);
      const demand = await createDemand('manager', [{ item_id: mutton.id, quantity: '1' }], place.upper);
      await drained();
      // The Manager made it: not told. Inactive and other-branch users: never.
      expect(await recipientsOf(demand.id, 'requisition.approval_needed')).toEqual(idsOf('owner', 'owner2', 'manager2'));
    });

    it('a per-user Block of requisition.approve stops approval alerts; permissions are read when the event is processed', async () => {
      const mutton = await newItem('Mutton', true);
      await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'requisition.approve', 'DENY', $2)`,
        [users.manager2!.id, users.owner!.id]);
      try {
        const demand = await createDemand('upperCook', [{ item_id: mutton.id, quantity: '1' }]);
        await drained();
        expect(await recipientsOf(demand.id, 'requisition.approval_needed')).toEqual(idsOf('owner', 'owner2', 'manager'));
      } finally {
        await admin.query(`DELETE FROM user_permission_override WHERE user_id = $1`, [users.manager2!.id]);
      }
    });

    it('transfer.arrived reaches only the Kitchen login of that kitchen (also into its freezer); a store transfer tells nobody', async () => {
      const rice = await newItem('Rice', false);
      const upper = (await transfers.send({ from_location_id: place.store, to_location_id: place.upperFreezer, lines: [{ item_id: rice.id, quantity: '1' }] }, users.keeper!.ctx))!;
      const lower = (await transfers.send({ from_location_id: place.store, to_location_id: place.lower, lines: [{ item_id: rice.id, quantity: '1' }] }, users.keeper!.ctx))!;
      await drained();
      expect(await recipientsOf(upper.id, 'transfer.arrived')).toEqual(idsOf('upperCook'));
      expect(await recipientsOf(lower.id, 'transfer.arrived')).toEqual(idsOf('lowerCook'));
      // Receiving resolves the Kitchen user's notification.
      await transfers.receive(upper.id, { lines: upper.lines.map(l => ({ line_id: l.id, received_quantity: l.sent_quantity })) }, users.upperCook!.ctx);
      await drained();
      const [row] = await notificationsOf(upper.id, 'transfer.arrived');
      expect(row.resolution).toMatchObject({ outcome: 'RECEIVED', by_name: 'UpperCook' });
    });

    it('a Kitchen viewer sees only notifications of their kitchen set; a Kitchen context without a link sees nothing (fails closed)', async () => {
      const { PgNotificationRepository } = await import('../../src/notifications/persistence/pg-notification-repository.js');
      const repo = new PgNotificationRepository(runtime);
      const viewer = { userId: users.upperCook!.id, branchId: BRANCH, role: 'KITCHEN', permissions: [...users.upperCook!.ctx.permissions!], kitchenLocationId: place.upper };
      const query = { filter: 'all' as const, limit: 100, days: 30 };
      expect((await repo.list(viewer, query)).items.length).toBeGreaterThan(0);
      expect((await repo.list({ ...viewer, kitchenLocationId: null }, query)).items).toEqual([]);
      expect((await repo.list({ ...viewer, kitchenLocationId: place.lower }, query)).items).toEqual([]);
    });
  });

  describe('3. latency (ADR-0021 D-03, under one second)', () => {
    it('a Manager\'s open stream receives a new demand approval in under a second after the Kitchen user\'s save', async () => {
      const stream = await openStream(users.manager!.token);
      await stream.waitFor(e => e.event === 'hello');
      const samples: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const item = await newItem('Beef', true);
        const t0 = performance.now();
        const demand = await createDemand('upperCook', [{ item_id: item.id, quantity: '1' }]);
        const committed = performance.now();
        const got = await stream.waitFor(e => e.event === 'notification' && e.data.entity_id === demand.id, 2000);
        samples.push(got.at - committed);
        expect(got.at - t0).toBeLessThan(1000);
      }
      stream.close();
      process.stderr.write(`P1a latency commit -> stream (ms): ${samples.map(s => s.toFixed(1)).join(', ')}\n`);
      expect(Math.max(...samples)).toBeLessThan(1000);
    });
  });

  describe('4/5. stream security, catch-up and privacy', () => {
    it('refuses without a valid token; answers text/event-stream, never compressed, even when the client accepts gzip', async () => {
      expect((await openStream(null)).response.status).toBe(401);
      expect((await openStream('not.a.token')).response.status).toBe(401);
      const stream = await openStream(users.keeper!.token);
      expect(stream.response.status).toBe(200);
      expect(stream.response.headers.get('content-type')).toMatch(/^text\/event-stream/);
      expect(stream.response.headers.get('content-encoding')).toBeNull();
      expect(stream.response.headers.get('cache-control')).toBe('no-cache, no-transform');
      expect(stream.response.headers.get('x-accel-buffering')).toBe('no');
      expect(stream.response.headers.get('etag')).toBeNull();
      const hello = await stream.waitFor(e => e.event === 'hello');
      expect(hello.data).toMatchObject({ node: 'main' });
      // Not buffered: hello is read while the response is still open.
      expect(stream.ended()).toBe(false);
      stream.close();
      // The ADR-0021 compression hook (main, src/http/performance-hooks.ts) is active in this same app.
      const json = await fetch(`${baseUrl}/api/permissions`, { headers: { authorization: `Bearer ${users.owner!.token}`, 'accept-encoding': 'gzip' } });
      expect(json.status).toBe(200);
      expect(json.headers.get('content-encoding')).toBe('gzip');
    });

    it('opening a stream does not touch the session (not activity, ADR-0014 idle logout); a normal call does', async () => {
      const lastUsed = async () => (await admin.query('SELECT last_used_at FROM user_session WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1',
        [users.keeper!.id])).rows[0].last_used_at.toISOString();
      await admin.query(`UPDATE user_session SET last_used_at = last_used_at - interval '5 minutes' WHERE user_id = $1 AND revoked_at IS NULL`, [users.keeper!.id]);
      const before = await lastUsed();
      for (let i = 0; i < 3; i += 1) {
        const stream = await openStream(users.keeper!.token);
        await stream.waitFor(e => e.event === 'hello');
        stream.close();
      }
      expect(await lastUsed()).toBe(before);
      expect((await call('keeper', 'GET', '/api/notifications')).statusCode).toBe(200);
      expect(await lastUsed()).not.toBe(before);
    });

    it('closes with reauth when the access token expires', async () => {
      skewMs = -(15 * 60_000 - 1500);
      const token = await login(users.keeper!.username);
      skewMs = 0;
      const stream = await openStream(token);
      await stream.waitFor(e => e.event === 'hello');
      await stream.waitFor(e => e.event === 'reauth', 4000);
      await sleep(50);
      expect(stream.ended()).toBe(true);
    });

    it('closes with revoked within the re-check interval after logout (session revoked) and after deactivation', async () => {
      const temp = await addUser(`temp${randomUUID().slice(0, 4)}`, 'STORE_KEEPER');
      const stream = await openStream(temp.token);
      await stream.waitFor(e => e.event === 'hello');
      await admin.query(`UPDATE user_session SET revoked_at = clock_timestamp(), revoked_reason = 'LOGOUT' WHERE user_id = $1`, [temp.id]);
      await stream.waitFor(e => e.event === 'revoked', 2000);
      const token = await login(temp.username);
      const second = await openStream(token);
      await second.waitFor(e => e.event === 'hello');
      expect((await call('owner', 'PATCH', `/api/users/${temp.id}`, { active: false })).statusCode).toBe(200);
      await second.waitFor(e => e.event === 'revoked', 2000);
    });

    it('a reconnect with Last-Event-ID gets every missed change in order and nothing twice, also when two worker transactions commit out of start order', async () => {
      const first = await openStream(users.manager2!.token);
      const hello = await first.waitFor(e => e.event === 'hello');
      first.close();
      const lastSeq = hello.data.last_seq as number;
      // Pause the background worker; two processors take one event each; the one that started first commits last.
      await runtimeState().runner.stop();
      try {
        const a = await newItem('Lamb', true);
        const b = await newItem('Fish', true);
        const demandA = await createDemand('upperCook', [{ item_id: a.id, quantity: '1' }]);
        const demandB = await createDemand('upperCook', [{ item_id: b.id, quantity: '1' }]);
        // Only the two approval events are due; everything else waits.
        await admin.query(`UPDATE outbox_event SET next_attempt_at = clock_timestamp() + interval '1 hour' WHERE processed_at IS NULL
          AND NOT (event_type = 'requisition.approval_needed' AND entity_id = ANY($1::uuid[]))`, [[demandA.id, demandB.id]]);
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });
        let claimedA!: () => void;
        const claimed = new Promise<void>(r => { claimedA = r; });
        const slow = new NotificationEventProcessor(runtime, identityRepository, 'main', silentLog, {
          afterClaim: async () => { claimedA(); await gate; },
        });
        const fast = new NotificationEventProcessor(runtime2, identityRepository, 'main', silentLog);
        const slowRun = slow.processOne();
        await claimed;
        expect(await fast.processOne()).toBe(true);
        release();
        expect(await slowRun).toBe(true);
        const second = await openStream(users.manager2!.token, `v1:main:${lastSeq}`);
        await second.waitFor(e => e.event === 'notification' && e.data.entity_id === demandA.id);
        await second.waitFor(e => e.event === 'notification' && e.data.entity_id === demandB.id);
        await sleep(100);
        const seqs = second.received.filter(e => e.event === 'notification').map(e => Number(e.id!.split(':')[2]));
        expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
        expect(new Set(seqs).size).toBe(seqs.length);
        expect(seqs[0]).toBe(lastSeq + 1);
        expect(second.received.every(e => e.event !== 'reset')).toBe(true);
        // Only the caller's own rows, never another user's.
        for (const e of second.received.filter(x => x.event === 'notification')) {
          const owner = (await admin.query('SELECT recipient_user_id FROM notification WHERE id = $1', [e.data.id])).rows[0].recipient_user_id;
          expect(owner).toBe(users.manager2!.id);
        }
        second.close();
        // A Last-Event-ID of another node, or a gap over 200 changes, answers reset.
        const other = await openStream(users.manager2!.token, 'v1:cloud:5');
        await other.waitFor(e => e.event === 'reset');
        other.close();
      } finally {
        await admin.query(`UPDATE outbox_event SET next_attempt_at = clock_timestamp() WHERE processed_at IS NULL`);
        runtimeState().runner.start();
        await drained();
      }
    });

    it('no API response or stream message of a Kitchen login or a Store Keeper carries a balance or count figure', async () => {
      for (const who of ['upperCook', 'keeper', 'manager']) {
        const list = await call(who, 'GET', '/api/notifications?limit=100');
        expect(list.statusCode).toBe(200);
        expect(forbiddenKeys(list.json())).toEqual([]);
        for (const item of list.json().items) {
          const one = await call(who, 'GET', `/api/notifications/${item.id}`);
          expect(forbiddenKeys(one.json())).toEqual([]);
        }
        const stream = await openStream(users[who]!.token, 'v1:main:0');
        await sleep(150);
        stream.close();
        expect(forbiddenKeys(stream.received.map(e => e.data))).toEqual([]);
      }
      // Another user's notification answers 404.
      const managerRow = (await admin.query('SELECT id FROM notification WHERE recipient_user_id = $1 LIMIT 1', [users.manager!.id])).rows[0];
      expect((await call('keeper', 'GET', `/api/notifications/${managerRow.id}`)).json()).toMatchObject({ error: 'NOTIFICATION_NOT_FOUND' });
    });
  });

  describe('6. the worker with several processes', () => {
    it('two processors handle every event exactly once, one notification per recipient', async () => {
      await runtimeState().runner.stop();
      try {
        const made: string[] = [];
        for (let i = 0; i < 8; i += 1) made.push((await createDemand('upperCook', [{ item_id: (await newItem('Prawn', true)).id, quantity: '1' }])).id);
        const a = new NotificationEventProcessor(runtime, identityRepository, 'main', silentLog);
        const b = new NotificationEventProcessor(runtime2, identityRepository, 'main', silentLog);
        const drain = async (p: NotificationEventProcessor) => { let n = 0; while (await p.processOne()) n += 1; return n; };
        const [na, nb] = await Promise.all([drain(a), drain(b)]);
        expect(na + nb).toBeGreaterThanOrEqual(made.length);
        expect(na).toBeGreaterThan(0);
        expect(nb).toBeGreaterThan(0);
        for (const id of made) {
          for (const type of ['requisition.approval_needed']) {
            const rows = await notificationsOf(id, type);
            expect(rows.map(r => r.recipient_user_id).sort()).toEqual(idsOf('owner', 'owner2', 'manager', 'manager2'));
          }
          expect((await events(id)).every(e => e.processed_at !== null)).toBe(true);
        }
      } finally { runtimeState().runner.start(); }
    });

    it('killing a process mid-event leaves no partial notifications; another process then handles the event once', async () => {
      await runtimeState().runner.stop();
      try {
        const demand = await createDemand('upperCook', [{ item_id: (await newItem('Squid', true)).id, quantity: '1' }]);
        await admin.query(`UPDATE outbox_event SET next_attempt_at = clock_timestamp() + interval '1 hour' WHERE processed_at IS NULL AND entity_id <> $1`, [demand.id]);
        await admin.query(`UPDATE outbox_event SET next_attempt_at = clock_timestamp() + interval '1 hour' WHERE entity_id = $1 AND event_type <> 'requisition.approval_needed'`, [demand.id]);
        let killed!: () => void;
        const done = new Promise<void>(r => { killed = r; });
        let victimPid = 0;
        const victim = new NotificationEventProcessor(runtime2, identityRepository, 'main', silentLog, {
          afterClaim: async (_e: ClaimedEvent, client: PoolClient) => {
            victimPid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
            // Write one recipient's row by hand as if half-way through, then die.
            await client.query(`INSERT INTO notification_user_cursor (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [users.owner!.id]);
            killed();
            await client.query('SELECT pg_sleep(60)');
          },
        });
        const run = victim.processOne().catch(() => 'died');
        await done;
        await admin.query('SELECT pg_terminate_backend($1)', [victimPid]);
        expect(await run).toBe('died');
        expect(await notificationsOf(demand.id)).toHaveLength(0);
        const survivor = new NotificationEventProcessor(runtime, identityRepository, 'main', silentLog);
        expect(await survivor.processOne()).toBe(true);
        expect((await recipientsOf(demand.id, 'requisition.approval_needed'))).toEqual(idsOf('owner', 'owner2', 'manager', 'manager2'));
        expect((await events(demand.id, 'requisition.approval_needed'))[0].processed_at).not.toBeNull();
      } finally {
        await admin.query(`UPDATE outbox_event SET next_attempt_at = clock_timestamp() WHERE processed_at IS NULL`);
        runtimeState().runner.start();
        await drained();
      }
    });
  });

  describe('7/8. Approve / Reject from a notification', () => {
    /** `viaSetting`: the item needed no approval when the demand was made; switching it on makes the line wait (OQ-2). */
    async function approvalDemand(lines = 1, viaSetting = false) {
      const made = [];
      for (let i = 0; i < lines; i += 1) made.push({ item_id: (await newItem('Chicken', !viaSetting)).id, quantity: '2' });
      let demand = await createDemand('upperCook', made);
      if (viaSetting) {
        for (const line of made) await items.update(line.item_id, { needs_kitchen_approval: true }, users.owner!.ctx);
        demand = (await requisitions.get(demand.id, users.owner!.ctx))!;
      }
      await drained();
      const mine = async (who: string) => (await notificationsOf(demand.id, 'requisition.approval_needed')).find(n => n.recipient_user_id === users[who]!.id)!;
      return { demand, mine };
    }
    const approveAll = (who: string, demand: Requisition, notificationId?: string, channel = 'CENTRE') =>
      call(who, 'POST', `/api/inventory/requisitions/${demand.id}/decisions`,
        { lines: demand.lines.map(l => ({ line_id: l.id, decision: 'APPROVE', approved_quantity: l.requested_quantity })) },
        notificationId ? { 'x-notification-id': notificationId, 'x-notification-channel': channel } : {});
    const actionsOf = async (notificationId: string) =>
      (await admin.query('SELECT outcome, http_status, error_code, channel, action FROM notification_action WHERE notification_id = $1 ORDER BY occurred_at', [notificationId])).rows;

    it('one tap approves through the normal decisions API; a second tap and a second approver get ALREADY_DONE with who decided; each attempt is logged', async () => {
      const { demand, mine } = await approvalDemand(2);
      const managerRow = await mine('manager');
      const stream2 = await openStream(users.manager2!.token);
      await stream2.waitFor(e => e.event === 'hello');
      const first = await approveAll('manager', demand, managerRow.id, 'LIVE');
      expect(first.statusCode).toBe(200);
      const again = await approveAll('manager', demand, managerRow.id, 'LIVE');
      expect(again.statusCode).toBe(409);
      expect(again.json()).toMatchObject({ error: 'ALREADY_DECIDED' });
      expect(again.json().lines).toHaveLength(2);
      expect(again.json().lines[0]).toMatchObject({ decision: 'APPROVE', decided_by_name: 'Manager', approved_quantity: expect.any(String) });
      const other = await approveAll('manager2', demand, (await mine('manager2')).id);
      expect(other.json()).toMatchObject({ error: 'ALREADY_DECIDED' });
      await sleep(50);
      expect(await actionsOf(managerRow.id)).toEqual([
        { outcome: 'APPLIED', http_status: 200, error_code: null, channel: 'LIVE', action: 'APPROVE' },
        { outcome: 'ALREADY_DONE', http_status: 409, error_code: 'ALREADY_DECIDED', channel: 'LIVE', action: 'APPROVE' },
      ]);
      expect((await mine('manager')).acted_at).not.toBeNull();
      // Every other approver's notification shows the outcome within a second (resolve event, 8).
      const resolved = await stream2.waitFor(e => e.event === 'notification' && e.data.entity_id === demand.id && e.data.resolved_at !== null, 1000);
      expect(resolved.data).toMatchObject({ actions: [], resolution: { outcome: 'APPROVED', by_name: 'Manager' } });
      stream2.close();
      for (const who of ['owner', 'owner2', 'manager2']) expect((await mine(who)).resolution).toMatchObject({ outcome: 'APPROVED' });
    });

    it('two approvers tapping at the same moment: one approval, the other ALREADY_DECIDED; never a 5xx', async () => {
      const { demand, mine } = await approvalDemand(1);
      const answers = await Promise.all([approveAll('manager', demand, (await mine('manager')).id), approveAll('owner', demand, (await mine('owner')).id)]);
      expect(answers.map(a => a.statusCode).sort()).toEqual([200, 409]);
      expect(answers.find(a => a.statusCode === 409)!.json().error).toBe('ALREADY_DECIDED');
      expect(await count('stock_requisition_decision', 'stock_requisition_line_id = $1', [demand.lines[0]!.id])).toBe(1);
    });

    it('a user whose permission was removed gets 403 and no change (REFUSED); a foreign X-Notification-Id is ignored and does not affect the decision', async () => {
      const { demand, mine } = await approvalDemand(1);
      await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'requisition.approve', 'DENY', $2)`,
        [users.manager2!.id, users.owner!.id]);
      try {
        const row = await mine('manager2');
        const refused = await approveAll('manager2', demand, row.id);
        expect(refused.statusCode).toBe(403);
        await sleep(50);
        expect(await actionsOf(row.id)).toEqual([{ outcome: 'REFUSED', http_status: 403, error_code: 'FORBIDDEN', channel: 'CENTRE', action: 'APPROVE' }]);
        expect(await count('stock_requisition_decision', 'stock_requisition_line_id = $1', [demand.lines[0]!.id])).toBe(0);
        // Hidden now: the permission it needs is gone (2.4).
        expect((await call('manager2', 'GET', `/api/notifications/${row.id}`)).statusCode).toBe(404);
      } finally {
        await admin.query('DELETE FROM user_permission_override WHERE user_id = $1', [users.manager2!.id]);
      }
      const foreign = await mine('owner');
      const ok = await approveAll('manager', demand, foreign.id);
      expect(ok.statusCode).toBe(200);
      await sleep(50);
      expect(await actionsOf(foreign.id)).toEqual([]);
      const garbage = await approveAll('owner', (await approvalDemand(1)).demand, 'not-a-uuid');
      expect(garbage.statusCode).toBe(200);
    });

    it('the ALREADY_DONE mapping covers ALREADY_DECIDED, LINE_ALREADY_CLOSED, APPROVAL_NOT_NEEDED and REQUISITION_STATUS_CONFLICT', async () => {
      const cases: [string, (demand: Requisition) => Promise<unknown>][] = [
        ['ALREADY_DECIDED', d => requisitions.decide(d.id, { lines: [{ line_id: d.lines[0]!.id, decision: 'REJECT', reason: 'not today' }] }, users.owner!.ctx)],
        ['LINE_ALREADY_CLOSED', d => requisitions.closeLines(d.id, { lines: [{ line_id: d.lines[0]!.id, reason: 'not coming' }] }, users.keeper!.ctx)],
        ['APPROVAL_NOT_NEEDED', d => items.update(d.lines[0]!.item_id, { needs_kitchen_approval: false }, users.owner!.ctx)],
        ['REQUISITION_STATUS_CONFLICT', d => requisitions.cancel(d.id, 'made twice', users.upperCook!.ctx, false)],
      ];
      for (const [code, change] of cases) {
        // Two lines: the change touches the first one only, so the demand itself stays open (except for the status case).
        const { demand, mine } = await approvalDemand(code === 'REQUISITION_STATUS_CONFLICT' ? 1 : 2, code === 'APPROVAL_NOT_NEEDED');
        await change(demand);
        const row = await mine('manager');
        const answer = await approveAll('manager', demand, row.id);
        expect({ code, status: answer.statusCode, error: answer.json().error }).toEqual({ code, status: 409, error: code });
        await sleep(50);
        expect(await actionsOf(row.id)).toEqual([{ outcome: 'ALREADY_DONE', http_status: 409, error_code: code, channel: 'CENTRE', action: 'APPROVE' }]);
      }
    });
  });

  describe('7c. lock order under load (QA 2026-12-10: 40P01 between recordAction and the worker)', () => {
    it('100 times: recording an applied action while a worker resolves the same notification — no deadlock, no lost row, acted_at set', async () => {
      const { PgNotificationRepository } = await import('../../src/notifications/persistence/pg-notification-repository.js');
      const repo = new PgNotificationRepository(runtime);
      const item = await newItem('Stress Chicken', true, '1000');
      const demands: Requisition[] = [];
      for (let i = 0; i < 100; i += 1) demands.push(await createDemand('upperCook', [{ item_id: item.id, quantity: '1' }]));
      await drained(30000);
      const rowOf = new Map<string, string>();
      for (const n of (await admin.query(
        `SELECT id, entity_id FROM notification WHERE event_type = 'requisition.approval_needed' AND recipient_user_id = $1 AND entity_id = ANY($2::uuid[])`,
        [users.manager!.id, demands.map(d => d.id)],
      )).rows) rowOf.set(n.entity_id, n.id);
      expect(rowOf.size).toBe(100);
      // The background worker is paused. A dedicated worker, right after claiming the resolve event, already holds the
      // approvers' cursors (as it does a moment later anyway) when the action is recorded for the same notification;
      // then it goes on to lock the notification rows. With the old order (action row first, then the cursor) this
      // is the 40P01 cycle every time; with cursor-first the recording waits and then completes.
      await runtimeState().runner.stop();
      let recording: Promise<unknown> = Promise.resolve();
      let current: Requisition | null = null;
      const record = (demand: Requisition) => repo.recordAction({
        notificationId: rowOf.get(demand.id)!, userId: users.manager!.id, role: 'MANAGER', action: 'APPROVE', channel: 'LIVE',
        entityType: 'REQUISITION', entityId: demand.id, outcome: 'APPLIED', httpStatus: 200, errorCode: null,
      });
      const worker = new NotificationEventProcessor(runtime2, identityRepository, 'main', silentLog, {
        afterClaim: async (event, client) => {
          if (event.event_type !== 'requisition.approval_resolved' || !current || event.entity_id !== current.id) return;
          const holders = (await client.query(
            `SELECT DISTINCT recipient_user_id FROM notification WHERE entity_id = $1 AND resolved_at IS NULL`, [event.entity_id])).rows;
          await lockCursors(client, holders.map(h => h.recipient_user_id as string).sort());
          recording = record(current).then(() => 'ok', (error: { code?: string }) => error.code ?? String(error));
          await sleep(30);
        },
      });
      const failures: unknown[] = [];
      try {
        for (const demand of demands) {
          current = demand;
          await requisitions.decide(demand.id, { lines: [{ line_id: demand.lines[0]!.id, decision: 'APPROVE', approved_quantity: '1' }] }, users.manager!.ctx);
          while (await worker.processOne()) { /* the resolve event (and its retry after a deadlock) */ }
          const outcome = await recording;
          if (outcome !== 'ok') failures.push(outcome);
        }
      } finally {
        runtimeState().runner.start();
      }
      await drained(30000);
      expect(failures).toEqual([]);
      const ids = [...rowOf.values()];
      expect((await admin.query(
        `SELECT count(*) FILTER (WHERE a.outcome = 'APPLIED')::int AS applied, count(DISTINCT n.id) FILTER (WHERE n.acted_at IS NOT NULL)::int AS acted,
                count(DISTINCT n.id) FILTER (WHERE n.resolved_at IS NOT NULL)::int AS resolved
         FROM notification n LEFT JOIN notification_action a ON a.notification_id = n.id WHERE n.id = ANY($1::uuid[])`, [ids])).rows[0])
        .toEqual({ applied: 100, acted: 100, resolved: 100 });
    }, 180000);
  });

  describe('8a/8b. ordering by entity_seq and the S2 hooks', () => {
    it('need -> resolve -> need on one demand, processed in every order (and by two processes): the newest need is open at the end', async () => {
      const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0], null];
      await runtimeState().runner.stop();
      try {
        for (const order of orders) {
          // S2: a line made while the item needs no approval waits while the setting is on (OQ-2).
          const item = await newItem('Paneer', false);
          const demand = await createDemand('upperCook', [{ item_id: item.id, quantity: '1' }]);
          await items.update(item.id, { needs_kitchen_approval: true }, users.owner!.ctx);
          await items.update(item.id, { needs_kitchen_approval: false }, users.owner!.ctx);
          await items.update(item.id, { needs_kitchen_approval: true }, users.owner!.ctx);
          const seq = (await events(demand.id)).filter(e => e.event_type.startsWith('requisition.approval'));
          expect(seq.map(e => e.event_type)).toEqual(['requisition.approval_needed', 'requisition.approval_resolved', 'requisition.approval_needed']);
          await admin.query(`UPDATE outbox_event SET next_attempt_at = clock_timestamp() + interval '1 hour' WHERE processed_at IS NULL`);
          const a = new NotificationEventProcessor(runtime, identityRepository, 'main', silentLog);
          if (order) {
            for (const index of order) {
              await admin.query('UPDATE outbox_event SET next_attempt_at = clock_timestamp() WHERE id = $1', [seq[index]!.id]);
              expect(await a.processOne()).toBe(true);
            }
          } else {
            await admin.query('UPDATE outbox_event SET next_attempt_at = clock_timestamp() WHERE id = ANY($1::uuid[])', [seq.map(e => e.id)]);
            const b = new NotificationEventProcessor(runtime2, identityRepository, 'main', silentLog);
            const drain = async (p: NotificationEventProcessor) => { while (await p.processOne()) { /* next */ } };
            await Promise.all([drain(a), drain(b)]);
          }
          const rows = await notificationsOf(demand.id, 'requisition.approval_needed');
          const open = rows.filter(r => r.resolved_at === null);
          // Everyone holding requisition.approve except the Owner who changed the setting (the actor).
          expect({ order, open: open.length }).toEqual({ order, open: 3 });
          expect(open.every(r => Number(r.entity_seq) === seq[2]!.entity_seq)).toBe(true);
          expect(rows.filter(r => r.resolved_at !== null).every(r => Number(r.entity_seq) < seq[1]!.entity_seq)).toBe(true);
          const states = await events(demand.id);
          expect(states.find(e => e.id === seq[0]!.id)!.resolved_at).not.toBeNull();
          expect(states.find(e => e.id === seq[2]!.id)!.resolved_at).toBeNull();
        }
      } finally {
        await admin.query(`UPDATE outbox_event SET next_attempt_at = clock_timestamp() WHERE processed_at IS NULL`);
        runtimeState().runner.start();
        await drained();
      }
    });

    it('entity_seq is drawn under the demand lock: two concurrent decides number their events in commit order', async () => {
      const a = await newItem('Duck', true);
      const b = await newItem('Goose', true);
      const demand = await createDemand('upperCook', [{ item_id: a.id, quantity: '1' }, { item_id: b.id, quantity: '1' }]);
      const holder = await admin.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM stock_requisition WHERE id = $1 FOR UPDATE', [demand.id]);
        const one = requisitions.decide(demand.id, { lines: [{ line_id: demand.lines[0]!.id, decision: 'APPROVE' }] }, users.manager!.ctx);
        const two = requisitions.decide(demand.id, { lines: [{ line_id: demand.lines[1]!.id, decision: 'APPROVE' }] }, users.owner!.ctx);
        await sleep(100);
        await holder.query('COMMIT');
        await Promise.all([one, two]);
      } finally { holder.release(); }
      const approval = (await events(demand.id)).filter(e => e.event_type.startsWith('requisition.approval'));
      expect(approval.map(e => e.event_type)).toEqual(['requisition.approval_needed', 'requisition.approval_needed', 'requisition.approval_resolved']);
      expect(approval[1]!.facts.waiting_count).toBe(1);
      await drained();
      expect((await notificationsOf(demand.id, 'requisition.approval_needed')).filter(r => r.resolved_at === null)).toEqual([]);
    });

    it('Q-047: a transfer cancel that reopens a closed waiting line raises requisition.approval_needed', async () => {
      const item = await newItem('Cream', false);
      const demand = await createDemand('upperCook', [{ item_id: item.id, quantity: '10' }]);
      const sent = (await requisitions.send(demand.id, { from_location_id: place.store, lines: [{ line_id: demand.lines[0]!.id, quantity: '4' }] }, users.keeper!.ctx))!;
      await requisitions.closeLines(demand.id, { lines: [{ line_id: demand.lines[0]!.id, reason: 'rest not coming' }] }, users.keeper!.ctx);
      await items.update(item.id, { needs_kitchen_approval: true }, users.owner!.ctx);
      expect(await events(demand.id, 'requisition.approval_needed')).toHaveLength(0);
      await transfers.cancel(sent.transfer.id, 'wrong van', users.manager!.ctx);
      const raised = await events(demand.id, 'requisition.approval_needed');
      expect(raised).toHaveLength(1);
      expect(raised[0].dedupe_key).toBe(`req:${demand.id}:approval:transfer_cancel:${sent.transfer.id}`);
      expect(raised[0].facts.waiting_lines[0].line_id).toBe(demand.lines[0]!.id);
      await drained();
      // The Manager cancelled the transfer: not told.
      expect(await recipientsOf(demand.id, 'requisition.approval_needed')).toEqual(idsOf('owner', 'owner2', 'manager2'));
    });

    it('switching "Needs approval" off resolves demands left with no waiting line; a demand with another waiting line gets a new version', async () => {
      // x needs no approval when the demands are made, so its lines wait only while the setting is on (S2 OQ-2).
      const x = await newItem('Saffron', false);
      const y = await newItem('Cardamom', true);
      const only = await createDemand('upperCook', [{ item_id: x.id, quantity: '1' }]);
      const both = await createDemand('upperCook', [{ item_id: x.id, quantity: '1' }, { item_id: y.id, quantity: '1' }]);
      await items.update(x.id, { needs_kitchen_approval: true }, users.manager!.ctx);
      expect(await events(only.id, 'requisition.approval_needed')).toHaveLength(1);
      expect(await events(both.id, 'requisition.approval_needed')).toHaveLength(2);
      await drained();
      await items.update(x.id, { needs_kitchen_approval: false }, users.manager!.ctx);
      expect((await events(only.id, 'requisition.approval_resolved'))[0].facts.outcome).toBe('NOT_NEEDED');
      const again = await events(both.id, 'requisition.approval_needed');
      expect(again).toHaveLength(3);
      expect(again[2]!.facts.waiting_lines.map((l: { item_code: string }) => l.item_code)).toEqual([y.item_code]);
      await drained();
      expect((await notificationsOf(only.id, 'requisition.approval_needed')).every(r => r.resolution?.outcome === 'NOT_NEEDED')).toBe(true);
      // Collapse (9): the unread notification of `both` was updated in place.
      const ownerRows = (await notificationsOf(both.id, 'requisition.approval_needed')).filter(r => r.recipient_user_id === users.owner!.id);
      expect(ownerRows).toHaveLength(1);
      expect(ownerRows[0]).toMatchObject({ occurrences: 3, resolved_at: null });
    });

    it('the switch with 20 and 50 open demands stays a fast save (batched reads, ADR-0021 300 ms target) and raises one event per demand', async () => {
      const timings: string[] = [];
      for (const n of [20, 50]) {
        const item = await newItem('Yogurt', false, String(n + 10));
        const made: string[] = [];
        for (let i = 0; i < n; i += 1) made.push((await createDemand('upperCook', [{ item_id: item.id, quantity: '1' }])).id);
        const t0 = performance.now();
        await items.update(item.id, { needs_kitchen_approval: true }, users.owner!.ctx);
        const ms = performance.now() - t0;
        timings.push(`${n} demands: ${ms.toFixed(0)} ms`);
        if (n === 20) expect(ms).toBeLessThan(300);
        const raised = await admin.query(`SELECT count(DISTINCT entity_id)::int AS n FROM outbox_event WHERE event_type = 'requisition.approval_needed' AND entity_id = ANY($1::uuid[])`, [made]);
        expect(raised.rows[0].n).toBe(n);
      }
      process.stderr.write(`P1a item switch: ${timings.join(', ')}\n`);
      await drained(15_000);
    });

    it('the switch never waits long behind a lock: each lock wait is bounded and after three tries it answers ITEM_BUSY within seconds', async () => {
      const item = await newItem('Cheese', false);
      await createDemand('upperCook', [{ item_id: item.id, quantity: '1' }]);
      const holder = await admin.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM item_master WHERE id = $1 FOR UPDATE', [item.id]);
        const t0 = performance.now();
        await expect(items.update(item.id, { needs_kitchen_approval: true }, users.owner!.ctx)).rejects.toMatchObject({ status: 409, code: 'ITEM_BUSY' });
        const ms = performance.now() - t0;
        expect(ms).toBeGreaterThan(2500);
        expect(ms).toBeLessThan(6000);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
      expect((await items.update(item.id, { needs_kitchen_approval: true }, users.owner!.ctx))!.needs_kitchen_approval).toBe(true);
    });

    it('a demand create during the switch makes the item update retry; after three tries it answers 409 ITEM_BUSY, without deadlock', async () => {
      const item = await newItem('Butter', false);
      let creates = 0;
      const racing = new PgItemRepository(runtime, {
        beforeItemLock: async () => {
          creates += 1;
          await requisitions.create({ lines: [{ item_id: item.id, quantity: '1' }] }, users.upperCook!.ctx);
        },
      });
      await expect(racing.update(item.id, { needs_kitchen_approval: true }, users.owner!.ctx)).rejects.toMatchObject({ status: 409, code: 'ITEM_BUSY' });
      expect(creates).toBe(3);
      expect((await admin.query('SELECT needs_kitchen_approval FROM item_master WHERE id = $1', [item.id])).rows[0].needs_kitchen_approval).toBe(false);
      let once = 0;
      const retryOnce = new PgItemRepository(runtime, {
        beforeItemLock: async () => { if (once++ === 0) await requisitions.create({ lines: [{ item_id: item.id, quantity: '1' }] }, users.upperCook!.ctx); },
      });
      const updated = await retryOnce.update(item.id, { needs_kitchen_approval: true }, users.owner!.ctx);
      expect(updated!.needs_kitchen_approval).toBe(true);
      const demands = (await admin.query(`SELECT DISTINCT r.id FROM stock_requisition r JOIN stock_requisition_line l ON l.stock_requisition_id = r.id WHERE l.item_id = $1`, [item.id])).rows;
      expect(demands).toHaveLength(4);
      for (const d of demands) expect(await events(d.id, 'requisition.approval_needed')).toHaveLength(1);
      // Over the API too.
      const busy = new PgItemRepository(runtime, { beforeItemLock: async () => { await requisitions.create({ lines: [{ item_id: item.id, quantity: '1' }] }, users.upperCook!.ctx); } });
      await expect(busy.update(item.id, { needs_kitchen_approval: false }, users.owner!.ctx)).rejects.toMatchObject({ code: 'ITEM_BUSY' });
      await drained();
    });
  });

  describe('8c/9/10. database backstops', () => {
    let eventId = '';
    const insertNotification = (client: Pick<PoolClient, 'query'>, overrides: Record<string, unknown> = {}) => {
      const row = { id: randomUUID(), event_id: eventId, recipient_user_id: users.keeper!.id, home_node: 'main', branch_id: BRANCH,
        event_type: 'count.submitted', entity_type: 'COUNT', entity_id: randomUUID(), entity_seq: 1, required_permission: 'count.finalise',
        kind: 'ACTION', title: 'T', body: 'B', payload: '{}', link: '/stock/counts', change_seq: Math.floor(Math.random() * 1e12) + 1e6, ...overrides };
      const keys = Object.keys(row);
      return client.query(`INSERT INTO notification (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    };
    beforeAll(async () => { eventId = (await admin.query('SELECT id FROM outbox_event LIMIT 1')).rows[0].id; });

    it('links: //evil.example, /\\evil, https://…, "/a b" and javascript:… are refused by the CHECK and by zod', async () => {
      for (const link of ['//evil.example', '/\\evil', 'https://evil.example/', '/a b', 'javascript:alert(1)', '/x@y', '/a:b']) {
        await expect(insertNotification(admin, { link })).rejects.toThrow(/notification_link_check/);
        expect(linkSchema.safeParse(link).success).toBe(false);
      }
      expect(linkSchema.safeParse('/transfers?open=6f1c').success).toBe(true);
    });

    it('at most one open actionable notification per person, type and record (index)', async () => {
      const entity = randomUUID();
      const client = await admin.connect();
      try {
        await client.query('BEGIN');
        await insertNotification(client, { entity_id: entity });
        await expect(insertNotification(client, { entity_id: entity })).rejects.toThrow(/notification_one_open_action/);
      } finally { await client.query('ROLLBACK'); client.release(); }
    });

    it('notification_action rejects UPDATE / DELETE / TRUNCATE even for the schema owner; read_at, acted_at, resolved_at are set once', async () => {
      expect(await count('notification_action')).toBeGreaterThan(0);
      await expect(admin.query(`UPDATE notification_action SET outcome = 'APPLIED'`)).rejects.toThrow(/never deleted/);
      await expect(admin.query('DELETE FROM notification_action')).rejects.toThrow(/never deleted/);
      await expect(admin.query('TRUNCATE notification_action')).rejects.toThrow(/never deleted/);
      await expect(admin.query('DELETE FROM notification')).rejects.toThrow(/never deleted/);
      await expect(admin.query('DELETE FROM outbox_event')).rejects.toThrow(/never deleted/);
      const read = (await admin.query('SELECT id, change_seq FROM notification WHERE read_at IS NOT NULL LIMIT 1')).rows[0]
        ?? (await call('manager', 'POST', '/api/notifications/read', { all: true }), (await admin.query('SELECT id, change_seq FROM notification WHERE read_at IS NOT NULL LIMIT 1')).rows[0]);
      await expect(admin.query('UPDATE notification SET read_at = NULL, change_seq = change_seq + 1000000 WHERE id = $1', [read.id])).rejects.toThrow(/set once/);
      const acted = (await admin.query('SELECT id FROM notification WHERE acted_at IS NOT NULL LIMIT 1')).rows[0];
      await expect(admin.query('UPDATE notification SET acted_at = clock_timestamp(), change_seq = change_seq + 1000000 WHERE id = $1', [acted.id])).rejects.toThrow(/set once/);
      const resolvedRow = (await admin.query('SELECT id FROM notification WHERE resolved_at IS NOT NULL LIMIT 1')).rows[0];
      await expect(admin.query(`UPDATE notification SET title = 'changed', change_seq = change_seq + 1000000 WHERE id = $1`, [resolvedRow.id])).rejects.toThrow(/frozen/);
      await expect(admin.query('UPDATE notification SET change_seq = change_seq - 1 WHERE id = $1', [resolvedRow.id])).rejects.toThrow(/never goes down/);
      const open = (await admin.query('SELECT id FROM notification WHERE resolved_at IS NULL LIMIT 1')).rows[0];
      await expect(admin.query(`UPDATE notification SET title = 'silent' WHERE id = $1`, [open.id])).rejects.toThrow(/needs a new change_seq/);
      await expect(admin.query(`UPDATE outbox_event SET facts = '{}'::jsonb`)).rejects.toThrow(/fixed/);
      await expect(admin.query('UPDATE notification_user_cursor SET last_seq = 0')).rejects.toThrow(/only grows/);
    });

    it('the runtime role cannot change fixed notification columns or delete anything', async () => {
      await expect(runtime.query(`UPDATE notification SET link = '/x'`)).rejects.toThrow(/permission denied/);
      await expect(runtime.query('DELETE FROM notification_action')).rejects.toThrow(/permission denied/);
      await expect(runtime.query(`UPDATE outbox_event SET facts = '{}'::jsonb`)).rejects.toThrow(/permission denied/);
    });
  });

  describe('REST: list, read, delivered', () => {
    it('lists newest first with counts, filters by unread / action, pages with before_id; read sets read_at once and updates other devices', async () => {
      const all = await call('owner2', 'GET', '/api/notifications?limit=3');
      expect(all.statusCode).toBe(200);
      const body = all.json();
      expect(body).toMatchObject({ node: 'main', unread_count: expect.any(Number), action_count: expect.any(Number), last_seq: expect.any(Number) });
      expect(body.items).toHaveLength(3);
      const next = (await call('owner2', 'GET', `/api/notifications?limit=3&before_id=${body.items[2].id}`)).json();
      expect(next.items.map((i: { id: string }) => i.id)).not.toContain(body.items[2].id);
      const action = (await call('owner2', 'GET', '/api/notifications?filter=action')).json();
      expect(action.items.every((i: { kind: string; resolved_at: string | null }) => i.kind === 'ACTION' && i.resolved_at === null)).toBe(true);
      const stream = await openStream(users.owner2!.token);
      await stream.waitFor(e => e.event === 'hello');
      const target = body.items[0];
      const read = await call('owner2', 'POST', '/api/notifications/read', { ids: [target.id] });
      expect(read.statusCode).toBe(200);
      expect(read.json().unread_count).toBe(body.unread_count - (target.read_at ? 0 : 1));
      await stream.waitFor(e => e.event === 'notification' && e.data.id === target.id && e.data.read_at !== null, 1000);
      stream.close();
      const unread = (await call('owner2', 'GET', '/api/notifications?filter=unread&limit=100')).json();
      expect(unread.items.map((i: { id: string }) => i.id)).not.toContain(target.id);
      expect((await call('owner2', 'POST', '/api/notifications/read', { ids: [randomUUID()] })).statusCode).toBe(404);
      const allRead = await call('owner2', 'POST', '/api/notifications/read', { all: true });
      expect(allRead.json()).toEqual({ unread_count: 0 });
      expect((await call('owner2', 'POST', '/api/notifications/delivered', { ids: [target.id] })).statusCode).toBe(204);
      expect((await admin.query('SELECT live_delivered_at FROM notification WHERE id = $1', [target.id])).rows[0].live_delivered_at).not.toBeNull();
      expect((await call('owner2', 'GET', '/api/notifications?limit=0')).statusCode).toBe(400);
    });
  });

  describe('11. migration proof', () => {
    it('re-running the migration is a no-op', async () => {
      const result = await runAuthoritativeMigrate(connectionString, schema);
      expect(result.stdout).toMatch(/No migrations to run/);
    });

    it('upgrade from the previous head with data, Down refused while rows exist, clean Down when empty', async () => {
      const other = `notify_p1a_up_${suffix}`;
      const otherAdmin = new Pool({ connectionString, options: `-c search_path=${other}`, max: 2 });
      try {
        await otherAdmin.query(`CREATE SCHEMA ${other}`);
        const before = String(MIGRATIONS.indexOf(`${P1A_MIGRATION}.sql`));
        await runAuthoritativeMigrate(connectionString, other, before);
        await otherAdmin.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, $2, 'Old Store', 'STORE')`, [randomUUID(), BRANCH]);
        await runAuthoritativeMigrate(connectionString, other);
        expect(Number((await otherAdmin.query('SELECT count(*) FROM pgmigrations WHERE name = $1', [P1A_MIGRATION])).rows[0].count)).toBe(1);
        expect(Number((await otherAdmin.query('SELECT count(*) FROM stock_location')).rows[0].count)).toBe(1);
        // Clean Down while empty (later migrations, e.g. the perf batch-2 …0020, first), then Up again.
        await runAuthoritativeMigrateDownTo(connectionString, other, P1A_MIGRATION);
        await runAuthoritativeMigrateDown(connectionString, other);
        expect((await otherAdmin.query(`SELECT to_regclass('outbox_event') AS t`)).rows[0].t).toBeNull();
        await runAuthoritativeMigrate(connectionString, other);
        await otherAdmin.query(`INSERT INTO outbox_event (id, event_type, home_node, branch_id, entity_type, entity_id, facts, dedupe_key, entity_seq)
          VALUES ($1, 'count.submitted', 'main', $2, 'COUNT', $1, '{}', 'k', 1)`, [randomUUID(), BRANCH]);
        await runAuthoritativeMigrateDownTo(connectionString, other, P1A_MIGRATION);
        await expect(runAuthoritativeMigrateDown(connectionString, other)).rejects.toThrow(/outbox events or notifications exist/);
        expect(Number((await otherAdmin.query('SELECT count(*) FROM pgmigrations WHERE name = $1', [P1A_MIGRATION])).rows[0].count)).toBe(1);
      } finally {
        await otherAdmin.query(`DROP SCHEMA ${other} CASCADE`);
        await otherAdmin.end();
      }
      // This schema has data: Down refuses and changes nothing (after the later migrations roll back;
      // the live data rows of L1, newer, are cleared first so its own Down passes).
      await removeLiveDataRowsForDownTest(admin);
      await runAuthoritativeMigrateDownTo(connectionString, schema, P1A_MIGRATION);
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/outbox events or notifications exist/);
      expect(await count('pgmigrations', 'name = $1', [P1A_MIGRATION])).toBe(1);
      // RCP-1 (rcp-1-prd-0-contract.md 13.2 item 18, RP-18): every later migration is rolled back one CLI process at a time.
    }, 180_000);
  });
});
