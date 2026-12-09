import 'dotenv/config';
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
import { IdentityConfigError, loadIdentityConfig, type IdentityConfig } from './identity/config.js';
import { PgIdentityRepository } from './identity/persistence/pg-identity-repository.js';
import { PgStockCountRepository } from './inventory/persistence/pg-stock-count-repository.js';
import { PgImportRepository } from './data-import/persistence/pg-import-repository.js';
import { nodeId } from './platform/node.js';

const env = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // P1 notifications (design 11.3): technical settings, not business rules.
  NOTIFICATION_WORKER: z.enum(['on', 'off']).default('on'),
  NOTIFICATION_MAX_STREAMS: z.coerce.number().int().min(1).max(100_000).default(500),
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
const pool = new Pool({ connectionString: env.DATABASE_URL });
const identityRepository = new PgIdentityRepository(pool);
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
  goodsReceiptRepository: new PgGoodsReceiptRepository(pool),
  purchaseOrderRepository: new PgPurchaseOrderRepository(pool),
  stockTransferRepository: new PgStockTransferRepository(pool),
  requisitionRepository: new PgRequisitionRepository(pool),
  importRepository: new PgImportRepository(pool),
  stockCountRepository: new PgStockCountRepository(pool),
  identity: { repository: identityRepository, config: identityConfig },
  // ADR-0020 D-03 / P1a: live notifications; the worker runs in this process unless NOTIFICATION_WORKER=off.
  notifications: {
    pool, directory: identityRepository, node: nodeId(), worker: env.NOTIFICATION_WORKER === 'on',
    stream: { maxStreams: env.NOTIFICATION_MAX_STREAMS },
  },
});
if (!identityConfig.cookieSecure) {
  app.log.warn('AUTH_COOKIE_SECURE is false: the refresh cookie is sent without the Secure flag. Any deployment served over HTTPS must set AUTH_COOKIE_SECURE=true.');
}
app.addHook('onClose', async () => { await pool.end(); });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close(); });
await app.listen({ host: '127.0.0.1', port: env.PORT });
