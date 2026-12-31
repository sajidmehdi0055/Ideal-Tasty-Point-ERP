import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { expect } from 'vitest';
import { buildApp, type AppOptions } from '../../../src/app.js';
import { PgPurchaseBillRepository } from '../../../src/inventory/persistence/pg-purchase-bill-repository.js';
import type { AuthContext } from '../../../src/auth/context.js';
import type { IdentityConfig } from '../../../src/identity/config.js';
import { hashPassword } from '../../../src/identity/crypto/password.js';
import { effectivePermissions } from '../../../src/identity/domain/permissions.js';
import { PgIdentityRepository } from '../../../src/identity/persistence/pg-identity-repository.js';
import { PgBrandRepository } from '../../../src/inventory/persistence/pg-brand-repository.js';
import { PgGoodsReceiptRepository } from '../../../src/inventory/persistence/pg-goods-receipt-repository.js';
import { PgItemRepository } from '../../../src/inventory/persistence/pg-item-repository.js';
import { PgPackVariantRepository } from '../../../src/inventory/persistence/pg-pack-variant-repository.js';
import { PgPurchaseOrderRepository } from '../../../src/inventory/persistence/pg-purchase-order-repository.js';
import { PgPurchaseDemandRepository } from '../../../src/inventory/persistence/pg-purchase-demand-repository.js';
import { PgPurchaseReturnRepository } from '../../../src/inventory/persistence/pg-purchase-return-repository.js';
import { PgSupplierLedgerRepository } from '../../../src/inventory/persistence/pg-supplier-ledger-repository.js';
import { PgSupplierPriceRepository } from '../../../src/inventory/persistence/pg-supplier-price-repository.js';
import { PgRepeatOrderRepository } from '../../../src/inventory/persistence/pg-repeat-order-repository.js';
import { PgAccountsRepository } from '../../../src/accounts/persistence/pg-accounts-repository.js';
import { PgPurchaseRecordRepository } from '../../../src/inventory/persistence/pg-purchase-record-repository.js';
import { PgRequisitionRepository } from '../../../src/inventory/persistence/pg-requisition-repository.js';
import { PgRecipeRepository } from '../../../src/inventory/persistence/pg-recipe-repository.js';
import { PgProductionRepository } from '../../../src/inventory/persistence/pg-production-repository.js';
import { PgWastageRepository } from '../../../src/inventory/persistence/pg-wastage-repository.js';
import { PgStockAdjustmentRepository } from '../../../src/inventory/persistence/pg-stock-adjustment-repository.js';
import { PgInventorySettingsRepository } from '../../../src/inventory/persistence/pg-inventory-settings-repository.js';
import { PgStockCountRepository } from '../../../src/inventory/persistence/pg-stock-count-repository.js';
import { PgStockLocationRepository } from '../../../src/inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from '../../../src/inventory/persistence/pg-stock-repository.js';
import { PgStockTransferRepository } from '../../../src/inventory/persistence/pg-stock-transfer-repository.js';
import { PgSupplierRepository } from '../../../src/inventory/persistence/pg-supplier-repository.js';
import { PgUomRepository } from '../../../src/inventory/persistence/pg-uom-repository.js';
import { PgPosRepository } from '../../../src/pos/persistence/pg-pos-repository.js';
import { PgPosOrderRepository } from '../../../src/pos/persistence/pg-pos-order-repository.js';
import { PgPosPaymentRepository } from '../../../src/pos/persistence/pg-pos-payment-repository.js';
import { PgPosRiderRepository } from '../../../src/pos/persistence/pg-pos-rider-repository.js';
import { PgPosDraftRepository } from '../../../src/pos/persistence/pg-pos-draft-repository.js';
import { PgPosApprovalRepository } from '../../../src/pos/persistence/pg-pos-approval-repository.js';
import { PgFollowUpRepository } from '../../../src/pos/persistence/pg-follow-up-repository.js';
import { PgCrmReportRepository } from '../../../src/pos/persistence/crm-reports-sql.js';
import { PgPosFeedbackRepository } from '../../../src/pos/persistence/pg-pos-feedback-repository.js';
import { PgPosBookingRepository } from '../../../src/pos/persistence/pg-pos-booking-repository.js';
import { PgImportRepository } from '../../../src/data-import/persistence/pg-import-repository.js';
import { applyRuntimeGrants } from './runtime-grants.js';
import { runAuthoritativeMigrate } from './migrate-cli.js';

