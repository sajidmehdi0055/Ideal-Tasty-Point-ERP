import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { encodeCursor, PAGE_DEFAULT_LIMIT, type Page } from '../domain/paging.js';
import {
  packVariantIdSchema, packVariantInputSchema, packVariantListQuerySchema, packVariantPatchSchema, type PackVariantView,
} from '../domain/pack-variant.js';
import type { PackVariantRepository } from './pack-variant-repository.js';

export class PackVariantService {
  constructor(private readonly repository: PackVariantRepository) {}

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'pack_variant.manage');
    const input = packVariantInputSchema.parse(body);
    const packVariant = await this.repository.create(input, auth);
    if (!packVariant) throw new AppError(404, 'ITEM_NOT_FOUND', 'Referenced item not found');
    return packVariant;
  }

  async update(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'pack_variant.manage');
    const patch = packVariantPatchSchema.parse(body);
    const packVariant = await this.repository.update(packVariantIdSchema.parse(id), patch, auth);
    if (!packVariant) throw new AppError(404, 'PACK_VARIANT_NOT_FOUND', 'Pack variant not found');
    return packVariant;
  }

  async list(query: unknown, context: unknown): Promise<Page<PackVariantView>> {
    const auth = requirePermission(context, 'pack_variant.view');
    const { limit: askedLimit, cursor, ...filters } = packVariantListQuerySchema.parse(query ?? {});
    // Without limit and cursor: the whole catalogue, as before. A cursor without a limit pages with the default size.
    const limit = askedLimit ?? (cursor ? PAGE_DEFAULT_LIMIT : undefined);
    if (limit === undefined) return { rows: await this.repository.list(auth, filters), next_cursor: null };
    const rows = await this.repository.list(auth, { ...filters, after_id: cursor?.[0], max_rows: limit + 1 });
    const kept = rows.slice(0, limit);
    const last = kept.at(-1);
    return { rows: kept, next_cursor: rows.length > limit && last ? encodeCursor([last.id]) : null };
  }
}
