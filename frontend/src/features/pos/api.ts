import { apiClient } from '../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../lib/paging';
import type {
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
  CashEntryBody,
  CloseShiftBody,
  Collection,
  CollectionBody,
  CollectionReceipt,
  CreditDecisionBody,
  CreditRequest,
  CreditRequestStatus,
  CustomerDetail,
  CustomerInput,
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
  DepartmentPatch,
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
export function updatePlace<T extends SetupRow>(kind: PlaceKind, placeId: string, body: SetupPatch | DepartmentPatch): Promise<Saved<T>> {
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

/**
 * 6.4: close the day (`409 DAY_HAS_OPEN_ORDERS` with `count` and `orders`). POS-4 (pos-4-contract 6.10): with
 * riders out, a Manager / Owner sends the `RidersOut.confirm` figures the dialog showed, unchanged.
 */
export function closeDay(dayId: string, body: CloseDayBody = {}): Promise<BusinessDay> {
  return apiClient.post<BusinessDay>(`/api/pos/days/${id(dayId)}/close`, body);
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
export function getBill(billId: string): Promise<{ bill: Bill; receipt: Receipt }> {
  return apiClient.get<{ bill: Bill; receipt: Receipt }>(`/api/pos/bills/${id(billId)}`);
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
export interface CustomerListQuery {
  search?: string | undefined;
  credit_allowed?: boolean | undefined;
  active?: boolean | undefined;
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
export function saveBillSettings(body: BillSettings): Promise<BillSettings> {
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
export function receiveFromRider(riderId: string, body: ReceiveBody, idempotencyKey: string): Promise<ReceiveResult> {
  return apiClient.post<ReceiveResult>(`/api/pos/riders/${id(riderId)}/receipts`, body, withKey(idempotencyKey));
}

// --- Reads (6.8) -------------------------------------------------------------
/** Review fix Nit-2 (22): the OPEN day's Ready / Done delivery orders with an area and no hand-over (≤ 50, oldest first). */
export function listHandoverCandidates(): Promise<PosOrderRow[]> {
  return apiClient.get<PosOrderRow[]>('/api/pos/orders/handover-candidates');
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
