import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { buildApp, notificationRuntimeOf, purchaserRuntimeOf } from '../../../src/app.js';
import type { IdentityConfig } from '../../../src/identity/config.js';
import { hashPassword } from '../../../src/identity/crypto/password.js';
import { PgIdentityRepository } from '../../../src/identity/persistence/pg-identity-repository.js';
import { PgBrandRepository } from '../../../src/inventory/persistence/pg-brand-repository.js';
import { PgGoodsReceiptRepository } from '../../../src/inventory/persistence/pg-goods-receipt-repository.js';
import { PgItemRepository } from '../../../src/inventory/persistence/pg-item-repository.js';
import { PgPackVariantRepository } from '../../../src/inventory/persistence/pg-pack-variant-repository.js';
import { PgPurchaseOrderRepository } from '../../../src/inventory/persistence/pg-purchase-order-repository.js';
import { PgPurchaseRecordRepository } from '../../../src/inventory/persistence/pg-purchase-record-repository.js';
import { PgRequisitionRepository } from '../../../src/inventory/persistence/pg-requisition-repository.js';
import { PgStockCountRepository } from '../../../src/inventory/persistence/pg-stock-count-repository.js';
import { PgStockLocationRepository } from '../../../src/inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from '../../../src/inventory/persistence/pg-stock-repository.js';
import { PgStockTransferRepository } from '../../../src/inventory/persistence/pg-stock-transfer-repository.js';
import { PgSupplierRepository } from '../../../src/inventory/persistence/pg-supplier-repository.js';
import { PgUomRepository } from '../../../src/inventory/persistence/pg-uom-repository.js';
import { PgPurchaserRepository } from '../../../src/purchaser/persistence/pg-purchaser-repository.js';
import { PurchaserReceiptLinks } from '../../../src/purchaser/persistence/receipt-link.js';
import { PgPurchaserMoneyRepository } from '../../../src/purchaser/persistence/pg-purchaser-money-repository.js';
import { PosDrawerCashOut } from '../../../src/pos/contracts/drawer-cash-out.js';
import { PgPosRepository } from '../../../src/pos/persistence/pg-pos-repository.js';
import { PgPosOrderRepository } from '../../../src/pos/persistence/pg-pos-order-repository.js';
import { PgPosPaymentRepository } from '../../../src/pos/persistence/pg-pos-payment-repository.js';
import { applyRuntimeGrants } from './runtime-grants.js';
import { runAuthoritativeMigrate } from './migrate-cli.js';

/**
 * PUR-1 integration harness (docs/engineering/pur-1-contract.md 14.2): a
 * per-run schema migrated by the real CLI, the runtime role with the shipped
 * runtime-grants.sql, the real login, the real stream over HTTP, and a
 * temporary bill photo folder.
 */
export const BRANCH = 'branch-main';
export const PASSWORD = 'pur1-integration-password-1';
export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;
export const key = () => `k-${randomUUID()}`;
/** Overrides that give a Store Keeper receipt.create with everything it requires. */
export const RECEIVER_CODES: [string, 'GRANT'][] = ['receipt.create', 'receipt.view', 'po.view', 'supplier.view', 'item.view', 'location.view',
  'pack_variant.view', 'brand.view', 'uom.view'].map(code => [code, 'GRANT']);

export interface SseEvent { id: string | undefined; event: string; data: Record<string, unknown>; at: number }
export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
export interface User { id: string; username: string; token: string; cookie: string }

export interface HarnessOptions {
  /** Absolute photo folder; a fresh temporary folder when absent. */
  photoDir?: string | null;
  /** Upload limits / storage overrides passed to the app (tests 12a, 12c). */
  photo?: Record<string, unknown>;
  /** PUR-2: also register the POS setup, day and shift routes (drawer advances, 14.2 item 8). */
  pos?: boolean;
}

