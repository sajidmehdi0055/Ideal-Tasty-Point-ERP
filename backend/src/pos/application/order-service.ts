import { z } from 'zod';
import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { SlidingWindowLimiter } from '../../http/session-rate-limit.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import type { Page } from '../../inventory/domain/paging.js';
import {
  addLinesSchema, availabilitySchema, requireDeliveryCustomer, boardQuerySchema, createOrderSchema, daysQuerySchema, doneSchema, lineIdsSchema,
  orderCustomerSchema, ordersQuerySchema, settingsSchema, orderFiltersSchema, cancellationsQuerySchema, withoutApproverPassword, type OrderFilters,
} from '../domain/order-schemas.js';
import {
  DELIVERY_STEPS, KITCHEN_STEPS, type BusinessDay, type DeliveryCounts, type DeliveryListRow, type KdsBoard, type KdsTicket,
  type OrderCancellationRow, type OrderListSummary, type OrderSettings, type PosOrder, type PosOrderListRow, type PosOrderRow, type PosStart,
} from '../domain/order-types.js';
import { ordersCsv } from '../domain/report-csv.js';
import { CSV_EXPORT_MAX_ROWS } from '../../platform/text/csv.js';
import { dayCloseSchema } from '../domain/rider-schemas.js';
import { idSchema } from '../domain/schemas.js';
import type { MenuItemRow, Versioned } from '../domain/types.js';
import { seesCredit, seesRiders, viewAnswer, viewOrder, withCreditView } from './credit-view.js';
import { TicketOutOfScope, type DepartmentCounts, type OrderAnswer, type PosOrderRepository } from './order-repository.js';
import { useSpareSchema } from '../domain/approval-schemas.js';
import type { Spare } from '../domain/approval-types.js';
import { emptyBodySchema } from '../domain/pay-schemas.js';
import { orderDiscountApproval, withoutApprover, type CounterApproval } from './approver-port.js';
import { requireAllPermissions, requireAnyPermission } from './pos-permissions.js';
import { viewHistoryEvent, type OrderHistory } from '../domain/order-history.js';

/** Mahir 2.3: the most orders one CSV export holds (contract 4: "row cap"); the shared export limit since 5.5. */
export const ORDER_EXPORT_MAX_ROWS = CSV_EXPORT_MAX_ROWS;

/** A list row through the caller's rider view (POS-4 MINOR-1): the rider's name only with pos.rider.view. */
const viewListRow = (auth: AuthContext, row: PosOrderListRow): PosOrderListRow => (seesRiders(auth) ? row : { ...row, rider_name: null });

/** UI Counter 5: a delivery row: rider names, phone and times only with pos.rider.view; customer phone and address only with customer.view (as the Dispatcher). */
const viewDeliveryRow = (auth: AuthContext, row: DeliveryListRow): DeliveryListRow => ({
  ...row, ...viewListRow(auth, row),
  ...(seesCredit(auth) ? {} : { customer_phone: null, delivery_address: null }),
  ...(seesRiders(auth) ? {} : { planned_rider_name: null, rider_phone: null, handover_id: null, slip_id: null, handover_status: null, handed_at: null, due_at: null, delivered_at: null, back_at: null,
    rider_avg_minutes: null, rider_orders: null }),
});

/**
 * UI Counter 5: a filter by the rider-out or delivered time, or by Delivered, is refused without pos.rider.view: the row
 * hides those times, and a filter would give them away (security review MINOR-1).
 */
function guardRiderFilters(auth: AuthContext, filters: OrderFilters): void {
  if (filters.date_of === 'RIDER_OUT' || filters.date_of === 'DELIVERED' || filters.delivery_step === 'DELIVERED' || filters.delivery_step === 'NOT_DELIVERED') {
    requirePermission(auth, 'pos.rider.view');
  }
}

/** An empty JSON body (or none). */
const emptyBody = z.object({}).strict();

/**
 * Writes STATION_ACCESS_REFUSED for a department screen (rate-limited,
 * pos-2-contract.md 4.4 step 9). POS depends on Identity only through
 * AuthContext and this port, wired by app.ts.
 */
