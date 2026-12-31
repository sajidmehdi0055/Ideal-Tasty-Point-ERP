import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import type { AddLinesInput, CancellationsQuery, CreateOrderInput, DaysQuery, OrderFilters, OrdersQuery, SettingsInput } from '../domain/order-schemas.js';
import type { DayCloseInput } from '../domain/rider-schemas.js';
import type {
  BusinessDay, DeliveryCounts, DeliveryListRow, KdsBoard, KdsTicket, OrderCancellationRow, OrderListSummary, OrderSettings, PosOrder, PosOrderListRow, PosOrderRow, PosStart,
} from '../domain/order-types.js';
import type { MenuItemRow, Versioned } from '../domain/types.js';
import type { Spare } from '../domain/approval-types.js';
import type { OrderHistoryRow } from '../domain/order-history.js';

/** A create / add-items answer: the order, the menu version read, and whether it is a replay of a stored request. */
export interface OrderAnswer { order: PosOrder; menuVersion: string; replay: boolean }

/** A ticket outside the caller's department scope (a STATION): the service answers 404 and logs OTHER_DEPARTMENT. */
export class TicketOutOfScope extends Error {
  constructor() {
    super('KDS_TICKET_OUT_OF_SCOPE');
  }
}

/**
 * Persistence of POS-2 (docs/engineering/pos-2-contract.md 2.4, 6). Every
 * method is scoped to auth.branchId (another branch's id is "not found");
 * `departmentScope` (a STATION's department) limits ticket reads and writes.
 * Permissions and request shapes are checked by the services first.
 */
/** POS-6 7.3: one row per linked active department location, sorted by location name; count null = not counted this business day. */
export interface DepartmentCountState {
  department_names: string[];
  location_id: string;
  location_name: string;
  count: { count_number: string; status: 'COUNTING' | 'SUBMITTED' | 'FINALISED' } | null;
}
export interface DepartmentCounts { day_id: string; locations: DepartmentCountState[] }

export interface PosOrderRepository {
  start(auth: AuthContext): Promise<PosStart>;
  startDay(auth: AuthContext): Promise<BusinessDay>;
  closeDay(id: string, input: DayCloseInput, auth: AuthContext): Promise<BusinessDay>;
  listDays(query: DaysQuery, auth: AuthContext): Promise<Page<BusinessDay>>;
  /** POS-6 (pos-6-contract.md 7.3): the day-close count reminder; names and count states only, never a quantity. */
  departmentCounts(dayId: string, auth: AuthContext): Promise<DepartmentCounts>;

  /** `approvedBy`: Mahir 1.8, the approver of a Cashier's order discount, checked by Identity before the call. */
  createOrder(body: CreateOrderInput, retry: { key: string; hash: string }, auth: AuthContext, approvedBy?: string | null): Promise<OrderAnswer>;
  /** Mahir 1.8 (B-6): the stored answer of this key and hash, read-only, or null. */
  findCreateReplay(retry: { key: string; hash: string }, auth: AuthContext): Promise<OrderAnswer | null>;
  addLines(orderId: string, body: AddLinesInput, retry: { key: string; hash: string }, auth: AuthContext): Promise<OrderAnswer>;
  /** CRM-6 (crm-6-counter-kitchen-contract.md 4): a sent dine-in order's customer set, changed or removed (null) without new items. */
  setOrderCustomer(orderId: string, customerId: string | null, auth: AuthContext): Promise<PosOrder>;
  done(orderId: string, confirmNotReady: boolean, auth: AuthContext): Promise<PosOrder>;
  /** POS-2 board rows; Mahir 2.3 (mahir-2-order-lists-contract.md 4): widened filters, `view=full` rows are PosOrderListRow. */
  listOrders(query: OrdersQuery, auth: AuthContext): Promise<Page<PosOrderRow | PosOrderListRow | DeliveryListRow>>;
  /** Mahir 2.3: the totals of every order the filters match. */
  orderSummary(filters: OrderFilters, auth: AuthContext): Promise<OrderListSummary>;
  /** UI Counter 5: the chips' counts; null when the branch has no business day. */
  deliveryCounts(filters: OrderFilters, auth: AuthContext): Promise<DeliveryCounts | null>;
  /** Mahir 2.3: at most `cap + 1` full rows in list order (the service refuses more than `cap`). */
  exportOrders(filters: OrderFilters, cap: number, auth: AuthContext): Promise<PosOrderListRow[]>;
  /** Mahir 2.2: whole-order and line cancellations with their order and spare states, newest first. */
  listCancellations(query: CancellationsQuery, auth: AuthContext): Promise<Page<OrderCancellationRow>>;
  /** Mahir parity 2.4: the order's history rows (null: no such order in the caller's branch). */
  orderHistory(orderId: string, auth: AuthContext): Promise<{ order_number: number; events: OrderHistoryRow[]; server_time: string } | null>;
  getOrder(id: string, auth: AuthContext): Promise<PosOrder>;

  setAvailability(itemId: string, available: boolean, auth: AuthContext): Promise<Versioned<MenuItemRow>>;
  /** POS-2 (6.10) + Mahir 1.3 (6.3): the changed keys only; same values write nothing. */
  getSettings(auth: AuthContext): Promise<OrderSettings>;
  updateSettings(input: SettingsInput, auth: AuthContext): Promise<OrderSettings>;

  board(departmentId: string | null, stationDepartment: string | null, auth: AuthContext): Promise<KdsBoard>;
  ticket(id: string, departmentScope: string | null, auth: AuthContext): Promise<KdsTicket>;
  markLines(action: 'READY' | 'RECALL', id: string, lineIds: string[] | undefined, departmentScope: string | null, auth: AuthContext): Promise<KdsTicket>;
  /** POS-5 (pos-5-contract.md 6.8, 6.13): "Seen" on a cancel, "Use spare". */
  ackCancel(id: string, departmentScope: string | null, auth: AuthContext): Promise<{ ticket: KdsTicket | null }>;
  useSpare(id: string, lineId: string, departmentScope: string | null, auth: AuthContext): Promise<{ ticket: KdsTicket; spare: Spare }>;
}