export function createHarness(prefix: string, options: HarnessOptions = {}) {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `${prefix}_${suffix}`;
  const role = `${prefix}_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 6 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 30 });
  const identityRepository = new PgIdentityRepository(runtime);
  const config: IdentityConfig = {
    jwtSecret: 'pur1-integration-secret-0123456789abcdefghijklmn', passwordMinLength: 8, lockoutThreshold: 5, lockoutMinutes: 15,
    accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
  };
  const purchaser = new PgPurchaserRepository(runtime);
  const receiptLinks = new PurchaserReceiptLinks();
  const state = { photoDir: '' as string, app: null as ReturnType<typeof buildApp> | null };
  const users: Record<string, User> = {};
  let baseUrl = '';

  function build() {
    return buildApp({
      repository: new PgItemRepository(runtime), uomRepository: new PgUomRepository(runtime), brandRepository: new PgBrandRepository(runtime),
      packVariantRepository: new PgPackVariantRepository(runtime), supplierRepository: new PgSupplierRepository(runtime),
      purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: new PgStockLocationRepository(runtime),
      stockRepository: new PgStockRepository(runtime), goodsReceiptRepository: new PgGoodsReceiptRepository(runtime, receiptLinks),
      purchaseOrderRepository: new PgPurchaseOrderRepository(runtime, receiptLinks), stockTransferRepository: new PgStockTransferRepository(runtime),
      requisitionRepository: new PgRequisitionRepository(runtime), stockCountRepository: new PgStockCountRepository(runtime),
      identity: { repository: identityRepository, config },
      purchaser: {
        repository: purchaser, money: new PgPurchaserMoneyRepository(runtime, new PosDrawerCashOut()),
        photos: { photoDir: state.photoDir || null, ...options.photo },
      },
      ...(options.pos ? {
        posRepository: new PgPosRepository(runtime), posOrderRepository: new PgPosOrderRepository(runtime), posPaymentRepository: new PgPosPaymentRepository(runtime),
      } : {}),
      health: { pool: runtime },
      notifications: {
        pool: runtime, directory: identityRepository, node: 'main', worker: false, workerPollMs: 200,
        stream: { recheckMs: 60_000, pollMs: 30_000, pingMs: 5000 },
      },
    });
  }

  const app = () => state.app!;

  async function login(name: string, username: string, password = PASSWORD): Promise<User> {
    const response = await app().inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    if (response.statusCode !== 200) throw new Error(`login ${username}: ${response.statusCode} ${response.body}`);
    const cookie = /itp_refresh=([^;]*)/.exec(String(response.headers['set-cookie']))?.[1] ?? '';
    users[name] = { id: response.json().user.id as string, username, token: response.json().access_token as string, cookie };
    return users[name]!;
  }

  /** Inserts a user as the schema owner (no password change needed) and logs in. */
  async function addUser(name: string, userRole: string, extra: { branch?: string; kitchen?: string | null; department?: string | null;
    overrides?: [string, 'GRANT' | 'DENY'][] } = {}): Promise<User> {
    const id = randomUUID();
    const username = `${name.toLowerCase()}.${suffix.slice(0, 6)}`;
    await admin.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, kitchen_location_id, pos_department_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false)`,
      [id, username, `${name} Person`, userRole, extra.branch ?? BRANCH, extra.kitchen ?? null, extra.department ?? null, await hashPassword(PASSWORD)],
    );
    for (const [code, effect] of extra.overrides ?? []) {
      await admin.query('INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, $2, $3, $1)', [id, code, effect]);
    }
    return login(name, username);
  }

  const call = (who: string, method: Method, url: string, payload?: unknown, headers: Record<string, string> = {}) => app().inject({
    method, url, headers: { authorization: `Bearer ${users[who]!.token}`, ...headers }, ...(payload === undefined ? {} : { payload: payload as object }),
  });
  async function ok(who: string, method: Method, url: string, payload?: unknown, status = method === 'POST' ? 201 : 200, headers: Record<string, string> = {}) {
    const response = await call(who, method, url, payload, headers);
    if (response.statusCode !== status) throw new Error(`${method} ${url}: ${response.statusCode} ${response.body}`);
    return response;
  }
  const count = async (sql: string, params: unknown[] = []) => Number((await admin.query(sql, params)).rows[0].n);

  async function openStream(who: string, topics: string | null) {
    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/notifications/stream`, {
      headers: { authorization: `Bearer ${users[who]!.token}`, ...(topics ? { 'x-live-topics': topics } : {}) },
      signal: controller.signal,
    });
    const received: SseEvent[] = [];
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
    const data = (type: string) => received.filter(e => e.event === 'data' && e.data.type === type);
    return { response, received, waitFor, data, close: () => controller.abort() };
  }

  async function setUp() {
    state.photoDir = options.photoDir === undefined ? await mkdtemp(join(tmpdir(), 'pur1-photos-')) : (options.photoDir ?? '');
    state.app = build();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString!, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    await addUser('Owner', 'OWNER');
    await app().listen({ host: '127.0.0.1', port: 0 });
    const address = app().server.address();
    baseUrl = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : '';
  }

  async function tearDown() {
    await app().close();
    await runtime.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.query(`DROP OWNED BY ${role}`);
    await admin.query(`DROP ROLE ${role}`);
    await admin.end();
    if (options.photoDir === undefined && state.photoDir) await rm(state.photoDir, { recursive: true, force: true });
  }

  /* ---------- Inventory fixtures (Owner, through the API) ---------- */
  async function businessDate(offsetDays: number): Promise<string> {
    const r = await admin.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date + $1::int, 'YYYY-MM-DD') AS d`, [offsetDays]);
    return r.rows[0]!.d;
  }
  async function product(factor = '20') {
    const item = (await ok('Owner', 'POST', '/api/inventory/items', {
      item_name: uniq('Rice'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand',
    })).json();
    const brand = (await ok('Owner', 'POST', '/api/inventory/brands', { name: uniq('Brand') })).json();
    const bag = (await admin.query(`SELECT id FROM uom_master WHERE name = 'TIN'`)).rows[0].id as string;
    const pack = (await ok('Owner', 'POST', '/api/inventory/pack-variants', {
      item_id: item.id, brand_id: brand.id, pack_uom_id: bag, conversion_factor: factor,
    })).json();
    return { item, brand, pack };
  }
  type Product = Awaited<ReturnType<typeof product>>;
  const supplier = async () => (await ok('Owner', 'POST', '/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).json();
  const location = async (type: string, parent?: string) => (await ok('Owner', 'POST', '/api/inventory/locations', {
    name: uniq(type), location_type: type, ...(parent ? { parent_id: parent } : {}),
  })).json();
  const poLine = (p: Product, ordered = '10', rate?: string) =>
    ({ item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id, ordered_quantity: ordered, ...(rate ? { rate } : {}) });

  /** Processes the outbox into notifications (the harness runs no worker). */
  async function drainOutbox() {
    const runtimeOf = notificationRuntimeOf(app())!;
    while (await runtimeOf.processor.processOne()) { /* drain */ }
  }

  return {
    app, admin, runtime, schema, role, users, identityRepository, purchaser, addUser, login, call, ok, count, openStream, setUp, tearDown,
    businessDate, product, supplier, location, poLine, drainOutbox, photoDir: () => state.photoDir, baseUrl: () => baseUrl,
    photoRuntime: () => purchaserRuntimeOf(app())!,
  };
}