/**
 * POS-2 integration harness (docs/engineering/pos-2-contract.md 13.2): a
 * per-run schema migrated by the real CLI, the runtime role with the shipped
 * runtime-grants.sql, the real login and the real stream over HTTP.
 */
export const BRANCH = 'branch-main';
export const PASSWORD = 'pos2-integration-password-1';
export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;

export interface SseEvent { id: string | undefined; event: string; data: Record<string, unknown>; at: number }
export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
export interface User { id: string; username: string; token: string; cookie: string }

/** Every module's repository on one pool, as server.ts builds them (the sync tests build a second app on the VPS's copy). */
export function repositoriesOn(runtime: Pool, billFiles?: AppOptions['billFiles']) {
  return {
    repository: new PgItemRepository(runtime), uomRepository: new PgUomRepository(runtime), brandRepository: new PgBrandRepository(runtime),
    packVariantRepository: new PgPackVariantRepository(runtime), supplierRepository: new PgSupplierRepository(runtime),
    purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: new PgStockLocationRepository(runtime),
    stockRepository: new PgStockRepository(runtime), goodsReceiptRepository: new PgGoodsReceiptRepository(runtime),
    purchaseBillRepository: new PgPurchaseBillRepository(runtime), ...(billFiles ? { billFiles } : {}),
    purchaseOrderRepository: new PgPurchaseOrderRepository(runtime),
    purchaseDemandRepository: new PgPurchaseDemandRepository(runtime), purchaseReturnRepository: new PgPurchaseReturnRepository(runtime),
    supplierLedgerRepository: new PgSupplierLedgerRepository(runtime),
    supplierPriceRepository: new PgSupplierPriceRepository(runtime),
    repeatOrderRepository: new PgRepeatOrderRepository(runtime),
    accountsRepository: new PgAccountsRepository(runtime),
    stockTransferRepository: new PgStockTransferRepository(runtime),
    requisitionRepository: new PgRequisitionRepository(runtime), stockCountRepository: new PgStockCountRepository(runtime),
    recipeRepository: new PgRecipeRepository(runtime), productionRepository: new PgProductionRepository(runtime),
    wastageRepository: new PgWastageRepository(runtime), stockAdjustmentRepository: new PgStockAdjustmentRepository(runtime), inventorySettingsRepository: new PgInventorySettingsRepository(runtime),
    importRepository: new PgImportRepository(runtime),
    posRepository: new PgPosRepository(runtime), posOrderRepository: new PgPosOrderRepository(runtime),
    posPaymentRepository: new PgPosPaymentRepository(runtime), posRiderRepository: new PgPosRiderRepository(runtime),
    posApprovalRepository: new PgPosApprovalRepository(runtime), posFeedbackRepository: new PgPosFeedbackRepository(runtime),
    followUpRepository: new PgFollowUpRepository(runtime),
    crmReportRepository: new PgCrmReportRepository(runtime),
    posDraftRepository: new PgPosDraftRepository(runtime),
    posBookingRepository: new PgPosBookingRepository(runtime),
  };
}

