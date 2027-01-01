import type { CopyState } from './platform/sync/copy-state.js';
import { registerCopyGuard, registerCopyStatus } from './platform/sync/copy-routes.js';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { rememberContexts, type AuthContext, type AuthContextProvider } from './auth/context.js';
import { registerStationGuard, StationRefusalLog } from './identity/api/station-guard.js';
import type { PosOrderRepository } from './pos/application/order-repository.js';
import { registerPosOrderRoutes, type StationRefusalPort } from './pos/api/register-pos-orders.js';
import type { PosPaymentRepository } from './pos/application/payment-repository.js';
import { registerPosPaymentRoutes } from './pos/api/register-pos-payments.js';
import { registerPosCustomerLabelRoutes } from './pos/api/register-pos-customer-labels.js';
import type { PosRiderRepository } from './pos/application/rider-repository.js';
import { registerPosRiderRoutes } from './pos/api/register-pos-riders.js';
import type { PosDraftRepository } from './pos/application/draft-repository.js';
import { registerPosDraftRoutes } from './pos/api/register-pos-drafts.js';
import type { PosFeedbackRepository } from './pos/application/feedback-service.js';
import type { FollowUpRepository } from './pos/application/follow-up-service.js';
import { registerPosFollowUpRoutes } from './pos/api/register-pos-follow-up.js';
import type { CrmReportRepository } from './pos/application/crm-report-service.js';
import { registerPosCrmReportRoutes } from './pos/api/register-pos-crm-reports.js';
import { registerPosFeedbackRoutes } from './pos/api/register-pos-feedback.js';
import type { PosBookingRepository } from './pos/application/booking-service.js';
import { registerPosBookingRoutes } from './pos/api/register-pos-bookings.js';
import type { PosApprovalRepository } from './pos/persistence/pg-pos-approval-repository.js';
import { registerPosApprovalRoutes } from './pos/api/register-pos-approvals.js';
import { AppError } from './errors.js';
import { registerHttpPerformanceHooks } from './http/performance-hooks.js';
import type { ItemRepository } from './inventory/application/item-repository.js';
import { ItemService } from './inventory/application/item-service.js';
import type { UomRepository } from './inventory/application/uom-repository.js';
import { UomService } from './inventory/application/uom-service.js';
import type { BrandRepository } from './inventory/application/brand-repository.js';
import { BrandService } from './inventory/application/brand-service.js';
import type { PackVariantRepository } from './inventory/application/pack-variant-repository.js';
import { PackVariantService } from './inventory/application/pack-variant-service.js';
import type { SupplierRepository } from './inventory/application/supplier-repository.js';
import { SupplierService } from './inventory/application/supplier-service.js';
import type { PurchaseRecordRepository } from './inventory/application/purchase-record-repository.js';
import { PurchaseRecordService } from './inventory/application/purchase-record-service.js';
import { registerItemRoutes } from './inventory/api/item-routes.js';
import { itemCategoryService } from './inventory/application/item-category-service.js';
import { registerItemCategoryRoutes } from './inventory/api/item-category-routes.js';
import { registerReorderRoutes } from './inventory/api/reorder-routes.js';
import { registerUomRoutes } from './inventory/api/uom-routes.js';
import { registerBrandRoutes } from './inventory/api/brand-routes.js';
import { registerPackVariantRoutes } from './inventory/api/pack-variant-routes.js';
import { registerSupplierRoutes } from './inventory/api/supplier-routes.js';
import { registerPurchaseRecordRoutes } from './inventory/api/purchase-record-routes.js';
import type { StockLocationRepository } from './inventory/application/stock-location-repository.js';
import { StockLocationService } from './inventory/application/stock-location-service.js';
import type { StockRepository } from './inventory/application/stock-repository.js';
import { StockService } from './inventory/application/stock-service.js';
import { registerStockLocationRoutes } from './inventory/api/stock-location-routes.js';
import { registerStockRoutes } from './inventory/api/stock-routes.js';
import type { GoodsReceiptRepository } from './inventory/application/goods-receipt-repository.js';
import { GoodsReceiptService } from './inventory/application/goods-receipt-service.js';
import { registerGoodsReceiptRoutes } from './inventory/api/goods-receipt-routes.js';
import type { PurchaseBillRepository } from './inventory/application/purchase-bill-repository.js';
import { PurchaseBillService } from './inventory/application/purchase-bill-service.js';
import { registerPurchaseBillRoutes } from './inventory/api/purchase-bill-routes.js';
import type { PurchaseDemandRepository } from './inventory/application/purchase-demand-repository.js';
import { PurchaseDemandService } from './inventory/application/purchase-demand-service.js';
import { registerPurchaseDemandRoutes } from './inventory/api/purchase-demand-routes.js';
import type { PurchaseReturnRepository } from './inventory/application/purchase-return-repository.js';
import { PurchaseReturnService } from './inventory/application/purchase-return-service.js';
import { registerPurchaseReturnRoutes } from './inventory/api/purchase-return-routes.js';
import type { SupplierLedgerRepository } from './inventory/application/supplier-ledger-repository.js';
import { SupplierLedgerService } from './inventory/application/supplier-ledger-service.js';
import { registerSupplierLedgerRoutes } from './inventory/api/supplier-ledger-routes.js';
import type { SupplierPriceRepository } from './inventory/application/supplier-price-repository.js';
import { SupplierPriceService } from './inventory/application/supplier-price-service.js';
import { registerSupplierPriceRoutes } from './inventory/api/supplier-price-routes.js';
import type { RepeatOrderRepository } from './inventory/application/repeat-order-repository.js';
import { RepeatOrderService } from './inventory/application/repeat-order-service.js';
import { registerRepeatOrderRoutes } from './inventory/api/repeat-order-routes.js';
import { BILL_FILES_DEFAULTS, BILL_FILE_EXTENSIONS } from './inventory/domain/purchase-bill.js';
import type { AccountsRepository } from './accounts/application/accounts-repository.js';
import { AccountsService } from './accounts/application/accounts-service.js';
import { CounterPosting, CounterPostingWorker } from './accounts/application/counter-posting.js';
import { registerAccountsRoutes } from './accounts/api/accounts-routes.js';
import type { FileRouteOptions } from './platform/files/file-routes.js';
import { FileStorage, type FileStorageConfig } from './platform/files/file-storage.js';
import { InFlightSlots, UploadLimits } from './platform/files/upload-limits.js';
import type { PurchaseOrderRepository } from './inventory/application/purchase-order-repository.js';
import { PurchaseOrderService } from './inventory/application/purchase-order-service.js';
import { registerPurchaseOrderRoutes } from './inventory/api/purchase-order-routes.js';
import type { StockTransferRepository } from './inventory/application/stock-transfer-repository.js';
import { StockTransferService } from './inventory/application/stock-transfer-service.js';
import { registerStockTransferRoutes } from './inventory/api/stock-transfer-routes.js';
import type { RequisitionRepository } from './inventory/application/requisition-repository.js';
import { RequisitionService } from './inventory/application/requisition-service.js';
import { registerRequisitionRoutes } from './inventory/api/requisition-routes.js';
import type { RecipeRepository } from './inventory/application/recipe-repository.js';
import { RecipeService } from './inventory/application/recipe-service.js';
import { registerRecipeRoutes } from './inventory/api/recipe-routes.js';
import type { ProductionRepository } from './inventory/application/production-repository.js';
import { ProductionService } from './inventory/application/production-service.js';
import { registerProductionRoutes } from './inventory/api/production-routes.js';
import type { WastageRepository } from './inventory/application/wastage-repository.js';
import { WastageService } from './inventory/application/wastage-service.js';
import { registerWastageRoutes } from './inventory/api/wastage-routes.js';
import type { StockAdjustmentRepository } from './inventory/application/stock-adjustment-repository.js';
import { StockAdjustmentService } from './inventory/application/stock-adjustment-service.js';
import { registerStockAdjustmentRoutes } from './inventory/api/stock-adjustment-routes.js';
import type { InventorySettingsRepository } from './inventory/application/inventory-settings-repository.js';
import { InventorySettingsService } from './inventory/application/inventory-settings-service.js';
import { registerInventorySettingsRoutes } from './inventory/api/inventory-settings-routes.js';
import { registerSaleReportRoutes } from './inventory/api/sale-report-routes.js';
import { SaleReportService } from './inventory/application/sale-report-service.js';
import { registerFoodCostRoutes } from './inventory/api/food-cost-routes.js';
import { FoodCostService } from './inventory/application/food-cost-service.js';
import { registerStockReportRoutes } from './inventory/api/stock-report-routes.js';
import { StockReportService } from './inventory/application/stock-report-service.js';
import { registerIssuanceRoutes } from './inventory/api/issuance-routes.js';
import { IssuanceService } from './inventory/application/issuance-service.js';
import { registerLowStockRoutes } from './inventory/api/low-stock-routes.js';
import { LowStockService } from './inventory/application/low-stock-service.js';
import { registerVarianceRoutes } from './inventory/api/variance-routes.js';
import { VarianceService } from './inventory/application/variance-service.js';
import { registerIdentity, type IdentityOptions } from './identity/api/register-identity.js';
import type { ImportRepository } from './data-import/application/import-repository.js';
import { ImportService } from './data-import/application/import-service.js';
import { registerImportRoutes } from './data-import/api/import-routes.js';
import type { StockCountRepository } from './inventory/application/stock-count-repository.js';
import { StockCountService } from './inventory/application/stock-count-service.js';
import { registerStockCountRoutes } from './inventory/api/stock-count-routes.js';
import { registerHealthRoutes, type HealthOptions } from './platform/health/health-routes.js';
import type { PosRepository } from './pos/application/pos-repository.js';
import { registerPosRoutes } from './pos/api/register-pos.js';
import { registerStaticFrontend } from './http/static-frontend.js';
import { registerDashboardRoutes } from './dashboard/api/register-dashboard.js';
import { DashboardService } from './dashboard/application/dashboard-service.js';
import { registerActivityRoutes } from './activity/api/register-activity.js';
import { ActivityService } from './activity/application/activity-service.js';
import { OrderService } from './pos/application/order-service.js';
import { registerStaffRoutes } from './staff/api/register-staff.js';
import { StaffService } from './staff/application/staff-service.js';
import { PgIdentityTransaction } from './identity/persistence/pg-identity-repository.js';
import { pushDeviceSql } from './notifications/persistence/push-device-sql.js';
import {
  registerNotifications, type NotificationModuleOptions, type NotificationRuntime,
} from './notifications/api/register-notifications.js';

