import type {
  CallsReport, CrmCallsQuery, CrmMonthCustomer, CrmRange, CrmTopQuery, FeedbackReport, ListsReport, MonthGroup, ReturningReport, TopReport,
} from './pay/crm-report-types';
import { apiClient, downloadCsv } from '../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../lib/paging';
import type {
  BlacklistBody,
  BlacklistResult,
  CreatedCounterCustomer,
  DeliveryCorrectionBody,
  DeliveryCorrectionResult,
  HandoverCandidate,
  DeliveryCounts,
  DeliveryListRow,
  DeliveryStep,
  KitchenStep,
  PlannedRiderBody,
  Dispatcher,
  DueAging,
  DueGroup,
  DueGroups,
  DueSummary,
  OrderHistory,
  RiderHandover,
  OrderCancellationRow,
  OrderType,
  OrderListSummary,
  PaymentState,
  PosOrderListRow,
  HoldDraftBody,
  PosDraft,
  ApprovalDecisionBody,
  ApprovalKind,
  ApprovalRequest,
  ApprovalStatus,
  CancelInput,
  CancelResult,
  DayReport,
  DepartmentCounts,
  DayReportSection,
  DebtPaymentBody,
  DecisionResult,
  DiscountInput,
  DiscountResult,
  Refund,
  RefundInput,
  RefundReceipt,
  RefundResult,
  RiderDebtPayment,
  RiderDebtReceipt,
  RiderWriteoff,
  Spare,
  WriteoffBody,
  CloseDayBody,
  DeliveryArea,
  DeliveryAreaInput,
  DeliveryAreaPatch,
  DeliveryChargeBody,
  HandoverBody,
  HandoverResult,
  ReceiveBody,
  ReceiveResult,
  RiderHandoverBrief,
  RiderInput,
  RiderOutstanding,
  RiderPatch,
  RiderReceipt,
  RiderRow,
  RiderSlip,
  AddLinesBody,
  Bill,
  BillSettings,
  BillSettingsInput,
  CashEntryBody,
  CloseShiftBody,
  Collection,
  CollectionBody,
  CollectionReceipt,
  CreditDecisionBody,
  CreditRequest,
  CreditRequestStatus,
  AddressInput,
  AddressPatch,
  CounterCustomer,
  CounterCustomerInput,
  CustomerAddress,
  CustomerDetail,
  CustomerGroupRow,
  CustomerHistory,
  CustomerOrderRow,
  CustomerPageSummary,
  CustomerInput,
  CustomerLabels,
  CustomerLevelInput,
  CustomerLevelRow,
  CustomerListCode,
  CustomerListLimits,
  CustomerListsOverview,
  FollowUpAnswer,
  FollowUpCall,
  FollowUpCallDetail,
  FollowUpHistoryRow,
  FollowUpMakeBody,
  FollowUpSummary,
  SpecialDayRow,
  NoContactMark,
  CustomerPatch,
  CustomerRow,
  LedgerEntry,
  OpenShiftBody,
  PayAndSendResult,
  PayLaterResult,
  PaymentInput,
  PaymentMethod,
  PaymentMethodInput,
  PaymentMethodPatch,
  Receipt,
  ShiftDetail,
  ShiftSummary,
  ExpenseHead,
  ExpenseHeadInput,
  ExpenseHeadPatch,
  ExpenseListAnswer,
  AddonGroupInput,
  AddonGroupPatch,
  AddonGroupRow,
  AddonGroupStudioInput,
  AddonInput,
  AddonPatch,
  BusinessDay,
  CategoryInput,
  CategoryOrderInput,
  CategoryPatch,
  CategoryRow,
  CreateDeal,
  CreateItem,
  CreateOrderBody,
  DealPartInput,
  DepartmentPatch,
  DepartmentRow,
  DoneBody,
  ItemPatch,
  KitchenStatus,
  Kind,
  MenuItem,
  MenuChangeRow,
  MenuChangeSource,
  MenuChangeType,
  MenuItemRow,
  MenuUndoResult,
  BulkCell,
  BulkGrid,
  PriceGroup,
  PriceGroupGrid,
  PriceGroupInput,
  PriceGroupPatch,
  PriceGroupPriceChange,
  PriceGroupPricesResult,
  BulkSaveResult,
  BulkTool,
  MenuCheck,
  CodeFillPreview,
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
  TableBulkAdd,
  TableBulkChange,
  TableRow,
  HallRow,
  WaiterRow,
  VariantRow,
  WithdrawResult,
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
  /** Mahir 9.2, tables only: a hall's id, or "none". */
  hall_id?: string | undefined;
}

// --- Departments, counters, tables (5.4); Mahir 1.4: waiters; Mahir 1.5: ready notes (contract 5.1);
// Mahir 3.1: variants (mahir-3.1-variants-categories-contract.md D-1, D-2) ---
export type PlaceKind = 'departments' | 'counters' | 'tables' | 'waiters' | 'ready-notes' | 'variants' | 'halls';

export function listPlaces(kind: 'departments', query: ListQuery): Promise<MenuPage<DepartmentRow>>;
export function listPlaces(kind: 'variants', query: ListQuery): Promise<MenuPage<VariantRow>>;
export function listPlaces(kind: 'halls', query: ListQuery): Promise<MenuPage<HallRow>>;
export function listPlaces(kind: 'waiters', query: ListQuery): Promise<MenuPage<WaiterRow>>;
export function listPlaces(kind: PlaceKind, query: ListQuery): Promise<MenuPage<SetupRow | DepartmentRow>>;
export function listPlaces(kind: PlaceKind, query: ListQuery) {
  return page<SetupRow | DepartmentRow | VariantRow>(`/api/pos/${kind}`, { ...query });
}
export function createPlace<T extends SetupRow>(kind: PlaceKind, body: SetupInput): Promise<Saved<T>> {
  return write<T>('POST', `/api/pos/${kind}`, body);
}
export function updatePlace<T extends SetupRow>(kind: PlaceKind, placeId: string, body: SetupPatch | DepartmentPatch): Promise<Saved<T>> {
  return write<T>('PATCH', `/api/pos/${kind}/${id(placeId)}`, body);
}

/** Mahir 9.2 (H-3, H-4; `pos.setup`): many tables in one save, all or none. */
export function addTablesInBulk(body: TableBulkAdd): Promise<{ items: TableRow[] }> {
  return apiClient.post<{ items: TableRow[] }>('/api/pos/tables/bulk', body);
}
export function changeTablesInBulk(body: TableBulkChange): Promise<{ items: TableRow[] }> {
  return apiClient.patch<{ items: TableRow[] }>('/api/pos/tables/bulk', body);
}

