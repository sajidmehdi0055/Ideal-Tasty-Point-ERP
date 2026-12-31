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
import { PgPurchaseDemandRepository } from './inventory/persistence/pg-purchase-demand-repository.js';
import { PgPurchaseReturnRepository } from './inventory/persistence/pg-purchase-return-repository.js';
import { PgSupplierLedgerRepository } from './inventory/persistence/pg-supplier-ledger-repository.js';
import { PgAccountsRepository } from './accounts/persistence/pg-accounts-repository.js';
import { PgSupplierPriceRepository } from './inventory/persistence/pg-supplier-price-repository.js';
import { PgRepeatOrderRepository } from './inventory/persistence/pg-repeat-order-repository.js';
import { PgStockTransferRepository } from './inventory/persistence/pg-stock-transfer-repository.js';
import { PgRequisitionRepository } from './inventory/persistence/pg-requisition-repository.js';
import { PgRecipeRepository } from './inventory/persistence/pg-recipe-repository.js';
import { PgProductionRepository } from './inventory/persistence/pg-production-repository.js';
import { PgWastageRepository } from './inventory/persistence/pg-wastage-repository.js';
import { PgStockAdjustmentRepository } from './inventory/persistence/pg-stock-adjustment-repository.js';
import { PgInventorySettingsRepository } from './inventory/persistence/pg-inventory-settings-repository.js';
import { IdentityConfigError, loadIdentityConfig, type IdentityConfig } from './identity/config.js';
import { loadPushConfig, PushConfigError, type PushConfig } from './notifications/push/config.js';
import { PgIdentityRepository } from './identity/persistence/pg-identity-repository.js';
import { PgCopyIdentityRepository } from './identity/persistence/pg-copy-identity-repository.js';
import { CopyState } from './platform/sync/copy-state.js';
import { startHeartbeat, type SyncLog } from './platform/sync/heartbeat.js';
import { copyAlarm } from './notifications/push/copy-alarm.js';
import { PgStockCountRepository } from './inventory/persistence/pg-stock-count-repository.js';
import { PgImportRepository } from './data-import/persistence/pg-import-repository.js';
import { nodeId } from './platform/node.js';
import { PgPosRepository } from './pos/persistence/pg-pos-repository.js';
import { PgPosOrderRepository } from './pos/persistence/pg-pos-order-repository.js';
import { PgPosPaymentRepository } from './pos/persistence/pg-pos-payment-repository.js';
import { PgPosRiderRepository } from './pos/persistence/pg-pos-rider-repository.js';
import { PgPosDraftRepository } from './pos/persistence/pg-pos-draft-repository.js';
import { PgPosApprovalRepository } from './pos/persistence/pg-pos-approval-repository.js';
import { PgFollowUpRepository } from './pos/persistence/pg-follow-up-repository.js';
import { PgCrmReportRepository } from './pos/persistence/crm-reports-sql.js';
import { PgPosFeedbackRepository } from './pos/persistence/pg-pos-feedback-repository.js';
import { PgPosBookingRepository } from './pos/persistence/pg-pos-booking-repository.js';
import { OWNER_LOGIN_FLAG, QUICK_LOGIN_FLAG, QuickLoginConfigError, resolveOwnerLogin, resolveQuickLogin } from './identity/quick-login.js';
import { DEMO_DATABASE_NAME } from './data-import/demo-load.js';
import { PgPurchaseBillRepository } from './inventory/persistence/pg-purchase-bill-repository.js';
import { loadBillFilesConfig } from './inventory/domain/purchase-bill.js';
import { FileConfigError, type FileStorageConfig } from './platform/files/file-storage.js';

