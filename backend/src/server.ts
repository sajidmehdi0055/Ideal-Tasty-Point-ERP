import 'dotenv/config';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { Pool } from 'pg';
import { z } from 'zod';
import { buildApp } from './app.js';
import { PgItemRepository } from './inventory/persistence/pg-item-repository.js';
import { PgUomRepository } from './inventory/persistence/pg-uom-repository.js';
import { PgBrandRepository } from './inventory/persistence/pg-brand-repository.js';
import { PgPackVariantRepository } from './inventory/persistence/pg-pack-variant-repository.js';
import { PgSupplierRepository } from './inventory/persistence/pg-supplier-repository.js';
import { PgPurchaseRecordRepository } from './inventory/persistence/pg-purchase-record-repository.js';
import { PgStockLocationRepository } from './inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from './inventory/persistence/pg-stock-repository.js';
import { PgGoodsReceiptRepository } from './inventory/persistence/pg-goods-receipt-repository.js';
import { PgPurchaseOrderRepository } from './inventory/persistence/pg-purchase-order-repository.js';
import { PgStockTransferRepository } from './inventory/persistence/pg-stock-transfer-repository.js';
import { PgRequisitionRepository } from './inventory/persistence/pg-requisition-repository.js';
import { PgRecipeRepository } from './inventory/persistence/pg-recipe-repository.js';
import { PgProductionRepository } from './inventory/persistence/pg-production-repository.js';
import { IdentityConfigError, loadIdentityConfig, type IdentityConfig } from './identity/config.js';
import { loadPushConfig, PushConfigError, type PushConfig } from './notifications/push/config.js';
import { PgIdentityRepository } from './identity/persistence/pg-identity-repository.js';
import { PgStockCountRepository } from './inventory/persistence/pg-stock-count-repository.js';
import { PgImportRepository } from './data-import/persistence/pg-import-repository.js';
import { nodeId } from './platform/node.js';
import { PgPosRepository } from './pos/persistence/pg-pos-repository.js';
import { PgPosOrderRepository } from './pos/persistence/pg-pos-order-repository.js';
import { PgPosPaymentRepository } from './pos/persistence/pg-pos-payment-repository.js';
import { PgPosRiderRepository } from './pos/persistence/pg-pos-rider-repository.js';
import { PgPurchaserRepository } from './purchaser/persistence/pg-purchaser-repository.js';
import { PurchaserReceiptLinks } from './purchaser/persistence/receipt-link.js';
import { PgPurchaserMoneyRepository } from './purchaser/persistence/pg-purchaser-money-repository.js';
import { PosDrawerCashOut } from './pos/contracts/drawer-cash-out.js';
import { loadPurchaserConfig, PurchaserConfigError, type PurchaserPhotoConfig } from './purchaser/config.js';
import { PgPosApprovalRepository } from './pos/persistence/pg-pos-approval-repository.js';

