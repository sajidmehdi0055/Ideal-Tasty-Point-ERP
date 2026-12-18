import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { itemCategoryIdSchema, itemCategoryInputSchema, itemCategoryListQuerySchema, itemCategoryPatchSchema } from '../domain/item-category.js';
import type { ItemCategoryRepository } from './item-category-repository.js';

/** Item categories (Mahir 4.1, contract 5.1): list with item.view, create and edit with item.edit. */
export class ItemCategoryService {
  /** `repository` null: an app built without the PostgreSQL item repository (unit apps); an allowed call then fails loudly. */
  constructor(private readonly repository: ItemCategoryRepository | null) {}

  private store(): ItemCategoryRepository {
    if (!this.repository) throw new Error('Item categories are not available in this application');
    return this.repository;
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.view');
    const parsed = itemCategoryListQuerySchema.parse(query ?? {});
    return this.store().list(parsed, auth);
  }

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.edit');
    return this.store().create(itemCategoryInputSchema.parse(body), auth);
  }

  async update(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.edit');
    const categoryId = itemCategoryIdSchema.parse(id);
    const patch = itemCategoryPatchSchema.parse(body);
    const category = await this.store().update(categoryId, patch, auth);
    if (!category) throw new AppError(404, 'ITEM_CATEGORY_NOT_FOUND', 'Item category not found');
    return category;
  }
}
