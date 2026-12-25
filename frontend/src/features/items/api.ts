import { useEffect, useRef } from 'react';
import { apiClient } from '../../lib/api-client';
import { useLiveRows } from '../../lib/live';
import { getPage, queryString, type PageResult } from '../../lib/paging';
import type { Item, ItemCostHistoryEntry, ItemInput, ItemKitchenLevel, ItemValueSummary } from './types';

const BASE_PATH = '/api/inventory/items';

/** Response header set by GET /api/inventory/items when more items matched than were returned (INV-ITEM-LIST-001). */
export const ITEM_LIST_TRUNCATED_HEADER = 'X-Result-Truncated';

export interface ItemListQuery {
  /** Case-insensitive match on item name or code, done by the backend (max 100 characters). */
  search?: string;
  /** Optional, sent only when set: the stock item picker needs active-only + a smaller page (backend supports both, INV-ITEM-LIST-001). */
  active?: boolean;
  limit?: number;
  /** Mahir 4.1: only this category's items. */
  category_id?: string;
  /** Mahir 4.1: each item with `levels` (needs stock.view). */
  levels?: boolean;
}

export interface ItemListResult {
  items: Item[];
  /** True when the backend capped the result (default 200 items); narrow with `search`. */
  truncated: boolean;
  /** Mahir 4.1: `X-Item-Value-Summary`, sent with levels=true to an item.cost.view holder; absent otherwise. */
  valueSummary?: ItemValueSummary | null;
}

/** Mahir 4.1 (contract 5.2): stock value total and items without a price, over the filtered items. */
export const ITEM_VALUE_SUMMARY_HEADER = 'X-Item-Value-Summary';

export function createItem(input: ItemInput): Promise<Item> {
  return apiClient.post<Item>(BASE_PATH, input);
}

export function updateItem(id: string, patch: Partial<ItemInput>): Promise<Item> {
  return apiClient.patch<Item>(`${BASE_PATH}/${id}`, patch);
}

/** Branch-scoped item list from the backend (OWNER/MANAGER). Uses the backend's default limit unless `limit` is set. */
export async function listItems(query: ItemListQuery = {}): Promise<ItemListResult> {
  const params = new URLSearchParams();
  const search = query.search?.trim();
  if (search) params.set('search', search);
  if (query.active !== undefined) params.set('active', String(query.active));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.category_id) params.set('category_id', query.category_id);
  if (query.levels) params.set('levels', 'true');
  const qs = params.toString();
  const { data, headers } = await apiClient.getWithHeaders<Item[]>(qs ? `${BASE_PATH}?${qs}` : BASE_PATH);
  const result: ItemListResult = { items: data, truncated: headers.get(ITEM_LIST_TRUNCATED_HEADER) === 'true' };
  if (query.levels) result.valueSummary = parseValueSummary(headers.get(ITEM_VALUE_SUMMARY_HEADER));
  return result;
}

/** A missing or unreadable header gives null (the tiles that need it are then not shown). */
function parseValueSummary(header: string | null): ItemValueSummary | null {
  if (!header) return null;
  try {
    const parsed = JSON.parse(header) as Partial<ItemValueSummary>;
    if (typeof parsed.total_stock_value !== 'string' || typeof parsed.items_without_price !== 'number') return null;
    return { total_stock_value: parsed.total_stock_value, items_without_price: parsed.items_without_price };
  } catch {
    return null;
  }
}

/** `GET /items/:id`; `levels: true` (stock.view) adds `levels` (Mahir 4.1). */
export function getItem(id: string, options: { levels?: boolean } = {}): Promise<Item> {
  const path = `${BASE_PATH}/${encodeURIComponent(id)}`;
  return apiClient.get<Item>(options.levels ? `${path}?levels=true` : path);
}

/** `GET /items/:id?kitchen_levels=true` (stock.view): the item's stock and levels per active kitchen, by name (Mahir 6.9). */
export async function getItemKitchenLevels(id: string): Promise<ItemKitchenLevel[]> {
  const item = await apiClient.get<Item>(`${BASE_PATH}/${encodeURIComponent(id)}?kitchen_levels=true`);
  return item.kitchen_levels ?? [];
}

/** `GET /items/:id/cost-history` (item.cost.view): one page, newest first (Mahir 4.1, contract 5.3). */
export function getItemCostHistory(id: string, cursor?: string | null, limit = 20): Promise<PageResult<ItemCostHistoryEntry>> {
  return getPage<ItemCostHistoryEntry>(
    `${BASE_PATH}/${encodeURIComponent(id)}/cost-history${queryString({ limit, cursor: cursor ?? undefined })}`,
  );
}

/** Mahir 4.1 (contract 7.1): STOCK_POSITION events are gathered this long before the items are read again. */
export const LEVELS_REFRESH_DEBOUNCE_MS = 300;

/**
 * Live levels (contract 7.1, ADR-0021): a STOCK_POSITION event for an item on
 * screen reads that item again (`GET /items/:id?levels=true`), 300 ms after the
 * last event, and hands it to `onItem`. A failed read leaves the row as it was
 * (the next event or a reload corrects it); `onReset` (data_reset) reloads.
 */
export function useItemLevelsRefresh(options: {
  enabled: boolean;
  isShown: (itemId: string) => boolean;
  onItem: (item: Item) => void;
  onReset: () => void;
}): void {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const pending = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  useLiveRows('STOCK_POSITION', {
    onData: event => {
      const itemId = event.fields.item_id;
      if (!latest.current.enabled || typeof itemId !== 'string' || !latest.current.isShown(itemId)) return;
      pending.current.add(itemId);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        const ids = [...pending.current];
        pending.current.clear();
        for (const id of ids) {
          getItem(id, { levels: true })
            .then(item => {
              if (latest.current.enabled) latest.current.onItem(item);
            })
            .catch(() => {
              // Kept as shown: the list is not replaced by a failed background read.
            });
        }
      }, LEVELS_REFRESH_DEBOUNCE_MS);
    },
    onReset: () => {
      if (latest.current.enabled) latest.current.onReset();
    },
  });
}