export type StationRefusalPort = (context: AuthContext, method: string, route: string, reason: 'OTHER_DEPARTMENT' | 'ROUTE_NOT_ALLOWED') => Promise<void>;

/**
 * POS-2 orders, day, availability and settings (docs/engineering/pos-2-contract.md
 * 6.3 – 6.10): permission first (403), then the request (400), then the
 * repository. Who may do what: 6.12.
 */
export class OrderService {
  constructor(private readonly repository: PosOrderRepository) {}

  start(context: unknown): Promise<PosStart> {
    return this.repository.start(requirePermission(context, 'pos.order.view'));
  }

  startDay(context: unknown, body: unknown): Promise<BusinessDay> {
    const auth = requirePermission(context, 'pos.day.manage');
    emptyBody.parse(body ?? {});
    return this.repository.startDay(auth);
  }

  /** POS-4 (6.10): the optional `riders_out_confirm` (the figures the dialog showed); only pos.day.close.override holders close with riders out. */
  closeDay(context: unknown, id: unknown, body: unknown): Promise<BusinessDay> {
    const auth = requirePermission(context, 'pos.day.manage');
    const dayId = idSchema.safeParse(id);
    const input = dayCloseSchema.parse(body ?? {});
    if (!dayId.success) throw new AppError(404, 'POS_BUSINESS_DAY_NOT_FOUND', 'Business day not found');
    return this.repository.closeDay(dayId.data, input, auth);
  }

  /** POS-6 7.3: GET /api/pos/days/:id/department-counts (pos.day.manage); never blocks the close. */
  departmentCounts(context: unknown, id: unknown): Promise<DepartmentCounts> {
    const auth = requirePermission(context, 'pos.day.manage');
    const dayId = idSchema.safeParse(id);
    if (!dayId.success) throw new AppError(404, 'POS_BUSINESS_DAY_NOT_FOUND', 'Business day not found');
    return this.repository.departmentCounts(dayId.data, auth);
  }

  /** Mahir 4.4 (contract 6): also pos.report.view, the day picker of the day report. */
  listDays(context: unknown, query: unknown): Promise<Page<BusinessDay>> {
    const auth = requireAnyPermission(context, ['pos.day.manage', 'pos.report.view']);
    return this.repository.listDays(daysQuerySchema.parse(query ?? {}), auth);
  }

  /** 6.5: Idempotency-Key required; the request hash covers the route and the body as sent (Mahir 1.8: without an approver's password). */
  async createOrder(context: unknown, body: unknown, keyHeader: string | string[] | undefined, counter?: CounterApproval): Promise<OrderAnswer> {
    const auth = requirePermission(context, 'pos.order.create');
    const key = idempotencyKeyOf(keyHeader);
    // Mahir 1.7 (contract 13 Q-2, PKQ-113): a Market Delivery order may be sent unpaid (replaces 1.3 D-6); its customer is
    // still required here and allowed credit in the order write; its bill is taken later on credit only.
    const input = requireDeliveryCustomer(createOrderSchema.parse(body));
    // PKQ-41 (6.4): a change of the charge in the cart needs pos.delivery.charge.edit.
    if (input.delivery_charge_change) requirePermission(auth, 'pos.delivery.charge.edit');
    // Mahir 1.11 (A9, D-10): a planned rider sent with the order needs pos.delivery.handover (the cashier assigns, PKQ-39).
    if (input.planned_rider_id !== undefined) requirePermission(auth, 'pos.delivery.handover');
    const retry = { key, hash: requestHash('CREATE', withoutApproverPassword(body)) };
    // POS-5 (5.2, O-17) and Mahir 1.8 (D-3): who may send an order discount with the order.
    // A Market Delivery customer without credit answers 409 CREDIT_NOT_ALLOWED with the customer's row: narrowed as on Pay & Send.
    return withCreditView(auth, async () => {
      const approval = await orderDiscountApproval(auth, input.discount, counter, () => this.repository.findCreateReplay(retry, auth));
      const answer = 'replay' in approval ? approval.replay : await this.repository.createOrder(withoutApprover(input), retry, auth, approval.approvedBy);
      return viewAnswer(auth, answer);
    });
  }