/** Mahir 3.1 (D-4): how many unlinked item sizes have the name of an active variant (`menu.manage`). */
export function previewLinkSizesByName(): Promise<{ count: number }> {
  return apiClient.get<{ count: number }>('/api/pos/variants/link-by-name');
}
/** Mahir 3.1 (D-4): link them (names do not change); answers how many were linked. */
export function linkSizesByName(): Promise<Saved<{ count: number }>> {
  return write<{ count: number }>('POST', '/api/pos/variants/link-by-name', {});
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
/** Mahir 3.1 (D-7): the new order of the moved categories, in one request. */
export function reorderCategories(body: CategoryOrderInput): Promise<Saved<{ rows: CategoryRow[] }>> {
  return write<{ rows: CategoryRow[] }>('PUT', '/api/pos/menu/categories/order', body);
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
/** Mahir 3.3 (D-2): the add-on studio's one Save (rule + the items that offer the group). */
export function saveAddonGroupStudio(groupId: string, body: AddonGroupStudioInput): Promise<Saved<AddonGroupRow>> {
  return write<AddonGroupRow>('PUT', `/api/pos/menu/addon-groups/${id(groupId)}/studio`, body);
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

// --- Mahir 3.5: menu changes and undo (mahir-3.5-menu-changes-undo-contract.md D-3, D-5) ---
export interface MenuChangesQuery {
  from?: string | undefined;
  to?: string | undefined;
  actor_id?: string | undefined;
  type?: MenuChangeType | undefined;
  search?: string | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}
export function listMenuChanges(query: MenuChangesQuery): Promise<MenuPage<MenuChangeRow>> {
  return page<MenuChangeRow>('/api/pos/menu/changes', { ...query });
}
export function undoMenuChange(source: MenuChangeSource, changeId: string): Promise<Saved<MenuUndoResult>> {
  return write<MenuUndoResult>('POST', `/api/pos/menu/changes/${source === 'PRICE' ? 'price' : 'audit'}/${id(changeId)}/undo`, {});
}

// --- Mahir 3.6a: bulk edit and menu check (mahir-3.6a-bulk-edit-menu-check-contract.md B-1, B-2, C-1) ---
export interface BulkGridQuery { category_id?: string | undefined; department_id?: string | undefined; kind?: Kind | undefined }
export async function getBulkGrid(query: BulkGridQuery): Promise<Saved<BulkGrid>> {
  const { data, headers } = await apiClient.getWithHeaders<BulkGrid>(`/api/pos/menu/bulk${queryString({ ...query })}`);
  return { data, menuVersion: headers.get(MENU_VERSION_HEADER) };
}
export function saveBulk(cells: BulkCell[], tool: BulkTool = 'GRID'): Promise<Saved<BulkSaveResult>> {
  return write<BulkSaveResult>('POST', '/api/pos/menu/bulk', { tool, cells });
}
/** Mahir 3.6b (P-1 – P-5): selling price groups and their prices per size. */
export function createPriceGroup(body: PriceGroupInput): Promise<Saved<PriceGroup>> {
  return write<PriceGroup>('POST', '/api/pos/menu/price-groups', body);
}
export function updatePriceGroup(groupId: string, body: PriceGroupPatch): Promise<Saved<PriceGroup>> {
  return write<PriceGroup>('PATCH', `/api/pos/menu/price-groups/${id(groupId)}`, body);
}
export async function getPriceGroupGrid(query: BulkGridQuery): Promise<Saved<PriceGroupGrid>> {
  const { data, headers } = await apiClient.getWithHeaders<PriceGroupGrid>(`/api/pos/menu/price-groups/grid${queryString({ ...query })}`);
  return { data, menuVersion: headers.get(MENU_VERSION_HEADER) };
}
export function savePriceGroupPrices(changes: PriceGroupPriceChange[]): Promise<Saved<PriceGroupPricesResult>> {
  return write<PriceGroupPricesResult>('PUT', '/api/pos/menu/price-groups/prices', { changes });
}
export async function getMenuCheck(): Promise<Saved<MenuCheck>> {
  const { data, headers } = await apiClient.getWithHeaders<MenuCheck>('/api/pos/menu/check');
  return { data, menuVersion: headers.get(MENU_VERSION_HEADER) };
}
/** Mahir 3.6a (C-4, PKQ-134): the codes "Code bharo" would give; applied with saveBulk(…, 'FILL_CODES'). */
export async function getCodeFillPreview(): Promise<Saved<CodeFillPreview>> {
  const { data, headers } = await apiClient.getWithHeaders<CodeFillPreview>('/api/pos/menu/check/codes');
  return { data, menuVersion: headers.get(MENU_VERSION_HEADER) };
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

/** POS settings of the branch (`pos.setup`; Mahir 1.3 contract 6.3): send only the keys that change. */
export interface PosSettings {
  late_after_minutes: number;
  car_service_enabled: boolean;
  /** Mahir 8.5 (T-5): minutes from the order written to the door (starts at 40). */
  delivery_limit_minutes: number;
}
export function updatePosSettings(body: Partial<PosSettings>): Promise<PosSettings> {
  return apiClient.patch<PosSettings>('/api/pos/settings', body);
}
/** Mahir 8.5: the three settings, for "Waqt ki hadein" (`pos.setup`). */
export function getPosSettings(): Promise<PosSettings> {
  return apiClient.get<PosSettings>('/api/pos/settings');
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

/**
 * Mahir 2.3 (docs/engineering/mahir-2-order-lists-contract.md 4): the filters of the order lists, every one
 * optional and ANDed. `from` / `to` are ISO times with an offset (at most 31 days apart); without them a `state`
 * is needed. The lists go as comma lists; the numbers as typed (digits).
 */
export interface OrderListFilters {
  state?: KitchenStatus | undefined;
  day_id?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  order_type?: readonly OrderType[] | undefined;
  payment_state?: readonly PaymentState[] | undefined;
  method?: string | undefined;
  shift_id?: string | undefined;
  customer?: string | undefined;
  item_id?: string | undefined;
  table_id?: string | undefined;
  waiter_id?: string | undefined;
  rider_id?: string | undefined;
  received_by?: string | undefined;
  placed_by?: string | undefined;
  area_id?: string | undefined;
  token?: string | undefined;
  bill_no?: string | undefined;
  order_no?: string | undefined;
  reference?: string | undefined;
  /** UI Counter 5: the Delivery orders table. */
  find?: string | undefined;
  assigned_rider_id?: string | undefined;
  date_of?: 'ORDER' | 'RIDER_OUT' | 'DELIVERED' | 'PAID' | undefined;
  kitchen_step?: KitchenStep | undefined;
  delivery_step?: DeliveryStep | undefined;
}
/** The query parameters of the filters (empty values left out: the server's schemas are strict). */
export function orderFilterParams(filters: OrderListFilters): Record<string, string | undefined> {
  const params: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(filters) as [string, string | readonly string[] | undefined][]) {
    if (value === undefined) continue;
    const text = typeof value === 'string' ? value.trim() : value.join(',');
    if (text !== '') params[name] = text;
  }
  return params;
}
/** Mahir 2.3: one page of the order list with the Done-orders columns (`view=full`). */
export function listOrderRows(filters: OrderListFilters, page: { limit?: number; cursor?: string | null } = {}): Promise<PageResult<PosOrderListRow>> {
  return orderPage<PosOrderListRow>(filters, 'full', page);
}
/** UI Counter 5: one page of the Delivery orders table (`view=delivery`). */
export function listDeliveryRows(filters: OrderListFilters, page: { limit?: number; cursor?: string | null } = {}): Promise<PageResult<DeliveryListRow>> {
  return orderPage<DeliveryListRow>(filters, 'delivery', page);
}
async function orderPage<Row>(filters: OrderListFilters, view: 'full' | 'delivery', page: { limit?: number; cursor?: string | null }): Promise<PageResult<Row>> {
  const result = await getPage<Row>(`/api/pos/orders${queryString({ ...orderFilterParams(filters), view, limit: page.limit, cursor: page.cursor })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}
/** UI Counter 5: how many of the filtered orders stand at each step (the chips). */
export function getDeliveryCounts(filters: OrderListFilters): Promise<DeliveryCounts> {
  return apiClient.get<DeliveryCounts>(`/api/pos/orders/delivery-counts${queryString(orderFilterParams(filters))}`);
}
/** Mahir 2.3: the totals of every order matching the filters. */
export function getOrderSummary(filters: OrderListFilters): Promise<OrderListSummary> {
  return apiClient.get<OrderListSummary>(`/api/pos/orders/summary${queryString(orderFilterParams(filters))}`);
}
/** Mahir 2.3: the filtered list as a CSV file (pos.report.view; `400 ORDER_EXPORT_TOO_LARGE` with `max_rows`). */
export function downloadOrdersCsv(filters: OrderListFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`/api/pos/orders/export.csv${queryString(orderFilterParams(filters))}`, 'orders.csv');
}
/** Mahir 3.7 (mahir-3.7-menu-export-import-contract.md E-1, E-2): one part of the menu as a CSV file (menu.view). */
export type MenuExportPart = 'categories' | 'items' | 'addons' | 'deals';
export function downloadMenuCsv(part: MenuExportPart): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`/api/pos/menu/export.csv${queryString({ part })}`, `menu-${part}.csv`);
}
/** Mahir 2.2: the cancellations of a business day (default: the open or newest) or of a time range, newest first. */
export async function listCancellations(
  query: { day_id?: string | undefined; from?: string | undefined; to?: string | undefined; limit?: number; cursor?: string | null } = {},
): Promise<PageResult<OrderCancellationRow>> {
  const result = await getPage<OrderCancellationRow>(`/api/pos/orders/cancellations${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}

/** 6.4: start the business day (`409 DAY_ALREADY_OPEN` with `day`). */
export function startDay(): Promise<BusinessDay> {
  return apiClient.post<BusinessDay>('/api/pos/days/start', {});
}

/**
 * 6.4: close the day (`409 DAY_HAS_OPEN_ORDERS` with `count` and `orders`). POS-4 (pos-4-contract 6.10): with
 * riders out, a Manager / Owner sends the `RidersOut.confirm` figures the dialog showed, unchanged.
 */
export function closeDay(dayId: string, body: CloseDayBody = {}): Promise<BusinessDay> {
  return apiClient.post<BusinessDay>(`/api/pos/days/${id(dayId)}/close`, body);
}

/** POS-6 7.3 (`pos.day.manage`): which department locations were counted during this business day — names and state only. */
export function getDepartmentCounts(dayId: string): Promise<DepartmentCounts> {
  return apiClient.get<DepartmentCounts>(`/api/pos/days/${id(dayId)}/department-counts`);
}

export async function listDays(query: { limit?: number; cursor?: string | null } = {}): Promise<PageResult<BusinessDay>> {
  const result = await getPage<BusinessDay>(`/api/pos/days${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}

/** 6.9: "not available today" and back (`menu.availability`). */
export function setItemAvailability(itemId: string, available: boolean): Promise<Saved<MenuItemRow>> {
  return write<MenuItemRow>('PATCH', `/api/pos/menu/items/${id(itemId)}/availability`, { available });
}

// ---------------------------------------------------------------------------
// POS-3 (docs/engineering/pos-3-contract.md 6.4 – 6.10): Pay & Send, pay
// later, bills and receipts, shifts, customers and credit, bill settings,
// payment methods, credit requests.
// ---------------------------------------------------------------------------
const withKey = (idempotencyKey: string) => ({ headers: { [IDEMPOTENCY_HEADER]: idempotencyKey } });

/** 6.4: order + payment + tickets in one transaction (`201` paid, or `201` waiting for a credit approval). */
export function payAndSend(body: CreateOrderBody & { payment: PaymentInput }, idempotencyKey: string): Promise<PayAndSendResult> {
  return apiClient.post<PayAndSendResult>('/api/pos/orders/pay-and-send', body, withKey(idempotencyKey));
}

/** 6.5: pay an unpaid order of the open day (`201` paid, `202` waiting for a credit approval). */
export function payOrder(orderId: string, body: PaymentInput, idempotencyKey: string): Promise<PayLaterResult> {
  return apiClient.post<PayLaterResult>(`/api/pos/orders/${id(orderId)}/payments`, body, withKey(idempotencyKey));
}

/** 6.6: the paid bill and its receipt, or the computed unpaid bill (`bill: null`, receipt `UNPAID_BILL`). */
export function getOrderBill(orderId: string): Promise<{ bill: Bill | null; receipt: Receipt }> {
  return apiClient.get<{ bill: Bill | null; receipt: Receipt }>(`/api/pos/orders/${id(orderId)}/bill`);
}
/** 6.6: every press is one more counted reprint ("DUPLICATE (n)"). */
export function reprintBill(billId: string): Promise<{ bill: Bill; receipt: Receipt }> {
  return apiClient.post<{ bill: Bill; receipt: Receipt }>(`/api/pos/bills/${id(billId)}/reprint`, {});
}
export async function listUnpaidOrders(query: { day_id?: string; search?: string; limit?: number; cursor?: string | null } = {}): Promise<PageResult<PosOrderRow>> {
  const result = await getPage<PosOrderRow>(`/api/pos/orders/unpaid${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}

// --- Shifts (6.7) ----------------------------------------------------------
export function openShift(body: OpenShiftBody): Promise<ShiftDetail> {
  return apiClient.post<ShiftDetail>('/api/pos/shifts', body);
}
export function getCurrentShift(): Promise<{ shift: ShiftDetail | null }> {
  return apiClient.get<{ shift: ShiftDetail | null }>('/api/pos/shifts/current');
}
export function getShift(shiftId: string): Promise<ShiftDetail> {
  return apiClient.get<ShiftDetail>(`/api/pos/shifts/${id(shiftId)}`);
}
export function addCashEntry(shiftId: string, body: CashEntryBody, idempotencyKey: string): Promise<ShiftDetail> {
  return apiClient.post<ShiftDetail>(`/api/pos/shifts/${id(shiftId)}/cash-entries`, body, withKey(idempotencyKey));
}
export function closeShift(shiftId: string, body: CloseShiftBody): Promise<ShiftDetail> {
  return apiClient.post<ShiftDetail>(`/api/pos/shifts/${id(shiftId)}/close`, body);
}
export function reviewShift(shiftId: string, body: { note?: string }): Promise<ShiftDetail> {
  return apiClient.post<ShiftDetail>(`/api/pos/shifts/${id(shiftId)}/review`, body);
}
export interface ShiftListQuery {
  day_id?: string | undefined;
  status?: 'OPEN' | 'CLOSED' | undefined;
  reviewed?: boolean | undefined;
  cashier_id?: string | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}
/** 6.7: newest first; `X-Not-Reviewed-Count` gives the "Not reviewed" badge. */
export async function listShifts(query: ShiftListQuery): Promise<PageResult<ShiftSummary> & { notReviewed: number | null }> {
  const result = await getPage<ShiftSummary>(`/api/pos/shifts${queryString({ ...query })}`);
  const header = result.headers.get('X-Not-Reviewed-Count');
  const notReviewed = header !== null && /^\d+$/.test(header) ? Number(header) : null;
  return { rows: result.rows, nextCursor: result.nextCursor, notReviewed };
}

// --- Customers (6.8) -------------------------------------------------------
export type CustomerWho = 'NOT_SEEN_30' | 'NEW_THIS_MONTH';
export type CustomerSort = 'name' | 'spend' | 'orders' | 'last_order' | 'list_spend';
export interface CustomerListQuery {
  search?: string | undefined;
  credit_allowed?: boolean | undefined;
  active?: boolean | undefined;
  /** Mahir 1.11 (B1): only blacklisted customers. */
  blacklisted?: boolean | undefined;
  /** Mahir 9.4 (6): group, level and figures on the row; an id or `none`; `spend` needs `customer.credit.manage`. */
  figures?: boolean | undefined;
  group?: string | undefined;
  level?: string | undefined;
  who?: CustomerWho | undefined;
  /** CRM-2: one automatic list; `list_spend` only with TOP and `customer.credit.manage`. */
  list?: CustomerListCode | undefined;
  sort?: CustomerSort | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}
export async function listCustomers(query: CustomerListQuery): Promise<PageResult<CustomerRow>> {
  const result = await getPage<CustomerRow>(`/api/pos/customers${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}
export function getCustomer(customerId: string): Promise<CustomerDetail> {
  return apiClient.get<CustomerDetail>(`/api/pos/customers/${id(customerId)}`);
}
export async function listLedger(customerId: string, query: { limit?: number; cursor?: string | null }): Promise<PageResult<LedgerEntry>> {
  const result = await getPage<LedgerEntry>(`/api/pos/customers/${id(customerId)}/ledger${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}
export function createCustomer(body: CustomerInput): Promise<CustomerRow> {
  return apiClient.post<CustomerRow>('/api/pos/customers', body);
}
export function updateCustomer(customerId: string, body: CustomerPatch): Promise<CustomerRow> {
  return apiClient.patch<CustomerRow>(`/api/pos/customers/${id(customerId)}`, body);
}
// --- Mahir 9.4: groups and levels (mahir-9.4-groups-levels-contract.md 6) ---------------------------------
export function downloadCustomersCsv(query: Omit<CustomerListQuery, 'figures' | 'limit' | 'cursor'>) {
  return downloadCsv(`/api/pos/customers.csv${queryString({ ...query })}`, 'customers.csv');
}
// CRM-3: follow-up calls and "do not contact" (crm-3-follow-up-calls-contract.md 4).
const FOLLOW_UPS = '/api/pos/follow-up-calls';
export const listFollowUps = (query: { person?: string | undefined; view?: 'DUE' | 'LATER'; customer_id?: string; limit?: number; cursor?: string | null }) =>
  getPage<FollowUpCall>(`${FOLLOW_UPS}${queryString({ ...query })}`);
export const getFollowUpSummary = (person?: string) => apiClient.get<FollowUpSummary>(`${FOLLOW_UPS}/summary${queryString({ person })}`);
export const listFollowUpHistory = (query: { person?: string | undefined; customer_id?: string; from?: string; to?: string; limit?: number; cursor?: string | null }) =>
  getPage<FollowUpHistoryRow>(`${FOLLOW_UPS}/history${queryString({ ...query })}`);
export const listFollowUpStaff = () => apiClient.get<{ items: { id: string; name: string }[] }>(`${FOLLOW_UPS}/staff`);
export const getFollowUp = (callId: string) => apiClient.get<FollowUpCallDetail>(`${FOLLOW_UPS}/${id(callId)}`);
/** CRM-5 (crm-5-reports-contract.md 3). */
const CRM_REPORTS = '/api/pos/crm-reports';
export type CrmReportCode = 'returning' | 'top' | 'calls' | 'feedback' | 'lists';
export const getCrmReturning = (range: CrmRange) => apiClient.get<ReturningReport>(`${CRM_REPORTS}/returning${queryString({ ...range })}`);
export const listCrmMonthCustomers = (query: { month: string; group: MonthGroup; limit?: number; cursor?: string | null }) =>
  getPage<CrmMonthCustomer>(`${CRM_REPORTS}/returning/customers${queryString({ ...query })}`);
export const getCrmTop = (query: CrmTopQuery) => apiClient.get<TopReport>(`${CRM_REPORTS}/top${queryString({ ...query })}`);
export const getCrmCalls = (query: CrmCallsQuery) => apiClient.get<CallsReport>(`${CRM_REPORTS}/calls${queryString({ ...query })}`);
export const getCrmFeedback = (range: CrmRange) => apiClient.get<FeedbackReport>(`${CRM_REPORTS}/feedback${queryString({ ...range })}`);
export const getCrmLists = (range: CrmRange) => apiClient.get<ListsReport>(`${CRM_REPORTS}/lists${queryString({ ...range })}`);
export const downloadCrmReport = (report: CrmReportCode, query: Record<string, string | undefined>) =>
  downloadCsv(`${CRM_REPORTS}/${report}.csv${queryString(query)}`, `crm-${report}.csv`);
export const listSpecialDays = (query: { days: string; limit?: number; cursor?: string | null }) => getPage<SpecialDayRow>(`/api/pos/special-days${queryString({ ...query })}`);
export const makeFollowUps = (body: FollowUpMakeBody, key: string) =>
  apiClient.post<{ calls: { id: string; customer_id: string }[] }>(FOLLOW_UPS, body, { headers: { 'Idempotency-Key': key } });
export const answerFollowUp = (callId: string, body: { expected_version: number; answer: FollowUpAnswer; note?: string; next_date?: string }) =>
  apiClient.post<FollowUpCallDetail>(`${FOLLOW_UPS}/${id(callId)}/answer`, body);
export const changeFollowUp = (callId: string, body: { expected_version: number; assigned_to?: string; due_date?: string }) =>
  apiClient.post<FollowUpCallDetail>(`${FOLLOW_UPS}/${id(callId)}/change`, body);
export const cancelFollowUp = (callId: string, body: { expected_version: number; reason: string }) =>
  apiClient.post<FollowUpCallDetail>(`${FOLLOW_UPS}/${id(callId)}/cancel`, body);
export const setNoContact = (customerId: string, no_contact: boolean) =>
  apiClient.put<{ no_contact: NoContactMark | null; stopped_call: boolean }>(`/api/pos/customers/${id(customerId)}/no-contact`, { no_contact });
// CRM-2: the automatic lists and their limits.
export function getCustomerLists(): Promise<CustomerListsOverview> {
  return apiClient.get<CustomerListsOverview>('/api/pos/customer-lists');
}
export function getCustomerListLimits(): Promise<CustomerListLimits> {
  return apiClient.get<CustomerListLimits>('/api/pos/customer-list-settings');
}
export function updateCustomerListLimits(body: Partial<CustomerListLimits>): Promise<CustomerListLimits> {
  return apiClient.patch<CustomerListLimits>('/api/pos/customer-list-settings', body);
}
export function getCustomerLabels(): Promise<CustomerLabels> {
  return apiClient.get<CustomerLabels>('/api/pos/customer-labels');
}
/** The group of 1 to 200 customers, or none; all or nothing. */
export function setCustomersGroup(customerIds: string[], groupId: string | null): Promise<{ changed: number }> {
  return apiClient.post<{ changed: number }>('/api/pos/customers/group', { customer_ids: customerIds, group_id: groupId });
}
export function listCustomerGroups(query: ListQuery): Promise<PageResult<CustomerGroupRow>> {
  return page<CustomerGroupRow>('/api/pos/customer-groups', { ...query });
}
export function createCustomerGroup(body: SetupInput): Promise<CustomerGroupRow> {
  return apiClient.post<CustomerGroupRow>('/api/pos/customer-groups', body);
}
export function updateCustomerGroup(groupId: string, body: SetupPatch): Promise<CustomerGroupRow> {
  return apiClient.patch<CustomerGroupRow>(`/api/pos/customer-groups/${id(groupId)}`, body);
}
export function listCustomerLevels(query: ListQuery): Promise<PageResult<CustomerLevelRow>> {
  return page<CustomerLevelRow>('/api/pos/customer-levels', { ...query });
}
export function createCustomerLevel(body: CustomerLevelInput): Promise<CustomerLevelRow> {
  return apiClient.post<CustomerLevelRow>('/api/pos/customer-levels', body);
}
export function updateCustomerLevel(levelId: string, body: Partial<CustomerLevelInput> & { active?: boolean }): Promise<CustomerLevelRow> {
  return apiClient.patch<CustomerLevelRow>(`/api/pos/customer-levels/${id(levelId)}`, body);
}
// --- Mahir 1.2: Counter customer lookup, quick add, address book, history (contract 3, A1–A6) ---------
export async function lookupCustomers(q: string, limit = 8): Promise<CounterCustomer[]> {
  return (await apiClient.get<{ items: CounterCustomer[] }>(`/api/pos/customers/lookup${queryString({ q, limit })}`)).items;
}
export function createCounterCustomer(body: CounterCustomerInput): Promise<CreatedCounterCustomer> {
  return apiClient.post<CreatedCounterCustomer>('/api/pos/customers/counter', body);
}
export async function listCustomerAddresses(customerId: string): Promise<CustomerAddress[]> {
  return (await apiClient.get<{ items: CustomerAddress[] }>(`/api/pos/customers/${id(customerId)}/addresses`)).items;
}
export function addCustomerAddress(customerId: string, body: AddressInput): Promise<CustomerAddress> {
  return apiClient.post<CustomerAddress>(`/api/pos/customers/${id(customerId)}/addresses`, body);
}
export function updateCustomerAddress(customerId: string, addressId: string, body: AddressPatch): Promise<CustomerAddress> {
  return apiClient.patch<CustomerAddress>(`/api/pos/customers/${id(customerId)}/addresses/${id(addressId)}`, body);
}
export function getCustomerHistory(customerId: string): Promise<CustomerHistory> {
  return apiClient.get<CustomerHistory>(`/api/pos/customers/${id(customerId)}/history`);
}
/** CRM-1: one customer's page; `period` = calendar days, empty for all. */
export interface CustomerPeriod { from?: string; to?: string }
export function getCustomerPageSummary(customerId: string, period: CustomerPeriod): Promise<CustomerPageSummary> {
  return apiClient.get<CustomerPageSummary>(`/api/pos/customers/${id(customerId)}/summary${queryString({ ...period })}`);
}
export function listCustomerOrders(customerId: string, period: CustomerPeriod, cursor: string | null): Promise<PageResult<CustomerOrderRow>> {
  return getPage<CustomerOrderRow>(`/api/pos/customers/${id(customerId)}/orders${queryString({ ...period, cursor })}`);
}
export function addOpeningBalance(customerId: string, body: { amount: string; note: string }): Promise<CustomerRow> {
  return apiClient.post<CustomerRow>(`/api/pos/customers/${id(customerId)}/opening-balance`, body);
}
export function collectPayment(
  customerId: string,
  body: CollectionBody,
  idempotencyKey: string,
): Promise<{ collection: Collection; receipt: CollectionReceipt; customer: CustomerRow }> {
  return apiClient.post<{ collection: Collection; receipt: CollectionReceipt; customer: CustomerRow }>(
    `/api/pos/customers/${id(customerId)}/collections`,
    body,
    withKey(idempotencyKey),
  );
}

// --- Bill settings and payment methods (6.9) -------------------------------
export function getBillSettings(): Promise<BillSettings> {
  return apiClient.get<BillSettings>('/api/pos/bill-settings');
}
export function saveBillSettings(body: BillSettingsInput): Promise<BillSettings> {
  return apiClient.put<BillSettings>('/api/pos/bill-settings', body);
}
export function listPaymentMethods(query: { active?: boolean } = {}): Promise<PaymentMethod[]> {
  return apiClient.get<PaymentMethod[]>(`/api/pos/payment-methods${queryString({ ...query })}`);
}
export function createPaymentMethod(body: PaymentMethodInput): Promise<PaymentMethod> {
  return apiClient.post<PaymentMethod>('/api/pos/payment-methods', body);
}
export function updatePaymentMethod(methodId: string, body: PaymentMethodPatch): Promise<PaymentMethod> {
  return apiClient.patch<PaymentMethod>(`/api/pos/payment-methods/${id(methodId)}`, body);
}

// --- Credit requests (6.10) ------------------------------------------------
export async function listCreditRequests(query: { status?: CreditRequestStatus; limit?: number; cursor?: string | null } = {}): Promise<PageResult<CreditRequest>> {
  const result = await getPage<CreditRequest>(`/api/pos/credit-requests${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}
export function getCreditRequest(requestId: string): Promise<CreditRequest> {
  return apiClient.get<CreditRequest>(`/api/pos/credit-requests/${id(requestId)}`);
}
/** 6.10: with the P1a headers when the decision comes from a notification. */
export function decideCreditRequest(
  requestId: string,
  body: CreditDecisionBody,
  notification?: { id: string; channel: string },
): Promise<{ credit_request: CreditRequest; bill?: Bill; receipt?: Receipt }> {
  return apiClient.post<{ credit_request: CreditRequest; bill?: Bill; receipt?: Receipt }>(
    `/api/pos/credit-requests/${id(requestId)}/decision`,
    body,
    notification ? { headers: { 'X-Notification-Id': notification.id, 'X-Notification-Channel': notification.channel } } : {},
  );
}
export function withdrawCreditRequest(requestId: string): Promise<{ credit_request: CreditRequest }> {
  return apiClient.post<{ credit_request: CreditRequest }>(`/api/pos/credit-requests/${id(requestId)}/withdraw`, {});
}

// ---------------------------------------------------------------------------
// POS-4 (docs/engineering/pos-4-contract.md 6.4.1 – 6.8): the delivery charge
// change, delivery areas and riders, hand-over, payment received from a rider,
// outstanding, slips and rider receipts.
// ---------------------------------------------------------------------------

/** 6.4.1: change or remove the delivery charge of one unpaid order not handed over (PKQ-41). No key: the body names the target value. */
export function changeDeliveryCharge(orderId: string, body: DeliveryChargeBody): Promise<PosOrder> {
  return apiClient.put<PosOrder>(`/api/pos/orders/${id(orderId)}/delivery-charge`, body);
}

// --- Delivery areas and riders (6.5) -----------------------------------------
export function listDeliveryAreas(query: { active?: boolean } = {}): Promise<DeliveryArea[]> {
  return apiClient.get<DeliveryArea[]>(`/api/pos/delivery-areas${queryString({ ...query })}`);
}
export function createDeliveryArea(body: DeliveryAreaInput): Promise<DeliveryArea> {
  return apiClient.post<DeliveryArea>('/api/pos/delivery-areas', body);
}
export function updateDeliveryArea(areaId: string, body: DeliveryAreaPatch): Promise<DeliveryArea> {
  return apiClient.patch<DeliveryArea>(`/api/pos/delivery-areas/${id(areaId)}`, body);
}
export function listRiders(query: { active?: boolean } = {}): Promise<RiderRow[]> {
  return apiClient.get<RiderRow[]>(`/api/pos/riders${queryString({ ...query })}`);
}
export function createRider(body: RiderInput): Promise<RiderRow> {
  return apiClient.post<RiderRow>('/api/pos/riders', body);
}
export function updateRider(riderId: string, body: RiderPatch): Promise<RiderRow> {
  return apiClient.patch<RiderRow>(`/api/pos/riders/${id(riderId)}`, body);
}

// --- Hand-over and payment received (6.6, 6.7; Idempotency-Key) ------------
export function handOverToRider(riderId: string, body: HandoverBody, idempotencyKey: string): Promise<HandoverResult> {
  return apiClient.post<HandoverResult>(`/api/pos/riders/${id(riderId)}/handovers`, body, withKey(idempotencyKey));
}
/** UI Counter 8 "Rider wapas": his return, without money; `handoverIds` = the orders the window showed. */
export async function returnRider(riderId: string, handoverIds: readonly string[]): Promise<RiderRow> {
  return (await apiClient.post<{ rider: RiderRow }>(`/api/pos/riders/${id(riderId)}/return`, { handover_ids: handoverIds })).rider;
}
export function receiveFromRider(riderId: string, body: ReceiveBody, idempotencyKey: string): Promise<ReceiveResult> {
  return apiClient.post<ReceiveResult>(`/api/pos/riders/${id(riderId)}/receipts`, body, withKey(idempotencyKey));
}

// --- Reads (6.8) -------------------------------------------------------------
/** Review fix Nit-2 (22): the OPEN day's Ready / Done delivery orders with an area and no hand-over (≤ 50, oldest first). */
export function listHandoverCandidates(): Promise<HandoverCandidate[]> {
  return apiClient.get<HandoverCandidate[]>('/api/pos/orders/handover-candidates');
}
/** Mahir 2.8 (owner answer 4): "Delivered" on one hand-over still OUT (pos.delivery.handover; no money changes). */
export function markHandoverDelivered(handoverId: string, idempotencyKey: string): Promise<{ handover: RiderHandover }> {
  return apiClient.post<{ handover: RiderHandover }>(`/api/pos/rider-handovers/${id(handoverId)}/delivered`, {}, withKey(idempotencyKey));
}
/** Mahir 2.8: the Dispatcher of a business day (the OPEN day without `day_id`; pos.rider.view). */
export function getDispatcher(dayId?: string | null): Promise<Dispatcher> {
  return apiClient.get<Dispatcher>(`/api/pos/dispatcher${queryString(dayId ? { day_id: dayId } : {})}`);
}
/** UI Counter 7: an unpaid order into Due orders (a name is needed when the order has none), and out of it. */
export function putOrderInDue(orderId: string, body: { customer_name?: string; customer_phone?: string }): Promise<{ order: PosOrderRow }> {
  return apiClient.post<{ order: PosOrderRow }>(`/api/pos/orders/${id(orderId)}/due`, body);
}
export function takeOrderOutOfDue(orderId: string): Promise<{ order: PosOrderRow }> {
  return apiClient.post<{ order: PosOrderRow }>(`/api/pos/orders/${id(orderId)}/due/remove`, {});
}
/** Mahir 2.5: Due orders (customer.view + pos.order.view; read only). */
export function getDueSummary(): Promise<DueSummary> {
  return apiClient.get<DueSummary>('/api/pos/due-orders/summary');
}
export function listDueGroups(group: DueGroup): Promise<DueGroups> {
  return apiClient.get<DueGroups>(`/api/pos/due-orders${queryString({ group })}`);
}
export function getDueAging(): Promise<DueAging> {
  return apiClient.get<DueAging>('/api/pos/due-orders/aging');
}
/** Mahir 2.4: the order's Item history (pos.order.view). */
export function getOrderHistory(orderId: string): Promise<OrderHistory> {
  return apiClient.get<OrderHistory>(`/api/pos/orders/${id(orderId)}/history`);
}
export function getRidersOutstanding(): Promise<{ riders: RiderRow[]; server_time: string }> {
  return apiClient.get<{ riders: RiderRow[]; server_time: string }>('/api/pos/riders/outstanding');
}
export function getRiderOutstanding(riderId: string): Promise<RiderOutstanding> {
  return apiClient.get<RiderOutstanding>(`/api/pos/riders/${id(riderId)}/outstanding`);
}
export interface HandoverListQuery {
  day_id?: string | undefined;
  rider_id?: string | undefined;
  status?: 'OUT' | 'SETTLED' | undefined;
  late?: boolean | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}
export async function listRiderHandovers(query: HandoverListQuery): Promise<PageResult<RiderHandoverBrief>> {
  const result = await getPage<RiderHandoverBrief>(`/api/pos/rider-handovers${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}
export function getRiderSlip(slipId: string): Promise<RiderSlip> {
  return apiClient.get<RiderSlip>(`/api/pos/rider-slips/${id(slipId)}`);
}
export async function listRiderReceipts(query: { day_id?: string; rider_id?: string; limit?: number; cursor?: string | null } = {}): Promise<PageResult<RiderReceipt>> {
  const result = await getPage<RiderReceipt>(`/api/pos/rider-receipts${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}
/** 6.8: a reprint ("DUPLICATE", not counted). */
export function getRiderReceipt(receiptId: string): Promise<RiderReceipt> {
  return apiClient.get<RiderReceipt>(`/api/pos/rider-receipts/${id(receiptId)}`);
}

// ---------------------------------------------------------------------------
// POS-5 (docs/engineering/pos-5-contract.md 6.4 – 6.16): discounts,
// cancellations, refunds of paid bills, approval requests, spares, the rider
// write-off and debt, the recorded unpaid-bill print, the day-close report.
// `Idempotency-Key` on the five money POSTs (6.1); the browser makes a new key
// whenever the dialog's body changes (POS-3 13.9).
// ---------------------------------------------------------------------------

/** 6.4.0: `201 { discount, order }` given directly, `202 { approval_request, order }` asked. */
export function giveDiscount(orderId: string, body: DiscountInput, idempotencyKey: string): Promise<DiscountResult> {
  return apiClient.post<DiscountResult>(`/api/pos/orders/${id(orderId)}/discounts`, body, withKey(idempotencyKey));
}
/** 6.4.1: remove an ACTIVE discount (raises the bill; a reason, no approval). */
export function removeDiscount(discountId: string, reason: string): Promise<{ order: PosOrder }> {
  return apiClient.post<{ order: PosOrder }>(`/api/pos/discounts/${id(discountId)}/remove`, { reason });
}
/** 6.5: `201 { cancellation, order }` cancelled directly, `202 { approval_request, order }` asked. */
export function cancelOrderItems(orderId: string, body: CancelInput, idempotencyKey: string): Promise<CancelResult> {
  return apiClient.post<CancelResult>(`/api/pos/orders/${id(orderId)}/cancellations`, body, withKey(idempotencyKey));
}
/** 6.6: `201 { refund, receipt, order }` refunded directly, `202 { approval_request, order }` asked. */
export function refundBill(billId: string, body: RefundInput, idempotencyKey: string): Promise<RefundResult> {
  return apiClient.post<RefundResult>(`/api/pos/bills/${id(billId)}/refunds`, body, withKey(idempotencyKey));
}
/** 6.6: a refund and its slip (a reprint is "DUPLICATE", not counted). */
export function getRefund(refundId: string): Promise<{ refund: Refund; receipt: RefundReceipt }> {
  return apiClient.get<{ refund: Refund; receipt: RefundReceipt }>(`/api/pos/refunds/${id(refundId)}`);
}

// --- Approval requests (6.7) ---------------------------------------------------
export interface ApprovalListQuery {
  status?: ApprovalStatus | undefined;
  kind?: ApprovalKind | undefined;
  /** Mahir 1.11 Amendment 1: one customer's requests (BLACKLIST). */
  customer_id?: string | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}
/** PENDING oldest first (the default), others newest first; without `now`. */
export async function listApprovalRequests(query: ApprovalListQuery = {}): Promise<PageResult<ApprovalRequest>> {
  const result = await getPage<ApprovalRequest>(`/api/pos/approval-requests${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}
/** 7.2: read fresh; an approver of its kind gets `now` (the figures now, the drawer, each line's stage, stale). */
export function getApprovalRequest(requestId: string): Promise<ApprovalRequest> {
  return apiClient.get<ApprovalRequest>(`/api/pos/approval-requests/${id(requestId)}`);
}
/** 6.7: with the P1a headers when the decision comes from a notification. */
export function decideApprovalRequest(requestId: string, body: ApprovalDecisionBody, notification?: { id: string; channel: string }): Promise<DecisionResult> {
  return apiClient.post<DecisionResult>(
    `/api/pos/approval-requests/${id(requestId)}/decision`,
    body,
    notification ? { headers: { 'X-Notification-Id': notification.id, 'X-Notification-Channel': notification.channel } } : {},
  );
}
/** Mahir 1.11 (13.4): a BLACKLIST request's withdraw answers `{ approval_request, customer }` (no order). */
export function withdrawApprovalRequest(requestId: string): Promise<WithdrawResult> {
  return apiClient.post<WithdrawResult>(`/api/pos/approval-requests/${id(requestId)}/withdraw`, {});
}

// --- Spares (6.13), the unpaid-bill print (6.15) ----------------------------------
export function wasteSpare(spareId: string, reason: string): Promise<{ spare: Spare }> {
  return apiClient.post<{ spare: Spare }>(`/api/pos/spares/${id(spareId)}/waste`, { reason });
}
export function listSpares(query: { day_id?: string; status?: Spare['status'] } = {}): Promise<Spare[]> {
  return apiClient.get<Spare[]>(`/api/pos/spares${queryString({ ...query })}`);
}
/** 6.15: every unpaid-bill print goes through this route (recorded with the total printed, M-3). */
export function printUnpaidBill(orderId: string): Promise<{ receipt: Receipt }> {
  return apiClient.post<{ receipt: Receipt }>(`/api/pos/orders/${id(orderId)}/unpaid-bill/print`, {});
}

// --- Rider write-off and debt (6.9, 6.14) -------------------------------------------
export function writeOffRider(riderId: string, body: WriteoffBody, idempotencyKey: string): Promise<{ writeoff: RiderWriteoff; rider: RiderRow }> {
  return apiClient.post<{ writeoff: RiderWriteoff; rider: RiderRow }>(`/api/pos/riders/${id(riderId)}/writeoffs`, body, withKey(idempotencyKey));
}
export async function listRiderWriteoffs(query: { day_id?: string; rider_id?: string; limit?: number; cursor?: string | null } = {}): Promise<PageResult<RiderWriteoff>> {
  const result = await getPage<RiderWriteoff>(`/api/pos/rider-writeoffs${queryString({ ...query })}`);
  return { rows: result.rows, nextCursor: result.nextCursor };
}
export function payRiderDebt(
  riderId: string,
  body: DebtPaymentBody,
  idempotencyKey: string,
): Promise<{ payment: RiderDebtPayment; receipt: RiderDebtReceipt; rider: RiderRow }> {
  return apiClient.post<{ payment: RiderDebtPayment; receipt: RiderDebtReceipt; rider: RiderRow }>(`/api/pos/riders/${id(riderId)}/debt-payments`, body, withKey(idempotencyKey));
}

// --- The day-close report (6.11) ------------------------------------------------
/** Without `day_id`: the OPEN day ("so far"), else the newest closed. */
export function getDayReport(dayId?: string | null): Promise<DayReport> {
  return apiClient.get<DayReport>(`/api/pos/reports/day${queryString({ day_id: dayId ?? undefined })}`);
}
export function dayReportCsvPath(dayId: string, section: DayReportSection): string {
  return `/api/pos/reports/day.csv${queryString({ day_id: dayId, section })}`;
}
/**
 * 6.11: one section's CSV as a file. The JSON client cannot read a CSV body, so this one request goes through
 * `fetch` with the same bearer token (one refresh on an expired token).
 */
export function downloadDayCsv(dayId: string, section: DayReportSection): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(dayReportCsvPath(dayId, section), `day-${section}.csv`);
}

// ---------------------------------------------------------------------------
// Mahir 1.6 (docs/engineering/mahir-1.6-hold-drafts-contract.md 5.1 – 5.3): held orders of a counter.
// ---------------------------------------------------------------------------
/** 5.1: hold the cart (`Idempotency-Key` required; a retry with the same key and body gets the same draft). */
export function holdDraft(body: HoldDraftBody, idempotencyKey: string): Promise<PosDraft> {
  return apiClient.post<PosDraft>('/api/pos/drafts', body, { headers: { [IDEMPOTENCY_HEADER]: idempotencyKey } });
}
/** 5.2: one counter's open held orders (newest first), or every counter's (`all`, `pos.shift.manage`). */
export async function listDrafts(of: { counterId: string } | { all: true }): Promise<PosDraft[]> {
  const query = 'all' in of ? queryString({ all: 'true' }) : queryString({ pos_counter_id: of.counterId });
  return (await apiClient.get<{ items: PosDraft[] }>(`/api/pos/drafts${query}`)).items;
}
/** 5.3: bring a held order back (its snapshot rebuilds the cart at today's prices). */
export function resumeDraft(draftId: string, counterId: string): Promise<PosDraft> {
  return apiClient.post<PosDraft>(`/api/pos/drafts/${id(draftId)}/resume`, { pos_counter_id: counterId });
}
/** 5.3: remove a held order ("Hatayen"; the record is kept). */
export function discardDraft(draftId: string, counterId: string): Promise<PosDraft> {
  return apiClient.post<PosDraft>(`/api/pos/drafts/${id(draftId)}/discard`, { pos_counter_id: counterId });
}

// ---------------------------------------------------------------------------
// Mahir 1.10 (docs/engineering/mahir-1.10-top-bar-contract.md 6.1, 6.3): expense heads and the expense list.
// Expenses, cash handovers and corrections go through `addCashEntry` (the one cash route, 6.2).
// ---------------------------------------------------------------------------
/** 6.1: active heads (sort order, name); `all` (switched-off too) only for `pos.bill.setup`. */
export async function listExpenseHeads(query: { all?: boolean } = {}): Promise<ExpenseHead[]> {
  return (await apiClient.get<{ items: ExpenseHead[] }>(`/api/pos/expense-heads${queryString({ all: query.all ? 'true' : undefined })}`)).items;
}
export function createExpenseHead(body: ExpenseHeadInput): Promise<ExpenseHead> {
  return apiClient.post<ExpenseHead>('/api/pos/expense-heads', body);
}
/** 6.1: rename, reorder, switch off / on (no delete route). */
export function updateExpenseHead(headId: string, body: ExpenseHeadPatch): Promise<ExpenseHead> {
  return apiClient.patch<ExpenseHead>(`/api/pos/expense-heads/${id(headId)}`, body);
}
export interface ExpenseListQuery {
  day_id?: string | undefined;
  head_id?: string | undefined;
  cashier_id?: string | undefined;
  shift_id?: string | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}
/** 6.3: a Cashier sees his own shifts only (no filter: his open shift); `pos.shift.manage` every shift. */
export function listExpenses(query: ExpenseListQuery = {}): Promise<ExpenseListAnswer> {
  return apiClient.get<ExpenseListAnswer>(`/api/pos/expenses${queryString({ ...query })}`);
}

// ---------------------------------------------------------------------------
// Mahir 1.11 (docs/engineering/mahir-1.11-customer-delivery-contract.md 5): blacklist (B2), planned rider (B3) and
// the area / address correction after send (B4). No Idempotency-Key: each PUT names the final state and the expected one.
// ---------------------------------------------------------------------------
/**
 * B2. Amendment 1 (13.4): a Cashier's set without `approver` answers `202 { approval_request, customer }` (waits for a
 * Manager / Owner); a set by a `customer.credit.manage` holder, a Cashier's set with the approver, and a remove answer
 * `200 CounterCustomer`. Told apart by the answer's shape (the client returns the body only).
 */
export async function setCustomerBlacklist(customerId: string, body: BlacklistBody): Promise<BlacklistResult> {
  const answer = await apiClient.put<CounterCustomer | { approval_request: ApprovalRequest; customer: CounterCustomer }>(`/api/pos/customers/${id(customerId)}/blacklist`, body);
  if ('approval_request' in answer) return { kind: 'ASKED', request: answer.approval_request, customer: answer.customer };
  return { kind: 'SET', customer: answer };
}
export function setPlannedRider(orderId: string, body: PlannedRiderBody): Promise<PosOrderRow> {
  return apiClient.put<PosOrderRow>(`/api/pos/orders/${id(orderId)}/planned-rider`, body);
}
export function correctOrderDelivery(orderId: string, body: DeliveryCorrectionBody): Promise<DeliveryCorrectionResult> {
  return apiClient.put<DeliveryCorrectionResult>(`/api/pos/orders/${id(orderId)}/delivery`, body);
}
