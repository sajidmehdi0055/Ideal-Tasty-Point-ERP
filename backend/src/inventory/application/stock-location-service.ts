import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { stockLocationIdSchema, stockLocationInputSchema, stockLocationPatchSchema } from '../domain/stock-location.js';
import type { StockLocationRepository } from './stock-location-repository.js';

export class StockLocationService {
  constructor(private readonly repository: StockLocationRepository) {}

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'location.manage');
    return this.repository.create(stockLocationInputSchema.parse(body), auth);
  }

  async update(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'location.manage');
    const locationId = stockLocationIdSchema.parse(id);
    const patch = stockLocationPatchSchema.parse(body);
    // Changing active status additionally needs location.deactivate (Owner only, ADR-0015).
    if (patch.active !== undefined) requirePermission(auth, 'location.deactivate');
    const location = await this.repository.update(locationId, patch, auth);
    if (!location) throw new AppError(404, 'LOCATION_NOT_FOUND', 'Stock location not found');
    return location;
  }

  async list(context: unknown) {
    return this.repository.list(requirePermission(context, 'location.view'));
  }
}