  addLines(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<OrderAnswer> {
    const auth = requirePermission(context, 'pos.order.create');
    const key = idempotencyKeyOf(keyHeader);
    const orderId = this.orderId(id);
    const input = addLinesSchema.parse(body);
    // POS-3 21 (MINOR-3): the order (and a CREDIT_APPROVAL_PENDING refusal) through the caller's credit view.
    return withCreditView(auth, async () => viewAnswer(auth, await this.repository.addLines(orderId, input, { key, hash: requestHash(`ADD_LINES:${orderId}`, body) }, auth)));
  }

  /** CRM-6 (contract 4, R-2): the customer of a sent dine-in order, without new items; the order through the caller's credit view, as "Add items". */
  setCustomer(context: unknown, id: unknown, body: unknown): Promise<PosOrder> {
    const auth = requirePermission(context, 'pos.order.create');
    const orderId = this.orderId(id);
    const input = orderCustomerSchema.parse(body);
    return withCreditView(auth, async () => viewOrder(auth, await this.repository.setOrderCustomer(orderId, input.customer_id, auth)));
  }

  done(context: unknown, id: unknown, body: unknown): Promise<PosOrder> {
    const auth = requirePermission(context, 'pos.order.done');
    const orderId = this.orderId(id);
    const input = doneSchema.parse(body ?? {});
    return this.repository.done(orderId, input.confirm_not_ready ?? false, auth).then(order => viewOrder(auth, order));
  }

  listOrders(context: unknown, query: unknown): Promise<Page<PosOrderRow | PosOrderListRow | DeliveryListRow>> {
    const auth = requirePermission(context, 'pos.order.view');
    const filters = ordersQuerySchema.parse(query ?? {});
    guardRiderFilters(auth, filters);
    return this.repository.listOrders(filters, auth)
      .then(page => ({ ...page, rows: page.rows.map(row => ('kitchen_step' in row ? viewDeliveryRow(auth, row) : 'rider_name' in row ? viewListRow(auth, row) : row)) }));
  }

  /** Mahir 2.3 (mahir-2-order-lists-contract.md 4): the footer totals of the filtered list (pos.order.view). */
  orderSummary(context: unknown, query: unknown): Promise<OrderListSummary> {
    const auth = requirePermission(context, 'pos.order.view');
    const filters = orderFiltersSchema.parse(query ?? {});
    guardRiderFilters(auth, filters);
    return this.repository.orderSummary(filters, auth);
  }

  /** UI Counter 5: how many of the filtered orders stand at each kitchen and delivery step (pos.order.view, as the list). */
  async deliveryCounts(context: unknown, query: unknown): Promise<DeliveryCounts> {
    const auth = requirePermission(context, 'pos.order.view');
    const filters = orderFiltersSchema.parse(query ?? {});
    guardRiderFilters(auth, filters);
    const counts = (await this.repository.deliveryCounts(filters, auth))
      ?? (Object.fromEntries([...KITCHEN_STEPS, ...DELIVERY_STEPS].map(step => [step, 0])) as DeliveryCounts);
    return seesRiders(auth) ? counts : { ...counts, DELIVERED: null, NOT_DELIVERED: null };
  }

  /**
   * Mahir 2.3: the filtered list as CSV (report-csv.ts), with pos.order.view and the day report CSV's pos.report.view (both, Mahir 4.4 6); more
   * than ORDER_EXPORT_MAX_ROWS orders -> 400 ORDER_EXPORT_TOO_LARGE (narrow the filters).
   */
  async exportOrders(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const auth = requireAllPermissions(context, ['pos.order.view', 'pos.report.view']);
    const filters = orderFiltersSchema.parse(query ?? {});
    guardRiderFilters(auth, filters);
    const rows = await this.repository.exportOrders(filters, ORDER_EXPORT_MAX_ROWS, auth);
    if (rows.length > ORDER_EXPORT_MAX_ROWS) {
      throw new AppError(400, 'ORDER_EXPORT_TOO_LARGE', `At most ${ORDER_EXPORT_MAX_ROWS} orders in one file; narrow the dates or filters`,
        { max_rows: ORDER_EXPORT_MAX_ROWS });
    }
    return { filename: 'orders.csv', body: ordersCsv(rows.map(row => viewListRow(auth, row)), seesCredit(auth)) };
  }

  /** Mahir 2.2: whole-order and line cancellations of a day or a time range (pos.order.view). */
  listCancellations(context: unknown, query: unknown): Promise<Page<OrderCancellationRow>> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.listCancellations(cancellationsQuerySchema.parse(query ?? {}), auth);
  }

