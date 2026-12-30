import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { buildApp } from '../../../src/app.js';
import type { AuthContextProvider } from '../../../src/auth/context.js';
import type { IdentityConfig } from '../../../src/identity/config.js';
import type { Role, UserRecord } from '../../../src/identity/domain/user.js';
import type { ItemRepository } from '../../../src/inventory/application/item-repository.js';
import type { UomRepository } from '../../../src/inventory/application/uom-repository.js';
import type { BrandRepository } from '../../../src/inventory/application/brand-repository.js';
import type { PackVariantRepository } from '../../../src/inventory/application/pack-variant-repository.js';
import type { SupplierRepository } from '../../../src/inventory/application/supplier-repository.js';
import type { PurchaseRecordRepository } from '../../../src/inventory/application/purchase-record-repository.js';
import type { StockLocationRepository } from '../../../src/inventory/application/stock-location-repository.js';
import type { StockRepository } from '../../../src/inventory/application/stock-repository.js';
import type { GoodsReceiptRepository } from '../../../src/inventory/application/goods-receipt-repository.js';
import type { PurchaseBillRepository } from '../../../src/inventory/application/purchase-bill-repository.js';
import type { PurchaseOrderRepository } from '../../../src/inventory/application/purchase-order-repository.js';
import type { PurchaseDemandRepository } from '../../../src/inventory/application/purchase-demand-repository.js';
import type { SupplierLedgerRepository } from '../../../src/inventory/application/supplier-ledger-repository.js';
import type { SupplierPriceRepository } from '../../../src/inventory/application/supplier-price-repository.js';
import type { RepeatOrderRepository } from '../../../src/inventory/application/repeat-order-repository.js';
import type { PurchaseReturnRepository } from '../../../src/inventory/application/purchase-return-repository.js';
import type { StockTransferRepository } from '../../../src/inventory/application/stock-transfer-repository.js';
import type { RequisitionRepository } from '../../../src/inventory/application/requisition-repository.js';
import type { StockCountRepository } from '../../../src/inventory/application/stock-count-repository.js';
import type { RecipeRepository } from '../../../src/inventory/application/recipe-repository.js';
import type { ProductionRepository } from '../../../src/inventory/application/production-repository.js';
import type { WastageRepository } from '../../../src/inventory/application/wastage-repository.js';
import type { StockAdjustmentRepository } from '../../../src/inventory/application/stock-adjustment-repository.js';
import type { InventorySettingsRepository } from '../../../src/inventory/application/inventory-settings-repository.js';
import { InMemoryIdentityRepository } from './in-memory-identity-repository.js';

export const TEST_SECRET = 'unit-test-secret-0123456789abcdefghijklmnop';

export const testConfig: IdentityConfig = {
  jwtSecret: TEST_SECRET, passwordMinLength: 8, lockoutThreshold: 5, lockoutMinutes: 15,
  accessTokenMinutes: 15, sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false,
};

