import { apiClient } from '../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../lib/paging';
import type {
  AddLinesBody,
  AddonGroupInput,
  AddonGroupPatch,
  AddonGroupRow,
  AddonInput,
  AddonPatch,
  BusinessDay,
  CategoryInput,
  CategoryPatch,
  CategoryRow,
  CreateDeal,
  CreateItem,
  CreateOrderBody,
  DealPartInput,
  DepartmentRow,
  DoneBody,
  ItemPatch,
  KitchenStatus,
  Kind,
  MenuItem,
  MenuItemRow,
  PriceChange,
  PriceChangeResult,
  PriceHistoryRow,
  PriceRow,
  PriceTarget,
  PosOrder,
  PosOrderRow,
  PosStart,
  SetupInput,
  SetupPatch,
  SetupRow,
  SizeInput,
  SizePatch,
} from './types';

/**
 * POS-1 API client (docs/engineering/pos-1-contract.md 5.3–5.6): one
 * function per route. Menu and department answers carry `X-Menu-Version`
 * (5.1), which the setup screens keep to ignore their own MENU events (6.3).
 */
export const MENU_VERSION_HEADER = 'X-Menu-Version';
export const SELLING_MENU_PATH = '/api/pos/menu';

/** A save's answer: the saved record and the menu version it raised (null for counters / tables). */
export interface Saved<T> {
  data: T;
  menuVersion: string | null;
}

/** One page of a list, with the menu version it reflects (null for counters / tables). */
export interface MenuPage<T> extends PageResult<T> {
  menuVersion: string | null;
}

type Query = Record<string, string | number | boolean | null | undefined>;

async function page<T>(path: string, query: Query): Promise<MenuPage<T>> {
  const result = await getPage<T>(`${path}${queryString(query)}`);
  return { rows: result.rows, nextCursor: result.nextCursor, menuVersion: result.headers.get(MENU_VERSION_HEADER) };
}

async function write<T>(method: 'POST' | 'PATCH' | 'PUT', path: string, body: unknown): Promise<Saved<T>> {
  const { data, headers } = await apiClient.writeWithHeaders<T>(method, path, body);
  return { data, menuVersion: headers.get(MENU_VERSION_HEADER) };
}

const id = (value: string) => encodeURIComponent(value);

export interface ListQuery {
  active?: boolean | undefined;
  search?: string | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}

// --- Departments, counters, tables (5.4) -----------------------------------
export type PlaceKind = 'departments' | 'counters' | 'tables';

export function listPlaces(kind: 'departments', query: ListQuery): Promise<MenuPage<DepartmentRow>>;
export function listPlaces(kind: PlaceKind, query: ListQuery): Promise<MenuPage<SetupRow | DepartmentRow>>;
export function listPlaces(kind: PlaceKind, query: ListQuery) {
  return page<SetupRow | DepartmentRow>(`/api/pos/${kind}`, { ...query });
}
export function createPlace<T extends SetupRow>(kind: PlaceKind, body: SetupInput): Promise<Saved<T>> {
  return write<T>('POST', `/api/pos/${kind}`, body);
}
export function updatePlace<T extends SetupRow>(kind: PlaceKind, placeId: string, body: SetupPatch): Promise<Saved<T>> {
  return write<T>('PATCH', `/api/pos/${kind}/${id(placeId)}`, body);
}

// --- Categories (5.4) ------------------------------------------------------
export function listCategories(query: ListQuery): Promise<MenuPage<CategoryRow>> {
  return page<CategoryRow>('/api/pos/menu/categories', { ...query });
}
export function createCategory(body: CategoryInput): Promise<Saved<CategoryRow>> {
  return write<CategoryRow>('POST', '/api/pos/menu/categories', body);
}
export function updateCategory(categoryId: string, body: CategoryPatch): Promise<Saved<CategoryRow>> {
  return write<CategoryRow>('PATCH', `/api/pos/menu/categories/${id(categoryId)}`, body);
}

// --- Items and deals (5.5) -------------------------------------------------
export interface ItemListQuery extends ListQuery {
  kind?: Kind | undefined;
  category_id?: string | undefined;
  department_id?: string | undefined;
  /** POS-2 6.9: "Hidden today" list (`available=false`). */
  available?: boolean | undefined;
}
export function listItems(query: ItemListQuery): Promise<MenuPage<MenuItemRow>> {
  return page<MenuItemRow>('/api/pos/menu/items', { ...query });
}
export async function getMenuItem(itemId: string): Promise<Saved<MenuItem>> {
  const { data, headers } = await apiClient.getWithHeaders<MenuItem>(`/api/pos/menu/items/${id(itemId)}`);
  return { data, menuVersion: headers.get(MENU_VERSION_HEADER) };
}
export function createMenuItem(body: CreateItem | CreateDeal): Promise<Saved<MenuItem>> {
  return write<MenuItem>('POST', '/api/pos/menu/items', body);
}
export function updateMenuItem(itemId: string, body: ItemPatch): Promise<Saved<MenuItem>> {
  return write<MenuItem>('PATCH', `/api/pos/menu/items/${id(itemId)}`, body);
}
export function addSize(itemId: string, body: SizeInput): Promise<Saved<MenuItem>> {
  return write<MenuItem>('POST', `/api/pos/menu/items/${id(itemId)}/sizes`, body);
}
export function updateSize(itemId: string, sizeId: string, body: SizePatch): Promise<Saved<MenuItem>> {
  return write<MenuItem>('PATCH', `/api/pos/menu/items/${id(itemId)}/sizes/${id(sizeId)}`, body);
}
export function setItemAddonGroups(itemId: string, addonGroupIds: string[]): Promise<Saved<MenuItem>> {
  return write<MenuItem>('PUT', `/api/pos/menu/items/${id(itemId)}/addon-groups`, { addon_group_ids: addonGroupIds });
}
export function setDealParts(itemId: string, parts: DealPartInput[]): Promise<Saved<MenuItem>> {
  return write<MenuItem>('PUT', `/api/pos/menu/items/${id(itemId)}/deal-parts`, { parts });
}