  /**
   * Mahir parity 2.4: Item history (pos.order.view, read only). Rider, credit and approval details as the existing
   * reads show them (domain/order-history.ts).
   */
  async orderHistory(context: unknown, id: unknown, query: unknown): Promise<OrderHistory> {
    const auth = requirePermission(context, 'pos.order.view');
    const orderId = this.orderId(id);
    emptyBody.parse(query ?? {});
    const history = await this.repository.orderHistory(orderId, auth);
    if (!history) throw new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found');
    const viewer = { seesRiders: seesRiders(auth), seesCredit: seesCredit(auth), userId: auth.userId, can: (code: string) => hasPermission(auth, code) };
    return { order_id: orderId, order_number: history.order_number, events: history.events.map(row => viewHistoryEvent(row, viewer)), server_time: history.server_time };
  }

  getOrder(context: unknown, id: unknown): Promise<PosOrder> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.getOrder(this.orderId(id), auth).then(order => viewOrder(auth, order));
  }

  setAvailability(context: unknown, id: unknown, body: unknown): Promise<Versioned<MenuItemRow>> {
    const auth = requirePermission(context, 'menu.availability');
    const itemId = idSchema.safeParse(id);
    const input = availabilitySchema.parse(body);
    if (!itemId.success) throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item or deal not found');
    return this.repository.setAvailability(itemId.data, input.available, auth);
  }

  getSettings(context: unknown): Promise<OrderSettings> {
    return this.repository.getSettings(requirePermission(context, 'pos.setup'));
  }

  updateSettings(context: unknown, body: unknown): Promise<OrderSettings> {
    const auth = requirePermission(context, 'pos.setup');
    return this.repository.updateSettings(settingsSchema.parse(body), auth);
  }

  /** A malformed id is just an unknown order (404, like another branch's). */
  private orderId(id: unknown): string {
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) throw new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found');
    return parsed.data;
  }
}

/** 10 Ready / take-back calls per second per session (4.4, security review MINOR 6). */
export const KDS_WRITES_PER_SECOND = 10;

/**
 * Department screens (6.11). A STATION caller only ever reads or changes
 * tickets of its own department: another department's ticket answers 404
 * KDS_TICKET_NOT_FOUND (the same as an unknown id) and is logged
 * (OTHER_DEPARTMENT); a board of another department answers 403
 * STATION_NOT_ALLOWED and is logged.
 */
export class KdsService {
  private readonly writes = new SlidingWindowLimiter(KDS_WRITES_PER_SECOND, 1000);

  constructor(private readonly repository: PosOrderRepository, private readonly refused: StationRefusalPort) {}

  /** The department a STATION is limited to; null for other roles. A STATION without one fails closed. */
  private scopeOf(auth: AuthContext): string | null {
    if (auth.role !== 'STATION') return null;
    if (!auth.posDepartmentId) throw new AppError(403, 'STATION_NOT_ALLOWED', 'A department screen cannot do this');
    return auth.posDepartmentId;
  }

