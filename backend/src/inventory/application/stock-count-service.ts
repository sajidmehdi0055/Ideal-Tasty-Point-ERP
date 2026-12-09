import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  stockCountAddLinesSchema, stockCountCancelSchema, stockCountEntriesSchema, stockCountFinaliseSchema, stockCountIdSchema,
  stockCountListQuerySchema, stockCountPendingQuerySchema, stockCountSendBackSchema, stockCountStartSchema, stockCountSubmitSchema,
  type StockCountRecord,
} from '../domain/stock-count.js';
import { serializeStockCount } from '../domain/stock-count-view.js';
import type { StockCountRepository } from './stock-count-repository.js';

const notFound = () => new AppError(404, 'COUNT_NOT_FOUND', 'Stock count not found');

/**
 * ADR-0019 D-04 stock count. Permission first (403), then branch / kitchen
 * scope (404). Every response goes through serializeStockCount: book values
 * only for `count.finalise` (blind count, OQ-6).
 */
export class StockCountService {
  constructor(private readonly repository: StockCountRepository) {}

  private view(record: StockCountRecord | null, auth: AuthContext) {
    if (!record) throw notFound();
    return serializeStockCount(record, hasPermission(auth, 'count.finalise'));
  }

  async start(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.enter');
    const record = await this.repository.start(stockCountStartSchema.parse(body), auth);
    if (!record) throw new AppError(404, 'NOT_FOUND', 'Referenced location or item not found');
    return this.view(record, auth);
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.view');
    return this.repository.list(stockCountListQuerySchema.parse(query ?? {}), auth);
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.view');
    return this.view(await this.repository.get(stockCountIdSchema.parse(id), auth), auth);
  }

  async addLines(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.enter');
    const countId = stockCountIdSchema.parse(id);
    return this.view(await this.repository.addLines(countId, stockCountAddLinesSchema.parse(body).item_ids, auth), auth);
  }

  async saveEntries(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.enter');
    const countId = stockCountIdSchema.parse(id);
    return this.view(await this.repository.saveEntries(countId, stockCountEntriesSchema.parse(body), auth), auth);
  }

  async submit(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.enter');
    const countId = stockCountIdSchema.parse(id);
    stockCountSubmitSchema.parse(body ?? {});
    return this.view(await this.repository.submit(countId, auth), auth);
  }

  async sendBack(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.finalise');
    const countId = stockCountIdSchema.parse(id);
    const input = stockCountSendBackSchema.parse(body);
    const lineIds = [...new Set(input.line_ids ?? [])];
    // Master decision 2: the finaliser ticks the lines; nothing is pre-selected.
    if (lineIds.length === 0) {
      throw new AppError(400, 'RECOUNT_LINES_REQUIRED', 'Choose at least one line to count again');
    }
    return this.view(await this.repository.sendBack(countId, { reason: input.reason, line_ids: lineIds }, auth), auth);
  }

  async finalise(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.finalise');
    const countId = stockCountIdSchema.parse(id);
    return this.view(await this.repository.finalise(countId, stockCountFinaliseSchema.parse(body), auth), auth);
  }

  async cancel(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.finalise');
    const countId = stockCountIdSchema.parse(id);
    return this.view(await this.repository.cancel(countId, stockCountCancelSchema.parse(body).reason, auth), auth);
  }

  async movementsSince(id: unknown, lineId: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.finalise');
    const movements = await this.repository.movementsSince(stockCountIdSchema.parse(id), stockCountIdSchema.parse(lineId), auth);
    if (!movements) throw notFound();
    return movements;
  }

  async pendingTransfersIn(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.enter');
    const transfers = await this.repository.pendingTransfersIn(stockCountPendingQuerySchema.parse(query ?? {}).location_id, auth);
    if (!transfers) throw new AppError(404, 'NOT_FOUND', 'Referenced location not found');
    return transfers;
  }
}