export function createHarness(prefix: string, options: {
  clock?: { now: Date | null }; quickTestLogin?: boolean; billFiles?: AppOptions['billFiles'];
} = {}) {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `${prefix}_${suffix}`;
  const role = `${prefix}_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 6 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 30 });
  const identityRepository = new PgIdentityRepository(runtime);
  const config: IdentityConfig = {
    jwtSecret: 'pos2-integration-secret-0123456789abcdefghijklmn', passwordMinLength: 8, lockoutThreshold: 5, lockoutMinutes: 15,
    accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
  };
  const clock = options.clock;
  const app = buildApp({
    ...repositoriesOn(runtime, options.billFiles),
    identity: {
      repository: identityRepository, config, ...(clock ? { clock: () => clock.now ?? new Date() } : {}),
      ...(options.quickTestLogin ? { quickTestLogin: true } : {}),
    },
    notifications: {
      pool: runtime, directory: identityRepository, node: 'main', worker: false, workerPollMs: 200,
      stream: { recheckMs: 60_000, pollMs: 30_000, pingMs: 5000 },
    },
  });
  let baseUrl = '';
  const users: Record<string, User> = {};

  async function contextOf(id: string): Promise<AuthContext> {
    const user = (await admin.query('SELECT id, role, branch_id, kitchen_location_id, pos_department_id, custom_role_id FROM app_user WHERE id = $1', [id])).rows[0];
    const grants = await identityRepository.findPermissionGrants(user);
    return {
      userId: user.id, role: user.role, branchId: user.branch_id, kitchenLocationId: user.kitchen_location_id, posDepartmentId: user.pos_department_id,
      permissions: new Set(effectivePermissions(user.role, grants.rolePermissions, grants.overrides)),
    };
  }

  async function login(key: string, username: string, password = PASSWORD): Promise<User> {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    if (response.statusCode !== 200) throw new Error(`login ${username}: ${response.statusCode} ${response.body}`);
    const cookie = /itp_refresh=([^;]*)/.exec(String(response.headers['set-cookie']))?.[1] ?? '';
    users[key] = { id: response.json().user.id as string, username, token: response.json().access_token as string, cookie };
    return users[key]!;
  }

  /** Inserts a user as the schema owner (no password change needed) and logs in. */
  async function addUser(key: string, userRole: string, extra: { branch?: string; department?: string | null; kitchen?: string | null;
    overrides?: [string, 'GRANT' | 'DENY'][]; mustChange?: boolean } = {}): Promise<User> {
    const id = randomUUID();
    const username = `${key.toLowerCase()}.${suffix.slice(0, 6)}`;
    await admin.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, kitchen_location_id, pos_department_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, username, `${key} Person`, userRole, extra.branch ?? BRANCH, extra.kitchen ?? null, extra.department ?? null,
        await hashPassword(PASSWORD), extra.mustChange ?? false],
    );
    for (const [code, effect] of extra.overrides ?? []) {
      await admin.query('INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, $2, $3, $1)', [id, code, effect]);
    }
    return login(key, username);
  }

  const call = (who: string, method: Method, url: string, payload?: unknown, headers: Record<string, string> = {}) => app.inject({
    method, url, headers: { authorization: `Bearer ${users[who]!.token}`, ...headers }, ...(payload === undefined ? {} : { payload: payload as object }),
  });
  async function ok(who: string, method: Method, url: string, payload?: unknown, status = method === 'POST' ? 201 : 200, headers: Record<string, string> = {}) {
    const response = await call(who, method, url, payload, headers);
    if (response.statusCode !== status) throw new Error(`${method} ${url}: ${response.statusCode} ${response.body}`);
    return response;
  }
  const count = async (sql: string, params: unknown[] = []) => Number((await admin.query(sql, params)).rows[0].n);

  async function openStream(token: string, topics: string | null, lastEventId?: string) {
    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/notifications/stream`, {
      headers: { authorization: `Bearer ${token}`, ...(topics ? { 'x-live-topics': topics } : {}), ...(lastEventId ? { 'last-event-id': lastEventId } : {}) },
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
    const data = (type: string) => received.filter(e => e.event === 'data' && e.data.type === type);
    return { response, received, waitFor, data, ended: () => ended, close: () => controller.abort() };
  }

  async function setUp() {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString!, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    await addUser('Owner', 'OWNER');
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    baseUrl = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : '';
  }

  async function tearDown() {
    await app.close();
    await runtime.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.query(`DROP OWNED BY ${role}`);
    await admin.query(`DROP ROLE ${role}`);
    await admin.end();
  }

  /* ---------- menu fixtures (Owner, through the POS-1 API) ---------- */
  interface Menu {
    pizzaDept: string; drinksDept: string; juiceDept: string; counter: string; table: string;
    pizza: { id: string; medium: string; large: string }; pepsi: { id: string; size: string }; sevenUp: { id: string; size: string };
    mango: { id: string; size: string }; cheese: string; deal: { id: string; size: string; pizzaPart: string; drinkPart: string };
  }
  async function menuFixtures(): Promise<Menu> {
    const dept = async (name: string) => (await ok('Owner', 'POST', '/api/pos/departments', { name: uniq(name) })).json().id as string;
    const pizzaDept = await dept('Pizza');
    const drinksDept = await dept('Cold drinks');
    const juiceDept = await dept('Juice');
    const category = (await ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Cat') })).json().id as string;
    const group = (await ok('Owner', 'POST', '/api/pos/menu/addon-groups', { name: uniq('Toppings'), addons: [{ name: 'Extra cheese', name_ur: 'اضافی پنیر', price: '150' }] })).json();
    const item = async (name: string, department: string, sizes: { name: string; price: string }[], groups: string[] = []) =>
      (await ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq(name), name_ur: 'پیزا', category_id: category, department_id: department, sizes, addon_group_ids: groups })).json();
    const pizza = await item('Pizza', pizzaDept, [{ name: 'Medium', price: '1200' }, { name: 'Large', price: '1600' }], [group.id]);
    const pepsi = await item('Pepsi', drinksDept, [{ name: 'Regular', price: '100' }]);
    const sevenUp = await item('7up', drinksDept, [{ name: 'Regular', price: '100' }]);
    const mango = await item('Mango', juiceDept, [{ name: 'Regular', price: '300' }]);
    const sizeOf = (it: { sizes: { id: string; name: string }[] }, name: string) => it.sizes.find(s => s.name === name)!.id;
    const deal = (await ok('Owner', 'POST', '/api/pos/menu/items', {
      kind: 'DEAL', name: uniq('Deal 1'), category_id: category, price: '2000',
      parts: [
        { label: 'Pizza', quantity: 1, kind: 'FIXED', option_size_ids: [sizeOf(pizza, 'Medium')] },
        { label: 'Drink', quantity: 2, kind: 'CHOICE', option_size_ids: [sizeOf(pepsi, 'Regular'), sizeOf(sevenUp, 'Regular')] },
      ],
    })).json();
    const counter = (await ok('Owner', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id as string;
    const table = (await ok('Owner', 'POST', '/api/pos/tables', { name: uniq('T') })).json().id as string;
    return {
      pizzaDept, drinksDept, juiceDept, counter, table,
      pizza: { id: pizza.id, medium: sizeOf(pizza, 'Medium'), large: sizeOf(pizza, 'Large') },
      pepsi: { id: pepsi.id, size: sizeOf(pepsi, 'Regular') }, sevenUp: { id: sevenUp.id, size: sizeOf(sevenUp, 'Regular') },
      mango: { id: mango.id, size: sizeOf(mango, 'Regular') }, cheese: group.addons[0].id as string,
      deal: {
        id: deal.id, size: deal.sizes[0].id, pizzaPart: deal.deal_parts.find((p: { label: string }) => p.label === 'Pizza').id,
        drinkPart: deal.deal_parts.find((p: { label: string }) => p.label === 'Drink').id,
      },
    };
  }

  const menuVersion = async () => (await admin.query(`SELECT version::text AS v FROM pos_menu_version WHERE branch_id = $1`, [BRANCH])).rows[0]?.v ?? '0';

  /**
   * POS-4 (pos-4-contract.md 16 item 6): every DELIVERY order names a delivery
   * area. A fixture area (Owner, through the API) with charge 0 by default, so
   * the POS-2 / POS-3 totals stay as they were; the body fields to send.
   */
  async function deliveryAreaFixture(charge = '0', minutes = 45): Promise<{ id: string; delivery_charge: string; fields: Record<string, string> }> {
    const area = (await ok('Owner', 'POST', '/api/pos/delivery-areas', { name: uniq('Area'), delivery_charge: charge, return_minutes: minutes })).json();
    return { id: area.id, delivery_charge: area.delivery_charge, fields: { delivery_area_id: area.id, expected_delivery_charge: area.delivery_charge } };
  }

  return {
    app, admin, runtime, schema, role, users, identityRepository, contextOf, addUser, login, call, ok, count, openStream, setUp, tearDown,
    menuFixtures, menuVersion, deliveryAreaFixture, baseUrl: () => baseUrl,
  };
}

export function expectNoCustomerOrMoney(value: unknown, where: string) {
  const keys: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); }
  };
  walk(value);
  // Mahir 2.1 (PKQ-107, owner 2026-12-18 "Customer aur cashier dono"): the customer NAME may reach the kitchen; phone, address and money never.
  const bad = keys.filter(k => /price|total/.test(k) || ['customer_phone', 'delivery_address'].includes(k));
  expect({ where, bad }).toEqual({ where, bad: [] });
}