  async board(context: unknown, query: unknown): Promise<KdsBoard> {
    const auth = requirePermission(context, 'kds.ticket.view');
    const input = boardQuerySchema.parse(query ?? {});
    const scope = this.scopeOf(auth);
    if (scope !== null && input.department_id !== undefined && input.department_id !== scope) {
      await this.refused(auth, 'GET', '/api/kds/board', 'OTHER_DEPARTMENT');
      throw new AppError(403, 'STATION_NOT_ALLOWED', 'A department screen sees only its own department');
    }
    return this.repository.board(input.department_id ?? null, scope, auth);
  }

  async ticket(context: unknown, id: unknown): Promise<KdsTicket> {
    const auth = requirePermission(context, 'kds.ticket.view');
    return this.inScope(auth, 'GET', '/api/kds/tickets/:id', id, ticketId => this.repository.ticket(ticketId, this.scopeOf(auth), auth));
  }

  async mark(action: 'READY' | 'RECALL', context: unknown, id: unknown, body: unknown): Promise<KdsTicket> {
    const auth = requirePermission(requireAuthenticated(context), 'kds.ticket.ready');
    if (!this.writes.hit(auth.sessionId ?? `user:${auth.userId}`)) {
      throw new AppError(429, 'KDS_RATE_LIMITED', 'Too many Ready taps in one second; try again');
    }
    const input = lineIdsSchema.parse(body ?? {});
    const route = action === 'READY' ? '/api/kds/tickets/:id/ready' : '/api/kds/tickets/:id/recall';
    return this.inScope(auth, 'POST', route, id, ticketId => this.repository.markLines(action, ticketId, input.line_ids, this.scopeOf(auth), auth));
  }

  /** POS-5 (6.8): "Seen" on the cancellations of a ticket (kds.ticket.ready; a STATION: its own department). */
  async ackCancel(context: unknown, id: unknown, body: unknown): Promise<{ ticket: KdsTicket | null }> {
    const auth = requirePermission(requireAuthenticated(context), 'kds.ticket.ready');
    emptyBodySchema.parse(body ?? {});
    return this.inScope(auth, 'POST', '/api/kds/tickets/:id/ack-cancel', id, ticketId => this.repository.ackCancel(ticketId, this.scopeOf(auth), auth));
  }

  /** POS-5 (6.13): "Use spare" (kds.ticket.ready; a STATION: its own department, else 404 SPARE_NOT_FOUND, logged). */
  async useSpare(context: unknown, id: unknown, body: unknown): Promise<{ ticket: KdsTicket; spare: Spare }> {
    const auth = requirePermission(requireAuthenticated(context), 'kds.ticket.ready');
    if (!this.writes.hit(auth.sessionId ?? `user:${auth.userId}`)) {
      throw new AppError(429, 'KDS_RATE_LIMITED', 'Too many Ready taps in one second; try again');
    }
    const spareId = idSchema.safeParse(id);
    if (!spareId.success) throw new AppError(404, 'SPARE_NOT_FOUND', 'Spare not found');
    const input = useSpareSchema.parse(body ?? {});
    try {
      return await this.repository.useSpare(spareId.data, input.line_id, this.scopeOf(auth), auth);
    } catch (error) {
      if (!(error instanceof TicketOutOfScope)) throw error;
      await this.refused(auth, 'POST', '/api/kds/spares/:id/use', 'OTHER_DEPARTMENT');
      throw new AppError(404, 'SPARE_NOT_FOUND', 'Spare not found');
    }
  }

  private async inScope<T>(auth: AuthContext, method: string, route: string, id: unknown, work: (ticketId: string) => Promise<T>): Promise<T> {
    const ticketId = idSchema.safeParse(id);
    if (!ticketId.success) throw new AppError(404, 'KDS_TICKET_NOT_FOUND', 'Ticket not found');
    try {
      return await work(ticketId.data);
    } catch (error) {
      if (!(error instanceof TicketOutOfScope)) throw error;
      await this.refused(auth, method, route, 'OTHER_DEPARTMENT');
      throw new AppError(404, 'KDS_TICKET_NOT_FOUND', 'Ticket not found');
    }
  }
}