const env = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // ADR-0022 local server: 0.0.0.0 to accept the restaurant LAN; default stays loopback only.
  HOST: z.string().regex(/^(127\.0\.0\.1|0\.0\.0\.0|::1?|localhost|\d{1,3}(\.\d{1,3}){3})$/, 'HOST must be an IP address or localhost').default('127.0.0.1'),
  // Absolute path of the built frontend (frontend/dist); when set the API serves the web app on the same port.
  FRONTEND_DIST: z.string().refine(isAbsolute, 'FRONTEND_DIST must be an absolute path').optional(),
  // Graceful stop without signals (Windows services / scheduled tasks): the API shuts down when this file appears.
  STOP_FILE: z.string().refine(isAbsolute, 'STOP_FILE must be an absolute path').optional(),
  // ADR-0028 (VPS): "loopback" when a web server on this machine passes the requests on (deploy/vps); else unset.
  TRUST_PROXY: z.literal('loopback').optional(),
  // ADR-0028: "source" on the restaurant server once a VPS copies it (writes the heartbeat), "copy" on that VPS (looks only).
  SYNC_ROLE: z.enum(['off', 'source', 'copy']).default('off'),
  // Who may sign in on the copy. Everyone else works at the restaurant.
  COPY_SIGN_IN_ROLES: z.string().default('OWNER').transform(value => value.split(',').map(role => role.trim())).pipe(z.array(z.enum(['OWNER', 'MANAGER', 'ACCOUNTANT'])).min(1)),
  // P1 notifications (design 11.3): technical settings, not business rules.
  NOTIFICATION_WORKER: z.enum(['on', 'off']).default('on'),
  // Mahir 10.3 (contract 2): off on every copy; only the restaurant server writes automatic accounting entries.
  ACCOUNTS_WORKER: z.enum(['on', 'off']).default('on'),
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
let billFiles: FileStorageConfig;
try {
  billFiles = loadBillFilesConfig(process.env);
} catch (error) {
  if (!(error instanceof FileConfigError)) throw error;
  // A limit above the database ceiling is a configuration error (mahir-4.2-purchase-bill-contract.md 5.5).
  console.error(`${error.message}\nThe API was not started. See backend/README.md, "Purchase bill files (Mahir 4.2)".`);
  process.exit(1);
}
const isCopy = env.SYNC_ROLE === 'copy';
// On the copy the VPS's own tables (scripts/sync/copy.sql) stand in front of the copied ones.
const pool = new Pool({ connectionString: env.DATABASE_URL, ...(isCopy ? { options: '-c search_path=itp_local,public' } : {}) });
/**
 * An idle connection that is lost (database restart) must not end the API: without this listener it would. The pool has
 * already dropped it and opens a new one when needed. Only the error code is logged, never the connection's details.
 */
