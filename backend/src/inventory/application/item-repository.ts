import type { AuthContext } from '../../auth/context.js';
import type { Item, ItemInput, ItemListQuery } from '../domain/item.js';
import type { CostHistoryQuery, CostHistoryRow, ItemValueSummary, ReorderListQuery, ReorderRow } from '../domain/item-levels.js';
import type { Page } from '../domain/paging.js';
import type { ItemCategoryRepository } from './item-category-repository.js';

/** truncated: more items matched than query.limit; only the first `limit` are returned. */
export interface ItemListResult { items: Item[]; truncated: boolean }

/** Mahir 4.1: `levels` adds the item's levels (ItemLevels, every key; the service removes what the caller may not see). */
export interface ItemView { levels: boolean }

/**
 * Items of the caller's branch. Answers carry every Mahir 4.1 key (default_price, full levels); the service
 * removes the cost and rate keys the caller may not see (contract D-9, 7.2). The 4.1 reads are optional so
 * light test doubles may leave them out; the service then fails loudly.
 * Create / update throw AppError 400 INVALID_ITEM_LEVELS, 404 ITEM_CATEGORY_NOT_FOUND, 409 ITEM_CATEGORY_INACTIVE.
 */
export interface ItemRepository {
  create(input: ItemInput, auth: AuthContext): Promise<Item>;
  update(id: string, input: Partial<ItemInput>, auth: AuthContext): Promise<Item | null>;
  list(query: ItemListQuery, auth: AuthContext): Promise<ItemListResult>;
  get(id: string, auth: AuthContext, view?: ItemView): Promise<Item | null>;
  /** D-13 over every item matching the list filters. */
  valueSummary?(query: ItemListQuery, auth: AuthContext): Promise<ItemValueSummary>;
  /** Null when the item is not in the caller's branch. */
  costHistory?(id: string, query: CostHistoryQuery & { limit: number }, auth: AuthContext): Promise<Page<CostHistoryRow> | null>;
  reorderList?(query: ReorderListQuery, auth: AuthContext): Promise<ReorderRow[]>;
  /** The branch's item categories (same pool). */
  readonly categories?: ItemCategoryRepository;
}