const env = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // ADR-0022 local server: 0.0.0.0 to accept the restaurant LAN; default stays loopback only.
  HOST: z.string().regex(/^(127\.0\.0\.1|0\.0\.0\.0|::1?|localhost|\d{1,3}(\.\d{1,3}){3})$/, 'HOST must be an IP address or localhost').default('127.0.0.1'),
  // Absolute path of the built frontend (frontend/dist); when set the API serves the web app on the same port.
  FRONTEND_DIST: z.string().refine(isAbsolute, 'FRONTEND_DIST must be an absolute path').optional(),
  // Graceful stop without signals (Windows services / scheduled tasks): the API shuts down when this file appears.
  STOP_FILE: z.string().refine(isAbsolute, 'STOP_FILE must be an absolute path').optional(),
  // P1 notifications (design 11.3): technical settings, not business rules.
  NOTIFICATION_WORKER: z.enum(['on', 'off']).default('on'),
  NOTIFICATION_MAX_STREAMS: z.coerce.number().int().min(1).max(100_000).default(500),
  // Live data (ADR-0021 D-02, design 8.2 / 13.3): technical caps.
  LIVE_MAX_EVENTS_PER_SECOND: z.coerce.number().int().min(1).max(10_000).default(50),
  LIVE_RESET_THRESHOLD: z.coerce.number().int().min(1).max(100_000).default(200),
  LIVE_CATCH_UP_LIMIT: z.coerce.number().int().min(1).max(100_000).default(500),
  LIVE_RING_SIZE: z.coerce.number().int().min(10).max(1_000_000).default(2000),
}).parse(Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== '')));
let identityConfig: IdentityConfig;
try {
  identityConfig = loadIdentityConfig(process.env);
} catch (error) {
  if (!(error instanceof IdentityConfigError)) throw error;
  // Refuse to start: without a strong AUTH_JWT_SECRET nobody could sign in safely.
  console.error(`${error.message}\nThe API was not started. See backend/README.md, "Login and users (ADR-0014)".`);
  process.exit(1);
}
let pushConfig: PushConfig;
try {
  pushConfig = loadPushConfig(process.env);
} catch (error) {
  if (!(error instanceof PushConfigError)) throw error;
  // The message names the setting, never a key.
  console.error(`${error.message}\nThe API was not started. See backend/README.md, "Phone notifications (P1b)".`);
  process.exit(1);
}
let purchaserPhotos: PurchaserPhotoConfig;
try {
  purchaserPhotos = loadPurchaserConfig(process.env);
} catch (error) {
  if (!(error instanceof PurchaserConfigError)) throw error;
  // A limit above the database ceiling is a configuration error (pur-1-contract.md 7.4).
  console.error(`${error.message}\nThe API was not started. See backend/README.md, "Bill photos (PUR-1)".`);
  process.exit(1);
}
const pool = new Pool({ connectionString: env.DATABASE_URL });
const identityRepository = new PgIdentityRepository(pool);
// PUR-1 (pur-1-contract.md 5.2): the receipt link port, always wired (receipt and PO edit).
const receiptLinks = new PurchaserReceiptLinks();
// The real AuthContext provider (ADR-0014): Bearer access token -> session and
// user loaded from the database on every request. No header-to-role shortcut.
const app = buildApp({
  repository: new PgItemRepository(pool),
  uomRepository: new PgUomRepository(pool),
  brandRepository: new PgBrandRepository(pool),
  packVariantRepository: new PgPackVariantRepository(pool),
  supplierRepository: new PgSupplierRepository(pool),
  purchaseRecordRepository: new PgPurchaseRecordRepository(pool),
  stockLocationRepository: new PgStockLocationRepository(pool),
  stockRepository: new PgStockRepository(pool),
  goodsReceiptRepository: new PgGoodsReceiptRepository(pool, receiptLinks),
  purchaseOrderRepository: new PgPurchaseOrderRepository(pool, receiptLinks),
  stockTransferRepository: new PgStockTransferRepository(pool),
  requisitionRepository: new PgRequisitionRepository(pool),
  importRepository: new PgImportRepository(pool),
  stockCountRepository: new PgStockCountRepository(pool),
  recipeRepository: new PgRecipeRepository(pool),
  productionRepository: new PgProductionRepository(pool),
  posRepository: new PgPosRepository(pool),
  posOrderRepository: new PgPosOrderRepository(pool),
  posPaymentRepository: new PgPosPaymentRepository(pool),
  posRiderRepository: new PgPosRiderRepository(pool),
  // PUR-2 (pur-2-contract.md 5.2, B-1): POS's drawer cash-out contract, consumed by the Purchaser module.
  purchaser: { repository: new PgPurchaserRepository(pool), money: new PgPurchaserMoneyRepository(pool, new PosDrawerCashOut()), photos: purchaserPhotos },
  posApprovalRepository: new PgPosApprovalRepository(pool),
  identity: { repository: identityRepository, config: identityConfig },
  health: { pool },
  ...(env.FRONTEND_DIST ? { frontendDist: env.FRONTEND_DIST } : {}),
  // ADR-0020 D-03 / P1a: live notifications; the worker runs in this process unless NOTIFICATION_WORKER=off.
  notifications: {
    pool, directory: identityRepository, node: nodeId(), worker: env.NOTIFICATION_WORKER === 'on',
    stream: {
      maxStreams: env.NOTIFICATION_MAX_STREAMS, maxEventsPerSecond: env.LIVE_MAX_EVENTS_PER_SECOND,
      resetThreshold: env.LIVE_RESET_THRESHOLD, dataCatchUpLimit: env.LIVE_CATCH_UP_LIMIT, ringSize: env.LIVE_RING_SIZE,
    },
    // P1b: phone push; off (and everything else working) without VAPID keys.
    push: { config: pushConfig },
  },
});
if (!pushConfig.enabled) app.log.info('Phone notifications are off: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set (npm run push:keys).');
if (!identityConfig.cookieSecure) {
  app.log.warn('AUTH_COOKIE_SECURE is false: the refresh cookie is sent without the Secure flag. Any deployment served over HTTPS must set AUTH_COOKIE_SECURE=true.');
}
/** Longest a shutdown may take; then the process exits non-zero instead of hanging. */
const SHUTDOWN_TIMEOUT_MS = 10_000;
let shuttingDown = false;

/**
 * Ordered shutdown on SIGTERM / SIGINT: app.close() stops accepting
 * connections and (preClose) ends every open notification stream, then
 * (onClose) stops the notification worker, letting an event in flight commit
 * or roll back, and UNLISTENs and releases the LISTEN connection. Only then is
 * the pool ended (it waits for every client to be released). Exit 0 when all
 * of it finished, exit 1 if anything is still hanging after 10 s.
 */
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  const hard = setTimeout(() => {
    console.error(`Shutdown after ${signal} did not finish within ${SHUTDOWN_TIMEOUT_MS / 1000} s; exiting.`);
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  hard.unref();
  try {
    await app.close();
    await pool.end();
    clearTimeout(hard);
    process.exit(0);
  } catch {
    console.error(`Shutdown after ${signal} failed; exiting.`);
    process.exit(1);
  }
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void shutdown(signal); });
if (env.STOP_FILE) {
  // Windows has no SIGTERM for a background process: deploy/local-server/stop.ps1 creates
  // this file and the same ordered shutdown runs. Checked once a second (one stat call).
  const stopFile = env.STOP_FILE;
  if (existsSync(stopFile)) {
    console.error('STOP_FILE exists at start; remove it (start.ps1 does) before starting the API.');
    process.exit(1);
  }
  const watcher = setInterval(() => {
    if (existsSync(stopFile)) {
      clearInterval(watcher);
      void shutdown('STOP_FILE');
    }
  }, 1000);
  watcher.unref();
}
await app.listen({ host: env.HOST, port: env.PORT });