export interface AppOptions {
  /** ADR-0028 (VPS): the web server on the same machine names the client in X-Forwarded-For; only a loopback peer is believed. */
  trustLoopbackProxy?: boolean;
  /** ADR-0028: set on the VPS's read-only copy: refuses every change, shows how old the copy is. */
  copy?: Pick<CopyState, 'current'>;
  repository: ItemRepository;
  uomRepository: UomRepository;
  brandRepository: BrandRepository;
  packVariantRepository: PackVariantRepository;
  supplierRepository: SupplierRepository;
  purchaseRecordRepository: PurchaseRecordRepository;
  stockLocationRepository: StockLocationRepository;
  stockRepository: StockRepository;
  goodsReceiptRepository: GoodsReceiptRepository;
  /**
   * Mahir 4.2 (mahir-4.2-purchase-bill-contract.md 5.3, 5.4): registers /api/inventory/purchase-bills* (list and
   * bill files). Same pool as goodsReceiptRepository.
   */
  purchaseBillRepository?: PurchaseBillRepository;
  /** Bill files (5.5): BILL_FILES_* settings; without a folder the file routes answer 503 and the rest works. */
  billFiles?: Partial<FileStorageConfig> & { freeBytes?: (dir: string) => Promise<number> };
  purchaseOrderRepository: PurchaseOrderRepository;
  /** Mahir 4.3 (contract 5.1): registers /api/inventory/purchase-demands*. Same pool as purchaseOrderRepository. */
  purchaseDemandRepository?: PurchaseDemandRepository;
  /** Mahir 4.3 (contract 5.3): registers /api/inventory/purchase-returns*. Same pool as goodsReceiptRepository. */
  purchaseReturnRepository?: PurchaseReturnRepository;
  /** Mahir 4.4 (contract 5): registers /api/inventory/supplier-payments* and supplier-balances*. Same pool as goodsReceiptRepository. */
  supplierLedgerRepository?: SupplierLedgerRepository;
  /**
   * Mahir 10.1 (mahir-10.1-ledger-core-contract.md 7): registers /api/accounts/* (chart, years and month lock,
   * hand-written entries with approval and reversal, ledger, trial balance). Voucher photos use the bill file store
   * (`billFiles`); the same pool as the other repositories.
   */
  accountsRepository?: AccountsRepository;
  /**
   * Mahir 10.3, 10.4b: true = this process posts business days, purchases and wastage by itself (server.ts, ACCOUNTS_WORKER=on); false = a copy:
   * neither that nor "Run now" nor the lock of a month. Absent (tests): all but the first.
   */
  accountsWorker?: boolean;
  /** Mahir 4.4 Part B (contract 4): registers /api/inventory/supplier-prices*. */
  supplierPriceRepository?: SupplierPriceRepository;
  /** Mahir 4.4 Part C: repeating orders and their drafts. */
  repeatOrderRepository?: RepeatOrderRepository;
  stockTransferRepository: StockTransferRepository;
  /**
   * Registers /api/inventory/requisitions/* (ADR-0019 D-03, kitchen demands).
   * Must use the same pool as stockTransferRepository: a send from a demand
   * writes the transfer in the demand's transaction.
   */
  requisitionRepository?: RequisitionRepository;
  /**
   * Registers /api/admin/imports/* (ADR-0017). Must use the same pool as the
   * Inventory repositories: imported rows are written through their services
   * inside the import transaction.
   */
  importRepository?: ImportRepository;
  /** Registers /api/inventory/counts* (ADR-0019 D-04 stock count). */
  stockCountRepository?: StockCountRepository;
  /**
   * Registers the RCP-1 recipe routes (/api/inventory/recipes*, recipe-versions,
   * recipe-changes, recipe-rates; docs/engineering/rcp-1-prd-0-contract.md 8.3,
   * 8.4). Must use the same pool as the notifications module (outbox).
   */
  recipeRepository?: RecipeRepository;
  /**
   * Registers the production routes (/api/inventory/productions*, production-items, production-plan;
   * mahir-5.4-production-contract.md 4, replacing PRD-0's batch routes). Must use the same pool as the notifications module (live
   * STOCK_POSITION through the movement audit).
   */
  productionRepository?: ProductionRepository;
  /** Mahir 5.5 wastage (docs/engineering/mahir-5.5-wastage-contract.md 4). */
  wastageRepository?: WastageRepository;
  /** Mahir 4.6 stock adjustment (docs/engineering/mahir-4.6-adjustment-contract.md 5): /api/inventory/stock-adjustments*. Same pool as stockRepository. */
  stockAdjustmentRepository?: StockAdjustmentRepository;
  /** Registers /api/inventory/settings (Mahir 5.6, docs/engineering/mahir-5.6-expiry-label-contract.md 4). */
  inventorySettingsRepository?: InventorySettingsRepository;
  /**
   * Registers /api/pos/* (POS-1: menu, departments, POS counters, tables;
   * docs/engineering/pos-1-contract.md). Must use the same pool as the
   * notifications module: its writes add live data changes.
   */
  posRepository?: PosRepository;
  /**
   * Registers the POS-2 routes (/api/pos/start, days, orders, settings,
   * availability and /api/kds/*; docs/engineering/pos-2-contract.md 6). Must
   * use the same pool as the notifications module (live data changes).
   */
  posOrderRepository?: PosOrderRepository;
  /**
   * Registers the POS-3 routes (Pay & Send, pay later, bills, shifts,
   * customers, bill settings, payment methods, credit requests;
   * docs/engineering/pos-3-contract.md 6). Must use the same pool as the
   * POS-2 repository and the notifications module (live data, outbox).
   */
  posPaymentRepository?: PosPaymentRepository;
  /**
   * Registers the POS-4 routes (delivery areas, riders, hand-over, rider
   * receipts, the delivery charge change; docs/engineering/pos-4-contract.md 6).
   * Must use the same pool as the POS-2 / POS-3 repositories and the
   * notifications module (live data, outbox).
   */
  posRiderRepository?: PosRiderRepository;
  /**
   * Registers the Mahir parity slice 1.6 routes (held / draft orders; docs/engineering/mahir-1.6-hold-drafts-contract.md
   * 5). Same pool as the other POS repositories and the notifications module (live data).
   */
  posDraftRepository?: PosDraftRepository;
  /**
   * Registers the POS-5 routes (discounts, cancellations, refunds, approval
   * requests, rider write-off and debt, spares, the unpaid-bill print, the day
   * report; docs/engineering/pos-5-contract.md 6). Same pool as POS-2 … POS-4.
   */
  posApprovalRepository?: PosApprovalRepository;
  /**
   * Registers the Mahir 9.1 routes (complaints and reviews; docs/engineering/mahir-9.1-complaints-reviews-contract.md 5). The
   * people a complaint can be given to come from `identity`.
   */
  posFeedbackRepository?: PosFeedbackRepository;
  /** Registers the CRM-3 routes (follow-up calls; docs/engineering/crm-3-follow-up-calls-contract.md 4); people as above. */
  followUpRepository?: FollowUpRepository;
  /** CRM-5 (docs/engineering/crm-5-reports-contract.md). */
  crmReportRepository?: CrmReportRepository;
  /** Registers the Mahir 9.2 routes (floor and bookings; docs/engineering/mahir-9.2-halls-bookings-contract.md 7). Same pool as POS-1 and POS-2. */
  posBookingRepository?: PosBookingRepository;
  /** Injected trusted provider (tests). When absent and `identity` is given, the real login provider is used. */
  authProvider?: AuthContextProvider;
  /** Registers /api/auth/* and /api/users/* (ADR-0014). */
  identity?: IdentityOptions;
  /**
   * Registers /api/notifications* and runs the notification worker in this
   * process (ADR-0020 D-03, P1a). Must use the same pool as the Inventory
   * repositories: their transactions write the outbox.
   */
  notifications?: NotificationModuleOptions;
  /**
   * Registers /api/health (no login, status only) and /api/health/details
   * (Owner only). Worker state comes from `notifications` when present.
   */
  health?: Pick<HealthOptions, 'pool' | 'databaseTimeoutMs'>;
  /**
   * Absolute path of the built frontend (FRONTEND_DIST). When set, the API
   * also serves the web app on the same port (ADR-0022 local server).
   */
  frontendDist?: string;
}

