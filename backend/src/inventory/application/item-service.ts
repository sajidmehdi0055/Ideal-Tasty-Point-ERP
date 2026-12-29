import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { itemGetQuerySchema, itemIdSchema, itemInputSchema, itemListQuerySchema, itemPatchSchema } from '../domain/item.js';
import type { Item, ItemInput, ItemPatch } from '../domain/item.js';
import {
  costHistoryQuerySchema, reorderListQuerySchema, visibleLevels, type CostVisibility, type ItemValueSummary, type ReorderRow,
} from '../domain/item-levels.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';
import type { ItemRepository } from './item-repository.js';

/** Mahir 4.1 (D-9): the cost keys need item.cost.view; the purchase rate keys need purchase.view. */
function visibilityOf(auth: AuthContext): CostVisibility {
  return { cost: hasPermission(auth, 'item.cost.view'), rates: hasPermission(auth, 'purchase.view') };
}

/** Removes default_price and the level keys the caller may not see (keys absent, contract 7.2). */
function visibleItem(item: Item, visibility: CostVisibility): Item {
  const copy: Item = { ...item };
  if (!visibility.cost) delete copy.default_price;
  if (copy.levels) copy.levels = visibleLevels(copy.levels, visibility);
  return copy;
}

const SETTING_KEYS = ['category_id', 'alert_qty', 'reorder_qty', 'max_qty', 'shelf_life_value', 'shelf_life_unit'] as const;

/**
 * Mahir 4.1 (D-9): category and levels (and Mahir 5.6 the shelf life) need item.edit (also when set on create, as "Needs approval"); the
 * default price needs item.edit and item.cost.view (403 FORBIDDEN otherwise).
 */
function assertSettingPermissions(auth: AuthContext, input: Partial<ItemInput>, creating: boolean): void {
  const setsLevels = SETTING_KEYS.some(key => (creating ? input[key] != null : input[key] !== undefined));
  const setsPrice = creating ? input.default_price != null : input.default_price !== undefined;
  if ((setsLevels || setsPrice) && !hasPermission(auth, 'item.edit')) {
    throw new AppError(403, 'FORBIDDEN', 'Setting the category, levels, shelf life or default price needs the permission "item.edit"');
  }
  if (setsPrice && !hasPermission(auth, 'item.cost.view')) {
    throw new AppError(403, 'FORBIDDEN', 'Setting the default price needs the permission "item.cost.view"');
  }
}

export class ItemService {
  constructor(private readonly repository: ItemRepository) {}

