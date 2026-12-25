import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { isAdjustmentDecider } from '../domain/stock-adjustment.js';
import { isReservedCountReason } from '../domain/stock-count.js';
import { movementListQuerySchema, openingStockInputSchema, stockAdjustmentInputSchema, stockQuerySchema } from '../domain/stock.js';
import type { StockRepository } from './stock-repository.js';

export class StockService {
  constructor(private readonly repository: StockRepository) {}

  async createOpening(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'stock.opening');
    const movement = await this.repository.createOpening(openingStockInputSchema.parse(body), auth);
    if (!movement) throw new AppError(404, 'NOT_FOUND', 'Referenced item or location not found');
    return movement;
  }

  async createAdjustment(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'stock.adjust');
    const input = stockAdjustmentInputSchema.parse(body);
    // Design 1.5 item 6: "Stock count CNT-…" is written only by finalising a count.
    if (isReservedCountReason(input.reason)) {
      throw new AppError(400, 'RESERVED_REASON', 'Reasons starting with "Stock count CNT-" are written only by a finalised stock count');
    }
    // Mahir 4.6 D-4: at once only for an Owner / Manager login (the repository and the database decide by the user row).
    if (!isAdjustmentDecider(auth.role)) {
      throw new AppError(403, 'ADJUSTMENT_DECIDER_NOT_MANAGER', 'Only an Owner or Manager adjusts stock at once; write the adjustment for approval');
    }
    const movement = await this.repository.createAdjustment(input, auth);
    if (!movement) throw new AppError(404, 'NOT_FOUND', 'Referenced item or location not found');
    return movement;
  }

  async listBalances(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'stock.view');
    return this.repository.listBalances(stockQuerySchema.parse(query ?? {}), auth);
  }

  /** Optional `item_id` + `location_id` (live data L2): the one pair's row, to refetch it after a change. */
  async listNegativeBalances(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'stock.negative.view');
    return this.repository.listNegativeBalances(auth, stockQuerySchema.parse(query ?? {}));
  }

  async listMovements(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'stock.view');
    return this.repository.listMovements(movementListQuerySchema.parse(query ?? {}), auth);
  }
}