/** Builds the full app with a fake identity repository, a controllable clock and an Inventory supplier list. */
export function identityApp(config: IdentityConfig = testConfig, authProvider?: AuthContextProvider, options: { quickTestLogin?: boolean | 'owner'; trustLoopbackProxy?: boolean } = {}) {
  const repository = new InMemoryIdentityRepository();
  const clock = { now: new Date('2026-12-09T08:00:00.000Z') };
  const supplierRepository: SupplierRepository = {
    create: vi.fn(), update: vi.fn(), findActiveByName: vi.fn(),
    list: vi.fn<SupplierRepository['list']>().mockResolvedValue([]),
  };
  // Exposed so a test can make one repository method reject or resolve as needed.
  const repositories = {
    brandRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() } satisfies BrandRepository,
    packVariantRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() } satisfies PackVariantRepository,
    purchaseRecordRepository: { create: vi.fn(), list: vi.fn(), getRateComparison: vi.fn() } satisfies PurchaseRecordRepository,
    supplierPriceRepository: { list: vi.fn(), history: vi.fn(), inForce: vi.fn(), save: vi.fn() } satisfies SupplierPriceRepository,
    repeatOrderRepository: {
      board: vi.fn(), openCount: vi.fn(), get: vi.fn(), create: vi.fn(), change: vi.fn(), stop: vi.fn(), draft: vi.fn(), skip: vi.fn(),
    } satisfies RepeatOrderRepository,
  };
  const app = buildApp({
    ...(options.trustLoopbackProxy ? { trustLoopbackProxy: true } : {}),
    repository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies ItemRepository,
    uomRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() } satisfies UomRepository,
    ...repositories,
    supplierRepository,
    stockLocationRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() } satisfies StockLocationRepository,
    stockRepository: { createOpening: vi.fn(), createAdjustment: vi.fn(), listBalances: vi.fn(), listMovements: vi.fn(), listNegativeBalances: vi.fn() } satisfies StockRepository,
    goodsReceiptRepository: { create: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies GoodsReceiptRepository,
    purchaseBillRepository: { list: vi.fn(), paymentAccounts: vi.fn(), summary: vi.fn(), addFile: vi.fn(), file: vi.fn() } satisfies PurchaseBillRepository,
    purchaseOrderRepository: { create: vi.fn(), update: vi.fn(), cancel: vi.fn(), close: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies PurchaseOrderRepository,
    stockTransferRepository: { send: vi.fn(), receive: vi.fn(), cancel: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies StockTransferRepository,
    purchaseDemandRepository: {
      create: vi.fn(), list: vi.fn(), summary: vi.fn(), get: vi.fn(), cancel: vi.fn(), reject: vi.fn(), itemLevels: vi.fn(),
    } satisfies PurchaseDemandRepository,
    purchaseReturnRepository: { draft: vi.fn(), create: vi.fn(), list: vi.fn(), summary: vi.fn(), get: vi.fn() } satisfies PurchaseReturnRepository,
    supplierLedgerRepository: {
      options: vi.fn(), listPayments: vi.fn(), exportPayments: vi.fn(), paymentSummary: vi.fn(), getPayment: vi.fn(), findReplay: vi.fn(),
      createPayment: vi.fn(), createReversal: vi.fn(), decide: vi.fn(), markCheque: vi.fn(), total: vi.fn(), balances: vi.fn(), statement: vi.fn(),
      openings: vi.fn(), saveOpening: vi.fn(),
    } satisfies SupplierLedgerRepository,
    requisitionRepository: {
      create: vi.fn(), list: vi.fn(), get: vi.fn(), decide: vi.fn(), send: vi.fn(), closeLines: vi.fn(), cancel: vi.fn(),
    } satisfies RequisitionRepository,
    stockCountRepository: {
      start: vi.fn(), list: vi.fn(), get: vi.fn(), addLines: vi.fn(), saveEntries: vi.fn(), submit: vi.fn(), sendBack: vi.fn(),
      finalise: vi.fn(), cancel: vi.fn(), movementsSince: vi.fn(), pendingTransfersIn: vi.fn(),
      setReasons: vi.fn(), listReasons: vi.fn(), createReason: vi.fn(), updateReason: vi.fn(), dailyList: vi.fn(), updateDailyList: vi.fn(),
      closingDay: vi.fn(),
    } satisfies StockCountRepository,
    recipeRepository: {
      list: vi.fn(), summary: vi.fn(), detail: vi.fn(), save: vi.fn(), versions: vi.fn(), review: vi.fn(), changes: vi.fn(), decide: vi.fn(),
      withdraw: vi.fn(), rates: vi.fn(), setGroup: vi.fn(),
    } satisfies RecipeRepository,
    productionRepository: {
      create: vi.fn(), edit: vi.fn(), finalize: vi.fn(), cancel: vi.fn(), reverse: vi.fn(), list: vi.fn(), get: vi.fn(), items: vi.fn(), plan: vi.fn(),
    } satisfies ProductionRepository,
    wastageRepository: { create: vi.fn(), decide: vi.fn(), list: vi.fn(), exportRows: vi.fn(), summary: vi.fn(), preview: vi.fn(), get: vi.fn() } satisfies WastageRepository,
    stockAdjustmentRepository: { listReasons: vi.fn(), createReason: vi.fn(), updateReason: vi.fn(), create: vi.fn(), decide: vi.fn(), list: vi.fn(),
      get: vi.fn(), listLines: vi.fn(), summary: vi.fn() } satisfies StockAdjustmentRepository,
    inventorySettingsRepository: { get: vi.fn(), update: vi.fn() } satisfies InventorySettingsRepository,
    identity: { repository, config, clock: () => new Date(clock.now.getTime()), ...(options.quickTestLogin ? { quickTestLogin: options.quickTestLogin } : {}) },
    ...(authProvider ? { authProvider } : {}),
  });
  return { app, repository, clock, supplierRepository, repositories };
}

export function addUser(repository: InMemoryIdentityRepository, passwordHash: string, overrides: Partial<UserRecord> & { username: string; role?: Role }): UserRecord {
  const now = new Date('2026-12-01T00:00:00.000Z');
  const user: UserRecord = {
    id: randomUUID(), display_name: overrides.username, role: 'OWNER', branch_id: 'branch-main',
    kitchen_location_id: null, kitchen_location_name: null, pos_department_id: null, pos_department_name: null, custom_role_id: null, custom_role_name: null, password_hash: passwordHash,
    must_change_password: false, active: true, failed_login_count: 0, locked_until: null, last_login_at: null,
    password_changed_at: null, created_at: now, updated_at: now, ...overrides,
  };
  repository.users.set(user.id, user);
  return user;
}

export function refreshCookieOf(setCookie: string | string[] | number | undefined): string | undefined {
  const header = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (typeof header !== 'string') return undefined;
  const match = /^itp_refresh=([^;]*)/.exec(header);
  return match?.[1] || undefined;
}
