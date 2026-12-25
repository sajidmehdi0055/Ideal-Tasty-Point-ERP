import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { IdentityConfig } from '../../src/identity/config.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { effectivePermissions } from '../../src/identity/domain/permissions.js';
import { PgIdentityRepository } from '../../src/identity/persistence/pg-identity-repository.js';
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
import { menuLiveFields } from '../../src/pos/domain/live.js';
import { PgPosRepository } from '../../src/pos/persistence/pg-pos-repository.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

/**
 * POS-1 (docs/engineering/pos-1-contract.md 10.2): the API against a real
 * PostgreSQL schema migrated by the real CLI, as the runtime role with the
 * shipped runtime-grants.sql, through the real login. Plan points 1–5 and 7,
 * permissions, branch, paging, audit, ETag / 304 and the MENU live signal.
 */
const BRANCH = 'branch-main';
const PASSWORD = 'pos-menu-password-1';
const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const ZERO_ID = '00000000-0000-4000-8000-000000000000';

interface SseEvent { id: string | undefined; event: string; data: Record<string, unknown>; at: number }
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

describe('POS-1 menu and setup API (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `pos1_${suffix}`;
  const role = `pos1_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 4 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 20 });
  const identityRepository = new PgIdentityRepository(runtime);
  const posRepository = new PgPosRepository(runtime);
  const config: IdentityConfig = {
    jwtSecret: 'pos1-integration-secret-0123456789abcdefghijklmn', passwordMinLength: 8, lockoutThreshold: 3, lockoutMinutes: 15,
    accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
  };
  const app = buildApp({
    repository: new PgItemRepository(runtime), uomRepository: new PgUomRepository(runtime), brandRepository: new PgBrandRepository(runtime),
    packVariantRepository: new PgPackVariantRepository(runtime), supplierRepository: new PgSupplierRepository(runtime),
    purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: new PgStockLocationRepository(runtime),
    stockRepository: new PgStockRepository(runtime), goodsReceiptRepository: new PgGoodsReceiptRepository(runtime),
    purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: new PgStockTransferRepository(runtime),
    requisitionRepository: new PgRequisitionRepository(runtime), stockCountRepository: new PgStockCountRepository(runtime),
    posRepository,
    identity: { repository: identityRepository, config },
    notifications: {
      pool: runtime, directory: identityRepository, node: 'main', worker: false, workerPollMs: 200,
      stream: { recheckMs: 60_000, pollMs: 30_000, pingMs: 5000 },
    },
  });
  let baseUrl = '';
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
  async function addUser(key: string, userRole: string, overrides: [string, 'GRANT' | 'DENY'][] = [], branch = BRANCH, kitchen: string | null = null) {
    const id = randomUUID();
    const username = `${key.toLowerCase()}.${suffix.slice(0, 6)}`;
    await admin.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, kitchen_location_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, $7, false)`,
      [id, username, `${key} Person`, userRole, branch, kitchen, await hashPassword(PASSWORD)],
    );
    for (const [code, effect] of overrides) {
      await admin.query('INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, $2, $3, $1)', [id, code, effect]);
    }
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: PASSWORD } });
    expect(login.statusCode).toBe(200);
    users[key] = { id, username, ctx: await contextOf(id), token: login.json().access_token as string };
    return users[key]!;
  }

  const call = (who: string, method: Method, url: string, payload?: unknown, headers: Record<string, string> = {}) => app.inject({
    method, url, headers: { authorization: `Bearer ${users[who]!.token}`, ...headers }, ...(payload === undefined ? {} : { payload: payload as object }),
  });
  async function ok(who: string, method: Method, url: string, payload?: unknown, status = method === 'POST' ? 201 : 200) {
    const response = await call(who, method, url, payload);
    if (response.statusCode !== status) throw new Error(`${method} ${url}: ${response.statusCode} ${response.body}`);
    return response;
  }

  /* ---------- fixtures through the API (Owner) ---------- */
  const dept = async (name = uniq('Dept')) => (await ok('Owner', 'POST', '/api/pos/departments', { name })).json().id as string;
  const category = async (name = uniq('Cat'), extra: Record<string, unknown> = {}) =>
    (await ok('Owner', 'POST', '/api/pos/menu/categories', { name, ...extra })).json().id as string;
  async function item(body: Record<string, unknown>) {
    return (await ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Item'), ...body })).json();
  }
  async function deal(body: Record<string, unknown>) {
    return (await ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('Deal'), ...body })).json();
  }
  async function group(addons: { name: string; price: string }[] = [{ name: 'Extra cheese', price: '150' }], name = uniq('Group')) {
    return (await ok('Owner', 'POST', '/api/pos/menu/addon-groups', { name, addons })).json();
  }
  const menuVersion = async () => (await admin.query(`SELECT version::text AS v FROM pos_menu_version WHERE branch_id = $1`, [BRANCH])).rows[0]?.v ?? '0';
  const count = async (sql: string, params: unknown[] = []) => Number((await admin.query(sql, params)).rows[0].n);
  const state = async () => ({
    version: await menuVersion(),
    history: await count('SELECT count(*) AS n FROM menu_price_history'),
    audit: await count('SELECT count(*) AS n FROM menu_audit'),
    items: await count('SELECT count(*) AS n FROM menu_item'),
    sizes: await count('SELECT count(*) AS n FROM menu_item_size'),
    addons: await count('SELECT count(*) AS n FROM menu_addon'),
    groups: await count('SELECT count(*) AS n FROM menu_addon_group'),
    menuChanges: await count(`SELECT count(*) AS n FROM data_change WHERE entity_type = 'MENU'`),
    prices: (await admin.query(`SELECT string_agg(price::text, ',' ORDER BY id) AS p FROM (SELECT id, price FROM menu_item_size UNION ALL SELECT id, price FROM menu_addon) t`)).rows[0].p,
  });
  const lastAudit = async () => (await admin.query(
    'SELECT entity_type, entity_id, action, actor_id, actor_role, menu_version::text AS menu_version, before_data, after_data FROM menu_audit ORDER BY occurred_at DESC, id DESC LIMIT 1',
  )).rows[0];
  const sellingMenu = async (who = 'Owner') => {
    const response = await ok(who, 'GET', '/api/pos/menu');
    return response.json() as { menu_version: string; departments: { id: string }[]; categories: { id: string; items: Record<string, unknown>[] }[];
      addon_groups: { id: string; addons: { id: string; price: string }[] }[] };
  };
  const menuItemIds = (menu: Awaited<ReturnType<typeof sellingMenu>>) => menu.categories.flatMap(c => c.items.map(i => i.id as string));

  async function openStream(token: string, topics: string | null) {
    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/notifications/stream`, {
      headers: { authorization: `Bearer ${token}`, ...(topics ? { 'x-live-topics': topics } : {}) }, signal: controller.signal,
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
    const menuEvents = () => received.filter(e => e.event === 'data' && e.data.type === 'MENU');
    return { response, received, waitFor, menuEvents, close: () => controller.abort() };
  }

  const place = { kitchen: '' };

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    await addUser('Owner', 'OWNER');
    place.kitchen = (await new PgStockLocationRepository(runtime).create({ name: uniq('Kitchen'), location_type: 'KITCHEN' }, users.Owner!.ctx)).id;
    await addUser('Manager', 'MANAGER');
    await addUser('ManageOnly', 'MANAGER', [['menu.price', 'DENY']]);
    await addUser('Viewer', 'STORE_KEEPER', [['menu.view', 'GRANT']]);
    await addUser('SetupOnly', 'STORE_KEEPER', [['pos.setup', 'GRANT']]);
    await addUser('PriceOnly', 'STORE_KEEPER', [['menu.view', 'GRANT'], ['menu.price', 'GRANT']]);
    await addUser('Keeper', 'STORE_KEEPER');
    await addUser('Cook', 'KITCHEN', [['menu.view', 'GRANT']], BRANCH, place.kitchen);
    await addUser('Far', 'MANAGER', [], 'branch-other');
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  }, 120_000);
  afterAll(async () => {
    await app.close();
    await runtime.end();
    // Only the schema and role this test created (random names).
    if (schema.includes(suffix)) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    if (role.includes(suffix)) await admin.query(`DROP OWNED BY ${role}; DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  });

  describe('permissions (contract 4, 5.7)', () => {
    it('the seeded roles: Manager holds the four codes, Store Keeper and Kitchen none of them', () => {
      for (const code of ['menu.view', 'menu.manage', 'menu.price', 'pos.setup']) {
        expect(users.Manager!.ctx.permissions!.has(code)).toBe(true);
        expect(users.Keeper!.ctx.permissions!.has(code)).toBe(false);
      }
      expect(users.ManageOnly!.ctx.permissions!.has('menu.manage')).toBe(true);
      expect(users.ManageOnly!.ctx.permissions!.has('menu.price')).toBe(false);
    });

    /** Every POS route with the code(s) it needs; `any` = one of them is enough. */
    const ROUTES: { method: Method; url: string; codes: string[]; any?: boolean; body?: unknown }[] = [
      { method: 'GET', url: '/api/pos/menu', codes: ['menu.view'] },
      { method: 'GET', url: '/api/pos/departments', codes: ['menu.view', 'pos.setup'], any: true },
      { method: 'POST', url: '/api/pos/departments', codes: ['pos.setup'], body: { name: 'x' } },
      { method: 'PATCH', url: `/api/pos/departments/${ZERO_ID}`, codes: ['pos.setup'], body: { name: 'x' } },
      { method: 'GET', url: '/api/pos/counters', codes: ['pos.setup'] },
      { method: 'POST', url: '/api/pos/counters', codes: ['pos.setup'], body: { name: 'x' } },
      { method: 'PATCH', url: `/api/pos/counters/${ZERO_ID}`, codes: ['pos.setup'], body: { name: 'x' } },
      { method: 'GET', url: '/api/pos/tables', codes: ['pos.setup'] },
      { method: 'POST', url: '/api/pos/tables', codes: ['pos.setup'], body: { name: 'x' } },
      { method: 'PATCH', url: `/api/pos/tables/${ZERO_ID}`, codes: ['pos.setup'], body: { name: 'x' } },
      { method: 'GET', url: '/api/pos/menu/categories', codes: ['menu.view'] },
      { method: 'POST', url: '/api/pos/menu/categories', codes: ['menu.manage'], body: { name: 'x' } },
      { method: 'PATCH', url: `/api/pos/menu/categories/${ZERO_ID}`, codes: ['menu.manage'], body: { name: 'x' } },
      { method: 'GET', url: '/api/pos/menu/items', codes: ['menu.view'] },
      { method: 'GET', url: `/api/pos/menu/items/${ZERO_ID}`, codes: ['menu.view'] },
      { method: 'POST', url: '/api/pos/menu/items', codes: ['menu.manage', 'menu.price'], body: {} },
      { method: 'PATCH', url: `/api/pos/menu/items/${ZERO_ID}`, codes: ['menu.manage'], body: { name: 'x' } },
      { method: 'POST', url: `/api/pos/menu/items/${ZERO_ID}/sizes`, codes: ['menu.manage', 'menu.price'], body: {} },
      { method: 'PATCH', url: `/api/pos/menu/items/${ZERO_ID}/sizes/${ZERO_ID}`, codes: ['menu.manage'], body: { name: 'x' } },
      { method: 'PUT', url: `/api/pos/menu/items/${ZERO_ID}/addon-groups`, codes: ['menu.manage'], body: { addon_group_ids: [] } },
      { method: 'PUT', url: `/api/pos/menu/items/${ZERO_ID}/deal-parts`, codes: ['menu.manage'], body: {} },
      { method: 'GET', url: '/api/pos/menu/addon-groups', codes: ['menu.view'] },
      { method: 'POST', url: '/api/pos/menu/addon-groups', codes: ['menu.manage'], body: { name: 'x' } },
      { method: 'PATCH', url: `/api/pos/menu/addon-groups/${ZERO_ID}`, codes: ['menu.manage'], body: { name: 'x' } },
      { method: 'POST', url: `/api/pos/menu/addon-groups/${ZERO_ID}/addons`, codes: ['menu.manage', 'menu.price'], body: {} },
      { method: 'PATCH', url: `/api/pos/menu/addon-groups/${ZERO_ID}/addons/${ZERO_ID}`, codes: ['menu.manage'], body: { name: 'x' } },
      { method: 'GET', url: '/api/pos/menu/prices', codes: ['menu.view'] },
      { method: 'PUT', url: '/api/pos/menu/prices', codes: ['menu.price'], body: {} },
      { method: 'GET', url: `/api/pos/menu/price-history?size_id=${ZERO_ID}`, codes: ['menu.price'] },
    ];

    it('every route is registered and refuses (403 FORBIDDEN) a caller without its code, before reading anything', async () => {
      // Keeper holds no POS code: every route answering 403 (not 404) also shows it is registered.
      const holders: Record<string, string[]> = {
        Keeper: [], Viewer: ['menu.view'], SetupOnly: ['pos.setup'], ManageOnly: ['menu.view', 'menu.manage', 'pos.setup'],
        PriceOnly: ['menu.view', 'menu.price'],
      };
      let refused = 0;
      for (const [who, held] of Object.entries(holders)) {
        for (const route of ROUTES) {
          const allowed = route.any ? route.codes.some(c => held.includes(c)) : route.codes.every(c => held.includes(c));
          const response = await call(who, route.method, route.url, route.body);
          if (allowed) {
            expect(response.statusCode, `${who} ${route.method} ${route.url}`).not.toBe(403);
          } else {
            expect(response.statusCode, `${who} ${route.method} ${route.url}`).toBe(403);
            expect(response.json().error).toBe('FORBIDDEN');
            refused += 1;
          }
        }
      }
      expect(refused).toBeGreaterThan(60);
      // No DELETE route exists: records are switched off, never deleted.
      for (const url of [`/api/pos/departments/${ZERO_ID}`, `/api/pos/counters/${ZERO_ID}`, `/api/pos/tables/${ZERO_ID}`,
        `/api/pos/menu/categories/${ZERO_ID}`, `/api/pos/menu/items/${ZERO_ID}`, `/api/pos/menu/items/${ZERO_ID}/sizes/${ZERO_ID}`,
        `/api/pos/menu/addon-groups/${ZERO_ID}`, `/api/pos/menu/addon-groups/${ZERO_ID}/addons/${ZERO_ID}`]) {
        expect((await call('Owner', 'DELETE', url)).statusCode).toBe(404);
      }
      // Without a login: 401.
      expect((await app.inject({ method: 'GET', url: '/api/pos/menu' })).statusCode).toBe(401);
    });

    it('plan point 2: without menu.price every price-setting request is 403 and the database is unchanged', async () => {
      const d = await dept();
      const c = await category();
      const created = await item({ department_id: d, category_id: c, price: '500' });
      const g = await group();
      const before = await state();
      const refusals = [
        await call('ManageOnly', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('No price'), category_id: c, department_id: d, price: '1' }),
        await call('ManageOnly', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('No price'), category_id: c, price: '1',
          parts: [{ label: 'x', quantity: 1, kind: 'FIXED', option_size_ids: [created.sizes[0].id] }] }),
        await call('ManageOnly', 'POST', `/api/pos/menu/items/${created.id}/sizes`, { name: 'Large', price: '700' }),
        await call('ManageOnly', 'POST', `/api/pos/menu/addon-groups/${g.id}/addons`, { name: 'Olives', price: '50' }),
        await call('ManageOnly', 'POST', '/api/pos/menu/addon-groups', { name: uniq('G'), addons: [{ name: 'a', price: '1' }] }),
        await call('ManageOnly', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: created.sizes[0].id, price: '600', expected_price: '500' }] }),
        await call('ManageOnly', 'GET', `/api/pos/menu/price-history?item_id=${created.id}`),
      ];
      for (const response of refusals) expect([response.statusCode, response.json().error]).toEqual([403, 'FORBIDDEN']);
      expect(await state()).toEqual(before);
      // menu.manage alone may still edit what has no price, and create a group without add-ons.
      await ok('ManageOnly', 'PATCH', `/api/pos/menu/items/${created.id}`, { name_ur: 'نام' });
      await ok('ManageOnly', 'POST', '/api/pos/menu/addon-groups', { name: uniq('Empty group') });
    });
  });

  describe('departments, counters, tables, categories (contract 5.4)', () => {
    it('department writes raise the menu version and answer X-Menu-Version; counter and table writes do not', async () => {
      const v0 = BigInt(await menuVersion());
      const created = await ok('Manager', 'POST', '/api/pos/departments', { name: uniq('Pizza'), sort_order: 3 });
      expect(created.headers['x-menu-version']).toBe(String(v0 + 1n));
      expect(created.json()).toMatchObject({ sort_order: 3, active: true, active_item_count: 0 });
      expect(Object.keys(created.json()).sort()).toEqual(['active', 'active_item_count', 'created_at', 'id', 'name', 'sort_order', 'stock_location_id', 'updated_at']); // RCP-1 8.6: + stock_location_id
      expect(await lastAudit()).toMatchObject({ entity_type: 'DEPARTMENT', entity_id: created.json().id, action: 'CREATE',
        actor_id: users.Manager!.id, actor_role: 'MANAGER', menu_version: String(v0 + 1n), before_data: null, after_data: created.json() });

      for (const path of ['counters', 'tables']) {
        const versionBefore = await menuVersion();
        const row = await ok('Manager', 'POST', `/api/pos/${path}`, { name: uniq('POS') });
        expect(row.headers['x-menu-version']).toBeUndefined();
        expect(Object.keys(row.json()).sort()).toEqual(['active', 'created_at', ...(path === 'tables' ? ['hall_id', 'hall_name'] : []), 'id', 'name',
          ...(path === 'tables' ? ['seats'] : []), 'sort_order', 'updated_at']); // Mahir 9.2: a table's hall and seats
        expect(await lastAudit()).toMatchObject({ entity_type: path === 'counters' ? 'COUNTER' : 'TABLE', action: 'CREATE', menu_version: null });
        const off = await ok('Manager', 'PATCH', `/api/pos/${path}/${row.json().id}`, { active: false });
        expect(off.json().active).toBe(false);
        expect(off.headers['x-menu-version']).toBeUndefined();
        expect((await ok('Manager', 'PATCH', `/api/pos/${path}/${row.json().id}`, { active: true })).json().active).toBe(true);
        expect(await lastAudit()).toMatchObject({ action: 'UPDATE', before_data: { active: false }, after_data: { active: true } });
        expect(await menuVersion()).toBe(versionBefore);
        const list = await ok('Manager', 'GET', `/api/pos/${path}`);
        expect(list.headers['x-menu-version']).toBeUndefined();
      }
      const list = await ok('Viewer', 'GET', '/api/pos/departments');
      expect(list.headers['x-menu-version']).toBe(await menuVersion());
    });

    it('names are unique per branch ignoring letter case (409 DUPLICATE_* with existing_id); an unchanged PATCH writes nothing', async () => {
      const name = uniq('Biryani');
      const first = (await ok('Owner', 'POST', '/api/pos/departments', { name })).json();
      const again = await call('Owner', 'POST', '/api/pos/departments', { name: name.toUpperCase() });
      expect([again.statusCode, again.json()]).toEqual([409, expect.objectContaining({ error: 'DUPLICATE_DEPARTMENT_NAME', existing_id: first.id })]);
      for (const [path, code] of [['counters', 'DUPLICATE_COUNTER_NAME'], ['tables', 'DUPLICATE_TABLE_NAME']] as const) {
        const row = (await ok('Owner', 'POST', `/api/pos/${path}`, { name: `T ${name}` })).json();
        const dup = await call('Owner', 'POST', `/api/pos/${path}`, { name: `t ${name.toLowerCase()}` });
        expect([dup.statusCode, dup.json().error, dup.json().existing_id]).toEqual([409, code, row.id]);
      }
      const cat = (await ok('Owner', 'POST', '/api/pos/menu/categories', { name, name_ur: '  ' })).json();
      expect(cat.name_ur).toBeNull();
      const dupCat = await call('Owner', 'POST', '/api/pos/menu/categories', { name: ` ${name.toLowerCase()} ` });
      expect([dupCat.statusCode, dupCat.json().error, dupCat.json().existing_id]).toEqual([409, 'DUPLICATE_MENU_CATEGORY_NAME', cat.id]);

      const before = await state();
      const same = await ok('Owner', 'PATCH', `/api/pos/departments/${first.id}`, { name: first.name, active: true });
      expect(same.headers['x-menu-version']).toBe(before.version);
      expect(await state()).toEqual(before);
      // Bad shapes: unknown property, untrimmed-only, control character, empty patch.
      for (const body of [{ name: 'x', colour: 'red' }, { name: '   ' }, { name: 'a\u0007b' }, {}]) {
        const bad = await call('Owner', 'POST', '/api/pos/departments', body);
        expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
      }
      expect((await call('Owner', 'PATCH', `/api/pos/departments/${first.id}`, {})).statusCode).toBe(400);
      expect((await call('Owner', 'PATCH', '/api/pos/departments/not-a-uuid', { name: 'x' })).statusCode).toBe(400);
    });

    it('names: Urdu with ZWNJ / ZWJ / LRM / RLM accepted; controls, bidi overrides, isolates, BOM, ZWSP and invisible-only names refused', async () => {
      const urdu = `\u06A9\u0631\u0627\u0646\u200C\u0686\u06CC ${randomUUID().slice(0, 4)}`;
      const created = await ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Joiners'), name_ur: urdu });
      expect(created.json().name_ur).toBe(urdu);
      for (const nameUr of ['\u0628\u200D\u0631', '\u200F\u067E\u06CC\u0632\u0627', '\u200E\u0679\u06A9\u0627']) {
        expect((await ok('Owner', 'PATCH', `/api/pos/menu/categories/${created.json().id}`, { name_ur: nameUr })).json().name_ur).toBe(nameUr);
      }
      const d = await dept();
      const bad = ['Pi\u202Ezza', 'Pi\u202Azza', 'Pi\u2066zza', 'Pi\u2069zza', 'Pi\u200Bzza', '\u200B', 'Pi\uFEFFzza', 'Pi\u0085zza',
        'Pi\u009Fzza', 'Pi\u0000zza', '\u200F', '\u200C\u200D', '\u200E \u200F',
        // POS-1 re-check (pos-2-contract 19): separators, invisible operators and Hangul fillers.
        'Pi\u2028zza', 'Pi\u2029zza', 'Pi\u2060zza', 'Pi\u2061zza', 'Pi\u2064zza', 'Pi\u115Fzza', 'Pi\u1160zza', 'Pi\u3164zza', 'Pi\uFFA0zza',
        '\u3164', '\uFFA0\u115F', '\u2060'];
      const before = await state();
      for (const value of bad) {
        for (const [url, body] of [
          ['/api/pos/departments', { name: value }],
          ['/api/pos/menu/categories', { name: value }],
          ['/api/pos/menu/categories', { name: uniq('Cat'), name_ur: value }],
          ['/api/pos/menu/items', { kind: 'ITEM', name: uniq('Item'), category_id: created.json().id, department_id: d, sizes: [{ name: value, price: '1' }] }],
          ['/api/pos/menu/addon-groups', { name: uniq('Group'), addons: [{ name: 'Cheese', name_ur: value, price: '1' }] }],
          ['/api/pos/menu/items', { kind: 'DEAL', name: uniq('Deal'), category_id: created.json().id, price: '1',
            parts: [{ label: value, quantity: 1, kind: 'FIXED', option_size_ids: [ZERO_ID] }] }],
        ] as [string, Record<string, unknown>][]) {
          const response = await call('Owner', 'POST', url, body);
          expect([response.statusCode, response.json().error], `${url} ${JSON.stringify(value)}`).toEqual([400, 'VALIDATION_ERROR']);
        }
      }
      expect(await state()).toEqual(before);
    });

    it('a refused character gets the plain staff message', async () => {
      const response = await call('Owner', 'POST', '/api/pos/departments', { name: 'Pi\u2060zza' });
      expect(response.statusCode).toBe(400);
      expect(JSON.stringify(response.json())).toContain('Name has a hidden or special character; please retype it.');
    });

    it('look-alike names (ZWNJ / ZWJ / LRM / RLM at the ends or inside) are one name: edges stripped, duplicates refused (pos-2-contract 19)', async () => {
      const base = uniq('Grill');
      const first = (await ok('Owner', 'POST', '/api/pos/departments', { name: `\u200C ${base}\u200F ` })).json();
      expect(first.name).toBe(base);
      for (const lookAlike of [`${base}\u200C`, `\u200E${base}`, `${base.slice(0, 2)}\u200D${base.slice(2)}`, `${base.toUpperCase()}\u200F`]) {
        const dup = await call('Owner', 'POST', '/api/pos/departments', { name: lookAlike });
        expect([dup.statusCode, dup.json().error, dup.json().existing_id], JSON.stringify(lookAlike)).toEqual([409, 'DUPLICATE_DEPARTMENT_NAME', first.id]);
      }
      // Same rule for the other name kinds (one each).
      const cat = (await ok('Owner', 'POST', '/api/pos/menu/categories', { name: base })).json();
      const dupCat = await call('Owner', 'POST', '/api/pos/menu/categories', { name: `${base.slice(0, 3)}\u200C${base.slice(3)}` });
      expect([dupCat.statusCode, dupCat.json().error, dupCat.json().existing_id]).toEqual([409, 'DUPLICATE_MENU_CATEGORY_NAME', cat.id]);
      const group = await call('Owner', 'POST', '/api/pos/menu/addon-groups', { name: uniq('Group'), addons: [{ name: 'Cheese', price: '1' }, { name: 'Che\u200Cese', price: '1' }] });
      expect([group.statusCode, group.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    });

    it('look-alikes through other invisible characters are refused, NFC forms are one name, Urdu stays (review fix S-MINOR-1, contract 20)', async () => {
      const base = `Grill ${randomUUID().slice(0, 6)}`;
      const first = (await ok('Owner', 'POST', '/api/pos/departments', { name: base })).json();
      const before = await state();
      for (const probe of [`Gri­${base.slice(3)}`, `Gri͏${base.slice(3)}`, `Gri؜${base.slice(3)}`, `Gri᠎${base.slice(3)}`,
        `Gri⁪${base.slice(3)}`, `Gri឴${base.slice(3)}`, `${base}️`, `${base}\u{e0041}`, `${base}⠀`, '⠀']) {
        const response = await call('Owner', 'POST', '/api/pos/departments', { name: probe });
        expect([response.statusCode, response.json().error], JSON.stringify(probe)).toEqual([400, 'VALIDATION_ERROR']);
      }
      expect(await state()).toEqual(before);
      expect(first.name).toBe(base);
      const cafe = (await ok('Owner', 'POST', '/api/pos/menu/categories', { name: `Café ${base}` })).json();
      const decomposed = await call('Owner', 'POST', '/api/pos/menu/categories', { name: `Café ${base}` });
      expect([decomposed.statusCode, decomposed.json().error, decomposed.json().existing_id]).toEqual([409, 'DUPLICATE_MENU_CATEGORY_NAME', cafe.id]);
      const nfc = (await ok('Owner', 'POST', '/api/pos/departments', { name: `Café ${base}` })).json();
      expect(nfc.name).toBe(`Café ${base}`);
      const urdu = `کران‌چی پِیزا، ٹکا۔ ${base.slice(6)}`;
      expect((await ok('Owner', 'POST', '/api/pos/departments', { name: urdu })).json().name).toBe(urdu);
    });

    it('categories: create, rename, switch off and on; counts active items and deals', async () => {
      const d = await dept();
      const created = await ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Rolls'), name_ur: 'رول', sort_order: 2 });
      expect(created.json()).toMatchObject({ name_ur: 'رول', sort_order: 2, active: true, active_item_count: 0 });
      expect(created.headers['x-menu-version']).toBe(await menuVersion());
      await item({ department_id: d, category_id: created.json().id, price: '100' });
      const off = await ok('Manager', 'PATCH', `/api/pos/menu/categories/${created.json().id}`, { active: false, name_ur: '' });
      expect(off.json()).toMatchObject({ active: false, name_ur: null, active_item_count: 1 });
      expect(await lastAudit()).toMatchObject({ entity_type: 'CATEGORY', action: 'UPDATE', before_data: { active: true }, after_data: { active: false } });
      expect((await ok('Manager', 'PATCH', `/api/pos/menu/categories/${created.json().id}`, { active: true })).json().active).toBe(true);
    });
  });

  describe('items and deals (plan points 1, 3, 5)', () => {
    it('point 1: sizes Medium and Large each with its own price and a history row; one price makes "Regular"', async () => {
      const d = await dept();
      const c = await category();
      const before = await state();
      const created = await ok('Manager', 'POST', '/api/pos/menu/items', {
        kind: 'ITEM', name: uniq('Tikka Pizza'), name_ur: 'ٹکا پیزا', code: 'PZ-01', category_id: c, department_id: d,
        sizes: [{ name: 'Medium', price: '1200' }, { name: 'Large', price: '1650.5' }],
      });
      const body = created.json();
      expect(created.headers['x-menu-version']).toBe(String(BigInt(before.version) + 1n));
      expect(body.sizes.map((s: { name: string; price: string; active: boolean; used_in_deals: number }) => [s.name, s.price, s.active, s.used_in_deals]))
        .toEqual([['Medium', '1200.00', true, 0], ['Large', '1650.50', true, 0]]);
      expect(body).toMatchObject({ kind: 'ITEM', code: 'PZ-01', department_id: d, department_active: true, category_active: true,
        sellable: true, not_sellable_reason: null, deal_parts: null, addon_groups: [], available: true });
      const history = (await admin.query(
        `SELECT old_price, new_price::text, source, actor_id, actor_role, import_batch_id FROM menu_price_history
         WHERE menu_item_size_id = ANY($1::uuid[]) ORDER BY new_price`, [body.sizes.map((s: { id: string }) => s.id)],
      )).rows;
      expect(history).toEqual([
        { old_price: null, new_price: '1200.00', source: 'SCREEN', actor_id: users.Manager!.id, actor_role: 'MANAGER', import_batch_id: null },
        { old_price: null, new_price: '1650.50', source: 'SCREEN', actor_id: users.Manager!.id, actor_role: 'MANAGER', import_batch_id: null },
      ]);
      expect(await lastAudit()).toMatchObject({ entity_type: 'ITEM', entity_id: body.id, action: 'CREATE', before_data: null, after_data: body });
      expect((await state()).audit).toBe(before.audit + 1);

      const single = await item({ department_id: d, category_id: c, price: '250' });
      expect(single.sizes.map((s: { name: string; price: string }) => [s.name, s.price])).toEqual([['Regular', '250.00']]);

      for (const extra of [{ price: '1', sizes: [{ name: 'A', price: '1' }] }, {}]) {
        const bad = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Bad'), category_id: c, department_id: d, ...extra });
        expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
      }
      for (const price of ['-1', '1.234', '10000000', '01', '1e3', 12]) {
        const bad = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Bad'), category_id: c, department_id: d, price });
        expect(bad.statusCode, String(price)).toBe(400);
      }
      const dup = await call('Owner', 'POST', `/api/pos/menu/items/${body.id}/sizes`, { name: 'LARGE', price: '1' });
      expect([dup.statusCode, dup.json().error, dup.json().existing_id]).toEqual([409, 'DUPLICATE_SIZE_NAME', body.sizes[1].id]);
      const dupName = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: body.name.toUpperCase(), category_id: c, department_id: d, price: '1' });
      expect([dupName.statusCode, dupName.json().error, dupName.json().existing_id]).toEqual([409, 'DUPLICATE_MENU_ITEM_NAME', body.id]);
      const dupCode = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Other'), code: 'pz-01', category_id: c, department_id: d, price: '1' });
      expect([dupCode.statusCode, dupCode.json().error, dupCode.json().existing_id]).toEqual([409, 'DUPLICATE_MENU_ITEM_CODE', body.id]);

      // A third size, then the last active size cannot be switched off.
      const added = await ok('Manager', 'POST', `/api/pos/menu/items/${body.id}/sizes`, { name: 'Family', price: '2000' });
      expect(added.json().sizes.map((s: { name: string }) => s.name)).toEqual(['Medium', 'Large', 'Family']);
      const family = added.json().sizes[2];
      expect(await lastAudit()).toMatchObject({ entity_type: 'SIZE', entity_id: family.id, action: 'CREATE' });
      expect((await admin.query('SELECT old_price, new_price::text FROM menu_price_history WHERE menu_item_size_id = $1', [family.id])).rows)
        .toEqual([{ old_price: null, new_price: '2000.00' }]);
      await ok('Manager', 'PATCH', `/api/pos/menu/items/${body.id}/sizes/${body.sizes[0].id}`, { active: false });
      await ok('Manager', 'PATCH', `/api/pos/menu/items/${body.id}/sizes/${body.sizes[1].id}`, { active: false });
      expect(await lastAudit()).toMatchObject({ entity_type: 'SIZE', action: 'UPDATE', before_data: { active: true }, after_data: { active: false } });
      const last = await call('Manager', 'PATCH', `/api/pos/menu/items/${body.id}/sizes/${family.id}`, { active: false });
      expect([last.statusCode, last.json().error]).toEqual([409, 'LAST_ACTIVE_SIZE']);
      const renamed = await ok('Manager', 'PATCH', `/api/pos/menu/items/${body.id}/sizes/${body.sizes[0].id}`, { active: true, name: 'Med' });
      expect(renamed.json().sizes[0]).toMatchObject({ name: 'Med', active: true });
      // Switched off sizes are listed after the active ones.
      expect(renamed.json().sizes.map((s: { active: boolean }) => s.active)).toEqual([true, true, false]);
      // A PATCH of a size carries no price.
      expect((await call('Manager', 'PATCH', `/api/pos/menu/items/${body.id}/sizes/${family.id}`, { price: '1' })).statusCode).toBe(400);
      // A size not under this item: 404.
      const other = await item({ department_id: d, category_id: c, price: '1' });
      const wrong = await call('Manager', 'PATCH', `/api/pos/menu/items/${body.id}/sizes/${other.sizes[0].id}`, { name: 'x' });
      expect([wrong.statusCode, wrong.json().error]).toEqual([404, 'MENU_SIZE_NOT_FOUND']);
    });

    it('point 3: an ITEM needs a department (400 DEPARTMENT_REQUIRED), a DEAL has none; inactive references are refused (409)', async () => {
      const d = await dept();
      const c = await category();
      for (const extra of [{}, { department_id: null }]) {
        const missing = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('No dept'), category_id: c, price: '1', ...extra });
        expect([missing.statusCode, missing.json().error]).toEqual([400, 'DEPARTMENT_REQUIRED']);
      }
      const it1 = await item({ department_id: d, category_id: c, price: '100' });
      const nulled = await call('Owner', 'PATCH', `/api/pos/menu/items/${it1.id}`, { department_id: null });
      expect([nulled.statusCode, nulled.json().error]).toEqual([400, 'DEPARTMENT_REQUIRED']);
      const parts = [{ label: 'Main', quantity: 1, kind: 'FIXED', option_size_ids: [it1.sizes[0].id] }];
      const dealWithDept = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('D'), category_id: c, department_id: d, price: '1', parts });
      expect([dealWithDept.statusCode, dealWithDept.json().error]).toEqual([400, 'VALIDATION_ERROR']);
      const created = await deal({ category_id: c, price: '900', parts });
      expect(created).toMatchObject({ kind: 'DEAL', department_id: null, department_active: null, department_name: null, addon_groups: [] });
      expect(created.sizes).toEqual([expect.objectContaining({ name: 'Regular', price: '900.00', active: true })]);
      const patchDealDept = await call('Owner', 'PATCH', `/api/pos/menu/items/${created.id}`, { department_id: d });
      expect([patchDealDept.statusCode, patchDealDept.json().error]).toEqual([400, 'VALIDATION_ERROR']);

      const offDept = await dept();
      await ok('Owner', 'PATCH', `/api/pos/departments/${offDept}`, { active: false });
      const inactive = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('X'), category_id: c, department_id: offDept, price: '1' });
      expect([inactive.statusCode, inactive.json()]).toEqual([409, expect.objectContaining({ error: 'DEPARTMENT_INACTIVE', ids: [offDept] })]);
      const moved = await call('Owner', 'PATCH', `/api/pos/menu/items/${it1.id}`, { department_id: offDept });
      expect([moved.statusCode, moved.json().error]).toEqual([409, 'DEPARTMENT_INACTIVE']);
      const offCat = await category();
      await ok('Owner', 'PATCH', `/api/pos/menu/categories/${offCat}`, { active: false });
      const inCat = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('X'), category_id: offCat, department_id: d, price: '1' });
      expect([inCat.statusCode, inCat.json()]).toEqual([409, expect.objectContaining({ error: 'MENU_CATEGORY_INACTIVE', ids: [offCat] })]);
      const unknown = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('X'), category_id: ZERO_ID, department_id: d, price: '1' });
      expect([unknown.statusCode, unknown.json()]).toEqual([404, expect.objectContaining({ error: 'MENU_CATEGORY_NOT_FOUND', ids: [ZERO_ID] })]);
      const unknownDept = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('X'), category_id: c, department_id: ZERO_ID, price: '1' });
      expect([unknownDept.statusCode, unknownDept.json().error]).toEqual([404, 'POS_DEPARTMENT_NOT_FOUND']);
      // Add a size to a deal, or switch its size off: 409 DEAL_SIZE_FIXED. Renaming it is allowed.
      const add = await call('Owner', 'POST', `/api/pos/menu/items/${created.id}/sizes`, { name: 'Large', price: '1' });
      expect([add.statusCode, add.json().error]).toEqual([409, 'DEAL_SIZE_FIXED']);
      const off = await call('Owner', 'PATCH', `/api/pos/menu/items/${created.id}/sizes/${created.sizes[0].id}`, { active: false });
      expect([off.statusCode, off.json().error]).toEqual([409, 'DEAL_SIZE_FIXED']);
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${created.id}/sizes/${created.sizes[0].id}`, { name: 'Deal price' });
      // Add-on groups attach to ITEMs only.
      const linkDeal = await call('Owner', 'PUT', `/api/pos/menu/items/${created.id}/addon-groups`, { addon_group_ids: [] });
      expect([linkDeal.statusCode, linkDeal.json().error]).toEqual([400, 'VALIDATION_ERROR']);
      const partsOnItem = await call('Owner', 'PUT', `/api/pos/menu/items/${it1.id}/deal-parts`, { parts });
      expect([partsOnItem.statusCode, partsOnItem.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    });

    it('add-on groups: create with add-ons (history), link to an item in order, unlink by switching off; inactive group refused', async () => {
      const d = await dept();
      const c = await category();
      const g1 = await group([{ name: 'Cheese', price: '150' }, { name: 'Olives', price: '80.5' }]);
      expect(g1).toMatchObject({ item_count: 0, active: true });
      expect(g1.addons.map((a: { name: string; price: string }) => [a.name, a.price])).toEqual([['Cheese', '150.00'], ['Olives', '80.50']]);
      expect((await admin.query('SELECT count(*)::int AS n FROM menu_price_history WHERE menu_addon_id = ANY($1::uuid[]) AND old_price IS NULL',
        [g1.addons.map((a: { id: string }) => a.id)])).rows[0].n).toBe(2);
      const g2 = await group([]);
      const created = await item({ department_id: d, category_id: c, price: '300', addon_group_ids: [g2.id, g1.id] });
      expect(created.addon_groups.map((l: { addon_group_id: string; sort_order: number }) => [l.addon_group_id, l.sort_order])).toEqual([[g2.id, 0], [g1.id, 1]]);
      const relinked = await ok('Owner', 'PUT', `/api/pos/menu/items/${created.id}/addon-groups`, { addon_group_ids: [g1.id] });
      expect(relinked.json().addon_groups.map((l: { addon_group_id: string }) => l.addon_group_id)).toEqual([g1.id]);
      expect(await lastAudit()).toMatchObject({ entity_type: 'ITEM', action: 'UPDATE', before_data: { addon_group_ids: [g2.id, g1.id] }, after_data: { addon_group_ids: [g1.id] } });
      const before = await state();
      await ok('Owner', 'PUT', `/api/pos/menu/items/${created.id}/addon-groups`, { addon_group_ids: [g1.id] });
      expect(await state()).toEqual(before);
      expect((await call('Owner', 'PUT', `/api/pos/menu/items/${created.id}/addon-groups`, { addon_group_ids: [g1.id, g1.id] })).statusCode).toBe(400);
      await ok('Owner', 'PATCH', `/api/pos/menu/addon-groups/${g2.id}`, { active: false });
      const relinkOff = await call('Owner', 'PUT', `/api/pos/menu/items/${created.id}/addon-groups`, { addon_group_ids: [g1.id, g2.id] });
      expect([relinkOff.statusCode, relinkOff.json()]).toEqual([409, expect.objectContaining({ error: 'ADDON_GROUP_INACTIVE', ids: [g2.id] })]);
      const addToOff = await call('Owner', 'POST', `/api/pos/menu/addon-groups/${g2.id}/addons`, { name: 'x', price: '1' });
      expect([addToOff.statusCode, addToOff.json().error]).toEqual([409, 'ADDON_GROUP_INACTIVE']);
      const unknown = await call('Owner', 'PUT', `/api/pos/menu/items/${created.id}/addon-groups`, { addon_group_ids: [ZERO_ID] });
      expect([unknown.statusCode, unknown.json()]).toEqual([404, expect.objectContaining({ error: 'ADDON_GROUP_NOT_FOUND', ids: [ZERO_ID] })]);
      const dupAddon = await call('Owner', 'POST', `/api/pos/menu/addon-groups/${g1.id}/addons`, { name: 'cheese', price: '1' });
      expect([dupAddon.statusCode, dupAddon.json().existing_id]).toEqual([409, g1.addons[0].id]);
      const dupGroup = await call('Owner', 'POST', '/api/pos/menu/addon-groups', { name: g1.name.toLowerCase() });
      expect([dupGroup.statusCode, dupGroup.json().error, dupGroup.json().existing_id]).toEqual([409, 'DUPLICATE_ADDON_GROUP_NAME', g1.id]);
      const added = await ok('Owner', 'POST', `/api/pos/menu/addon-groups/${g1.id}/addons`, { name: 'Jalapeno', price: '60' });
      expect(added.json().addons.map((a: { name: string }) => a.name)).toEqual(['Cheese', 'Olives', 'Jalapeno']);
      expect(added.json().item_count).toBe(1);
      const offAddon = await ok('Owner', 'PATCH', `/api/pos/menu/addon-groups/${g1.id}/addons/${g1.addons[0].id}`, { active: false });
      expect(offAddon.json().addons.map((a: { name: string; active: boolean }) => [a.name, a.active])).toEqual([['Olives', true], ['Jalapeno', true], ['Cheese', false]]);
      expect(await lastAudit()).toMatchObject({ entity_type: 'ADDON', entity_id: g1.addons[0].id, action: 'UPDATE' });
      const wrongGroup = await call('Owner', 'PATCH', `/api/pos/menu/addon-groups/${g2.id}/addons/${g1.addons[1].id}`, { name: 'x' });
      expect([wrongGroup.statusCode, wrongGroup.json().error]).toEqual([404, 'ADDON_NOT_FOUND']);
    });

    it('point 4: a deal with one FIXED part and one CHOICE part of three options: the selling menu shows it once, one price, exactly those options', async () => {
      const pizzaDept = await dept();
      const drinkDept = await dept();
      const c = await category();
      const dealCat = await category(uniq('Deals'));
      const g = await group([{ name: 'Extra cheese', price: '150' }]);
      const pizza = await item({ department_id: pizzaDept, category_id: c, sizes: [{ name: 'Medium', price: '1200' }, { name: 'Large', price: '1650' }], addon_group_ids: [g.id] });
      const drinks = await Promise.all(['Pepsi', '7up', 'Dew'].map(async n => (await item({ name: uniq(n), department_id: drinkDept, category_id: c, price: '120' })).sizes[0].id as string));
      const created = await deal({ category_id: dealCat, price: '1500', parts: [
        { label: 'Medium pizza', quantity: 1, kind: 'FIXED', option_size_ids: [pizza.sizes[0].id] },
        { label: 'Drink', label_ur: 'مشروب', quantity: 2, kind: 'CHOICE', option_size_ids: drinks },
      ] });
      expect(created.deal_parts.map((p: { kind: string; options: unknown[]; sort_order: number }) => [p.kind, p.options.length, p.sort_order]))
        .toEqual([['FIXED', 1, 0], ['CHOICE', 3, 1]]);
      expect(created.deal_parts[1].options[0]).toMatchObject({ size_id: drinks[0], price: '120.00', offered: true, sort_order: 0 });
      expect(created).toMatchObject({ sellable: true, not_sellable_reason: null });
      // Used-in-deals count on the item's size.
      expect((await ok('Owner', 'GET', `/api/pos/menu/items/${pizza.id}`)).json().sizes[0].used_in_deals).toBe(1);

      const menu = await sellingMenu();
      const entries = menu.categories.flatMap(cat => cat.items).filter(i => i.id === created.id);
      expect(entries).toHaveLength(1);
      const entry = entries[0]!;
      expect(entry.sizes).toEqual([{ id: created.sizes[0].id, name: 'Regular', name_ur: null, price: '1500.00' }]);
      expect(entry.department_id).toBeNull();
      expect(entry.addon_group_ids).toEqual([]);
      const parts = entry.deal_parts as { kind: string; label_ur: string | null; quantity: number; options: Record<string, unknown>[] }[];
      expect(parts.map(p => [p.kind, p.quantity])).toEqual([['FIXED', 1], ['CHOICE', 2]]);
      expect(parts[0]!.options).toEqual([{ size_id: pizza.sizes[0].id, item_id: pizza.id, item_name: pizza.name, item_name_ur: null,
        size_name: 'Medium', size_name_ur: null, extra_price: '0.00', department_id: pizzaDept, addon_group_ids: [g.id] }]);
      expect(parts[1]!.options.map(o => o.size_id)).toEqual(drinks);
      expect(parts[1]!.label_ur).toBe('مشروب');
      for (const option of parts.flatMap(p => p.options)) expect(option).not.toHaveProperty('price');

      // Option rules.
      const fixedTwo = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('Bad'), category_id: dealCat, price: '1',
        parts: [{ label: 'ok', quantity: 1, kind: 'CHOICE', option_size_ids: drinks }, { label: 'x', quantity: 1, kind: 'FIXED', option_size_ids: drinks.slice(0, 2) },
          { label: 'y', quantity: 1, kind: 'CHOICE', option_size_ids: [drinks[0]] }, { label: 'z', quantity: 1, kind: 'CHOICE', option_size_ids: [drinks[0], drinks[0]] }] });
      expect([fixedTwo.statusCode, fixedTwo.json()]).toEqual([400, expect.objectContaining({ error: 'DEAL_PART_OPTIONS_INVALID', parts: [1, 2, 3] })]);
      const dealSize = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('Nested'), category_id: dealCat, price: '1',
        parts: [{ label: 'x', quantity: 1, kind: 'FIXED', option_size_ids: [created.sizes[0].id] }] });
      expect([dealSize.statusCode, dealSize.json()]).toEqual([400, expect.objectContaining({ error: 'DEAL_OPTION_NOT_ITEM', size_ids: [created.sizes[0].id] })]);
      const noParts = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('Empty'), category_id: dealCat, price: '1', parts: [] });
      expect([noParts.statusCode, noParts.json().error]).toEqual([400, 'VALIDATION_ERROR']);
      const unknownSize = await call('Owner', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('U'), category_id: dealCat, price: '1',
        parts: [{ label: 'x', quantity: 1, kind: 'FIXED', option_size_ids: [ZERO_ID] }] });
      expect([unknownSize.statusCode, unknownSize.json()]).toEqual([404, expect.objectContaining({ error: 'MENU_SIZE_NOT_FOUND', ids: [ZERO_ID] })]);

      // PUT deal-parts keeps part ids, switches off removed parts and options, adds new ones.
      const fixedId = created.deal_parts[0].id;
      const choiceId = created.deal_parts[1].id;
      const replaced = await ok('Owner', 'PUT', `/api/pos/menu/items/${created.id}/deal-parts`, { parts: [
        { id: choiceId, label: 'Cold drink', quantity: 1, kind: 'CHOICE', option_size_ids: [drinks[2], drinks[0]] },
        { label: 'Large pizza', quantity: 1, kind: 'FIXED', option_size_ids: [pizza.sizes[1].id] },
      ] });
      const after = replaced.json();
      expect(after.deal_parts.map((p: { id: string; label: string; sort_order: number }) => [p.label, p.sort_order])).toEqual([['Cold drink', 0], ['Large pizza', 1]]);
      expect(after.deal_parts[0].id).toBe(choiceId);
      expect(after.deal_parts[0].options.map((o: { size_id: string }) => o.size_id)).toEqual([drinks[2], drinks[0]]);
      expect(after.deal_parts.map((p: { id: string }) => p.id)).not.toContain(fixedId);
      const stored = (await admin.query('SELECT active FROM menu_deal_part WHERE id = $1', [fixedId])).rows[0];
      expect(stored.active).toBe(false);
      expect((await admin.query('SELECT active FROM menu_deal_part_option WHERE deal_part_id = $1 AND menu_item_size_id = $2', [choiceId, drinks[1]])).rows[0].active).toBe(false);
      expect(await lastAudit()).toMatchObject({ entity_type: 'ITEM', entity_id: created.id, action: 'UPDATE',
        before_data: { deal_parts: created.deal_parts }, after_data: { deal_parts: after.deal_parts } });
      // An option switched on again keeps its row.
      const back = await ok('Owner', 'PUT', `/api/pos/menu/items/${created.id}/deal-parts`, { parts: [
        { id: choiceId, label: 'Cold drink', quantity: 1, kind: 'CHOICE', option_size_ids: drinks },
        { id: after.deal_parts[1].id, label: 'Large pizza', quantity: 1, kind: 'FIXED', option_size_ids: [pizza.sizes[1].id] },
      ] });
      expect(back.json().deal_parts[0].options.map((o: { size_id: string }) => o.size_id)).toEqual(drinks);
      expect((await admin.query('SELECT count(*)::int AS n FROM menu_deal_part_option WHERE deal_part_id = $1', [choiceId])).rows[0].n).toBe(3);
      // A kept part cannot change kind; an unknown part id is refused.
      const kindChange = await call('Owner', 'PUT', `/api/pos/menu/items/${created.id}/deal-parts`, { parts: [
        { id: choiceId, label: 'x', quantity: 1, kind: 'FIXED', option_size_ids: [drinks[0]] }] });
      expect([kindChange.statusCode, kindChange.json().error]).toEqual([400, 'VALIDATION_ERROR']);
      const foreignPart = await call('Owner', 'PUT', `/api/pos/menu/items/${created.id}/deal-parts`, { parts: [
        { id: fixedId, label: 'x', quantity: 1, kind: 'FIXED', option_size_ids: [drinks[0]] }] });
      expect([foreignPart.statusCode, foreignPart.json().error]).toEqual([400, 'VALIDATION_ERROR']);
      // An unchanged PUT writes nothing.
      const before = await state();
      await ok('Owner', 'PUT', `/api/pos/menu/items/${created.id}/deal-parts`, { parts: [
        { id: choiceId, label: 'Cold drink', quantity: 1, kind: 'CHOICE', option_size_ids: drinks },
        { id: after.deal_parts[1].id, label: 'Large pizza', quantity: 1, kind: 'FIXED', option_size_ids: [pizza.sizes[1].id] },
      ] });
      expect(await state()).toEqual(before);
      // A new option must be an active size of an active item.
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${pizza.id}/sizes/${pizza.sizes[0].id}`, { active: false });
      const offOption = await call('Owner', 'PUT', `/api/pos/menu/items/${created.id}/deal-parts`, { parts: [
        { label: 'p', quantity: 1, kind: 'FIXED', option_size_ids: [pizza.sizes[0].id] }] });
      expect([offOption.statusCode, offOption.json()]).toEqual([409, expect.objectContaining({ error: 'MENU_SIZE_INACTIVE', ids: [pizza.sizes[0].id] })]);
    });

    it('point 5: every record can be switched off and on, never deleted; switching an item on needs an active size', async () => {
      const d = await dept();
      const c = await category();
      const g = await group([{ name: 'A', price: '1' }]);
      const created = await item({ department_id: d, category_id: c, price: '10' });
      const patches: [string, string][] = [
        [`/api/pos/departments/${d}`, 'POS_DEPARTMENT'], [`/api/pos/menu/categories/${c}`, 'CAT'], [`/api/pos/menu/items/${created.id}`, 'ITEM'],
        [`/api/pos/menu/addon-groups/${g.id}`, 'GROUP'], [`/api/pos/menu/addon-groups/${g.id}/addons/${g.addons[0].id}`, 'ADDON'],
      ];
      for (const [url] of patches) {
        await ok('Owner', 'PATCH', url, { active: false });
        await ok('Owner', 'PATCH', url, { active: true });
      }
      const counter = (await ok('Owner', 'POST', '/api/pos/counters', { name: uniq('POS') })).json();
      await ok('Owner', 'PATCH', `/api/pos/counters/${counter.id}`, { active: false });
      expect((await ok('Owner', 'GET', '/api/pos/counters?active=false')).json().map((r: { id: string }) => r.id)).toContain(counter.id);
      // An item switched off whose sizes are then all switched off cannot be switched on again.
      const two = await item({ department_id: d, category_id: c, sizes: [{ name: 'S', price: '1' }, { name: 'L', price: '2' }] });
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${two.id}`, { active: false });
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${two.id}/sizes/${two.sizes[0].id}`, { active: false });
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${two.id}/sizes/${two.sizes[1].id}`, { active: false });
      const on = await call('Owner', 'PATCH', `/api/pos/menu/items/${two.id}`, { active: true });
      expect([on.statusCode, on.json().error]).toEqual([409, 'LAST_ACTIVE_SIZE']);
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${two.id}/sizes/${two.sizes[1].id}`, { active: true });
      expect((await ok('Owner', 'PATCH', `/api/pos/menu/items/${two.id}`, { active: true })).json().active).toBe(true);
    });
  });

  describe('the selling menu leaves out switched-off records and what depends on them (5.3.1, one test per row)', () => {
    async function scene() {
      const d = await dept();
      const d2 = await dept();
      const c = await category();
      const dealCat = await category();
      const g = await group([{ name: 'On', price: '10' }, { name: 'Off', price: '20' }]);
      await ok('Owner', 'PATCH', `/api/pos/menu/addon-groups/${g.id}/addons/${g.addons[1].id}`, { active: false });
      const a = await item({ department_id: d, category_id: c, sizes: [{ name: 'S', price: '100' }, { name: 'L', price: '200' }], addon_group_ids: [g.id] });
      const b = await item({ department_id: d2, category_id: c, price: '50' });
      const e = await item({ department_id: d2, category_id: c, price: '60' });
      const dl = await deal({ category_id: dealCat, price: '300', parts: [
        { label: 'A', quantity: 1, kind: 'FIXED', option_size_ids: [a.sizes[0].id] },
        { label: 'Drink', quantity: 1, kind: 'CHOICE', option_size_ids: [b.sizes[0].id, e.sizes[0].id] }] });
      return { d, d2, c, dealCat, g, a, b, e, dl };
    }
    const find = (menu: Awaited<ReturnType<typeof sellingMenu>>, id: string) => menu.categories.flatMap(cat => cat.items).find(i => i.id === id);
    const reason = async (id: string) => (await ok('Owner', 'GET', `/api/pos/menu/items/${id}`)).json() as { sellable: boolean; not_sellable_reason: string | null };

    it('all offered: active departments listed, add-on groups with active add-ons only, sizes in order', async () => {
      const s = await scene();
      const menu = await sellingMenu();
      expect(menu.departments.map(x => x.id)).toEqual(expect.arrayContaining([s.d, s.d2]));
      expect(find(menu, s.a.id)!.sizes).toHaveLength(2);
      expect(find(menu, s.a.id)!.addon_group_ids).toEqual([s.g.id]);
      expect(menu.addon_groups.find(x => x.id === s.g.id)!.addons.map(x => x.id)).toEqual([s.g.addons[0].id]);
      expect(find(menu, s.dl.id)).toBeTruthy();
      expect(menu.menu_version).toBe(await menuVersion());
    });

    it('department switched off: its items and every deal needing one of them leave; the department leaves the list', async () => {
      const s = await scene();
      await ok('Owner', 'PATCH', `/api/pos/departments/${s.d}`, { active: false });
      const menu = await sellingMenu();
      expect(menu.departments.map(x => x.id)).not.toContain(s.d);
      expect(find(menu, s.a.id)).toBeUndefined();
      expect(find(menu, s.dl.id)).toBeUndefined();
      expect(find(menu, s.b.id)).toBeTruthy();
      expect(await reason(s.a.id)).toMatchObject({ sellable: false, not_sellable_reason: 'DEPARTMENT_INACTIVE' });
      expect(await reason(s.dl.id)).toMatchObject({ sellable: false, not_sellable_reason: 'DEAL_PART_UNAVAILABLE' });
      const row = (await ok('Owner', 'GET', `/api/pos/menu/items?search=${encodeURIComponent(s.dl.name)}`)).json()[0];
      expect(row).toMatchObject({ sellable: false, not_sellable_reason: 'DEAL_PART_UNAVAILABLE', size_count: 1, price_from: '300.00', price_to: '300.00' });
      expect((await ok('Owner', 'GET', `/api/pos/menu/items/${s.dl.id}`)).json().deal_parts[0].options[0].offered).toBe(false);
    });

    it('category switched off: the category and its items leave; an empty category is left out', async () => {
      const s = await scene();
      await ok('Owner', 'PATCH', `/api/pos/menu/categories/${s.c}`, { active: false });
      const menu = await sellingMenu();
      expect(menu.categories.map(x => x.id)).not.toContain(s.c);
      expect(await reason(s.b.id)).toMatchObject({ not_sellable_reason: 'CATEGORY_INACTIVE' });
      // The deal's options are items of the switched-off category: still sellable sizes (5.3.1 has no category rule for sizes).
      expect(find(menu, s.dl.id)).toBeTruthy();
      const empty = await category();
      expect((await sellingMenu()).categories.map(x => x.id)).not.toContain(empty);
    });

    it('item switched off: it leaves; a deal whose FIXED option it is leaves; a CHOICE part keeps its other options', async () => {
      const s = await scene();
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${s.b.id}`, { active: false });
      let menu = await sellingMenu();
      expect(find(menu, s.b.id)).toBeUndefined();
      const parts = find(menu, s.dl.id)!.deal_parts as { options: { size_id: string }[] }[];
      expect(parts[1]!.options.map(o => o.size_id)).toEqual([s.e.sizes[0].id]);
      expect(await reason(s.b.id)).toMatchObject({ not_sellable_reason: 'INACTIVE' });
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${s.e.id}`, { active: false });
      menu = await sellingMenu();
      expect(find(menu, s.dl.id)).toBeUndefined();
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${s.a.id}`, { active: false });
      expect(await reason(s.dl.id)).toMatchObject({ not_sellable_reason: 'DEAL_PART_UNAVAILABLE' });
    });

    it('size switched off: not listed, not a deal option; deal switched off leaves', async () => {
      const s = await scene();
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${s.a.id}/sizes/${s.a.sizes[1].id}`, { active: false });
      let menu = await sellingMenu();
      expect((find(menu, s.a.id)!.sizes as { id: string }[]).map((x: { id: string }) => x.id)).toEqual([s.a.sizes[0].id]);
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${s.a.id}/sizes/${s.a.sizes[1].id}`, { active: true });
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${s.a.id}/sizes/${s.a.sizes[0].id}`, { active: false });
      menu = await sellingMenu();
      expect(find(menu, s.dl.id)).toBeUndefined();
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${s.a.id}/sizes/${s.a.sizes[0].id}`, { active: true });
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${s.dl.id}`, { active: false });
      expect(find(await sellingMenu(), s.dl.id)).toBeUndefined();
    });

    it('add-on group switched off, or without an active add-on: not listed and not offered by its items', async () => {
      const s = await scene();
      await ok('Owner', 'PATCH', `/api/pos/menu/addon-groups/${s.g.id}`, { active: false });
      let menu = await sellingMenu();
      expect(menu.addon_groups.map(x => x.id)).not.toContain(s.g.id);
      expect(find(menu, s.a.id)!.addon_group_ids).toEqual([]);
      await ok('Owner', 'PATCH', `/api/pos/menu/addon-groups/${s.g.id}`, { active: true });
      await ok('Owner', 'PATCH', `/api/pos/menu/addon-groups/${s.g.id}/addons/${s.g.addons[0].id}`, { active: false });
      menu = await sellingMenu();
      expect(menu.addon_groups.map(x => x.id)).not.toContain(s.g.id);
      expect(find(menu, s.a.id)!.addon_group_ids).toEqual([]);
    });
  });

  describe('GET /api/pos/menu: ETag, 304, in-memory body (plan point 7)', () => {
    it('200 with ETag and X-Menu-Version; same If-None-Match -> 304 without body; a menu write -> 200 next version; a counter write -> still 304', async () => {
      const first = await ok('Viewer', 'GET', '/api/pos/menu');
      const version = await menuVersion();
      expect(first.headers.etag).toBe(`W/"pos-menu-1-${BRANCH}-${version}"`);
      expect(first.headers['x-menu-version']).toBe(version);
      expect(first.headers['cache-control']).toBe('private, no-cache');
      expect(first.json().menu_version).toBe(version);
      const etag = first.headers.etag as string;
      const again = await call('Viewer', 'GET', '/api/pos/menu', undefined, { 'if-none-match': etag });
      expect([again.statusCode, again.body, again.headers.etag, again.headers['x-menu-version']]).toEqual([304, '', etag, version]);
      expect((await call('Viewer', 'GET', '/api/pos/menu', undefined, { 'if-none-match': `"other", ${etag}` })).statusCode).toBe(304);
      expect((await call('Viewer', 'GET', '/api/pos/menu', undefined, { 'if-none-match': '*' })).statusCode).toBe(304);
      // Still 403 without menu.view, also with If-None-Match.
      const refused = await call('SetupOnly', 'GET', '/api/pos/menu', undefined, { 'if-none-match': etag });
      expect(refused.statusCode).toBe(403);
      // Counter and table writes leave the menu as it is.
      await ok('Owner', 'POST', '/api/pos/counters', { name: uniq('POS') });
      await ok('Owner', 'POST', '/api/pos/tables', { name: uniq('T') });
      expect((await call('Viewer', 'GET', '/api/pos/menu', undefined, { 'if-none-match': etag })).statusCode).toBe(304);
      await category();
      const changed = await call('Viewer', 'GET', '/api/pos/menu', undefined, { 'if-none-match': etag });
      expect(changed.statusCode).toBe(200);
      expect(changed.headers['x-menu-version']).toBe(String(BigInt(version) + 1n));
      // Compressed by the existing hook when asked.
      const gz = await call('Viewer', 'GET', '/api/pos/menu', undefined, { 'accept-encoding': 'gzip' });
      if (Buffer.byteLength(changed.body) >= 1024) expect(gz.headers['content-encoding']).toBe('gzip');
    });

    it('two requests at the same version: the second runs no menu query; a new version builds once', async () => {
      const spy = vi.spyOn(posRepository, 'sellingMenu');
      try {
        await category();
        await ok('Viewer', 'GET', '/api/pos/menu');
        expect(spy).toHaveBeenCalledTimes(1);
        const a = await ok('Manager', 'GET', '/api/pos/menu');
        const b = await ok('Owner', 'GET', '/api/pos/menu');
        expect(spy).toHaveBeenCalledTimes(1);
        expect(a.body).toBe(b.body);
        await category();
        await Promise.all([ok('Viewer', 'GET', '/api/pos/menu'), ok('Manager', 'GET', '/api/pos/menu')]);
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        spy.mockRestore();
      }
    });

    it('a branch without any menu change answers version 0 with empty lists', async () => {
      const response = await ok('Far', 'GET', '/api/pos/menu');
      expect(response.json()).toEqual({ menu_version: '0', departments: [], categories: [], addon_groups: [] });
      expect(response.headers.etag).toBe('W/"pos-menu-1-branch-other-0"');
    });
  });

  describe('prices (plan point 2, contract 5.6)', () => {
    async function priced() {
      const d = await dept();
      const c = await category();
      const a = await item({ department_id: d, category_id: c, sizes: [{ name: 'M', price: '1650' }, { name: 'L', price: '2000' }] });
      const g = await group([{ name: 'Cheese', price: '150' }]);
      return { a, g, c };
    }

    it('PUT saves with history (actor, role, old, new, time), one PRICES audit row, the changed rows; equal prices are unchanged', async () => {
      const { a, g } = await priced();
      const before = await state();
      const response = await ok('PriceOnly', 'PUT', '/api/pos/menu/prices', { changes: [
        { target: 'SIZE', id: a.sizes[0].id, price: '1700', expected_price: '1650.00' },
        { target: 'ADDON', id: g.addons[0].id, price: '150.00', expected_price: '150' },
      ] });
      const body = response.json();
      expect(response.headers['x-menu-version']).toBe(String(BigInt(before.version) + 1n));
      expect(body.menu_version).toBe(response.headers['x-menu-version']);
      expect(body.changed).toEqual([{ target: 'SIZE', id: a.sizes[0].id, old_price: '1650.00', new_price: '1700.00' }]);
      expect(body.unchanged).toEqual([{ target: 'ADDON', id: g.addons[0].id }]);
      expect(body.rows).toEqual([expect.objectContaining({ target: 'SIZE', id: a.sizes[0].id, price: '1700.00', parent_id: a.id,
        item_kind: 'ITEM', last_changed_by_name: 'PriceOnly Person', active: true, parent_active: true })]);
      const history = (await admin.query(
        `SELECT old_price::text, new_price::text, actor_id, actor_role, source, changed_at FROM menu_price_history
         WHERE menu_item_size_id = $1 ORDER BY changed_at`, [a.sizes[0].id])).rows;
      expect(history).toHaveLength(2);
      expect(history[1]).toMatchObject({ old_price: '1650.00', new_price: '1700.00', actor_id: users.PriceOnly!.id, actor_role: 'STORE_KEEPER', source: 'SCREEN' });
      expect(history[1].changed_at).toBeInstanceOf(Date);
      expect(await lastAudit()).toMatchObject({ entity_type: 'PRICES', entity_id: null, action: 'PRICE_CHANGE', menu_version: body.menu_version,
        before_data: [{ target: 'SIZE', id: a.sizes[0].id, price: '1650.00' }], after_data: [{ target: 'SIZE', id: a.sizes[0].id, price: '1700.00' }] });
      expect((await state()).history).toBe(before.history + 1);

      // Nothing changes: nothing written, version not raised, the current version answered.
      const same = await state();
      const unchanged = await ok('PriceOnly', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: a.sizes[0].id, price: '1700', expected_price: '1700' }] });
      expect(unchanged.json()).toEqual({ menu_version: same.version, changed: [], unchanged: [{ target: 'SIZE', id: a.sizes[0].id }], rows: [] });
      expect(await state()).toEqual(same);
    });

    it('a stale expected_price -> 409 PRICE_CHANGED with the current prices and nothing saved; unknown -> 404; bad bodies -> 400', async () => {
      const { a, g } = await priced();
      const before = await state();
      const stale = await call('Owner', 'PUT', '/api/pos/menu/prices', { changes: [
        { target: 'SIZE', id: a.sizes[1].id, price: '2100', expected_price: '2000' },
        { target: 'SIZE', id: a.sizes[0].id, price: '1800', expected_price: '1600' },
      ] });
      expect([stale.statusCode, stale.json()]).toEqual([409, expect.objectContaining({ error: 'PRICE_CHANGED',
        targets: [{ target: 'SIZE', id: a.sizes[0].id, current_price: '1650.00' }] })]);
      expect(await state()).toEqual(before);
      const unknown = await call('Owner', 'PUT', '/api/pos/menu/prices', { changes: [
        { target: 'ADDON', id: a.sizes[0].id, price: '1', expected_price: '1650' }, { target: 'ADDON', id: g.addons[0].id, price: '1', expected_price: '150' }] });
      expect([unknown.statusCode, unknown.json()]).toEqual([404, expect.objectContaining({ error: 'PRICE_TARGET_NOT_FOUND', targets: [{ target: 'ADDON', id: a.sizes[0].id }] })]);
      for (const changes of [[], [{ target: 'SIZE', id: a.sizes[0].id, price: '1', expected_price: '1650' }, { target: 'SIZE', id: a.sizes[0].id, price: '2', expected_price: '1650' }],
        [{ target: 'SIZE', id: a.sizes[0].id, price: '1' }]]) {
        expect((await call('Owner', 'PUT', '/api/pos/menu/prices', { changes })).statusCode).toBe(400);
      }
      expect(await state()).toEqual(before);
      // A switched-off target may be priced.
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${a.id}/sizes/${a.sizes[1].id}`, { active: false });
      await ok('Owner', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: a.sizes[1].id, price: '2100', expected_price: '2000' }] });
    });

    it('concurrency: two saves with the same expected_price -> exactly one 200 and one 409', async () => {
      const { a } = await priced();
      const responses = await Promise.all(['1700', '1750'].map(price =>
        call('Owner', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: a.sizes[0].id, price, expected_price: '1650' }] })));
      expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409]);
      const winner = responses.find(r => r.statusCode === 200)!.json().changed[0].new_price;
      const loser = responses.find(r => r.statusCode === 409)!.json();
      expect(loser.targets).toEqual([{ target: 'SIZE', id: a.sizes[0].id, current_price: winner }]);
      expect((await admin.query('SELECT count(*)::int AS n FROM menu_price_history WHERE menu_item_size_id = $1', [a.sizes[0].id])).rows[0].n).toBe(2);
    });

    it('price grid (SIZE and ADDON, filters, search) and price history (paged, newest first, menu.price only)', async () => {
      const { a, g, c } = await priced();
      for (const price of ['1660', '1670', '1680']) {
        const current = (await admin.query('SELECT price::text AS p FROM menu_item_size WHERE id = $1', [a.sizes[0].id])).rows[0].p;
        await ok('Owner', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: a.sizes[0].id, price, expected_price: current }] });
      }
      const grid = (await ok('Viewer', 'GET', `/api/pos/menu/prices?category_id=${c}`)).json();
      expect(grid.map((r: { id: string; price: string }) => [r.id, r.price])).toEqual([[a.sizes[0].id, '1680.00'], [a.sizes[1].id, '2000.00']]);
      // Who and when only for menu.price holders (O-4): a menu.view-only caller gets both as null.
      expect(grid[0]).toMatchObject({ parent_name: a.name, category_name: expect.any(String), last_changed_by_name: null, last_changed_at: null });
      const withPrice = (await ok('PriceOnly', 'GET', `/api/pos/menu/prices?category_id=${c}`)).json();
      expect(withPrice[0]).toMatchObject({ id: a.sizes[0].id, last_changed_by_name: 'Owner Person', last_changed_at: expect.any(String) });
      const addons = (await ok('Viewer', 'GET', `/api/pos/menu/prices?target=ADDON&search=${encodeURIComponent(g.name)}`)).json();
      expect(addons).toEqual([expect.objectContaining({ target: 'ADDON', id: g.addons[0].id, parent_id: g.id, item_kind: null, category_name: null,
        last_changed_by_name: null, last_changed_at: null })]);
      expect((await call('Viewer', 'GET', '/api/pos/menu/prices?target=ADDON&item_kind=ITEM')).statusCode).toBe(400);
      // Option picker: active ITEM sizes only.
      await ok('Owner', 'PATCH', `/api/pos/menu/items/${a.id}/sizes/${a.sizes[1].id}`, { active: false });
      const picker = (await ok('Viewer', 'GET', `/api/pos/menu/prices?target=SIZE&item_kind=ITEM&active=true&search=${encodeURIComponent(a.name)}&limit=20`)).json();
      expect(picker.map((r: { id: string }) => r.id)).toEqual([a.sizes[0].id]);

      const page1 = await ok('Owner', 'GET', `/api/pos/menu/price-history?size_id=${a.sizes[0].id}&limit=2`);
      expect(page1.json().map((r: { old_price: string | null; new_price: string }) => [r.old_price, r.new_price])).toEqual([['1670.00', '1680.00'], ['1660.00', '1670.00']]);
      expect(page1.headers['x-result-truncated']).toBe('true');
      const page2 = await ok('Owner', 'GET', `/api/pos/menu/price-history?size_id=${a.sizes[0].id}&limit=2&cursor=${page1.headers['x-next-cursor']}`);
      expect(page2.json().map((r: { old_price: string | null; new_price: string }) => [r.old_price, r.new_price])).toEqual([['1650.00', '1660.00'], [null, '1650.00']]);
      expect(page2.headers['x-next-cursor']).toBeUndefined();
      expect(page2.json()[1]).toMatchObject({ target: 'SIZE', target_id: a.sizes[0].id, parent_name: a.name, name: 'M', source: 'SCREEN',
        changed_by: users.Owner!.id, changed_by_name: 'Owner Person' });
      const byItem = (await ok('Owner', 'GET', `/api/pos/menu/price-history?item_id=${a.id}`)).json();
      expect(byItem).toHaveLength(5);
      const byAddon = (await ok('Owner', 'GET', `/api/pos/menu/price-history?addon_id=${g.addons[0].id}`)).json();
      expect(byAddon).toEqual([expect.objectContaining({ target: 'ADDON', parent_name: g.name, name: 'Cheese', old_price: null, new_price: '150.00' })]);
      expect((await call('Owner', 'GET', '/api/pos/menu/price-history')).statusCode).toBe(400);
      expect((await call('Owner', 'GET', `/api/pos/menu/price-history?size_id=${a.sizes[0].id}&item_id=${a.id}`)).statusCode).toBe(400);
      expect((await call('Viewer', 'GET', `/api/pos/menu/price-history?size_id=${a.sizes[0].id}`)).statusCode).toBe(403);
    });
  });

  describe('live: MENU (contract 6, plan point 7)', () => {
    it('a menu.view stream receives one data MENU with the new version within 1 s; no menu.view, Kitchen and no-change writes send nothing', async () => {
      const manager = await openStream(users.Manager!.token, 'MENU,TRANSFER');
      const keeper = await openStream(users.Keeper!.token, 'MENU');
      const cook = await openStream(users.Cook!.token, 'MENU');
      const plain = await openStream(users.Viewer!.token, null);
      try {
        const hello = await manager.waitFor(e => e.event === 'hello');
        expect(hello.data.topics).toEqual(['TRANSFER', 'MENU']);
        // No accepted topic: a plain P1a hello (no topics field).
        expect((await keeper.waitFor(e => e.event === 'hello')).data.topics ?? []).toEqual([]);
        expect((await cook.waitFor(e => e.event === 'hello')).data.topics).toEqual(['MENU']);
        const start = performance.now();
        const created = await ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Live') });
        const version = created.headers['x-menu-version'] as string;
        const event = await manager.waitFor(e => e.event === 'data' && e.data.type === 'MENU' && e.data.version === version, 1000);
        expect(event.at - start).toBeLessThan(1000);
        expect(event.data).toEqual({ type: 'MENU', id: 'MENU', version, op: 'UPSERT', fields: { menu_version: version, live_version: version } });
        expect(menuLiveFields.parse(event.data.fields)).toEqual(event.data.fields);
        const row = (await admin.query(`SELECT entity_id, location_ids, view_permission, live_version::text AS v, op FROM data_change WHERE entity_type = 'MENU' AND branch_id = $1`, [BRANCH])).rows;
        expect(row).toEqual([{ entity_id: null, location_ids: [], view_permission: 'menu.view', v: version, op: 'UPSERT' }]);

        // A write that changes nothing, and counter / table writes, send nothing.
        const sent = manager.menuEvents().length;
        await ok('Owner', 'PATCH', `/api/pos/menu/categories/${created.json().id}`, { name: created.json().name });
        await ok('Owner', 'POST', '/api/pos/counters', { name: uniq('POS') });
        await ok('Owner', 'POST', '/api/pos/tables', { name: uniq('T') });
        // A department write is a menu write.
        const deptWrite = await ok('Owner', 'POST', '/api/pos/departments', { name: uniq('Live dept') });
        await manager.waitFor(e => e.event === 'data' && e.data.type === 'MENU' && e.data.version === deptWrite.headers['x-menu-version'], 1000);
        expect(manager.menuEvents().length).toBe(sent + 1);
        await sleep(300);
        expect(keeper.menuEvents()).toEqual([]);
        expect(cook.menuEvents()).toEqual([]);
        expect(plain.received.filter(e => e.event === 'data' || e.event === 'data_reset')).toEqual([]);
      } finally {
        for (const stream of [manager, keeper, cook, plain]) stream.close();
      }
    });
  });

  describe('audit in the same transaction', () => {
    it('a forced failure after the audit insert (the MENU change) leaves no audit row and no version raise', async () => {
      await admin.query(`CREATE FUNCTION pos_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced failure'; END $$`);
      await admin.query(`CREATE TRIGGER pos_test_fail BEFORE INSERT OR UPDATE ON data_change FOR EACH ROW WHEN (NEW.entity_type = 'MENU') EXECUTE FUNCTION pos_test_fail()`);
      try {
        const before = await state();
        const failed = await call('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Never') });
        expect([failed.statusCode, failed.json().error]).toEqual([500, 'INTERNAL_ERROR']);
        expect(await state()).toEqual(before);
      } finally {
        await admin.query('DROP TRIGGER pos_test_fail ON data_change');
        await admin.query('DROP FUNCTION pos_test_fail()');
      }
      // Counters do not raise the version or write a MENU change, so they still work under the same trigger setup.
    });
  });

  describe('branch scope', () => {
    it("another branch's ids answer 404 on every :id route; lists never show another branch's rows", async () => {
      const d = await dept();
      const c = await category();
      const g = await group([{ name: 'A', price: '1' }]);
      const a = await item({ department_id: d, category_id: c, price: '10', addon_group_ids: [g.id] });
      const counter = (await ok('Owner', 'POST', '/api/pos/counters', { name: uniq('POS') })).json().id;
      const table = (await ok('Owner', 'POST', '/api/pos/tables', { name: uniq('T') })).json().id;
      const cases: [Method, string, unknown, string][] = [
        ['PATCH', `/api/pos/departments/${d}`, { name: 'x' }, 'POS_DEPARTMENT_NOT_FOUND'],
        ['PATCH', `/api/pos/counters/${counter}`, { name: 'x' }, 'POS_COUNTER_NOT_FOUND'],
        ['PATCH', `/api/pos/tables/${table}`, { name: 'x' }, 'POS_TABLE_NOT_FOUND'],
        ['PATCH', `/api/pos/menu/categories/${c}`, { name: 'x' }, 'MENU_CATEGORY_NOT_FOUND'],
        ['GET', `/api/pos/menu/items/${a.id}`, undefined, 'MENU_ITEM_NOT_FOUND'],
        ['PATCH', `/api/pos/menu/items/${a.id}`, { name: 'x' }, 'MENU_ITEM_NOT_FOUND'],
        ['POST', `/api/pos/menu/items/${a.id}/sizes`, { name: 'x', price: '1' }, 'MENU_ITEM_NOT_FOUND'],
        ['PATCH', `/api/pos/menu/items/${a.id}/sizes/${a.sizes[0].id}`, { name: 'x' }, 'MENU_ITEM_NOT_FOUND'],
        ['PUT', `/api/pos/menu/items/${a.id}/addon-groups`, { addon_group_ids: [] }, 'MENU_ITEM_NOT_FOUND'],
        ['PUT', `/api/pos/menu/items/${a.id}/deal-parts`, { parts: [{ label: 'x', quantity: 1, kind: 'FIXED', option_size_ids: [a.sizes[0].id] }] }, 'MENU_ITEM_NOT_FOUND'],
        ['PATCH', `/api/pos/menu/addon-groups/${g.id}`, { name: 'x' }, 'ADDON_GROUP_NOT_FOUND'],
        ['POST', `/api/pos/menu/addon-groups/${g.id}/addons`, { name: 'x', price: '1' }, 'ADDON_GROUP_NOT_FOUND'],
        ['PATCH', `/api/pos/menu/addon-groups/${g.id}/addons/${g.addons[0].id}`, { name: 'x' }, 'ADDON_GROUP_NOT_FOUND'],
        ['PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: a.sizes[0].id, price: '1', expected_price: '10' }] }, 'PRICE_TARGET_NOT_FOUND'],
        ['GET', `/api/pos/menu/price-history?size_id=${a.sizes[0].id}`, undefined, 'MENU_SIZE_NOT_FOUND'],
        ['GET', `/api/pos/menu/price-history?item_id=${a.id}`, undefined, 'MENU_ITEM_NOT_FOUND'],
        ['GET', `/api/pos/menu/price-history?addon_id=${g.addons[0].id}`, undefined, 'ADDON_NOT_FOUND'],
      ];
      for (const [method, url, body, code] of cases) {
        const response = await call('Far', method, url, body);
        expect([response.statusCode, response.json().error], `${method} ${url}`).toEqual([404, code]);
      }
      // A reference to another branch's record in a body: 404 too.
      const farCat = (await ok('Far', 'POST', '/api/pos/menu/categories', { name: uniq('Far cat') })).json().id;
      const farDept = (await ok('Far', 'POST', '/api/pos/departments', { name: uniq('Far dept') })).json().id;
      const crossCat = await call('Far', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('X'), category_id: c, department_id: farDept, price: '1' });
      expect([crossCat.statusCode, crossCat.json().error]).toEqual([404, 'MENU_CATEGORY_NOT_FOUND']);
      const crossOption = await call('Far', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('X'), category_id: farCat, price: '1',
        parts: [{ label: 'x', quantity: 1, kind: 'FIXED', option_size_ids: [a.sizes[0].id] }] });
      expect([crossOption.statusCode, crossOption.json().error]).toEqual([404, 'MENU_SIZE_NOT_FOUND']);
      for (const url of ['/api/pos/departments', '/api/pos/counters', '/api/pos/tables', '/api/pos/menu/categories', '/api/pos/menu/items',
        '/api/pos/menu/addon-groups', '/api/pos/menu/prices', '/api/pos/menu/prices?target=ADDON']) {
        const ids = (await ok('Far', 'GET', `${url}${url.includes('?') ? '&' : '?'}limit=500`)).json().map((r: { id: string }) => r.id);
        for (const id of [d, counter, table, c, a.id, g.id, a.sizes[0].id, g.addons[0].id]) expect(ids, url).not.toContain(id);
      }
      expect(menuItemIds(await sellingMenu('Far'))).not.toContain(a.id);
    });
  });

  describe('paging and search (contract 5.1)', () => {
    async function walk(url: string, limit: number, between?: () => Promise<void>) {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 100; i += 1) {
        const response = await ok('Owner', 'GET', `${url}${url.includes('?') ? '&' : '?'}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
        seen.push(...response.json().map((r: { id: string }) => r.id));
        cursor = response.headers['x-next-cursor'] as string | undefined;
        if (!cursor) break;
        expect(response.headers['x-result-truncated']).toBe('true');
        if (between) await between();
      }
      return seen;
    }

    it('every list: limit and cursor round trip, no row twice or missing while rows are added; bad or foreign cursors -> 400', async () => {
      const tag = randomUUID().slice(0, 6);
      const d = await dept(`P${tag} dept`);
      const c = await category(`P${tag} cat`);
      for (let i = 0; i < 5; i += 1) {
        await ok('Owner', 'POST', '/api/pos/departments', { name: `P${tag} d${i}`, sort_order: i % 2 });
        await ok('Owner', 'POST', '/api/pos/counters', { name: `P${tag} c${i}` });
        await ok('Owner', 'POST', '/api/pos/tables', { name: `P${tag} t${i}` });
        await ok('Owner', 'POST', '/api/pos/menu/categories', { name: `P${tag} k${i}`, sort_order: i % 3 });
        await item({ name: `P${tag} item ${i}`, department_id: d, category_id: c, sizes: [{ name: 'S', price: '1' }, { name: 'L', price: '2' }] });
        await group([{ name: 'A', price: '1' }], `P${tag} g${i}`);
      }
      const lists = ['/api/pos/departments', '/api/pos/counters', '/api/pos/tables', '/api/pos/menu/categories', '/api/pos/menu/items',
        '/api/pos/menu/addon-groups', '/api/pos/menu/prices', '/api/pos/menu/prices?target=ADDON'];
      for (const url of lists) {
        const search = `${url}${url.includes('?') ? '&' : '?'}search=P${tag}`;
        const full = (await ok('Owner', 'GET', `${search}&limit=500`)).json().map((r: { id: string }) => r.id);
        expect(full.length, url).toBeGreaterThanOrEqual(5);
        const paged = await walk(search, 2);
        expect(paged, url).toEqual(full);
        expect(new Set(paged).size).toBe(paged.length);
      }
      // Rows added between pages: nothing is seen twice, nothing that existed is missed.
      const before = (await ok('Owner', 'GET', `/api/pos/menu/items?search=P${tag}&limit=500`)).json().map((r: { id: string }) => r.id);
      let n = 0;
      const paged = await walk(`/api/pos/menu/items?search=P${tag}`, 2, async () => { await item({ name: `P${tag} item a${n++}`, department_id: d, category_id: c, price: '1' }); });
      expect(new Set(paged).size).toBe(paged.length);
      for (const id of before) expect(paged).toContain(id);

      const itemsPage = await ok('Owner', 'GET', `/api/pos/menu/items?search=P${tag}&limit=1`);
      const itemCursor = itemsPage.headers['x-next-cursor'] as string;
      const deptPage = await ok('Owner', 'GET', `/api/pos/departments?search=P${tag}&limit=1`);
      const sizeCursor = (await ok('Owner', 'GET', `/api/pos/menu/prices?search=P${tag}&limit=1`)).headers['x-next-cursor'] as string;
      for (const url of [`/api/pos/departments?cursor=${itemCursor}`, `/api/pos/menu/items?cursor=${deptPage.headers['x-next-cursor']}`,
        `/api/pos/menu/prices?target=ADDON&cursor=${sizeCursor}`, '/api/pos/counters?cursor=not-a-cursor', '/api/pos/menu/items?cursor=e30',
        '/api/pos/menu/price-history?item_id=00000000-0000-4000-8000-000000000000&cursor=WyJ4IiwieSJd', '/api/pos/tables?limit=0', '/api/pos/tables?limit=501',
        `/api/pos/menu/items?search=${'x'.repeat(101)}`, '/api/pos/menu/items?kind=SIDE', '/api/pos/departments?active=yes']) {
        const response = await call('Owner', 'GET', url);
        expect([response.statusCode, response.json().error], url).toEqual([400, 'VALIDATION_ERROR']);
      }
      // A forged cursor with a NUL in a text part: 400 on every list, never a 500 from PostgreSQL.
      const forged = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const nul = 'a\u0000b';
      const nulCursors: [string, unknown][] = [
        ...['/api/pos/departments', '/api/pos/counters', '/api/pos/tables', '/api/pos/menu/categories', '/api/pos/menu/addon-groups']
          .map((url): [string, unknown] => [url, [0, nul, ZERO_ID]]),
        ['/api/pos/menu/items', [nul, ZERO_ID]],
        ['/api/pos/menu/prices', ['SIZE', nul, ZERO_ID, 0, 'x', ZERO_ID]],
        ['/api/pos/menu/prices', ['SIZE', 'x', ZERO_ID, 0, nul, ZERO_ID]],
        ['/api/pos/menu/prices?target=ADDON', ['ADDON', 0, nul, ZERO_ID, 0, 'x', ZERO_ID]],
        ['/api/pos/menu/prices?target=ADDON', ['ADDON', 0, 'x', ZERO_ID, 0, nul, ZERO_ID]],
        [`/api/pos/menu/price-history?item_id=${ZERO_ID}`, [`2026-12-09 10:00:00.123456+00${nul}`, ZERO_ID]],
      ];
      for (const [url, value] of nulCursors) {
        const response = await call('Owner', 'GET', `${url}${url.includes('?') ? '&' : '?'}cursor=${forged(value)}`);
        expect([response.statusCode, response.json().error], url).toEqual([400, 'VALIDATION_ERROR']);
        expect(response.body, url).toContain('cursor is not valid; use the X-Next-Cursor value of the previous page');
      }
      // Default page of 100.
      const defaults = await ok('Owner', 'GET', '/api/pos/menu/prices');
      expect(defaults.json().length).toBeLessThanOrEqual(100);
    });

    it('search: case-insensitive substring; % and _ are literal; Urdu text; item code; filters', async () => {
      const tag = randomUUID().slice(0, 6);
      const d = await dept();
      const percent = await category(`${tag} 50% off`);
      const plain = await category(`${tag} 50 plain`);
      const underscore = await category(`${tag} a_b`, { name_ur: 'پیزا خاص' });
      const ids = async (url: string) => (await ok('Owner', 'GET', url)).json().map((r: { id: string }) => r.id);
      expect(await ids(`/api/pos/menu/categories?search=${encodeURIComponent(`${tag} 50%`)}`)).toEqual([percent]);
      expect(await ids(`/api/pos/menu/categories?search=${encodeURIComponent(`${tag} A_B`)}`)).toEqual([underscore]);
      expect(await ids(`/api/pos/menu/categories?search=${encodeURIComponent('پیزا خ')}`)).toEqual([underscore]);
      expect(await ids(`/api/pos/menu/categories?search=${encodeURIComponent(`${tag} 50`)}`)).toEqual(expect.arrayContaining([percent, plain]));
      const coded = await item({ name: `${tag} Zinger`, name_ur: 'زنگر', code: `Z${tag}`, department_id: d, category_id: plain, price: '1' });
      expect(await ids(`/api/pos/menu/items?search=z${tag}`)).toEqual([coded.id]);
      expect(await ids(`/api/pos/menu/items?search=${encodeURIComponent('زنگ')}`)).toEqual([coded.id]);
      expect(await ids(`/api/pos/menu/items?category_id=${plain}&kind=ITEM&department_id=${d}&active=true`)).toEqual([coded.id]);
      expect(await ids(`/api/pos/menu/items?category_id=${plain}&kind=DEAL`)).toEqual([]);
      expect(await ids(`/api/pos/menu/items?category_id=${plain}&active=false`)).toEqual([]);
      const g = await group([{ name: `${tag} Mayo dip`, price: '30' }]);
      expect(await ids(`/api/pos/menu/addon-groups?search=${encodeURIComponent(`${tag} mayo`)}`)).toEqual([g.id]);
      const row = (await ok('Owner', 'GET', `/api/pos/menu/items?search=z${tag}`)).json()[0];
      expect(Object.keys(row).sort()).toEqual(['active', 'addon_group_count', 'available', 'category_id', 'category_name', 'code', 'department_id',
        'department_name', 'id', 'kind', 'name', 'name_ur', 'not_sellable_reason', 'price_from', 'price_to', 'sellable', 'size_count', 'sort_order', 'updated_at']);
    });
  });
});
