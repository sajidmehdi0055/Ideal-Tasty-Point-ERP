import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { IdentityConfig } from '../../src/identity/config.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { PgIdentityRepository } from '../../src/identity/persistence/pg-identity-repository.js';
import { PgBrandRepository } from '../../src/inventory/persistence/pg-brand-repository.js';
import { PgGoodsReceiptRepository } from '../../src/inventory/persistence/pg-goods-receipt-repository.js';
import { PgItemRepository } from '../../src/inventory/persistence/pg-item-repository.js';
import { PgPackVariantRepository } from '../../src/inventory/persistence/pg-pack-variant-repository.js';
import { PgPurchaseOrderRepository } from '../../src/inventory/persistence/pg-purchase-order-repository.js';
import { PgPurchaseRecordRepository } from '../../src/inventory/persistence/pg-purchase-record-repository.js';
import { PgStockLocationRepository } from '../../src/inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from '../../src/inventory/persistence/pg-stock-repository.js';
import { PgStockTransferRepository } from '../../src/inventory/persistence/pg-stock-transfer-repository.js';
import { PgSupplierRepository } from '../../src/inventory/persistence/pg-supplier-repository.js';
import { PgUomRepository } from '../../src/inventory/persistence/pg-uom-repository.js';
import { appendMenuChange } from '../../src/platform/outbox/data-change-writer.js';
import { PgPosRepository } from '../../src/pos/persistence/pg-pos-repository.js';
import { raiseMenuVersion } from '../../src/pos/persistence/menu-version.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

/**
 * POS-1 speed (contract 10.4, ADR-0021 D-03) over real localhost HTTP
 * (app.listen + fetch, brotli accepted like a browser), runtime role,
 * contract volume: 400 items + deals (360 items, 40 deals), 1 000 sizes,
 * 40 categories, 10 departments, 20 groups x 6 add-ons, 40 deals x 3 parts.
 * Prints the measurements; fails when a p95 reaches 200 ms.
 */
const BRANCH = 'branch-main';
const PASSWORD = 'pos-speed-password-1';
const quantile = (values: number[], q: number) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * q) - 1)]!;
const summary = (values: number[]) => ({ n: values.length, p50: +quantile(values, 0.5).toFixed(1), p95: +quantile(values, 0.95).toFixed(1) });

/** A busy machine must not fail a speed test by the runner's clock; the p95 assertions stay (POS-1 re-check). */
const SPEED_TEST_TIMEOUT_MS = 90_000;

