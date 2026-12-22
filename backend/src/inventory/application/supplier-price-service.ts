import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { requestHash } from '../../platform/idempotency/idempotency.js';
import { CSV_EXPORT_MAX_ROWS, csvFile } from '../../platform/text/csv.js';
import {
  PRICE_CSV_COLUMNS, priceCells, supplierPriceInForceQuerySchema, supplierPriceInputSchema, supplierPriceKeySchema, supplierPriceListQuerySchema,
  type InForceRates, type PriceHistory, type PriceList,
} from '../domain/supplier-price.js';
import { requiredRequestKey } from './purchase-bill-service.js';
import type { SupplierPriceRepository } from './supplier-price-repository.js';

const listTooLarge = () => new AppError(400, 'SUPPLIER_PRICE_LIST_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} rows at once; choose an item or a supplier`,
  { max_rows: CSV_EXPORT_MAX_ROWS });

/**
 * Mahir 4.4 Part B (docs/engineering/mahir-4.4b-price-list-contract.md 2, 4, 6): the agreed rates of suppliers. Permission
 * first (403), then the request (400), then the repository.
 */
export class SupplierPriceService {
  constructor(private readonly repository: SupplierPriceRepository) {}

  async list(query: unknown, context: unknown): Promise<PriceList> {
    const auth = requirePermission(context, 'supplier.price.view');
    const list = await this.repository.list(supplierPriceListQuerySchema.parse(query ?? {}), CSV_EXPORT_MAX_ROWS, auth);
    if (list.rows.length > CSV_EXPORT_MAX_ROWS) throw listTooLarge();
    return list;
  }

  async exportCsv(query: unknown, context: unknown) {
    const { rows } = await this.list(query, context);
    return { filename: 'price-list.csv', body: csvFile(PRICE_CSV_COLUMNS, rows.map(priceCells)) };
  }

  history(query: unknown, context: unknown): Promise<PriceHistory> {
    const auth = requirePermission(context, 'supplier.price.view');
    return this.repository.history(supplierPriceKeySchema.parse(query ?? {}), auth);
  }

  inForce(query: unknown, context: unknown): Promise<InForceRates> {
    const auth = requirePermission(context, 'supplier.price.view');
    return this.repository.inForce(supplierPriceInForceQuerySchema.parse(query ?? {}), auth);
  }

  save(body: unknown, context: unknown, keyHeader: unknown): Promise<PriceHistory> {
    const auth = requirePermission(context, 'supplier.price.manage');
    const key = requiredRequestKey(keyHeader);
    const input = supplierPriceInputSchema.parse(body);
    return this.repository.save(input, { key, hash: requestHash('POST /api/inventory/supplier-prices', input) }, auth);
  }
}
