import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { brandIdSchema, brandInputSchema, brandPatchSchema } from '../domain/brand.js';
import type { BrandRepository } from './brand-repository.js';

export class BrandService {
  constructor(private readonly repository: BrandRepository) {}

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'brand.manage');
    const input = brandInputSchema.parse(body);
    const existing = await this.repository.findActiveByName(input.name);
    if (existing) throw new AppError(409, 'DUPLICATE_BRAND_NAME', 'A brand with this name already exists');
    return this.repository.create(input, auth);
  }

  async update(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'brand.manage');
    const patch = brandPatchSchema.parse(body);
    // A different name is refused by the repository under the row lock
    // (409 BRAND_NAME_LOCKED, ADR-0016 D-01); there is no rename any more.
    const brand = await this.repository.update(brandIdSchema.parse(id), patch, auth);
    if (!brand) throw new AppError(404, 'BRAND_NOT_FOUND', 'Brand not found');
    return brand;
  }

  async list(context: unknown) {
    requirePermission(context, 'brand.view');
    return this.repository.list();
  }
}
