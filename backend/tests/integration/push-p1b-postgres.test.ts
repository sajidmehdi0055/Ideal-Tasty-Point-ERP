import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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
import { PushActionService } from '../../src/notifications/application/push-actions.js';
import type { PushTransport } from '../../src/notifications/application/push-sender.js';
import type { PushConfig } from '../../src/notifications/push/config.js';
import { decryptPayload } from '../../src/notifications/push/encrypt.js';
import { PushActionLimiter } from '../../src/notifications/push/rate-limit.js';
import { generateVapidKeys, verifyVapidToken } from '../../src/notifications/push/vapid.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { withTransaction } from '../../src/inventory/persistence/transaction.js';
import { appendOutboxEvent } from '../../src/platform/outbox/outbox-writer.js';

/** POS-5 (pos-5-contract.md 4.1): a Manager also holds the three POS-5 approve codes (APPROVER_CODES); denied where a test needs one approver code alone. */
const POS5_APPROVE_DENIED = ['pos.discount.approve', 'pos.cancel.approve', 'pos.refund.approve'].map(code => ({ code, effect: 'DENY' as const }));
const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const BRANCH = 'branch-main';
const PASSWORD = 'push-p1b-password-1';
const STUB_HOST = 'push.stub.test';
const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A browser's push subscription, with the private key the local push-service stub decrypts with. */
interface Device { endpoint: string; keys: { p256dh: string; auth: string }; privateKey: Buffer; auth: Buffer }
function newDevice(host = STUB_HOST): Device {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    endpoint: `https://${host}/send/${randomUUID()}`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
    privateKey: ecdh.getPrivateKey(), auth,
  };
}

interface Pushed { url: string; headers: Record<string, string>; payload: Record<string, unknown> | null; status: number }