// --- Add-on groups (5.6) ---------------------------------------------------
export function listAddonGroups(query: ListQuery): Promise<MenuPage<AddonGroupRow>> {
  return page<AddonGroupRow>('/api/pos/menu/addon-groups', { ...query });
}
export function createAddonGroup(body: AddonGroupInput): Promise<Saved<AddonGroupRow>> {
  return write<AddonGroupRow>('POST', '/api/pos/menu/addon-groups', body);
}
export function updateAddonGroup(groupId: string, body: AddonGroupPatch): Promise<Saved<AddonGroupRow>> {
  return write<AddonGroupRow>('PATCH', `/api/pos/menu/addon-groups/${id(groupId)}`, body);
}
export function createAddon(groupId: string, body: AddonInput): Promise<Saved<AddonGroupRow>> {
  return write<AddonGroupRow>('POST', `/api/pos/menu/addon-groups/${id(groupId)}/addons`, body);
}
export function updateAddon(groupId: string, addonId: string, body: AddonPatch): Promise<Saved<AddonGroupRow>> {
  return write<AddonGroupRow>('PATCH', `/api/pos/menu/addon-groups/${id(groupId)}/addons/${id(addonId)}`, body);
}

// --- Prices and price history (5.6) ----------------------------------------
export interface PriceListQuery extends ListQuery {
  target?: PriceTarget | undefined;
  item_kind?: Kind | undefined;
  category_id?: string | undefined;
}
/** Also the deal form's option picker (`target=SIZE&item_kind=ITEM&active=true&search=…&limit=20`). */
export function listPrices(query: PriceListQuery): Promise<MenuPage<PriceRow>> {
  return page<PriceRow>('/api/pos/menu/prices', { ...query });
}
export function savePrices(changes: PriceChange[]): Promise<Saved<PriceChangeResult>> {
  return write<PriceChangeResult>('PUT', '/api/pos/menu/prices', { changes });
}
export type PriceHistoryOf = { size_id: string } | { addon_id: string } | { item_id: string };
export function listPriceHistory(of: PriceHistoryOf, query: { limit?: number; cursor?: string | null } = {}): Promise<MenuPage<PriceHistoryRow>> {
  return page<PriceHistoryRow>('/api/pos/menu/price-history', { ...of, ...query });
}

// ---------------------------------------------------------------------------
// POS-2 (docs/engineering/pos-2-contract.md 6.3 – 6.9): the Counter, the order
// board, the business day and "not available today".
// ---------------------------------------------------------------------------
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

/** 6.3: one request opens the POS screen (the menu comes from the cache). */
export function getPosStart(): Promise<PosStart> {
  return apiClient.get<PosStart>('/api/pos/start');
}

/** 6.5: create and send (`Idempotency-Key` required; a retry with the same key and body gets the first answer). */
export function createOrder(body: CreateOrderBody, idempotencyKey: string): Promise<PosOrder> {
  return apiClient.post<PosOrder>('/api/pos/orders', body, { headers: { [IDEMPOTENCY_HEADER]: idempotencyKey } });
}

/** 6.6: add items to a sent order (a new batch → new tickets with only the new lines). */
export function addOrderLines(orderId: string, body: AddLinesBody, idempotencyKey: string): Promise<PosOrder> {
  return apiClient.post<PosOrder>(`/api/pos/orders/${id(orderId)}/lines`, body, { headers: { [IDEMPOTENCY_HEADER]: idempotencyKey } });
}

/** 6.7: hand-over. `confirm_not_ready: true` marks the open lines Ready by the caller first (R-39). */
export function markOrderDone(orderId: string, body: DoneBody = {}): Promise<PosOrder> {
  return apiClient.post<PosOrder>(`/api/pos/orders/${id(orderId)}/done`, body);
}

export function getOrder(orderId: string): Promise<PosOrder> {
  return apiClient.get<PosOrder>(`/api/pos/orders/${id(orderId)}`);
}

export interface OrderListQuery {
  state: KitchenStatus;
  day_id?: string | undefined;
  search?: string | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}
/** 6.8: IN_KITCHEN / READY oldest first; DONE newest first. */
export async function listOrders(query: OrderListQuery): Promise<PageResult<PosOrderRow>> {
  const result = await getPage<PosOrderRow>(`/api/pos/orders${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}

/** 6.4: start the business day (`409 DAY_ALREADY_OPEN` with `day`). */
export function startDay(): Promise<BusinessDay> {
  return apiClient.post<BusinessDay>('/api/pos/days/start', {});
}

/** 6.4: close the day (`409 DAY_HAS_OPEN_ORDERS` with `count` and `orders`). */
export function closeDay(dayId: string): Promise<BusinessDay> {
  return apiClient.post<BusinessDay>(`/api/pos/days/${id(dayId)}/close`, {});
}

export async function listDays(query: { limit?: number; cursor?: string | null } = {}): Promise<PageResult<BusinessDay>> {
  const result = await getPage<BusinessDay>(`/api/pos/days${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}

/** 6.9: "not available today" and back (`menu.availability`). */
export function setItemAvailability(itemId: string, available: boolean): Promise<Saved<MenuItemRow>> {
  return write<MenuItemRow>('PATCH', `/api/pos/menu/items/${id(itemId)}/availability`, { available });
}
