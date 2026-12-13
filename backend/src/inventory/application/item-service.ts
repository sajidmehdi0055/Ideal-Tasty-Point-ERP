import { hasPermission, requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { itemIdSchema, itemInputSchema, itemListQuerySchema, itemPatchSchema } from '../domain/item.js';
import type { ItemInput } from '../domain/item.js';
import type { ItemRepository } from './item-repository.js';

export class ItemService {
  constructor(private readonly repository: ItemRepository) {}

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.create');
    const input = itemInputSchema.parse(body);
    // ADR-0019 D-01: the approval setting is changed only with item.edit; a
    // creator without it may leave it out or send false (the default).
    if (input.needs_kitchen_approval === true && !hasPermission(auth, 'item.edit')) {
      throw new AppError(403, 'FORBIDDEN', 'Setting "Needs approval before sending to a kitchen" needs the permission "item.edit"');
    }
    return this.repository.create(input, auth);
  }

  async update(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.edit');
    const parsed = itemPatchSchema.parse(body);
    const patch: Partial<ItemInput> = {};
    if (parsed.item_name !== undefined) patch.item_name = parsed.item_name;
    if (parsed.primary_item_type !== undefined) patch.primary_item_type = parsed.primary_item_type;
    if (parsed.base_uom !== undefined) patch.base_uom = parsed.base_uom;
    if (parsed.brand !== undefined) patch.brand = parsed.brand;
    if (parsed.needs_kitchen_approval !== undefined) patch.needs_kitchen_approval = parsed.needs_kitchen_approval;
    // PUR-1 (pur-1-contract.md 9.4): null (or empty) removes the Urdu name.
    if (parsed.name_ur !== undefined) patch.name_ur = parsed.name_ur;
    const item = await this.repository.update(itemIdSchema.parse(id), patch, auth);
    if (!item) throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    return item;
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.view');
    return this.repository.list(itemListQuerySchema.parse(query ?? {}), auth);
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.view');
    const item = await this.repository.get(itemIdSchema.parse(id), auth);
    if (!item) throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    return item;
  }
}
