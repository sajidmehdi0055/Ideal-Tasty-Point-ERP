import { hasPermission, requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { csvFile } from '../../platform/text/csv.js';
import { PAGE_DEFAULT_LIMIT, type Page } from '../domain/paging.js';
import {
  purchaseListQuerySchema, purchaseRecordInputSchema, rateComparisonCells, rateComparisonCsvColumns, rateComparisonQuerySchema, type PurchaseRecordView,
  type PurchaseSummary, type RateComparisonResult,
} from '../domain/purchase-record.js';
import type { PurchaseRecordRepository } from './purchase-record-repository.js';

export class PurchaseRecordService {
  constructor(private readonly repository: PurchaseRecordRepository) {}

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchase.record');
    const input = purchaseRecordInputSchema.parse(body);
    const record = await this.repository.create(input, auth);
    if (!record) throw new AppError(404, 'ITEM_NOT_FOUND', 'Referenced item not found');
    return record;
  }

  async list(query: unknown, context: unknown): Promise<{ page: Page<PurchaseRecordView>; summary: PurchaseSummary | null }> {
    const auth = requirePermission(context, 'purchase.view');
    const { summary: wantSummary, ...parsed } = purchaseListQuerySchema.parse(query ?? {});
    // A cursor without a limit pages with the default size.
    const page = await this.repository.list(parsed.cursor && parsed.limit === undefined ? { ...parsed, limit: PAGE_DEFAULT_LIMIT } : parsed, auth);
    if (!wantSummary) return { page, summary: null };
    if (!this.repository.summary) throw new Error('Purchase summary is not available in this repository');
    return { page, summary: await this.repository.summary(auth) };
  }

  /** Mahir 4.4 Part B (contract 4, D-7, D-8): the agreed rate only with supplier.price.view. */
  async rateComparison(query: unknown, context: unknown): Promise<RateComparisonResult> {
    return (await this.comparison(query, context)).result;
  }

  async rateComparisonCsv(query: unknown, context: unknown) {
    const { result, withAgreed } = await this.comparison(query, context);
    return {
      filename: 'rate-comparison.csv',
      body: csvFile(rateComparisonCsvColumns(withAgreed), result.supplier_breakdown.map(entry => rateComparisonCells(entry, withAgreed))),
    };
  }

  private async comparison(query: unknown, context: unknown): Promise<{ result: RateComparisonResult; withAgreed: boolean }> {
    const auth = requirePermission(context, 'purchase.view');
    const parsed = rateComparisonQuerySchema.parse(query);
    if (parsed.date_from && parsed.date_to && parsed.date_from > parsed.date_to) {
      throw new AppError(400, 'INVALID_DATE_RANGE', 'date_from must not be after date_to');
    }
    const withAgreed = hasPermission(auth, 'supplier.price.view');
    const result = await this.repository.getRateComparison(parsed, auth, withAgreed);
    if (!result) throw new AppError(404, 'ITEM_NOT_FOUND', 'Referenced item not found');
    return { result, withAgreed };
  }
}