  private require<K extends 'valueSummary' | 'costHistory' | 'reorderList'>(name: K): NonNullable<ItemRepository[K]> {
    const method = this.repository[name];
    if (!method) throw new Error(`Item ${name} is not available in this repository`);
    return method.bind(this.repository) as NonNullable<ItemRepository[K]>;
  }

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.create');
    const input = itemInputSchema.parse(body);
    // ADR-0019 D-01: the approval setting is changed only with item.edit; a
    // creator without it may leave it out or send false (the default).
    if (input.needs_kitchen_approval === true && !hasPermission(auth, 'item.edit')) {
      throw new AppError(403, 'FORBIDDEN', 'Setting "Needs approval before sending to a kitchen" needs the permission "item.edit"');
    }
    assertSettingPermissions(auth, input, true);
    return visibleItem(await this.repository.create(input, auth), visibilityOf(auth));
  }

  async update(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.edit');
    const parsed = itemPatchSchema.parse(body);
    const patch: ItemPatch = {};
    if (parsed.item_name !== undefined) patch.item_name = parsed.item_name;
    if (parsed.primary_item_type !== undefined) patch.primary_item_type = parsed.primary_item_type;
    if (parsed.base_uom !== undefined) patch.base_uom = parsed.base_uom;
    if (parsed.brand !== undefined) patch.brand = parsed.brand;
    if (parsed.needs_kitchen_approval !== undefined) patch.needs_kitchen_approval = parsed.needs_kitchen_approval;
    // PUR-1 (pur-1-contract.md 9.4): null (or empty) removes the Urdu name.
    if (parsed.name_ur !== undefined) patch.name_ur = parsed.name_ur;
    // Mahir 4.1 (5.2): null removes a category, level or default price.
    if (parsed.category_id !== undefined) patch.category_id = parsed.category_id;
    if (parsed.alert_qty !== undefined) patch.alert_qty = parsed.alert_qty;
    if (parsed.reorder_qty !== undefined) patch.reorder_qty = parsed.reorder_qty;
    if (parsed.max_qty !== undefined) patch.max_qty = parsed.max_qty;
    if (parsed.default_price !== undefined) patch.default_price = parsed.default_price;
    // Mahir 5.6 (4): both keys or neither (the schema); null + null removes the shelf life.
    if (parsed.shelf_life_value !== undefined) patch.shelf_life_value = parsed.shelf_life_value;
    if (parsed.shelf_life_unit !== undefined) patch.shelf_life_unit = parsed.shelf_life_unit;
    // Mahir 6.9 (contract 7): nobody overwrites kitchen levels he cannot see.
    if (parsed.kitchen_levels !== undefined) {
      requirePermission(auth, 'stock.view');
      patch.kitchen_levels = parsed.kitchen_levels;
    }
    assertSettingPermissions(auth, patch, false);
    const item = await this.repository.update(itemIdSchema.parse(id), patch, auth);
    if (!item) throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    return visibleItem(item, visibilityOf(auth));
  }

  /** Mahir 4.1: `levels=true` needs stock.view; with item.cost.view the D-13 value summary of the filtered items. */
  async list(query: unknown, context: unknown): Promise<{ items: Item[]; truncated: boolean; summary: ItemValueSummary | null }> {
    const auth = requirePermission(context, 'item.view');
    const parsed = itemListQuerySchema.parse(query ?? {});
    if (parsed.levels) requirePermission(auth, 'stock.view');
    const visibility = visibilityOf(auth);
    const result = await this.repository.list(parsed, auth);
    const summary = parsed.levels && visibility.cost ? await this.require('valueSummary')(parsed, auth) : null;
    return { items: result.items.map(item => visibleItem(item, visibility)), truncated: result.truncated, summary };
  }

  async get(id: unknown, context: unknown, query?: unknown) {
    const auth = requirePermission(context, 'item.view');
    const itemId = itemIdSchema.parse(id);
    const { levels = false, kitchen_levels: kitchenLevels = false } = itemGetQuerySchema.parse(query ?? {});
    if (levels || kitchenLevels) requirePermission(auth, 'stock.view');
    const item = levels || kitchenLevels
      ? await this.repository.get(itemId, auth, { levels, ...(kitchenLevels ? { kitchen_levels: true } : {}) })
      : await this.repository.get(itemId, auth);
    if (!item) throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    return visibleItem(item, visibilityOf(auth));
  }

  /** Contract 5.3: item.cost.view (which requires item.view). */
  async costHistory(id: unknown, query: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.cost.view');
    const itemId = itemIdSchema.parse(id);
    const parsed = costHistoryQuerySchema.parse(query ?? {});
    const page = await this.require('costHistory')(itemId, { ...parsed, limit: parsed.limit ?? PAGE_DEFAULT_LIMIT }, auth);
    if (!page) throw new AppError(404, 'ITEM_NOT_FOUND', 'Item not found');
    return page;
  }

  /** Contract 5.4: stock.view and po.view; the last purchase rate only with purchase.view. */
  async reorderList(query: unknown, context: unknown): Promise<{ rows: ReorderRow[] }> {
    const auth = requirePermission(context, 'stock.view');
    requirePermission(auth, 'po.view');
    const parsed = reorderListQuerySchema.parse(query ?? {});
    const rows = await this.require('reorderList')(parsed, auth);
    if (hasPermission(auth, 'purchase.view')) return { rows };
    return {
      rows: rows.map(row => {
        if (!row.last_purchase) return row;
        const lastPurchase = { ...row.last_purchase };
        delete lastPurchase.rate;
        return { ...row, last_purchase: lastPurchase };
      }),
    };
  }
}