const runtimes = new WeakMap<object, NotificationRuntime>();

/** The bill file storage and limits of an app built with `purchaseBillRepository` (tests, health). */
export interface BillFilesRuntime { storage: FileStorage; limits: UploadLimits; serving: InFlightSlots }
const billFileRuntimes = new WeakMap<object, BillFilesRuntime>();

export function billFilesRuntimeOf(app: object): BillFilesRuntime | undefined {
  return billFileRuntimes.get(app);
}

/** The notification worker, listener and stream hub of an app built with `notifications` (tests, server). */
export function notificationRuntimeOf(app: object): NotificationRuntime | undefined {
  return runtimes.get(app);
}

export function buildApp(options: AppOptions) {
  const app = Fastify({
    logger: { redact: ['req.headers.authorization', 'req.headers.cookie'] },
    ...(options.trustLoopbackProxy ? { trustProxy: 'loopback' } : {}),
  });
  // ADR-0021: ETag / 304 on master-data lists and gzip / brotli compression (node:zlib, no dependency).
  registerHttpPerformanceHooks(app);
  if (options.copy) registerCopyGuard(app, options.copy);
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) return reply.code(error.status).send({ ...error.details, error: error.code, message: error.message });
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', issues: error.issues.map(issue => ({ path: issue.path, message: issue.message })) });
    }
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'INVALID_REQUEST' });
    }
    // Avoid logging SQL values, credentials or driver error detail.
    request.log.error({ requestId: request.id, errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Item operation failed');
    return reply.code(500).send({ error: 'INTERNAL_ERROR', message: 'Operation failed' });
  });
  // The STATION route guard (pos-2-contract.md 4.4) is installed before any route: by registerIdentity,
  // or, for an app with an injected test provider and no identity, here with a resolver of the same shape.
  const identity = options.identity ? registerIdentity(app, options.identity) : undefined;
  let injected = options.authProvider;
  let refusals = identity?.stationRefusals;
  if (!identity && injected) {
    const base = injected;
    const once = new WeakMap<object, Promise<AuthContext | null>>();
    injected = request => {
      let pending = once.get(request);
      if (!pending) {
        pending = base(request);
        once.set(request, pending);
      }
      return pending;
    };
    const memo = injected;
    refusals = new StationRefusalLog(async () => undefined, () => undefined);
    registerStationGuard(app, async request => {
      const context = await memo(request);
      return context ? {
        userId: context.userId, role: context.role, branchId: context.branchId,
        sessionId: context.sessionId ?? `provider:${context.userId}`, mustChangePassword: false,
      } : null;
    }, refusals);
  }
  // Remembered per request so the notification action link reuses the route's own context (no second lookup).
  const remembered = rememberContexts(injected ?? identity?.provider ?? (async () => null));
  const stationRefusal: StationRefusalPort = (context, method, route, reason) => refusals
    ? refusals.refuse({ userId: context.userId, branchId: context.branchId, sessionId: context.sessionId ?? `provider:${context.userId}` },
      method, route, reason)
    : Promise.resolve();
  const authProvider = remembered.provider;
  if (options.copy) registerCopyStatus(app, options.copy, authProvider);
  // Mahir 1.8 (mahir-1.8-discount-popup-contract.md 7): the approver check of the counter discount, only with the real
  // identity (an app with an injected test provider answers 503 APPROVER_CHECK_UNAVAILABLE on that path).
  const approverVerifier = identity ? identity.verifyApprover : undefined;
  const services = {
    items: new ItemService(options.repository),
    uoms: new UomService(options.uomRepository),
    brands: new BrandService(options.brandRepository),
    packVariants: new PackVariantService(options.packVariantRepository),
    suppliers: new SupplierService(options.supplierRepository),
    purchaseRecords: new PurchaseRecordService(options.purchaseRecordRepository),
    stockLocations: new StockLocationService(options.stockLocationRepository),
    stock: new StockService(options.stockRepository),
    goodsReceipts: new GoodsReceiptService(options.goodsReceiptRepository),
    purchaseOrders: new PurchaseOrderService(options.purchaseOrderRepository),
    stockTransfers: new StockTransferService(options.stockTransferRepository),
  };
  registerItemRoutes(app, services.items, authProvider);
  // Mahir 4.1 (contract 5.1, 5.4): categories (on the item repository's pool) and the reorder list.
  registerItemCategoryRoutes(app, itemCategoryService(options.repository.categories ?? null), authProvider);
  registerReorderRoutes(app, services.items, authProvider);
  registerUomRoutes(app, services.uoms, authProvider);
  registerBrandRoutes(app, services.brands, authProvider);
  registerPackVariantRoutes(app, services.packVariants, authProvider);
  registerSupplierRoutes(app, services.suppliers, authProvider);
  registerPurchaseRecordRoutes(app, services.purchaseRecords, authProvider);
  registerStockLocationRoutes(app, services.stockLocations, authProvider);
  registerStockRoutes(app, services.stock, authProvider);
  registerGoodsReceiptRoutes(app, services.goodsReceipts, authProvider);
  // The bill file store and its limits: one for the purchase bill files and (Mahir 10.1) the voucher photos of Accounts.
  let fileRoutes: FileRouteOptions | undefined;
  if (options.purchaseBillRepository || options.accountsRepository) {
    const config = { ...BILL_FILES_DEFAULTS, dir: null, ...options.billFiles };
    const storage = new FileStorage(config.dir, {
      extensions: BILL_FILE_EXTENSIONS, frontendDist: options.frontendDist, ...(config.freeBytes ? { freeBytes: config.freeBytes } : {}),
    });
    const limits = new UploadLimits(config.ratePerHour, config.maxConcurrent, config.maxPerUser);
    const serving = new InFlightSlots(config.serveMaxConcurrent, config.serveMaxPerUser);
    billFileRuntimes.set(app, { storage, limits, serving });
    // 5.5: checked at start; if it fails the API still starts and only the file routes answer 503.
    app.addHook('onReady', async () => {
      const state = await storage.check();
      if (state !== 'ok') app.log.warn({ billFileStorage: state }, 'Bill file storage is not usable; bill file routes answer 503');
    });
    fileRoutes = {
      storage, limits, serving, maxBytes: config.maxBytes, bodyDeadlineMs: config.bodyDeadlineMs, serveDeadlineMs: config.serveDeadlineMs,
      minFreeBytes: config.minFreeBytes,
    };
  }
  if (options.purchaseBillRepository && fileRoutes) {
    registerPurchaseBillRoutes(app, new PurchaseBillService(options.purchaseBillRepository), authProvider, fileRoutes);
  }
  registerPurchaseOrderRoutes(app, services.purchaseOrders, authProvider);
  if (options.purchaseDemandRepository) {
    registerPurchaseDemandRoutes(app, new PurchaseDemandService(options.purchaseDemandRepository), authProvider);
  }
  if (options.purchaseReturnRepository) {
    registerPurchaseReturnRoutes(app, new PurchaseReturnService(options.purchaseReturnRepository), authProvider);
  }
  if (options.supplierLedgerRepository) {
    registerSupplierLedgerRoutes(app, new SupplierLedgerService(options.supplierLedgerRepository), authProvider, approverVerifier);
  }
  if (options.supplierPriceRepository) {
    registerSupplierPriceRoutes(app, new SupplierPriceService(options.supplierPriceRepository), authProvider);
  }
  if (options.repeatOrderRepository) {
    registerRepeatOrderRoutes(app, new RepeatOrderService(options.repeatOrderRepository), authProvider);
  }
  registerStockTransferRoutes(app, services.stockTransfers, authProvider);
  // Mahir 4.5 (mahir-4.5-issuance-contract.md 4.3 – 4.5): Department ka stock, Mera stock, station categories; on the shared pool
  // of the notifications module (the same pool as every Inventory repository). Without it the permission checks still answer.
  registerIssuanceRoutes(app, new IssuanceService(options.notifications?.pool), authProvider);
  if (options.requisitionRepository) {
    registerRequisitionRoutes(app, new RequisitionService(options.requisitionRepository), authProvider);
  }
  if (options.stockCountRepository) {
    registerStockCountRoutes(app, new StockCountService(options.stockCountRepository), authProvider);
  }
  if (options.recipeRepository) {
    registerRecipeRoutes(app, new RecipeService(options.recipeRepository), authProvider);
  }
  if (options.inventorySettingsRepository) {
    registerInventorySettingsRoutes(app, new InventorySettingsService(options.inventorySettingsRepository), authProvider);
  }
  if (options.wastageRepository) {
    registerWastageRoutes(app, new WastageService(options.wastageRepository), authProvider);
  }
  if (options.stockAdjustmentRepository) {
    registerStockAdjustmentRoutes(app, new StockAdjustmentService(options.stockAdjustmentRepository), authProvider);
  }
  if (options.productionRepository) {
    registerProductionRoutes(app, new ProductionService(options.productionRepository), authProvider);
  }
  // POS-6 (pos-6-contract.md 7.1, 7.2): read-only reports of stock taken by sales, on the shared pool of the notifications module
  // (the same pool as every Inventory and POS repository); registered with the recipe routes. Without that pool (unit apps) the
  // permission checks still answer; an allowed read then fails loudly.
  if (options.recipeRepository) {
    registerSaleReportRoutes(app, new SaleReportService(options.notifications?.pool), authProvider);
    // Mahir 6.1 (mahir-6.1-stock-value-contract.md): Stock value and Average cost history, read-only, the same way.
    registerStockReportRoutes(app, new StockReportService(options.notifications?.pool), authProvider);
    registerFoodCostRoutes(app, new FoodCostService(options.notifications?.pool), authProvider);
    registerLowStockRoutes(app, new LowStockService(options.notifications?.pool, options.repository), authProvider);
    registerVarianceRoutes(app, new VarianceService(options.notifications?.pool), authProvider);
  }
  if (options.accountsRepository) {
    const posting = options.accountsWorker === false ? null : new CounterPosting(options.accountsRepository, app.log);
    registerAccountsRoutes(app, new AccountsService(options.accountsRepository, posting), authProvider, fileRoutes);
    if (posting) {
      const worker = new CounterPostingWorker(posting);
      if (options.accountsWorker) app.addHook('onReady', async () => worker.start());
      // Before the open requests are waited for: also a "Run now" ends after the day it is writing.
      app.addHook('preClose', async () => worker.stop());
    }
  }
  if (options.posRepository) {
    registerPosRoutes(app, options.posRepository, authProvider);
  }
  if (options.posOrderRepository) {
    registerPosOrderRoutes(app, options.posOrderRepository, authProvider, stationRefusal, approverVerifier);
    // DASH-1: the owner's dashboard, read only, on the shared pool.
    registerDashboardRoutes(app, new DashboardService(options.notifications?.pool), authProvider);
    // Mahir 11.1: the activity log and the order trail, read only, on the shared pool.
    registerActivityRoutes(app, new ActivityService(options.notifications?.pool, new OrderService(options.posOrderRepository)), authProvider);
  }
  if (options.posRiderRepository) {
    registerPosRiderRoutes(app, options.posRiderRepository, authProvider);
  }
  if (options.posRepository && options.posRiderRepository && options.posPaymentRepository && options.identity && identity && options.notifications) {
    // Mahir 11.5: the staff record. Its writes are one transaction with Identity's and POS's, so all are on this pool.
    const users = options.identity.repository;
    registerStaffRoutes(app, new StaffService({
      pool: options.notifications.pool, pos: options.posRepository, riders: options.posRiderRepository, shifts: options.posPaymentRepository, copy: options.copy !== undefined,
      logins: { list: () => users.listUsers(), on: client => new PgIdentityTransaction(client, pushDeviceSql), updateIn: identity.updateUserIn },
    }), authProvider);
  }
  if (options.posDraftRepository) {
    registerPosDraftRoutes(app, options.posDraftRepository, authProvider);
  }
  if (options.posApprovalRepository) {
    registerPosApprovalRoutes(app, options.posApprovalRepository, authProvider, approverVerifier);
  }
  const noPeople = { listUsersWithPermission: () => Promise.reject(new Error('Users are not available in this application')) };
  if (options.posFeedbackRepository) {
    registerPosFeedbackRoutes(app, options.posFeedbackRepository, options.identity?.repository ?? noPeople, authProvider);
  }
  if (options.crmReportRepository) registerPosCrmReportRoutes(app, options.crmReportRepository, authProvider);
  if (options.followUpRepository) {
    registerPosFollowUpRoutes(app, options.followUpRepository, options.identity?.repository ?? noPeople, authProvider);
  }
  if (options.posBookingRepository) {
    registerPosBookingRoutes(app, options.posBookingRepository, authProvider);
  }
  if (options.posPaymentRepository) {
    registerPosPaymentRoutes(app, options.posPaymentRepository, authProvider, approverVerifier);
    registerPosCustomerLabelRoutes(app, options.posPaymentRepository, authProvider);
  }
  if (options.importRepository) {
    // 5.2: recipe imports save through the recipe service on the same pool (recipeRepository); without it they fail loudly.
    const recipes = options.recipeRepository ? new RecipeService(options.recipeRepository) : {
      save: () => Promise.reject(new Error('Recipes are not available in this application')),
      setGroup: () => Promise.reject(new Error('Recipes are not available in this application')),
    };
    // 3.7: menu imports write through the POS repository on the same pool; without it they fail loudly.
    const menu = options.posRepository ?? {
      applyMenuImport: () => Promise.reject(new Error('The menu is not available in this application')),
    };
    registerImportRoutes(app, new ImportService(options.importRepository, { ...services, recipes, menu }), authProvider);
  }
  if (options.notifications) {
    // With an injected test provider the identity stream check would not know its users.
    const streamAuth = options.authProvider ? undefined : identity?.streamAuth;
    const requisitions = options.requisitionRepository ? new RequisitionService(options.requisitionRepository) : null;
    const pushDeps = identity && requisitions && !options.authProvider ? {
      sessionOf: identity.sessionOf, sessionById: identity.sessionById, standard: identity.standard,
      decide: (id: string, body: unknown, context: AuthContext, via: Record<string, unknown>) => requisitions.decide(id, body, context, via),
    } : undefined;
    runtimes.set(app, registerNotifications(app, options.notifications, authProvider, remembered.contextOf, streamAuth, pushDeps,
      principal => stationRefusal(principal.context, 'GET', '/api/notifications/stream', 'ROUTE_NOT_ALLOWED')));
  }
  if (options.health) {
    const workerEnabled = options.notifications?.worker !== false;
    registerHealthRoutes(app, {
      ...options.health,
      billFiles: () => {
        const runtime = billFileRuntimes.get(app);
        return runtime ? {
          check: () => runtime.storage.check(), integrity: runtime.storage.integrity, uploads: () => runtime.limits.state,
        } : undefined;
      },
      worker: () => {
        const runtime = runtimes.get(app);
        if (!runtime) return undefined;
        return {
          enabled: workerEnabled, running: runtime.runner.isRunning,
          listenerConnected: runtime.listener.connected, openStreams: runtime.hub.openStreams,
        };
      },
    }, authProvider);
  }
  if (options.frontendDist) {
    const root = options.frontendDist;
    void app.register(async instance => registerStaticFrontend(instance, { root }));
  }
  return app;
}