describe('P1b phone push, lock-screen Approve and approval phones (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `push_p1b_${suffix}`;
  const role = `push_p1b_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 6 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 20 });
  const identityRepository = new PgIdentityRepository(runtime);
  const items = new PgItemRepository(runtime);
  const locations = new PgStockLocationRepository(runtime);
  const stock = new PgStockRepository(runtime);
  const requisitions = new PgRequisitionRepository(runtime);
  let skewMs = 0;
  const config: IdentityConfig = {
    jwtSecret: 'p1b-integration-secret-0123456789abcdefghijklmnop', passwordMinLength: 8, lockoutThreshold: 50, lockoutMinutes: 15,
    accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
  };
  const vapid = generateVapidKeys();
  const pushConfig: PushConfig = {
    enabled: true, vapid, subject: 'mailto:owner@example.com', hosts: [STUB_HOST, 'web.push.apple.com'], tokenMinutes: 15,
    delaySeconds: 0, ratePerMinute: 20, invalidPer10Minutes: 10,
  };

  // The local push-service stub (test configuration only): decrypts with the device keys, answers per endpoint.
  const devices = new Map<string, Device>();
  const pushed: Pushed[] = [];
  const replies = new Map<string, number[]>();
  const transport: PushTransport = async (url, init) => {
    const device = devices.get(url);
    const body = Buffer.from(init.body as Uint8Array);
    let payload: Record<string, unknown> | null = null;
    if (device) payload = JSON.parse(decryptPayload(body, device.privateKey, device.auth).toString('utf8')) as Record<string, unknown>;
    const status = replies.get(url)?.shift() ?? 201;
    pushed.push({ url, headers: init.headers as Record<string, string>, payload, status });
    expect(init.redirect).toBe('error');
    return new Response(null, { status, headers: status === 429 ? { 'retry-after': '7' } : {} });
  };

  const makeApp = (push: PushConfig, worker = false) => buildApp({
    repository: items, uomRepository: new PgUomRepository(runtime), brandRepository: new PgBrandRepository(runtime),
    packVariantRepository: new PgPackVariantRepository(runtime), supplierRepository: new PgSupplierRepository(runtime),
    purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: locations,
    stockRepository: stock, goodsReceiptRepository: new PgGoodsReceiptRepository(runtime),
    purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: new PgStockTransferRepository(runtime),
    requisitionRepository: requisitions, stockCountRepository: new PgStockCountRepository(runtime),
    identity: { repository: identityRepository, config, clock: () => new Date(Date.now() + skewMs) },
    notifications: {
      pool: runtime, directory: identityRepository, node: 'main', worker,
      stream: { recheckMs: 60_000, pollMs: 30_000, pingMs: 5000 },
      push: { config: push, transport },
    },
  });
  const app = makeApp(pushConfig);
  const appOff = makeApp({ ...pushConfig, enabled: false, vapid: null });
  const rt = () => notificationRuntimeOf(app)!;
  let baseUrl = '';

  const place = { store: '', upper: '' };
  interface Login { token: string; cookie: string; sessionId: string }
  interface User { id: string; username: string; ctx: AuthContext; login: Login }
  const users: Record<string, User> = {};

  async function contextOf(id: string): Promise<AuthContext> {
    const user = (await admin.query('SELECT id, role, branch_id, kitchen_location_id, custom_role_id FROM app_user WHERE id = $1', [id])).rows[0];
    const grants = await identityRepository.findPermissionGrants(user);
    return {
      userId: user.id, role: user.role, branchId: user.branch_id, kitchenLocationId: user.kitchen_location_id,
      permissions: new Set(effectivePermissions(user.role, grants.rolePermissions, grants.overrides)),
    };
  }
  async function login(username: string): Promise<Login> {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: PASSWORD } });
    expect(response.statusCode).toBe(200);
    const cookie = String(response.headers['set-cookie']).split(';')[0]!;
    const token = response.json().access_token as string;
    const sid = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()).sid as string;
    return { token, cookie, sessionId: sid };
  }
  async function addUser(key: string, userRole: string, kitchen: string | null = null) {
    const id = randomUUID();
    const username = `${key.toLowerCase()}.${suffix.slice(0, 6)}`;
    await admin.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, kitchen_location_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, $7, false)`,
      [id, username, key, userRole, BRANCH, kitchen, await hashPassword(PASSWORD)],
    );
    users[key] = { id, username, ctx: await contextOf(id), login: await login(username) };
    return users[key]!;
  }
  const as = (login: Login, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object, extra: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${login.token}`, ...extra }, ...(payload ? { payload } : {}) });

  async function subscribe(login: Login, device: Device, extra: Record<string, unknown> = {}) {
    devices.set(device.endpoint, device);
    return as(login, 'POST', '/api/notifications/push/subscriptions', { endpoint: device.endpoint, keys: device.keys, ...extra });
  }
  async function approvalItem() {
    const item = await items.create({ item_name: uniq('Mutton'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand',
      needs_kitchen_approval: true }, users.Owner!.ctx);
    await stock.createOpening({ item_id: item.id, location_id: place.store, quantity: '100' }, users.Owner!.ctx);
    return item;
  }
  /** A Kitchen demand that needs approval, processed by the worker into notifications (and queued pushes). */
  async function demandNeedingApproval(lines = 2): Promise<Requisition> {
    const made = [];
    for (let i = 0; i < lines; i += 1) made.push(await approvalItem());
    const demand = (await requisitions.create({ lines: made.map(item => ({ item_id: item.id, quantity: '3' })) }, users.Cook!.ctx))!;
    while (await rt().processor.processOne()) { /* drain */ }
    return demand;
  }
  async function sendAll() {
    let n = 0;
    while (await rt().pushSender!.processOne()) n += 1;
    return n;
  }
  const pushesTo = (device: Device) => pushed.filter(p => p.url === device.endpoint);
  const redeem = (token: string, endpoint: string, ip = '10.1.1.1') =>
    app.inject({ method: 'POST', url: '/api/notifications/push-actions', payload: { token, endpoint }, remoteAddress: ip });
  const one = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows[0];
  async function asSchemaOwnerBypass(work: (client: PoolClient) => Promise<void>) {
    const client = await admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await work(client);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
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
    await addUser('Manager', 'MANAGER');
    await addUser('Manager2', 'MANAGER');
    await addUser('Keeper', 'STORE_KEEPER');
    await addUser('Cook', 'KITCHEN', place.upper);
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });
  afterEach(() => { skewMs = 0; });
  afterAll(async () => {
    await app.close();
    await appOff.close();
    await runtime.end();
    await admin.end();
  });

  describe('subscriptions', () => {
    it('config; the allow-list refuses non-https, other ports, userinfo, IP literals and look-alike hosts; the DB CHECK is the backstop', async () => {
      const login = users.Keeper!.login;
      expect((await as(login, 'GET', '/api/notifications/push/config')).json()).toEqual({ enabled: true, public_key: vapid.publicKey });
      const keys = newDevice().keys;
      for (const endpoint of [
        `http://${STUB_HOST}/x`, `https://${STUB_HOST}:8443/x`, `https://${STUB_HOST}@10.0.0.5/x`, 'https://10.0.0.5/x', 'https://[::1]/x',
        'https://evilpush.stub.test/x', 'https://fcm.googleapis.com/x',
      ]) {
        const response = await as(login, 'POST', '/api/notifications/push/subscriptions', { endpoint, keys });
        expect({ endpoint, status: response.statusCode, error: response.json().error }).toEqual({ endpoint, status: 400, error: 'PUSH_ENDPOINT_NOT_ALLOWED' });
      }
      // The database refuses '@' and ':' in the authority even if the API were bypassed.
      for (const endpoint of [`https://${STUB_HOST}@10.0.0.5/x`, `https://${STUB_HOST}:8443/x`]) {
        await expect(admin.query(
          `INSERT INTO push_subscription (id, user_id, session_id, endpoint, p256dh, auth_secret) VALUES ($1, $2, $3, $4, $5, $6)`,
          [randomUUID(), users.Keeper!.id, login.sessionId, endpoint, keys.p256dh, keys.auth],
        )).rejects.toThrow(/check constraint/);
      }
      // Push off: config says so, subscribing answers 503.
      const off = await appOff.inject({ method: 'GET', url: '/api/notifications/push/config', headers: { authorization: `Bearer ${login.token}` } });
      expect(off.json()).toEqual({ enabled: false, public_key: null });
      const refused = await appOff.inject({ method: 'POST', url: '/api/notifications/push/subscriptions', headers: { authorization: `Bearer ${login.token}` },
        payload: { endpoint: newDevice().endpoint, keys } });
      expect(refused.json().error).toBe('PUSH_NOT_CONFIGURED');
    });

    it('201 then 200 for the same device (moved to the newer login); another user on the same endpoint disables the first (REPLACED)', async () => {
      const device = newDevice();
      const first = await subscribe(users.Keeper!.login, device, { device_label: "Asad's phone" });
      expect(first.statusCode).toBe(201);
      expect(first.json()).toMatchObject({ device_label: "Asad's phone", endpoint_host: STUB_HOST, lock_screen_ack: false, this_device: true });
      expect(JSON.stringify(first.json())).not.toContain(device.keys.auth);
      const again = await subscribe(users.Keeper!.login, device);
      expect(again.statusCode).toBe(200);
      expect(again.json().id).toBe(first.json().id);
      const taken = await subscribe(users.Manager2!.login, device);
      expect(taken.statusCode).toBe(201);
      expect(await one('SELECT disabled_reason FROM push_subscription WHERE id = $1', [first.json().id])).toEqual({ disabled_reason: 'REPLACED' });
      const mine = await as(users.Manager2!.login, 'GET', '/api/notifications/push/subscriptions');
      expect(mine.json().map((d: { id: string }) => d.id)).toContain(taken.json().id);
      expect((await as(users.Manager2!.login, 'POST', `/api/notifications/push/subscriptions/${taken.json().id}/disable`)).statusCode).toBe(200);
      expect(await one('SELECT disabled_reason FROM push_subscription WHERE id = $1', [taken.json().id])).toEqual({ disabled_reason: 'USER_TURNED_OFF' });
    });
  });

  describe('delivery', () => {
    it('a notification is pushed once per device: VAPID verifies, TTL / Urgency / Topic set, short lock-screen text; a token only with the tick', async () => {
      const ticked = newDevice();
      const plain = newDevice();
      const manager = await login(users.Manager!.username);
      const manager2 = await login(users.Manager2!.username);
      expect((await subscribe(manager, ticked, { lock_screen_ack: true, device_label: "Bilal's phone" })).json()).toMatchObject({
        lock_screen_ack: true, lock_screen_approve: true, approval_phone_eligible: true,
      });
      expect((await subscribe(manager2, plain)).json().lock_screen_approve).toBe(false);
      const demand = await demandNeedingApproval();
      expect(await sendAll()).toBeGreaterThanOrEqual(2);
      const [toTicked] = pushesTo(ticked);
      const [toPlain] = pushesTo(plain);
      expect(toTicked!.headers).toMatchObject({ TTL: '14400', Urgency: 'high', 'Content-Encoding': 'aes128gcm' });
      expect(toTicked!.headers.Topic).toMatch(/^[A-Za-z0-9_-]{22}$/);
      const [, t, k] = /^vapid t=(\S+), k=(\S+)$/.exec(toTicked!.headers.Authorization!)!;
      expect(k).toBe(vapid.publicKey);
      const claims = verifyVapidToken(t!, vapid.publicKey)!;
      expect(claims).toMatchObject({ aud: `https://${STUB_HOST}`, sub: 'mailto:owner@example.com' });
      expect(claims.exp - Date.now() / 1000).toBeLessThanOrEqual(12 * 3600 + 5);
      // Short text (owner NQ-4): number, kitchen and count; no item names or quantities.
      expect(toTicked!.payload).toMatchObject({ kind: 'ACTION', title: 'Approval needed', actions: ['APPROVE', 'REJECT'] });
      expect(String(toTicked!.payload!.body)).toMatch(new RegExp(`^${demand.requisition_number} .+: 2 items need approval$`));
      expect(JSON.stringify(toTicked!.payload)).not.toMatch(/Mutton|requested_quantity|\b3\b/);
      expect(toTicked!.payload!.action_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(toPlain!.payload!.action_token).toBeUndefined();
      // Only the hash is stored.
      const stored = await admin.query('SELECT encode(token_hash, \'hex\') AS h FROM notification_action_token');
      expect(JSON.stringify(stored.rows)).not.toContain(String(toTicked!.payload!.action_token));
      expect(await one(`SELECT count(*)::int AS n FROM push_delivery WHERE status = 'SENT'`)).toMatchObject({ n: expect.any(Number) });
    });

    it('send-time re-check applies the Kitchen scope: a Kitchen approver moved to another kitchen before the push is due gets nothing', async () => {
      const otherKitchen = (await locations.create({ name: uniq('Lower Kitchen'), location_type: 'KITCHEN' }, users.Owner!.ctx)).id;
      const chef = await addUser('Chef', 'KITCHEN', place.upper);
      const granted = await as(users.Owner!.login, 'PUT', `/api/users/${chef.id}/permissions`, { overrides: [{ code: 'requisition.approve', effect: 'GRANT' }] });
      expect(granted.statusCode).toBe(200);
      const device = newDevice();
      expect((await subscribe(chef.login, device)).statusCode).toBe(201);
      // In scope: pushed.
      await demandNeedingApproval(1);
      await sendAll();
      expect(pushesTo(device)).toHaveLength(1);
      // Queued while in scope, moved to another kitchen before sending: skipped.
      await demandNeedingApproval(1);
      await admin.query('UPDATE app_user SET kitchen_location_id = $2 WHERE id = $1', [chef.id, otherKitchen]);
      await sendAll();
      expect(pushesTo(device)).toHaveLength(1);
      expect(await one(`SELECT d.status FROM push_delivery d JOIN push_subscription s ON s.id = d.subscription_id
        WHERE s.endpoint = $1 ORDER BY d.created_at DESC LIMIT 1`, [device.endpoint])).toEqual({ status: 'SKIPPED' });
      await as(users.Owner!.login, 'PUT', `/api/users/${chef.id}/permissions`, { overrides: [] });
    });

    it('410 disables the device (GONE); 429 / 500 retry with back-off; a live confirmation or a resolve skips the push', async () => {
      const gone = newDevice();
      const flaky = newDevice();
      await subscribe(await login(users.Manager!.username), gone);
      await subscribe(await login(users.Manager2!.username), flaky);
      replies.set(gone.endpoint, [410]);
      replies.set(flaky.endpoint, [429]);
      await demandNeedingApproval(1);
      await sendAll();
      expect(await one('SELECT disabled_reason FROM push_subscription WHERE endpoint = $1', [gone.endpoint])).toEqual({ disabled_reason: 'GONE' });
      const retry = await one(`SELECT d.status, d.attempts, d.http_status, d.next_attempt_at > clock_timestamp() + interval '5 seconds' AS later
        FROM push_delivery d JOIN push_subscription s ON s.id = d.subscription_id WHERE s.endpoint = $1`, [flaky.endpoint]);
      expect(retry).toEqual({ status: 'PENDING', attempts: 1, http_status: 429, later: true });
      await admin.query(`UPDATE push_delivery d SET next_attempt_at = clock_timestamp() FROM push_subscription s
        WHERE s.id = d.subscription_id AND s.endpoint = $1`, [flaky.endpoint]);
      replies.set(flaky.endpoint, [500, 201]);
      await sendAll();
      await admin.query(`UPDATE push_delivery d SET next_attempt_at = clock_timestamp() FROM push_subscription s
        WHERE s.id = d.subscription_id AND s.endpoint = $1`, [flaky.endpoint]);
      await sendAll();
      expect(await one(`SELECT d.status, d.attempts FROM push_delivery d JOIN push_subscription s ON s.id = d.subscription_id
        WHERE s.endpoint = $1`, [flaky.endpoint])).toEqual({ status: 'SENT', attempts: 3 });

      // A visible app confirms the live notification before the push is due: no push.
      const quiet = newDevice();
      const manager = await login(users.Manager!.username);
      await subscribe(manager, quiet);
      const before = pushesTo(quiet).length;
      await demandNeedingApproval(1);
      const latest = (await as(manager, 'GET', '/api/notifications?filter=action')).json().items[0];
      expect((await as(manager, 'POST', '/api/notifications/delivered', { ids: [latest.id] })).statusCode).toBe(204);
      await sendAll();
      expect(pushesTo(quiet).length).toBe(before);
      expect(await one(`SELECT d.status FROM push_delivery d JOIN push_subscription s ON s.id = d.subscription_id
        WHERE s.endpoint = $1 ORDER BY d.created_at DESC LIMIT 1`, [quiet.endpoint])).toEqual({ status: 'SKIPPED' });
    });
  });

  describe('lock-screen Approve', () => {
    async function tokenFor(device: Device): Promise<{ token: string; demand: Requisition }> {
      const demand = await demandNeedingApproval();
      await sendAll();
      const payload = pushesTo(device).at(-1)!.payload!;
      expect(payload.action_token).toBeTruthy();
      return { token: String(payload.action_token), demand };
    }

    it('approves exactly the stored lines with the approver\'s own context, audited with the device; a replay answers the same', async () => {
      const device = newDevice();
      const manager = await login(users.Manager!.username);
      await subscribe(manager, device, { lock_screen_ack: true, device_label: "Bilal's phone" });
      const { token, demand } = await tokenFor(device);
      const first = await redeem(token, device.endpoint);
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ outcome: 'APPLIED', requisition_number: demand.requisition_number });
      const decisions = await admin.query(`SELECT d.decision, d.approved_quantity::text AS q, d.decided_by FROM stock_requisition_decision d
        JOIN stock_requisition_line l ON l.id = d.stock_requisition_line_id WHERE l.stock_requisition_id = $1`, [demand.id]);
      expect(decisions.rows).toHaveLength(2);
      expect(decisions.rows.every(r => r.decision === 'APPROVE' && Number(r.q) === 3 && r.decided_by === users.Manager!.id)).toBe(true);
      const audit = await one(`SELECT after_data->'via' AS via FROM stock_requisition_audit WHERE stock_requisition_id = $1 AND action = 'DECIDE'`, [demand.id]);
      expect(audit.via).toMatchObject({ channel: 'LOCK_SCREEN', device_label: "Bilal's phone" });
      const detail = (await as(users.Owner!.login, 'GET', `/api/inventory/requisitions/${demand.id}`)).json();
      expect(detail.lines.map((l: { decided_via: unknown }) => l.decided_via)).toEqual([
        { channel: 'LOCK_SCREEN', device_label: "Bilal's phone" }, { channel: 'LOCK_SCREEN', device_label: "Bilal's phone" }]);
      // Linked by the decision's own id; the device name only for users.manage (Owner), not for a Store Keeper.
      const linked = await one(`SELECT (SELECT array_agg(d.id ORDER BY d.id) FROM stock_requisition_decision d JOIN stock_requisition_line l ON l.id = d.stock_requisition_line_id
          WHERE l.stock_requisition_id = $1) = (SELECT array_agg(x ORDER BY x) FROM notification_action na, unnest(na.decision_ids) x WHERE na.entity_id = $1) AS same`, [demand.id]);
      expect(linked).toEqual({ same: true });
      const forKeeper = (await as(await login(users.Keeper!.username), 'GET', `/api/inventory/requisitions/${demand.id}`)).json();
      expect(forKeeper.lines.map((l: { decided_via: unknown }) => l.decided_via)).toEqual([
        { channel: 'LOCK_SCREEN', device_label: null }, { channel: 'LOCK_SCREEN', device_label: null }]);
      // A later decision by the same person on a normal screen is not labelled.
      const plain = await demandNeedingApproval(1);
      await requisitions.decide(plain.id, { lines: [{ line_id: plain.lines[0]!.id, decision: 'APPROVE' }] } as never, users.Manager!.ctx);
      expect((await as(users.Owner!.login, 'GET', `/api/inventory/requisitions/${plain.id}`)).json().lines[0].decided_via).toBeNull();
      const action = await one(`SELECT channel, outcome, device_label, session_id, subscription_id FROM notification_action WHERE entity_id = $1`, [demand.id]);
      expect(action).toMatchObject({ channel: 'LOCK_SCREEN', outcome: 'APPLIED', device_label: "Bilal's phone", session_id: manager.sessionId });
      const replay = await redeem(token, device.endpoint);
      expect([replay.statusCode, replay.json()]).toEqual([200, first.json()]);
      expect((await admin.query('SELECT 1 FROM stock_requisition_decision d JOIN stock_requisition_line l ON l.id = d.stock_requisition_line_id WHERE l.stock_requisition_id = $1', [demand.id])).rowCount).toBe(2);
      // The token is not a login: it opens nothing else.
      expect((await app.inject({ method: 'GET', url: '/api/notifications', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
    });

    it('two tokens of two approvers redeemed at the same moment: one APPLIED, one ALREADY_DONE, never a 5xx; one token twice: one decision', async () => {
      const a = newDevice();
      const b = newDevice();
      await subscribe(await login(users.Manager!.username), a, { lock_screen_ack: true });
      await subscribe(await login(users.Owner!.username), b, { lock_screen_ack: true });
      const demand = await demandNeedingApproval();
      await sendAll();
      const ta = String(pushesTo(a).at(-1)!.payload!.action_token);
      const tb = String(pushesTo(b).at(-1)!.payload!.action_token);
      const [ra, rb, ra2] = await Promise.all([redeem(ta, a.endpoint, '10.2.0.1'), redeem(tb, b.endpoint, '10.2.0.2'), redeem(ta, a.endpoint, '10.2.0.3')]);
      expect([ra, rb, ra2].every(r => r.statusCode === 200)).toBe(true);
      expect([ra.json().outcome, rb.json().outcome].sort()).toEqual(['ALREADY_DONE', 'APPLIED']);
      expect(ra2.json()).toEqual(ra.json());
      expect((await admin.query('SELECT 1 FROM stock_requisition_decision d JOIN stock_requisition_line l ON l.id = d.stock_requisition_line_id WHERE l.stock_requisition_id = $1', [demand.id])).rowCount).toBe(2);
    });

    it('refused, with nothing decided: expired, another device, session ended, approve blocked, notification changed', async () => {
      const device = newDevice();
      let manager = await login(users.Manager!.username);
      await subscribe(manager, device, { lock_screen_ack: true });
      const decidedCount = async (id: string) => (await admin.query('SELECT 1 FROM stock_requisition_decision d JOIN stock_requisition_line l ON l.id = d.stock_requisition_line_id WHERE l.stock_requisition_id = $1', [id])).rowCount;

      let { token, demand } = await tokenFor(device);
      await asSchemaOwnerBypass(c => c.query(`UPDATE notification_action_token SET expires_at = created_at + interval '1 millisecond' WHERE token_hash = sha256($1::bytea)`, [Buffer.from(token)]).then(() => undefined));
      let answer = await redeem(token, device.endpoint);
      expect([answer.statusCode, answer.json().error]).toEqual([410, 'ACTION_TOKEN_EXPIRED']);
      expect(await decidedCount(demand.id)).toBe(0);

      ({ token, demand } = await tokenFor(device));
      answer = await redeem(token, newDevice().endpoint);
      expect([answer.statusCode, answer.json().error]).toEqual([403, 'ACTION_TOKEN_DEVICE_MISMATCH']);
      // A wrong-device attempt is audited but does not use the token up: the right phone still approves.
      expect(await one('SELECT used_at FROM notification_action_token WHERE token_hash = sha256($1::bytea)', [Buffer.from(token)])).toEqual({ used_at: null });
      expect((await redeem(token, device.endpoint)).json().outcome).toBe('APPLIED');

      ({ token, demand } = await tokenFor(device));
      await as(users.Owner!.login, 'POST', `/api/users/${users.Manager!.id}/sessions/${manager.sessionId}/revoke`);
      answer = await redeem(token, device.endpoint);
      // After End session the right phone is told to log in (the session is checked before the device).
      expect([answer.statusCode, answer.json().error, answer.json().message]).toEqual([401, 'SESSION_ENDED', 'Log in on this phone to approve']);
      expect(await decidedCount(demand.id)).toBe(0);

      manager = await login(users.Manager!.username);
      await subscribe(manager, device, { lock_screen_ack: true });
      ({ token, demand } = await tokenFor(device));
      await asSchemaOwnerBypass(c => c.query(`UPDATE user_session SET idle_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1`, [manager.sessionId]).then(() => undefined));
      answer = await redeem(token, device.endpoint);
      expect([answer.statusCode, answer.json().error]).toEqual([401, 'SESSION_ENDED']);

      manager = await login(users.Manager!.username);
      await subscribe(manager, device, { lock_screen_ack: true });
      ({ token, demand } = await tokenFor(device));
      const block = await as(users.Owner!.login, 'PUT', `/api/users/${users.Manager!.id}/permissions`, { overrides: [{ code: 'requisition.approve', effect: 'DENY' }] });
      expect(block.statusCode).toBe(200);
      answer = await redeem(token, device.endpoint);
      expect([answer.statusCode, answer.json().outcome]).toEqual([403, 'REFUSED']);
      expect(await decidedCount(demand.id)).toBe(0);
      await as(users.Owner!.login, 'PUT', `/api/users/${users.Manager!.id}/permissions`, { overrides: [] });

      ({ token, demand } = await tokenFor(device));
      await as(manager, 'POST', '/api/notifications/read', { ids: [(await as(manager, 'GET', '/api/notifications?filter=action')).json().items[0].id] });
      answer = await redeem(token, device.endpoint);
      expect([answer.statusCode, answer.json().error]).toEqual([409, 'NOTIFICATION_CHANGED']);
      expect(await decidedCount(demand.id)).toBe(0);
      const audited = await admin.query(`SELECT error_code FROM notification_action WHERE channel = 'LOCK_SCREEN' AND outcome = 'REFUSED'`);
      expect(audited.rows.map(r => r.error_code)).toEqual(expect.arrayContaining(['ACTION_TOKEN_EXPIRED', 'ACTION_TOKEN_DEVICE_MISMATCH', 'SESSION_ENDED', 'NOTIFICATION_CHANGED']));
    });

    it('a lease lost after sending re-sends with a NEW token: the old one answers ACTION_TOKEN_REPLACED, never two live tokens', async () => {
      const device = newDevice();
      await subscribe(await login(users.Manager!.username), device, { lock_screen_ack: true });
      const { token: first, demand } = await tokenFor(device);
      // The process "crashed" after sending, before recording: the delivery is still PENDING with an old lease.
      const delivery = await one(`SELECT d.id FROM push_delivery d JOIN push_subscription s ON s.id = d.subscription_id
        WHERE s.endpoint = $1 ORDER BY d.created_at DESC LIMIT 1`, [device.endpoint]);
      await asSchemaOwnerBypass(c => c.query(`UPDATE push_delivery SET status = 'PENDING', lease_until = clock_timestamp() - interval '1 second', next_attempt_at = clock_timestamp() WHERE id = $1`, [delivery.id]).then(() => undefined));
      await sendAll();
      const second = String(pushesTo(device).at(-1)!.payload!.action_token);
      expect(second).not.toBe(first);
      expect(pushesTo(device).at(-1)!.headers.Topic).toBe(pushesTo(device).at(-2)!.headers.Topic);
      expect(await one(`SELECT count(*)::int AS n FROM notification_action_token WHERE push_delivery_id = $1 AND used_at IS NULL`, [delivery.id])).toEqual({ n: 1 });
      const old = await redeem(first, device.endpoint);
      expect([old.statusCode, old.json().error]).toEqual([409, 'ACTION_TOKEN_REPLACED']);
      expect((await redeem(second, device.endpoint)).json().outcome).toBe('APPLIED');
      // After an APPLIED token the delivery is not sent again.
      await asSchemaOwnerBypass(c => c.query(`UPDATE push_delivery SET status = 'PENDING', lease_until = NULL, next_attempt_at = clock_timestamp() WHERE id = $1`, [delivery.id]).then(() => undefined));
      const before = pushesTo(device).length;
      await sendAll();
      expect(pushesTo(device).length).toBe(before);
      expect(await one('SELECT status FROM push_delivery WHERE id = $1', [delivery.id])).toEqual({ status: 'SKIPPED' });
      void demand;
    });

    it('one waiting line reads "1 item needs approval"', async () => {
      const device = newDevice();
      await subscribe(await login(users.Owner!.username), device);
      const demand = await demandNeedingApproval(1);
      await sendAll();
      expect(String(pushesTo(device).at(-1)!.payload!.body)).toMatch(new RegExp(`^${demand.requisition_number} .+: 1 item needs approval$`));
    });

    it('no token on a device without the tick, for more than 10 lines, on iOS, or when the login ended before sending', async () => {
      const apple = newDevice('web.push.apple.com');
      await subscribe(await login(users.Manager!.username), apple, { lock_screen_ack: true });
      await demandNeedingApproval(1);
      await sendAll();
      expect(pushesTo(apple).at(-1)!.payload!.action_token).toBeUndefined();
      expect(pushesTo(apple).at(-1)!.payload!.actions).toEqual(['APPROVE', 'REJECT']);
      const device = newDevice();
      const manager = await login(users.Manager2!.username);
      await subscribe(manager, device, { lock_screen_ack: true });
      await demandNeedingApproval(11);
      await sendAll();
      expect(pushesTo(device).at(-1)!.payload!.action_token).toBeUndefined();
      await asSchemaOwnerBypass(c => c.query(`UPDATE user_session SET idle_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1`, [manager.sessionId]).then(() => undefined));
      await demandNeedingApproval(1);
      await sendAll();
      expect(pushesTo(device).at(-1)!.payload!.action_token).toBeUndefined();
    });

    it('a database error inside the savepoint: 23505 maps to ALREADY_DONE; 40P01 retries once, twice answers 503 with the token unused', async () => {
      const device = newDevice();
      await subscribe(await login(users.Manager!.username), device, { lock_screen_ack: true });
      const raise = (code: string) => withTransaction(runtime, c => c.query(`DO $$ BEGIN RAISE EXCEPTION 'forced' USING ERRCODE = '${code}'; END $$`));
      const serviceWith = (failures: string[]) => new PushActionService(runtime, new PushActionLimiter(1000, 1000), async () => ({ ok: true, context: users.Manager!.ctx }),
        async (id, body, context, via) => {
          const code = failures.shift();
          if (code) await raise(code);
          return requisitions.decide(id, body as never, context, via);
        });
      const decided = async (id: string) => (await admin.query('SELECT 1 FROM stock_requisition_decision d JOIN stock_requisition_line l ON l.id = d.stock_requisition_line_id WHERE l.stock_requisition_id = $1', [id])).rowCount;

      let { token, demand } = await tokenFor(device);
      let answer = await serviceWith(['23505']).redeem('10.3.0.1', { token, endpoint: device.endpoint });
      expect([answer.status, answer.body.outcome]).toEqual([200, 'ALREADY_DONE']);
      expect(await decided(demand.id)).toBe(0);
      expect(await one('SELECT outcome FROM notification_action_token WHERE token_hash = sha256($1::bytea)', [Buffer.from(token)])).toEqual({ outcome: 'ALREADY_DONE' });

      ({ token, demand } = await tokenFor(device));
      answer = await serviceWith(['40P01']).redeem('10.3.0.1', { token, endpoint: device.endpoint });
      expect([answer.status, answer.body.outcome]).toEqual([200, 'APPLIED']);
      expect(await decided(demand.id)).toBe(2);

      ({ token, demand } = await tokenFor(device));
      answer = await serviceWith(['40001', '40P01']).redeem('10.3.0.1', { token, endpoint: device.endpoint });
      expect([answer.status, answer.body.error]).toEqual([503, 'PUSH_ACTION_RETRY']);
      expect(await one('SELECT used_at FROM notification_action_token WHERE token_hash = sha256($1::bytea)', [Buffer.from(token)])).toEqual({ used_at: null });
      expect(await decided(demand.id)).toBe(0);
      expect((await redeem(token, device.endpoint, '10.3.0.2')).json().outcome).toBe('APPLIED');
    });

    it('rate limit: request 21 in a minute gets 429 with Retry-After and touches no token; 10 unknown tokens block the IP; another IP is unaffected', async () => {
      const device = newDevice();
      await subscribe(await login(users.Owner!.username), device, { lock_screen_ack: true });
      const { token } = await tokenFor(device);
      const bogus = randomBytes(32).toString('base64url');
      for (let i = 0; i < 20; i += 1) await redeem(bogus, device.endpoint, '10.9.9.1');
      const limited = await redeem(token, device.endpoint, '10.9.9.1');
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error).toBe('PUSH_ACTION_RATE_LIMITED');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      expect(await one('SELECT used_at FROM notification_action_token WHERE token_hash = sha256($1::bytea)', [Buffer.from(token)])).toEqual({ used_at: null });
      for (let i = 0; i < 10; i += 1) await redeem(randomBytes(32).toString('base64url'), device.endpoint, '10.9.9.2');
      expect((await redeem(token, device.endpoint, '10.9.9.2')).statusCode).toBe(429);
      expect((await redeem(token, device.endpoint, '10.9.9.3')).json().outcome).toBe('APPLIED');
    });
  });

  describe('approval-phone session (ADR-0014 update)', () => {
    const approvalPhone = (login: Login) => app.inject({ method: 'POST', url: '/api/auth/session/approval-phone',
      headers: { authorization: `Bearer ${login.token}`, cookie: login.cookie } });

    it('granted only to an Owner / Manager with requisition.approve and a ticked device on THIS login; cookie Max-Age covers 7 days', async () => {
      const keeper = await login(users.Keeper!.username);
      await subscribe(keeper, newDevice(), { lock_screen_ack: true });
      expect((await approvalPhone(keeper)).json().error).toBe('APPROVAL_PHONE_NOT_ELIGIBLE');
      const manager = await login(users.Manager!.username);
      expect((await approvalPhone(manager)).json().error).toBe('APPROVAL_PHONE_NOT_ELIGIBLE');
      const device = newDevice();
      const sub = (await subscribe(manager, device)).json();
      expect((await approvalPhone(manager)).json().error).toBe('APPROVAL_PHONE_NOT_ELIGIBLE');
      const other = await login(users.Manager!.username);
      const mismatch = await app.inject({ method: 'POST', url: '/api/auth/session/approval-phone', headers: { authorization: `Bearer ${manager.token}`, cookie: other.cookie } });
      expect([mismatch.statusCode, mismatch.json().error]).toEqual([403, 'SESSION_MISMATCH']);
      await as(manager, 'POST', `/api/notifications/push/subscriptions/${sub.id}/lock-screen-ack`, { ack: true });
      const granted = await approvalPhone(manager);
      expect(granted.statusCode).toBe(200);
      expect(granted.json().session_class).toBe('APPROVAL_PHONE');
      const maxAge = Number(/Max-Age=(\d+)/.exec(String(granted.headers['set-cookie']))![1]);
      expect(maxAge).toBeGreaterThan(6.9 * 86400);
      const row = await one(`SELECT session_class, absolute_expires_at - created_at AS life FROM user_session WHERE id = $1`, [manager.sessionId]);
      expect(row.session_class).toBe('APPROVAL_PHONE');
      expect(await one(`SELECT count(*)::int AS n FROM identity_audit WHERE event_type = 'APPROVAL_PHONE_STARTED' AND details->>'session_id' = $1`, [manager.sessionId])).toEqual({ n: 1 });
    });

    it('survives 11 hours idle, ends after 12; ends 7 days after login; refresh rotation and reuse detection unchanged', async () => {
      skewMs = 0;
      const manager = await login(users.Manager2!.username);
      const sub = (await subscribe(manager, newDevice(), { lock_screen_ack: true })).json();
      const granted = await approvalPhone(manager);
      expect(granted.statusCode).toBe(200);
      const cookie = String(granted.headers['set-cookie']).split(';')[0]!;
      skewMs = 11 * 3600_000;
      const refreshed = await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie } });
      expect(refreshed.statusCode).toBe(200);
      const cookie2 = String(refreshed.headers['set-cookie']).split(';')[0]!;
      // The old cookie after the grace: reuse, the whole session ends.
      skewMs += 31_000;
      expect((await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie } })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: cookie2 } })).statusCode).toBe(401);
      expect(await one('SELECT revoked_reason FROM user_session WHERE id = $1', [manager.sessionId])).toEqual({ revoked_reason: 'REFRESH_REUSE' });
      void sub;
      // 12 hours idle: over.
      skewMs = 0;
      const idle = await login(users.Manager2!.username);
      await subscribe(idle, newDevice(), { lock_screen_ack: true });
      const g2 = await approvalPhone(idle);
      const idleCookie = String(g2.headers['set-cookie']).split(';')[0]!;
      skewMs = 12 * 3600_000 + 60_000;
      expect((await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: idleCookie } })).statusCode).toBe(401);
      // 7 days after login, even if used every few hours.
      skewMs = 0;
      const week = await login(users.Manager2!.username);
      await subscribe(week, newDevice(), { lock_screen_ack: true });
      let weekCookie = String((await approvalPhone(week)).headers['set-cookie']).split(';')[0]!;
      for (let hours = 10; hours <= 7 * 24 - 10; hours += 10) {
        skewMs = hours * 3600_000;
        const r = await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: weekCookie } });
        expect(r.statusCode).toBe(200);
        weekCookie = String(r.headers['set-cookie']).split(';')[0]!;
      }
      skewMs = 7 * 24 * 3600_000 + 60_000;
      expect((await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: weekCookie } })).statusCode).toBe(401);
      skewMs = 0;
    });

    it('falls back in the same transaction (audited with the reason): tick removed, device off, device moved, role changed, approve blocked; per-use backstop', async () => {
      const reasons = async (sessionId: string) => (await admin.query(
        `SELECT details->>'reason' AS r FROM identity_audit WHERE event_type = 'APPROVAL_PHONE_ENDED' AND details->>'session_id' = $1`, [sessionId])).rows.map(r => r.r);
      const grantFor = async (key: string) => {
        const l = await login(users[key]!.username);
        const device = newDevice();
        const sub = (await subscribe(l, device, { lock_screen_ack: true })).json();
        const granted = await approvalPhone(l);
        expect(granted.statusCode).toBe(200);
        return { l, sub, device, cookie: String(granted.headers['set-cookie']).split(';')[0]! };
      };
      let g = await grantFor('Manager');
      await as(g.l, 'POST', `/api/notifications/push/subscriptions/${g.sub.id}/lock-screen-ack`, { ack: false });
      expect(await reasons(g.l.sessionId)).toEqual(['ACK_REMOVED']);
      expect(await one('SELECT session_class FROM user_session WHERE id = $1', [g.l.sessionId])).toEqual({ session_class: 'STANDARD' });

      g = await grantFor('Manager');
      await as(g.l, 'POST', `/api/notifications/push/subscriptions/${g.sub.id}/disable`);
      expect(await reasons(g.l.sessionId)).toEqual(['SUBSCRIPTION_DISABLED']);

      g = await grantFor('Manager');
      const newer = await login(users.Manager!.username);
      await subscribe(newer, g.device);
      expect(await reasons(g.l.sessionId)).toEqual(['DEVICE_MOVED']);

      g = await grantFor('Manager');
      // POS-3 (ADR-0014 update 2026-12-11): a Manager also holds pos.credit.approve (and, POS-5, the three POS-5 approve codes);
      // removing the other approver codes keeps the phone ...
      await as(users.Owner!.login, 'PUT', `/api/users/${users.Manager!.id}/permissions`, { overrides: [{ code: 'requisition.approve', effect: 'DENY' }, ...POS5_APPROVE_DENIED] });
      expect(await reasons(g.l.sessionId)).toEqual([]);
      expect(await one('SELECT session_class FROM user_session WHERE id = $1', [g.l.sessionId])).toEqual({ session_class: 'APPROVAL_PHONE' });
      // ... removing every one ends it.
      await as(users.Owner!.login, 'PUT', `/api/users/${users.Manager!.id}/permissions`, { overrides: [
        { code: 'requisition.approve', effect: 'DENY' }, { code: 'pos.credit.approve', effect: 'DENY' }, ...POS5_APPROVE_DENIED] });
      expect(await reasons(g.l.sessionId)).toEqual(['PERMISSION_CHANGED']);
      await as(users.Owner!.login, 'PUT', `/api/users/${users.Manager!.id}/permissions`, { overrides: [] });

      g = await grantFor('Manager2');
      await as(users.Owner!.login, 'PATCH', `/api/users/${users.Manager2!.id}`, { role: 'STORE_KEEPER' });
      expect(await reasons(g.l.sessionId)).toEqual(['ROLE_CHANGED']);
      await as(users.Owner!.login, 'PATCH', `/api/users/${users.Manager2!.id}`, { role: 'MANAGER' });

      // Backstop: the device's tick removed behind the app's back; the next use falls back and is judged by the 30-minute rule.
      g = await grantFor('Manager');
      await admin.query('UPDATE push_subscription SET lock_screen_ack_at = NULL WHERE id = $1', [g.sub.id]);
      skewMs = 45 * 60_000;
      expect((await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: g.cookie } })).statusCode).toBe(401);
      expect(await reasons(g.l.sessionId)).toEqual(['NOT_ELIGIBLE_AT_USE']);
      skewMs = 0;
      // Within the standard rule the same backstop keeps the login working, now as a standard session.
      g = await grantFor('Manager');
      await admin.query('UPDATE push_subscription SET lock_screen_ack_at = NULL WHERE id = $1', [g.sub.id]);
      skewMs = 2 * 60_000;
      expect((await as(g.l, 'GET', '/api/notifications')).statusCode).toBe(200);
      expect(await reasons(g.l.sessionId)).toEqual(['NOT_ELIGIBLE_AT_USE']);
      expect(await one('SELECT session_class FROM user_session WHERE id = $1', [g.l.sessionId])).toEqual({ session_class: 'STANDARD' });
      skewMs = 0;
    });

    it('POS-3 (4.1, review MINOR-4, re-review MINOR-B): a credit-only approver gets the tick and the approval phone, never lock-screen Approve; blocking his code ends the phone; the role matrix too', async () => {
      const credit = await addUser('CreditOnly', 'MANAGER');
      await as(users.Owner!.login, 'PUT', `/api/users/${credit.id}/permissions`, { overrides: [{ code: 'requisition.approve', effect: 'DENY' }, ...POS5_APPROVE_DENIED] });
      const l = await login(credit.username);
      const device = (await subscribe(l, newDevice(), { lock_screen_ack: true })).json();
      expect(device).toMatchObject({ lock_screen_ack: true, approval_phone_eligible: true, lock_screen_approve: false });
      const listed = (await as(l, 'GET', '/api/notifications/push/subscriptions')).json();
      expect(JSON.stringify(listed)).toContain('"lock_screen_approve":false');
      const granted = await approvalPhone(l);
      expect([granted.statusCode, granted.json().session_class]).toEqual([200, 'APPROVAL_PHONE']);
      await as(users.Owner!.login, 'PUT', `/api/users/${credit.id}/permissions`, { overrides: [
        { code: 'requisition.approve', effect: 'DENY' }, { code: 'pos.credit.approve', effect: 'DENY' }, ...POS5_APPROVE_DENIED] });
      const ended = (await admin.query(`SELECT details->>'reason' AS r FROM identity_audit WHERE event_type = 'APPROVAL_PHONE_ENDED' AND details->>'session_id' = $1`,
        [l.sessionId])).rows.map(r => r.r);
      expect(ended).toEqual(['PERMISSION_CHANGED']);
      // Without any approver code the tick is refused.
      const none = await login(credit.username);
      const sub = (await subscribe(none, newDevice())).json();
      expect((await as(none, 'POST', `/api/notifications/push/subscriptions/${sub.id}/lock-screen-ack`, { ack: true })).statusCode).toBe(403);
      // The role matrix: removing pos.credit.approve from MANAGER re-checks every phone; a Manager holding requisition.approve keeps his.
      await as(users.Owner!.login, 'PUT', `/api/users/${credit.id}/permissions`, { overrides: [{ code: 'requisition.approve', effect: 'DENY' }, ...POS5_APPROVE_DENIED] });
      const again = await login(credit.username);
      await subscribe(again, newDevice(), { lock_screen_ack: true });
      expect((await approvalPhone(again)).statusCode).toBe(200);
      const keeper = await login(users.Manager2!.username);
      await subscribe(keeper, newDevice(), { lock_screen_ack: true });
      expect((await approvalPhone(keeper)).statusCode).toBe(200);
      const matrix = (await as(users.Owner!.login, 'GET', '/api/permissions')).json().roles.MANAGER as string[];
      await as(users.Owner!.login, 'PUT', '/api/permissions/roles/MANAGER', { permissions: matrix.filter(code => code !== 'pos.credit.approve') });
      expect(await one('SELECT session_class FROM user_session WHERE id = $1', [again.sessionId])).toEqual({ session_class: 'STANDARD' });
      expect(await one('SELECT session_class FROM user_session WHERE id = $1', [keeper.sessionId])).toEqual({ session_class: 'APPROVAL_PHONE' });
      await as(users.Owner!.login, 'PUT', '/api/permissions/roles/MANAGER', { permissions: matrix });
      // No per-user override of a POS-3 code may stay: the migration proof below rolls POS-3 back.
      await as(users.Owner!.login, 'PUT', `/api/users/${credit.id}/permissions`, { overrides: [] });
    });

    it('the database guard refuses raising the absolute life outside the grant, beyond 7 days or idle beyond 12 h, and a Store Keeper', async () => {
      const keeper = await login(users.Keeper!.username);
      await expect(admin.query(`UPDATE user_session SET absolute_expires_at = absolute_expires_at + interval '1 hour' WHERE id = $1`, [keeper.sessionId]))
        .rejects.toThrow(/may only go down/);
      await expect(admin.query(`UPDATE user_session SET session_class = 'APPROVAL_PHONE', class_changed_at = clock_timestamp() WHERE id = $1`, [keeper.sessionId]))
        .rejects.toThrow(/Only an Owner or Manager/);
      const manager = await login(users.Manager!.username);
      await expect(admin.query(`UPDATE user_session SET session_class = 'APPROVAL_PHONE', class_changed_at = clock_timestamp(),
        absolute_expires_at = created_at + interval '8 days' WHERE id = $1`, [manager.sessionId])).rejects.toThrow(/at most 7 days/);
      await expect(admin.query(`UPDATE user_session SET session_class = 'APPROVAL_PHONE', class_changed_at = clock_timestamp(),
        absolute_expires_at = created_at + interval '7 days', idle_expires_at = last_used_at + interval '13 hours' WHERE id = $1`, [manager.sessionId]))
        .rejects.toThrow(/12 hours/);
    });
  });

  describe('shutdown', () => {
    it('closing the app (SIGTERM, or the local server\'s STOP_FILE) stops the push delivery loop with the worker', async () => {
      const running = makeApp(pushConfig, true);
      await running.ready();
      const state = notificationRuntimeOf(running)!;
      expect([state.runner.isRunning, state.pushSender!.isRunning]).toEqual([true, true]);
      await running.close();
      expect([state.runner.isRunning, state.pushSender!.isRunning]).toEqual([false, false]);
      // Push off: there is no loop to stop.
      expect(notificationRuntimeOf(appOff)!.pushSender?.isRunning ?? false).toBe(false);
    });
  });

  describe('migration proof', () => {
    it('re-run is a no-op; Down refuses while push or approval-phone data exists, and changes nothing', async () => {
      expect((await runAuthoritativeMigrate(connectionString, schema)).stdout).toMatch(/No migrations to run/);
      // Mahir 7.4 part 2: earlier tests let logins run out and sign in again, so some are marked EXPIRED and that
      // migration's Down refuses (as it must). This test data is relabelled so that the push Down can be reached.
      await asSchemaOwnerBypass(c => c.query(`UPDATE user_session SET revoked_reason = 'LOGOUT' WHERE revoked_reason = 'EXPIRED'`).then(() => undefined));
      // Later migrations (POS-1, …) hold no data here: roll them back so the push Down is the one tested.
      await runAuthoritativeMigrateDownTo(connectionString, schema, '202612110030_platform_push');
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of phone push refused/);
      expect(await one(`SELECT to_regclass('push_subscription') IS NOT NULL AS t`)).toEqual({ t: true });
      expect(await one(`SELECT count(*)::int AS n FROM pgmigrations WHERE name IN ('202612110020_identity_approval_phone_session', '202612110030_platform_push')`))
        .toEqual({ n: 2 });
      // Back to the head for the tests that follow: the app targets the latest schema (POS-2 added app_user.pos_department_id);
      // the re-created POS tables get the runtime grants again.
      await runAuthoritativeMigrate(connectionString, schema);
      await applyRuntimeGrants(admin, role, schema);
    }, 120_000);

    // Steps every later migration down and up again, one CLI call each: longer than the 15 s default as migrations are added (Mahir 10.1).
    it('a clean Down of push when empty; the session part refuses with an audit row of a new type; Up again', async () => {
      const other = `push_p1b_down_${suffix}`;
      const otherAdmin = new Pool({ connectionString, options: `-c search_path=${other}`, max: 2 });
      try {
        await otherAdmin.query(`CREATE SCHEMA ${other}`);
        await runAuthoritativeMigrate(connectionString, other);
        await runAuthoritativeMigrateDownTo(connectionString, other, '202612110030_platform_push');
        await runAuthoritativeMigrateDown(connectionString, other);
        expect((await otherAdmin.query(`SELECT to_regclass('push_subscription') AS t`)).rows[0].t).toBeNull();
        // The identity part refuses while an audit row of a new type exists (append-only, so it stays refused).
        await otherAdmin.query(`INSERT INTO identity_audit (id, event_type, ip) VALUES ($1, 'SESSION_REVOKED', '127.0.0.1')`, [randomUUID()]);
        await expect(runAuthoritativeMigrateDown(connectionString, other)).rejects.toThrow(/Rollback of approval-phone sessions refused/);
        expect((await otherAdmin.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'session_class'`, [other])).rows[0].n)
          .toBe(1);
        await runAuthoritativeMigrate(connectionString, other);
        expect((await otherAdmin.query(`SELECT to_regclass('push_subscription') AS t`)).rows[0].t).not.toBeNull();
      } finally {
        await otherAdmin.query(`DROP SCHEMA ${other} CASCADE`);
        await otherAdmin.end();
      }
    }, 120_000);
  });

  describe('Owner "end session" and security events', () => {
    it('ends one device: 401 next, its stream closes within 1 s, its device disabled, other logins untouched; audited; 403 / 404', async () => {
      const phone = await login(users.Manager!.username);
      const desk = await login(users.Manager!.username);
      const device = newDevice();
      await subscribe(phone, device);
      const list = await as(users.Owner!.login, 'GET', `/api/users/${users.Manager!.id}/sessions`);
      const listed = list.json().find((s: { id: string }) => s.id === phone.sessionId);
      expect(listed).toMatchObject({ session_class: 'STANDARD', push_on: true });
      expect(JSON.stringify(list.json())).not.toMatch(/hash|token/i);
      const controller = new AbortController();
      const stream = await fetch(`${baseUrl}/api/notifications/stream`, { headers: { authorization: `Bearer ${phone.token}` }, signal: controller.signal });
      const reader = stream.body!.getReader();
      let text = '';
      const reading = (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; text += new TextDecoder().decode(value); } })().catch(() => undefined);
      while (!text.includes('event: hello')) await sleep(5);
      const t0 = performance.now();
      expect((await as(users.Keeper!.login, 'POST', `/api/users/${users.Manager!.id}/sessions/${phone.sessionId}/revoke`)).statusCode).toBe(403);
      expect((await as(users.Owner!.login, 'POST', `/api/users/${users.Owner!.id}/sessions/${phone.sessionId}/revoke`)).statusCode).toBe(404);
      expect((await as(users.Owner!.login, 'POST', `/api/users/${users.Manager!.id}/sessions/${phone.sessionId}/revoke`)).statusCode).toBe(204);
      while (!text.includes('event: revoked') && performance.now() - t0 < 1500) await sleep(5);
      expect(text).toContain('event: revoked');
      expect(performance.now() - t0).toBeLessThan(1000);
      controller.abort();
      await reading;
      expect((await as(phone, 'GET', '/api/notifications')).statusCode).toBe(401);
      expect((await as(desk, 'GET', '/api/notifications')).statusCode).toBe(200);
      expect(await one('SELECT disabled_reason FROM push_subscription WHERE endpoint = $1', [device.endpoint])).toEqual({ disabled_reason: 'SESSIONS_REVOKED' });
      expect(await one(`SELECT count(*)::int AS n FROM identity_audit WHERE event_type = 'SESSION_REVOKED' AND details->>'session_id' = $1`, [phone.sessionId])).toEqual({ n: 1 });
      expect((await as(users.Owner!.login, 'POST', `/api/users/${users.Manager!.id}/sessions/${phone.sessionId}/revoke`)).statusCode).toBe(404);
    });

    it('a login that idle-expired but whose device still gets alerts is listed (login_expired) and can be ended; one without a device is not listed', async () => {
      const withDevice = await login(users.Keeper!.username);
      const bare = await login(users.Keeper!.username);
      const device = newDevice();
      await subscribe(withDevice, device);
      await asSchemaOwnerBypass(c => c.query(`UPDATE user_session SET idle_expires_at = clock_timestamp() - interval '1 second' WHERE id = ANY($1)`,
        [[withDevice.sessionId, bare.sessionId]]).then(() => undefined));
      const listed = (await as(users.Owner!.login, 'GET', `/api/users/${users.Keeper!.id}/sessions`)).json() as { id: string; login_expired: boolean; push_on: boolean }[];
      expect(listed.find(s => s.id === withDevice.sessionId)).toMatchObject({ login_expired: true, push_on: true });
      expect(listed.find(s => s.id === bare.sessionId)).toBeUndefined();
      expect((await as(users.Owner!.login, 'POST', `/api/users/${users.Keeper!.id}/sessions/${withDevice.sessionId}/revoke`)).statusCode).toBe(204);
      expect(await one('SELECT disabled_reason FROM push_subscription WHERE endpoint = $1', [device.endpoint])).toEqual({ disabled_reason: 'SESSIONS_REVOKED' });
      const after = (await as(users.Owner!.login, 'GET', `/api/users/${users.Keeper!.id}/sessions`)).json() as { id: string }[];
      expect(after.find(s => s.id === withDevice.sessionId)).toBeUndefined();
    });

    it('logout disables the device (LOGGED_OUT); password reset and revoke-all disable every device of the user', async () => {
      const l = await login(users.Keeper!.username);
      const device = newDevice();
      await subscribe(l, device);
      await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: `Bearer ${l.token}`, cookie: l.cookie } });
      expect(await one('SELECT disabled_reason FROM push_subscription WHERE endpoint = $1', [device.endpoint])).toEqual({ disabled_reason: 'LOGGED_OUT' });
      const a = newDevice();
      const b = newDevice();
      await subscribe(await login(users.Keeper!.username), a);
      await subscribe(await login(users.Keeper!.username), b);
      await as(users.Owner!.login, 'POST', `/api/users/${users.Keeper!.id}/revoke-sessions`);
      expect((await admin.query('SELECT disabled_reason FROM push_subscription WHERE endpoint = ANY($1)', [[a.endpoint, b.endpoint]])).rows.map(r => r.disabled_reason))
        .toEqual(['SESSIONS_REVOKED', 'SESSIONS_REVOKED']);
      const c = newDevice();
      await subscribe(await login(users.Keeper!.username), c);
      await as(users.Owner!.login, 'POST', `/api/users/${users.Keeper!.id}/reset-password`, { temporary_password: 'temporary-password-1' });
      expect(await one('SELECT disabled_reason FROM push_subscription WHERE endpoint = $1', [c.endpoint])).toEqual({ disabled_reason: 'PASSWORD_RESET' });
    });
  });

  describe('POS-3 credit approval push (after the migration proof: it leaves a POS_CREDIT_REQUEST event, which POS-3\'s Down refuses)', () => {
    it('POS-3 review M-2: a credit approval is pushed without an action token, even to a ticked device; a token row of entity POS_CREDIT_REQUEST is refused by the database', async () => {
      const manager = await login(users.Manager2!.username);
      const device = newDevice();
      expect((await subscribe(manager, device, { lock_screen_ack: true })).json().lock_screen_approve).toBe(true);
      const requestId = randomUUID();
      await withTransaction(runtime, client => appendOutboxEvent(client, {
        eventType: 'pos.credit_approval_needed', branchId: BRANCH, entityType: 'POS_CREDIT_REQUEST', entityId: requestId, locationId: null,
        facts: {
          request_id: requestId, request_number: 12, customer_name: 'Ali Traders', order_number: 1043, token_no: 23, table_name: null, counter_name: 'POS 2',
          requested_by_name: 'Cashier One', bill_total: '1700.00', credit_amount: '1700.00', outstanding_before: '600.00', advance_before: '0.00',
          credit_limit: '1000.00', over_by: '1300.00', note: null,
        },
        dedupeKey: `pcr:${requestId}:needed`, actorId: users.Owner!.id,
      }));
      while (await rt().processor.processOne()) { /* drain */ }
      await sendAll();
      const push = pushesTo(device).find(p => p.payload?.title === 'Credit approval needed');
      expect(push!.payload).toMatchObject({ kind: 'ACTION', title: 'Credit approval needed', body: 'CR-12 at POS 2' });
      expect(push!.payload!.action_token).toBeUndefined();
      expect(JSON.stringify(push!.payload)).not.toMatch(/1700|Ali Traders/);
      expect(await one(`SELECT count(*)::int AS n FROM notification_action_token t JOIN notification n ON n.id = t.notification_id
                        WHERE n.entity_type = 'POS_CREDIT_REQUEST'`)).toEqual({ n: 0 });
      const notification = await one(`SELECT id, change_seq FROM notification WHERE entity_id = $1 AND recipient_user_id = $2`, [requestId, users.Manager2!.id]);
      const delivery = await one('SELECT id, subscription_id FROM push_delivery WHERE notification_id = $1', [notification.id]);
      const session = await one('SELECT session_id FROM push_subscription WHERE id = $1', [delivery.subscription_id]);
      await expect(admin.query(
        `INSERT INTO notification_action_token (id, token_hash, notification_id, change_seq, push_delivery_id, user_id, session_id, subscription_id,
           action, entity_type, entity_id, decision, expires_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'APPROVE', 'POS_CREDIT_REQUEST', $8, '[{"decision": "APPROVE"}]'::jsonb, now() + interval '5 minutes')`,
        [randomBytes(32), notification.id, notification.change_seq, delivery.id, users.Manager2!.id, session.session_id, delivery.subscription_id, requestId],
      )).rejects.toThrow(/notification_action_token_entity_type_check/);
    });

  });
});
