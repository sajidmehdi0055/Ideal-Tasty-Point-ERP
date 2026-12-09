import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { openingStockInputSchema, stockAdjustmentInputSchema, stockQuerySchema } from '../domain/stock.js';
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
    const movement = await this.repository.createAdjustment(stockAdjustmentInputSchema.parse(body), auth);
    if (!movement) throw new AppError(404, 'NOT_FOUND', 'Referenced item or location not found');
    return movement;
  }

  async listBalances(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'stock.view');
    return this.repository.listBalances(stockQuerySchema.parse(query ?? {}), auth);
  }

  async listNegativeBalances(context: unknown) {
    const auth = requirePermission(context, 'stock.negative.view');
    return this.repository.listNegativeBalances(auth);
  }

  async listMovements(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'stock.view');
    return this.repository.listMovements(stockQuerySchema.parse(query ?? {}), auth);
  }
}