describe('POS-1 speed with the contract volume (real PostgreSQL, localhost HTTP)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `pos1speed_${suffix}`;
  const role = `pos1speed_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 10 });
  const identityRepository = new PgIdentityRepository(runtime);
  const config: IdentityConfig = {
    jwtSecret: 'pos1-speed-secret-0123456789abcdefghijklmnopqr', passwordMinLength: 8, lockoutThreshold: 3, lockoutMinutes: 15,
    accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
  };
  const app = buildApp({
    repository: new PgItemRepository(runtime), uomRepository: new PgUomRepository(runtime), brandRepository: new PgBrandRepository(runtime),
    packVariantRepository: new PgPackVariantRepository(runtime), supplierRepository: new PgSupplierRepository(runtime),
    purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: new PgStockLocationRepository(runtime),
    stockRepository: new PgStockRepository(runtime), goodsReceiptRepository: new PgGoodsReceiptRepository(runtime),
    purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: new PgStockTransferRepository(runtime),
    posRepository: new PgPosRepository(runtime),
    identity: { repository: identityRepository, config },
  });
  let base = '';
  let token = '';
  const results: Record<string, unknown> = {};

  const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const start = performance.now();
    const response = await fetch(`${base}${path}`, {
      method, headers: { authorization: `Bearer ${token}`, 'accept-encoding': 'br, gzip', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { ms: performance.now() - start, status: response.status, headers: response.headers, text };
  };

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    const ownerId = randomUUID();
    await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
      VALUES ($1, $2, 'Speed Owner', 'OWNER', $3, $4, false)`, [ownerId, `speed.${suffix.slice(0, 6)}`, BRANCH, await hashPassword(PASSWORD)]);
    // Deterministic RFC 4122 v4-shaped ids for the seed (the API accepts only valid uuids).
    await admin.query(`CREATE FUNCTION speed_uuid(t text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
      SELECT (substr(md5(t), 1, 12) || '4' || substr(md5(t), 14, 3) || '8' || substr(md5(t), 18, 15))::uuid $$`);
    // The seed: one menu transaction (version first), as the schema owner; every rule and history backstop still applies.
    const client = await admin.connect();
    try {
      await client.query('BEGIN');
      await raiseMenuVersion(client, BRANCH);
      const b = [BRANCH];
      await client.query(`INSERT INTO pos_department (id, branch_id, name, sort_order) SELECT speed_uuid('d' || n), $1, 'Dept ' || n, n FROM generate_series(1, 10) n`, b);
      await client.query(`INSERT INTO menu_category (id, branch_id, name, name_ur, sort_order)
        SELECT speed_uuid('c' || n), $1, 'Category ' || n, 'زمرہ ' || n, n FROM generate_series(1, 40) n`, b);
      await client.query(`INSERT INTO menu_item (id, branch_id, code, category_id, name, name_ur, kind, department_id, sort_order)
        SELECT speed_uuid('i' || n), $1, 'C-' || n, speed_uuid('c' || (n % 40 + 1)), 'Item number ' || n, 'آئٹم ' || n, 'ITEM',
               speed_uuid('d' || (n % 10 + 1)), n % 50 FROM generate_series(1, 360) n`, b);
      await client.query(`INSERT INTO menu_item_size (id, branch_id, menu_item_id, name, price, sort_order)
        SELECT speed_uuid('s' || n || '-' || k), $1, speed_uuid('i' || n), (ARRAY['Small', 'Medium', 'Large'])[k], 100 * k + n, k
        FROM generate_series(1, 360) n, generate_series(1, 3) k WHERE k <= CASE WHEN n <= 240 THEN 3 ELSE 2 END`, b);
      await client.query(`INSERT INTO menu_addon_group (id, branch_id, name, sort_order) SELECT speed_uuid('g' || n), $1, 'Group ' || n, n FROM generate_series(1, 20) n`, b);
      await client.query(`INSERT INTO menu_addon (id, branch_id, addon_group_id, name, price, sort_order)
        SELECT speed_uuid('a' || n || '-' || k), $1, speed_uuid('g' || n), 'Add-on ' || k, 10 * k, k FROM generate_series(1, 20) n, generate_series(1, 6) k`, b);
      await client.query(`INSERT INTO menu_item_addon_group (id, branch_id, menu_item_id, addon_group_id, sort_order)
        SELECT speed_uuid('l' || n || '-' || k), $1, speed_uuid('i' || n), speed_uuid('g' || ((n + 7 * k) % 20 + 1)), k
        FROM generate_series(1, 360) n, generate_series(0, 1) k`, b);
      await client.query(`INSERT INTO menu_item (id, branch_id, category_id, name, kind, sort_order)
        SELECT speed_uuid('deal' || n), $1, speed_uuid('c' || (n % 40 + 1)), 'Deal number ' || n, 'DEAL', n FROM generate_series(1, 40) n`, b);
      await client.query(`INSERT INTO menu_item_size (id, branch_id, menu_item_id, name, price)
        SELECT speed_uuid('ds' || n), $1, speed_uuid('deal' || n), 'Regular', 1000 + n FROM generate_series(1, 40) n`, b);
      await client.query(`INSERT INTO menu_deal_part (id, branch_id, deal_item_id, label, quantity, kind, sort_order)
        SELECT speed_uuid('p' || n || '-' || k), $1, speed_uuid('deal' || n), 'Part ' || k, 1, CASE WHEN k = 1 THEN 'FIXED' ELSE 'CHOICE' END, k
        FROM generate_series(1, 40) n, generate_series(1, 3) k`, b);
      await client.query(`INSERT INTO menu_deal_part_option (id, branch_id, deal_part_id, menu_item_size_id, sort_order)
        SELECT speed_uuid('o' || n || '-' || k || '-' || j), $1, speed_uuid('p' || n || '-' || k), speed_uuid('s' || (n * 5 + k * 20 + j) || '-1'), j
        FROM generate_series(1, 40) n, generate_series(1, 3) k, generate_series(1, 4) j
        WHERE j <= CASE k WHEN 1 THEN 1 WHEN 2 THEN 3 ELSE 4 END`, b);
      await client.query(`INSERT INTO menu_price_history (id, branch_id, menu_item_size_id, new_price, source, actor_id, actor_role)
        SELECT speed_uuid('h' || id), $1, id, price, 'SCREEN', $2, 'OWNER' FROM menu_item_size`, [BRANCH, ownerId]);
      await client.query(`INSERT INTO menu_price_history (id, branch_id, menu_addon_id, new_price, source, actor_id, actor_role)
        SELECT speed_uuid('ha' || id), $1, id, price, 'SCREEN', $2, 'OWNER' FROM menu_addon`, [BRANCH, ownerId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    await admin.query('ANALYZE');
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: `speed.${suffix.slice(0, 6)}`, password: PASSWORD }) });
    token = (await login.json() as { access_token: string }).access_token;
  }, 180_000);
  afterAll(async () => {
    console.log(`POS-1 speed (localhost HTTP, ms): ${JSON.stringify(results)}`);
    // Optional copy for a report (QA): POS_SPEED_RESULTS=/path/file.json.
    if (process.env.POS_SPEED_RESULTS) writeFileSync(process.env.POS_SPEED_RESULTS, JSON.stringify(results, null, 1));
    await app.close();
    await runtime.end();
    if (schema.includes(suffix)) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    if (role.includes(suffix)) await admin.query(`DROP OWNED BY ${role}; DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  });

  it('the seeded volume', async () => {
    const counts = (await admin.query(`SELECT (SELECT count(*) FROM menu_item)::int AS items, (SELECT count(*) FROM menu_item WHERE kind = 'DEAL')::int AS deals,
      (SELECT count(*) FROM menu_item_size)::int AS sizes, (SELECT count(*) FROM menu_addon)::int AS addons, (SELECT count(*) FROM menu_deal_part)::int AS parts`)).rows[0];
    expect(counts).toEqual({ items: 400, deals: 40, sizes: 1000, addons: 120, parts: 120 });
    const menu = await request('GET', '/api/pos/menu', undefined, { 'accept-encoding': 'identity' });
    const body = JSON.parse(menu.text) as { categories: { items: unknown[] }[] };
    expect(body.categories.flatMap(c => c.items)).toHaveLength(400);
    results.volume = { ...counts, body_bytes: Buffer.byteLength(menu.text) };
    const compressed = await request('GET', '/api/pos/menu');
    results.volume = { ...(results.volume as object), encoding: compressed.headers.get('content-encoding'),
      brotli_bytes: brotliCompressSync(Buffer.from(menu.text), { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } }).length };
  }, SPEED_TEST_TIMEOUT_MS);

  it('GET /api/pos/menu: built after a change, from memory, and 304 — each p95 < 200 ms', async () => {
    const built: number[] = [];
    const deptWrite: number[] = [];
    const counterWrite: number[] = [];
    const counter = JSON.parse((await request('POST', '/api/pos/counters', { name: 'Speed POS' })).text).id as string;
    const deptId = (await admin.query(`SELECT speed_uuid('d1') AS id`)).rows[0].id as string;
    for (let i = 0; i < 60; i += 1) {
      // The extra cost of a menu write: a department PATCH (version raise, audit with version, MENU change)
      // against the same PATCH of a counter (no version, no live change).
      const d = await request('PATCH', `/api/pos/departments/${deptId}`, { sort_order: i % 2 === 0 ? 100 + i : i });
      expect(d.status).toBe(200);
      deptWrite.push(d.ms);
      const c = await request('PATCH', `/api/pos/counters/${counter}`, { sort_order: i % 2 === 0 ? 100 + i : i });
      expect(c.status).toBe(200);
      counterWrite.push(c.ms);
      const m = await request('GET', '/api/pos/menu');
      expect(m.status).toBe(200);
      built.push(m.ms);
    }
    const cached: number[] = [];
    let etag = '';
    for (let i = 0; i < 200; i += 1) {
      const m = await request('GET', '/api/pos/menu');
      cached.push(m.ms);
      etag = m.headers.get('etag')!;
    }
    const notModified: number[] = [];
    for (let i = 0; i < 200; i += 1) {
      const m = await request('GET', '/api/pos/menu', undefined, { 'if-none-match': etag });
      expect(m.status).toBe(304);
      notModified.push(m.ms);
    }
    results.menu_built_after_change = summary(built);
    results.menu_from_memory = summary(cached);
    results.menu_304 = summary(notModified);
    results.department_patch_menu_write = summary(deptWrite);
    results.counter_patch_no_menu_write = summary(counterWrite);
    for (const values of [built, cached, notModified, deptWrite, counterWrite]) expect(quantile(values, 0.95)).toBeLessThan(200);
  }, SPEED_TEST_TIMEOUT_MS);

  it('lists (first page of 100) and saves (incl. PUT /prices with 50 changes): p95 < 200 ms', async () => {
    const lists: Record<string, number[]> = {};
    for (const path of ['/api/pos/menu/items', '/api/pos/menu/items?kind=DEAL', '/api/pos/menu/prices', '/api/pos/menu/prices?target=ADDON',
      '/api/pos/menu/addon-groups', '/api/pos/menu/categories', '/api/pos/departments', '/api/pos/menu/items?search=number%201']) {
      lists[path] = [];
      for (let i = 0; i < 40; i += 1) {
        const r = await request('GET', path);
        expect(r.status).toBe(200);
        lists[path]!.push(r.ms);
      }
    }
    const sizes = (await admin.query(`SELECT id, price::text AS price FROM menu_item_size WHERE item_kind = 'ITEM' ORDER BY id LIMIT 50`)).rows as { id: string; price: string }[];
    const prices: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const changes = sizes.map(s => ({ target: 'SIZE', id: s.id, price: (Number(s.price) + 1).toFixed(2), expected_price: s.price }));
      const r = await request('PUT', '/api/pos/menu/prices', { changes });
      expect(r.status, r.text).toBe(200);
      prices.push(r.ms);
      for (const s of sizes) s.price = (Number(s.price) + 1).toFixed(2);
    }
    const itemId = (await admin.query(`SELECT speed_uuid('i1') AS id`)).rows[0].id as string;
    const patches: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const r = await request('PATCH', `/api/pos/menu/items/${itemId}`, { sort_order: i });
      expect(r.status).toBe(200);
      patches.push(r.ms);
    }
    const creates: number[] = [];
    const category = (await admin.query(`SELECT speed_uuid('c1') AS id`)).rows[0].id as string;
    const department = (await admin.query(`SELECT speed_uuid('d2') AS id`)).rows[0].id as string;
    for (let i = 0; i < 40; i += 1) {
      const r = await request('POST', '/api/pos/menu/items', { kind: 'ITEM', name: `Speed item ${i}`, category_id: category, department_id: department,
        sizes: [{ name: 'M', price: '500' }, { name: 'L', price: '700' }] });
      expect(r.status).toBe(201);
      creates.push(r.ms);
    }
    results.lists = Object.fromEntries(Object.entries(lists).map(([path, values]) => [path, summary(values)]));
    results.put_prices_50_changes = summary(prices);
    results.patch_item = summary(patches);
    results.create_item_2_sizes = summary(creates);
    for (const values of [...Object.values(lists), prices, patches, creates]) expect(quantile(values, 0.95)).toBeLessThan(200);
  }, SPEED_TEST_TIMEOUT_MS);

  it('the menu-write statements alone (version raise + MENU live change), in the database', async () => {
    const raise: number[] = [];
    const live: number[] = [];
    const client = await runtime.connect();
    try {
      for (let i = 0; i < 100; i += 1) {
        await client.query('BEGIN');
        let start = performance.now();
        const version = await raiseMenuVersion(client, BRANCH);
        raise.push(performance.now() - start);
        start = performance.now();
        await appendMenuChange(client, BRANCH, version);
        live.push(performance.now() - start);
        await client.query('ROLLBACK');
      }
    } finally {
      client.release();
    }
    results.statement_raise_menu_version = summary(raise);
    results.statement_append_menu_change = summary(live);
    expect(quantile(live, 0.95)).toBeLessThan(50);
  }, SPEED_TEST_TIMEOUT_MS);
});