let logLostConnection = (code: string) => console.error(`DATABASE_CONNECTION_LOST ${code}`);
pool.on('error', error => logLostConnection('code' in error && typeof error.code === 'string' ? error.code : 'CONNECTION_ENDED'));
// TEST COPY ONLY: password-free quick login. Off unless TEST_QUICK_LOGIN is set; set but not on the
// laptop test copy (loopback HOST, NODE_ID laptop-test, a _test / _demo database) -> the API does not start.
// TEST_OWNER_LOGIN is the one for a test server on the internet: only after an Owner's password in that browser.
let quickTestLogin: boolean | 'owner' = false;
const testDatabase = {
  databaseName: async () => (await pool.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name ?? '',
  isTestDatabase: (name: string) => DEMO_DATABASE_NAME.test(name),
};
try {
  const quick = process.env[QUICK_LOGIN_FLAG];
  if (await resolveOwnerLogin({ flag: process.env[OWNER_LOGIN_FLAG], quickLoginFlag: quick, host: env.HOST, isCopy, ...testDatabase })) quickTestLogin = 'owner';
  else quickTestLogin = await resolveQuickLogin({ flag: quick, host: env.HOST, nodeId: process.env.NODE_ID, ...testDatabase });
} catch (error) {
  if (!(error instanceof QuickLoginConfigError)) throw error;
  console.error(`${error.message}\nThe API was not started.`);
  await pool.end();
  process.exit(1);
}
const identityRepository = isCopy ? new PgCopyIdentityRepository(pool, env.COPY_SIGN_IN_ROLES) : new PgIdentityRepository(pool);
const syncLog: SyncLog = {
  info: (details, message) => app.log.info(details, message),
  warn: (details, message) => app.log.warn(details, message),
};
const copy = isCopy ? new CopyState(pool, syncLog, copyAlarm(pool, pushConfig, identityRepository, syncLog, {
  idleMinutes: identityConfig.sessionIdleMinutes, maxHours: identityConfig.sessionMaxHours,
})) : undefined;
// The real AuthContext provider (ADR-0014): Bearer access token -> session and
// user loaded from the database on every request. No header-to-role shortcut.
const app = buildApp({
  trustLoopbackProxy: env.TRUST_PROXY === 'loopback',
  ...(copy ? { copy } : {}),
  repository: new PgItemRepository(pool),
  uomRepository: new PgUomRepository(pool),
  brandRepository: new PgBrandRepository(pool),
  packVariantRepository: new PgPackVariantRepository(pool),
  supplierRepository: new PgSupplierRepository(pool),
  purchaseRecordRepository: new PgPurchaseRecordRepository(pool),
  stockLocationRepository: new PgStockLocationRepository(pool),
  stockRepository: new PgStockRepository(pool),
  goodsReceiptRepository: new PgGoodsReceiptRepository(pool),
  purchaseBillRepository: new PgPurchaseBillRepository(pool),
  billFiles,
  purchaseOrderRepository: new PgPurchaseOrderRepository(pool),
  purchaseDemandRepository: new PgPurchaseDemandRepository(pool),
  purchaseReturnRepository: new PgPurchaseReturnRepository(pool),
  supplierLedgerRepository: new PgSupplierLedgerRepository(pool),
  supplierPriceRepository: new PgSupplierPriceRepository(pool),
  repeatOrderRepository: new PgRepeatOrderRepository(pool),
  accountsRepository: new PgAccountsRepository(pool),
  // ADR-0028: never on the copy, whatever the setting says; it may not write.
  accountsWorker: env.ACCOUNTS_WORKER === 'on' && !isCopy,
  stockTransferRepository: new PgStockTransferRepository(pool),
  requisitionRepository: new PgRequisitionRepository(pool),
  importRepository: new PgImportRepository(pool),
  stockCountRepository: new PgStockCountRepository(pool),
  recipeRepository: new PgRecipeRepository(pool),
  productionRepository: new PgProductionRepository(pool),
  wastageRepository: new PgWastageRepository(pool),
  stockAdjustmentRepository: new PgStockAdjustmentRepository(pool),
  inventorySettingsRepository: new PgInventorySettingsRepository(pool),
  posRepository: new PgPosRepository(pool),
  posOrderRepository: new PgPosOrderRepository(pool),
  posPaymentRepository: new PgPosPaymentRepository(pool),
  posRiderRepository: new PgPosRiderRepository(pool),
  posDraftRepository: new PgPosDraftRepository(pool),
  posApprovalRepository: new PgPosApprovalRepository(pool),
  posFeedbackRepository: new PgPosFeedbackRepository(pool),
  followUpRepository: new PgFollowUpRepository(pool),
  crmReportRepository: new PgCrmReportRepository(pool),
  posBookingRepository: new PgPosBookingRepository(pool),
  identity: { repository: identityRepository, config: identityConfig, quickTestLogin },
  health: { pool },
  ...(env.FRONTEND_DIST ? { frontendDist: env.FRONTEND_DIST } : {}),
  // ADR-0020 D-03 / P1a: live notifications; the worker runs in this process unless NOTIFICATION_WORKER=off.
  notifications: {
    pool, directory: identityRepository, node: nodeId(), worker: env.NOTIFICATION_WORKER === 'on' && !isCopy,
    stream: {
      maxStreams: env.NOTIFICATION_MAX_STREAMS, maxEventsPerSecond: env.LIVE_MAX_EVENTS_PER_SECOND,
      resetThreshold: env.LIVE_RESET_THRESHOLD, dataCatchUpLimit: env.LIVE_CATCH_UP_LIMIT, ringSize: env.LIVE_RING_SIZE,
    },
    // P1b: phone push; off (and everything else working) without VAPID keys.
    push: { config: pushConfig },
  },
});
logLostConnection = code => app.log.warn({ code }, 'DATABASE_CONNECTION_LOST');
if (quickTestLogin === 'owner') {
  app.log.warn(`${OWNER_LOGIN_FLAG}=on: TEST login buttons are ACTIVE - where an Owner has signed in, any active user can be opened without a password. Only for dummy data.`);
} else if (quickTestLogin) {
  app.log.warn(`${QUICK_LOGIN_FLAG}=on: TEST COPY quick login is ACTIVE - anyone who can open this page signs in as any active user without a password. Never use this on the real install.`);
}
if (!pushConfig.enabled) app.log.info('Phone notifications are off: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set (npm run push:keys).');
if (!identityConfig.cookieSecure) {
  app.log.warn('AUTH_COOKIE_SECURE is false: the refresh cookie is sent without the Secure flag. Any deployment served over HTTPS must set AUTH_COOKIE_SECURE=true.');
}
// Started before the server listens; stopped first at a shutdown.
let stopSync = () => {};
if (copy) {
  await copy.start();
  stopSync = () => copy.stop();
} else if (env.SYNC_ROLE === 'source') {
  stopSync = startHeartbeat(pool, syncLog);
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
  stopSync();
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
