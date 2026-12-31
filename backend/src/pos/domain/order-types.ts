/**
 * POS-2 answer shapes (docs/engineering/pos-2-contract.md 6.2, the contract;
 * the frontend copies them into src/features/pos/types.ts and
 * src/features/kitchen-screen/types.ts). Times are ISO strings (UTC, with
 * microseconds); money is a decimal string; live_version a decimal string.
 */
import { AppError } from '../../errors.js';
import type { ReadBillSettings, CreditRequest, CreditRequestRef, PaymentMethod, ShiftSummary } from './pay-types.js';
import type { DeliveryArea, DeliveryChargeChange, DeliveryCorrection, RiderHandoverBrief, RiderHandoverRef, RiderRow, RidersCarried } from './rider-types.js';
import type {
  ActionMode, ApprovalKind, ApprovalRequest, ApprovalRequestRef, Cancellation, Discount, OrderFigures, RefundBrief, Spare, UnpaidBillPrinted,
} from './approval-types.js';

export type Money = string;

/**
 * Mahir parity 1.3 (docs/engineering/mahir-1.3-order-types-contract.md 4): the ONE list of order types of the
 * backend, and the one answer to "is this a delivery?" (the database's pos_order_delivery_like). Every schema,
 * live shape, report row and check takes them from here.
 */
export const ORDER_TYPES = ['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE'] as const;
export type OrderType = typeof ORDER_TYPES[number];
/** Delivery-like: customer, address, area and charge, rider hand-over (PKQ-104: Market Delivery works like Delivery). */
export const DELIVERY_LIKE_TYPES: readonly OrderType[] = ['DELIVERY', 'MARKET_DELIVERY'];
export const isDeliveryLike = (type: OrderType | string): boolean => (DELIVERY_LIKE_TYPES as readonly string[]).includes(type);

/**
 * PKQ-104 (contract 6.1, 6.2, 7.1): a Market Delivery bill goes to the order's own customer's credit only. With the
 * existing rules (parts add up to the bill, at most one CREDIT part) "every part is CREDIT for the order's customer, at
 * most one part" is exactly one CREDIT part of the whole bill (none only for a bill of 0). Pure; other types pass.
 * Called by Pay & Send (before the order insert) and by pay later; the database guard pos_guard_market_delivery_credit
 * is the backstop. A rejected over-limit approval does not open cash / card (Q-1 default): this is the one place.
 */
export function assertMarketDeliveryPlan(
  order: { order_type: OrderType; customer_id?: string | null | undefined },
  parts: readonly { method: { kind: string }; customer_id: string | null }[],
): void {
  if (order.order_type !== 'MARKET_DELIVERY') return;
  if (parts.length <= 1 && parts.every(part => part.method.kind === 'CREDIT' && part.customer_id === (order.customer_id ?? null))) return;
  throw new AppError(422, 'MARKET_DELIVERY_CREDIT_ONLY', "A Market Delivery bill goes to the customer's credit only: one credit part of the whole bill, for the order's customer");
}
export type KitchenStatus = 'IN_KITCHEN' | 'READY' | 'DONE';
export type LineStatus = 'NEW' | 'READY' | 'CANCELLED';
/** POS-5 (pos-5-contract.md 10.2): a ticket whose lines are all cancelled is CANCELLED. */
export type TicketStatus = 'NEW' | 'READY' | 'CANCELLED';
/** POS-3 (pos-3-contract.md 6.2, 11); POS-4 (pos-4-contract.md 6.2): WITH_RIDER = unpaid and OUT with a rider. */
/** POS-5 (10.1): + CANCELLED (cancelled whole), WRITTEN_OFF (its hand-over written off). */
export type PaymentState = 'UNPAID' | 'APPROVAL_PENDING' | 'WITH_RIDER' | 'PAID' | 'CANCELLED' | 'WRITTEN_OFF';

export interface BusinessDay {
  id: string; business_date: string;
  status: 'OPEN' | 'CLOSED'; last_token: number;
  opened_by_name: string; opened_at: string; closed_by_name: string | null; closed_at: string | null;
  order_count: number; open_order_count: number;
  /** POS-4 (6.10): what was carried over when the day was closed with riders out; null otherwise. */
  riders_carried: RidersCarried | null;
}

/** The POS board row = the POS_ORDER live fields (strict schema; nothing else). */
export interface PosOrderRow {
  id: string; order_number: number; business_day_id: string; token_no: number | null; order_type: OrderType;
  table_name: string | null; customer_name: string | null; counter_name: string;
  kitchen_status: KitchenStatus; tickets_total: number; tickets_ready: number;
  /** The items after cancellations; before discount, tax and delivery charge. */
  items_total: Money;
  /** What the bill says (paid), the rider's amount (OUT unpaid), else what the bill would be now (= figures.bill_total). */
  grand_total: Money;
  created_at: string; ready_at: string | null; done_at: string | null;
  /** POS-3 (pos-3-contract.md 11): the only payment state field on the board row. */
  payment_state: PaymentState;
  /** POS-4 (11.1): the rider of the order's hand-over (OUT or SETTLED), else null. */
  rider_id: string | null;
  /** POS-5 (10.1): the kind of the order's PENDING approval request, else null. */
  pending_approval: ApprovalKind | null;
  /** Mahir 1.3 (6.4): the Reference / Token / Car no. sent with the order (fixed), else null. */
  order_reference: string | null;
  /** Mahir 1.3 (6.1, 7.3): the order's customer record (1.2), else null; the pay-later dialog reads the customer by it. */
  customer_id: string | null;
  /** Mahir 1.4 (5.4): a dine-in order's waiter (id and name now) and covers, else null. */
  waiter_id: string | null; waiter_name: string | null; covers: number | null;
  /** Mahir 1.11 (D-10, PKQ-151 (b)): the planned rider ("Rider tay") of a delivery order, else null; no name, no money. */
  planned_rider_id: string | null;
  live_version: string;
}

export interface OrderLineAddon { addon_id: string; name: string; name_ur: string | null; unit_price: Money }
export interface OrderLine {
  id: string; batch_no: number; line_no: number; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; parent_line_id: string | null;
  menu_item_id: string; menu_item_size_id: string; deal_part_id: string | null;
  department_id: string | null; ticket_id: string | null;
  item_name: string; item_name_ur: string | null; size_name: string; size_name_ur: string | null; part_label: string | null;
  quantity: number; unit_price: Money; addons_unit_total: Money; line_total: Money; addons: OrderLineAddon[];
  instruction: string | null; status: LineStatus | null; ready_at: string | null; ready_by_name: string | null;
}
export interface OrderTicket {
  id: string; department_id: string; department_name: string; batch_no: number; status: TicketStatus;
  created_at: string; ready_at: string | null; ready_by_name: string | null; live_version: string;
}
/**
 * Mahir parity 2.3 (docs/engineering/mahir-2-order-lists-contract.md 4): a row of the order lists (`view=full`): the
 * board row plus the Done-orders columns. Money as the order detail's figures: the bill's when paid, the rider
 * hand-over's while OUT unpaid, else the order's money now. `paid` = the bill total; `due` = grand_total of an order
 * not paid, not cancelled and not written off, else "0.00".
 */
export interface PosOrderListRow extends PosOrderRow {
  pos_table_id: string | null;
  placed_by: string; placed_by_name: string;
  bill_id: string | null; bill_number: number | null; paid_at: string | null; shift_id: string | null;
  received_by: string | null; received_by_name: string | null;
  /** The bill's payment method names in part order ([] before payment). */
  payment_methods: string[];
  /** Null without pos.rider.view (the rider_id stays, as on the board row). */
  rider_name: string | null;
  delivery_area_id: string | null; area_name: string | null; area_name_ur: string | null;
  subtotal: Money; cancelled_total: Money; discount_total: Money; tax_amount: Money; delivery_charge: Money;
  paid: Money; due: Money;
  /** Mahir 11.3: `due` when it is paid digitally (two rates; else null); the bill's number as printed. */
  digital_total: Money | null; bill_label: string | null;
}

/**
 * UI Counter 5 (docs/engineering/ui-counter-5-delivery-table-contract.md 3): where a delivery order stands, all from
 * existing records. Kitchen: SERVED = left the kitchen (Done), READY, ITEM_UPDATE = items added later still to make,
 * PARTIAL = some departments ready, PROCESSING = none ready yet.
 */
export const KITCHEN_STEPS = ['PROCESSING', 'PARTIAL', 'ITEM_UPDATE', 'READY', 'SERVED'] as const;
export type KitchenStep = (typeof KITCHEN_STEPS)[number];
/** The delivery chips; they overlap (an order handed over and delivered is under both). ENTERED = the rider's receipt. */
export const DELIVERY_STEPS = ['AWAITING_RIDER', 'RIDER_ASSIGNED', 'NOT_HANDED_OVER', 'HANDED_OVER', 'NOT_DELIVERED', 'DELIVERED', 'NOT_ENTERED',
  'ENTERED', 'PAID'] as const;
export type DeliveryStep = (typeof DELIVERY_STEPS)[number];
/** Which time `from` / `to` are of: the order (default), rider out, delivered, paid. */
export const DATE_KINDS = ['ORDER', 'RIDER_OUT', 'DELIVERED', 'PAID'] as const;

/** A row of the Delivery orders table (`view=delivery`). The rider fields and times are null without pos.rider.view, phone and address without customer.view. */
export interface DeliveryListRow extends PosOrderListRow {
  customer_phone: string | null; delivery_address: string | null;
  kitchen_step: KitchenStep;
  planned_rider_name: string | null; rider_phone: string | null;
  handover_id: string | null; slip_id: string | null; handover_status: string | null;
  handed_at: string | null; due_at: string | null; delivered_at: string | null; back_at: string | null;
  /** The target: the hand-over's return minutes, before it the area's. */
  target_minutes: number | null;
  /** The rider's (or the planned rider's) average minutes per order (out to back) and his orders back, on the order's business day. */
  rider_avg_minutes: number | null; rider_orders: number | null;
}
/** How many of the filtered orders stand at each step (DELIVERED / NOT_DELIVERED null without pos.rider.view; kitchen_step / delivery_step themselves left out of the filter). */
export type DeliveryCounts = Record<KitchenStep | DeliveryStep, number | null>;

/** Mahir 2.3: the footer of a filtered list (every matching order, not one page). */
export interface OrderListSummary {
  count: number;
  subtotal: Money; cancelled_total: Money; discount_total: Money; tax_amount: Money; delivery_charge: Money; grand_total: Money;
  paid: Money; due: Money;
}

/** Mahir 2.2: one cancellation (whole order or lines) with its order; each line with the state of its spare. */
export interface OrderCancellationRow extends Omit<Cancellation, 'lines'> {
  order_id: string; order_number: number; order_type: OrderType; token_no: number | null; order_reference: string | null;
  business_day_id: string;
  lines: (Cancellation['lines'][number] & { spare_state: 'OPEN' | 'USED' | 'WASTED' | 'NONE' })[];
}

export interface PosOrder extends PosOrderRow {
  pos_table_id: string | null; pos_counter_id: string; customer_phone: string | null; delivery_address: string | null;
  /** Mahir 1.5 (5.3, D-6 – D-8): the order's kitchen and bill remarks (set at send, never changed), else null. */
  kitchen_remark: string | null; bill_remark: string | null;
  /** CRM-6 (R-3, R-4): the customer's allergy as the order keeps it (written by the database only), else null. Order detail only. */
  customer_allergy: string | null;
  taken_by: string; taken_by_name: string; done_by_name: string | null; last_batch_no: number;
  /** POS-5 (6.2): each line with what is cancelled and left. */
  lines: (OrderLine & { cancelled_quantity: number; left_quantity: number })[];
  tickets: OrderTicket[];
  /** POS-3 (pos-3-contract.md 6.2): the bill summary, and the PENDING credit request (else the newest). */
  bill: { id: string; bill_number: number; bill_label: string; total: Money; paid_at: string } | null;
  /** The full request, or only `{ id, request_number, status }` for a caller without `customer.view` (MINOR-3). */
  credit_request: CreditRequest | CreditRequestRef | null;
  /** POS-4 (6.2): the delivery area, the area's charge the order took, the charge now, its changes (PKQ-41), the hand-over. */
  delivery_area: { id: string; name: string; name_ur: string | null } | null;
  area_delivery_charge: Money;
  delivery_charge: Money;
  delivery_charge_changes: DeliveryChargeChange[];
  /** Mahir 1.11 (D-11, B6): the area / address corrections after send (oldest first). */
  delivery_corrections: DeliveryCorrection[];
  /** The brief, or only `{ rider_id, status }` for a caller without `pos.rider.view` (review fix MINOR-1, 22). */
  rider_handover: RiderHandoverBrief | RiderHandoverRef | null;
  /** POS-5 (6.2): the figures now; discounts, cancellations, refunds (oldest first); the PENDING request, else the newest. */
  figures: OrderFigures;
  discounts: Discount[];
  cancellations: Cancellation[];
  refunds: RefundBrief[];
  approval_request: ApprovalRequest | ApprovalRequestRef | null;
  /** POS-5 (pos-5-contract.md 20 b): the newest unpaid-bill print of the order (M-3), REST only (not on the POS_ORDER live row). */
  unpaid_bill_printed: UnpaidBillPrinted | null;
}
/** A PosOrder as read from the database, before the caller's view (MINOR-3) is applied. */
export type PosOrderFull = PosOrder & { credit_request: CreditRequest | null; rider_handover: RiderHandoverBrief | null; approval_request: ApprovalRequest | null };

/** Department screen: the KDS_TICKET live fields (strict). No price, no customer name, phone or address. */
export interface KdsTicketLine {
  id: string; kind: 'ITEM' | 'DEAL_PART';
  item_name: string; item_name_ur: string | null; size_name: string; size_name_ur: string | null; quantity: number;
  deal_name: string | null; deal_name_ur: string | null; part_label: string | null;
  addons: { name: string; name_ur: string | null }[];
  instruction: string | null; status: LineStatus;
  /** POS-5 (10.2): how much of the line is cancelled (0 when none). */
  cancelled_quantity: number;
  /** POS-5 (6.2, 14.5): an OPEN spare of the line's size ("Use spare"), made Ready from a spare, take-back allowed (5.3). */
  spare_available: string | null;
  from_spare: boolean;
  takeback_allowed: boolean;
  /** The item's own preparation time now, from the menu; null = the general limit (item-preparation-time-contract.md 4). */
  prep_minutes: number | null;
}
export interface KdsTicket {
  id: string; order_id: string; order_number: number; token_no: number | null; order_type: OrderType;
  /** Mahir 1.3 (6.4): the order's Reference / Token / Car no., else null. */
  order_reference: string | null;
  table_name: string | null;
  /** Mahir 1.4 (5.4): a dine-in order's waiter name and covers, else null. */
  waiter_name: string | null; covers: number | null;
  /** Mahir 1.5 (5.3, D-6): the order's kitchen remark, else null (never the bill remark). */
  kitchen_remark: string | null;
  /** Mahir 2.1 (PKQ-107): the order's customer name (null for dine-in) and the name of the user who took the order. */
  customer_name: string | null; taken_by_name: string;
  /** CRM-6 (R-4): the allergy the order keeps (at most 100 characters), else null. No phone, address or preference. */
  customer_allergy: string | null;
  department_id: string; department_name: string; batch_no: number;
  status: TicketStatus; order_done: boolean; sent_at: string; ready_at: string | null;
  /** POS-5 (10.2): an unseen cancellation on one of its lines. */
  cancel_alert: boolean;
  lines: KdsTicketLine[] | null;
  lines_omitted?: true;
  live_version: string;
}

export interface KdsBoard {
  server_time: string; late_after_minutes: number;
  department: { id: string; name: string } | null;
  departments: { id: string; name: string }[];
  day: { id: string; business_date: string; status: 'OPEN' | 'CLOSED' } | null;
  open: KdsTicket[];
  recent_ready: KdsTicket[];
  truncated: boolean;
  /** POS-5 (6.13): the department's OPEN spares, oldest first (a STATION: its own). */
  spares: Spare[];
}

/** POS-2 (6.10) + Mahir 1.3 (6.3): the branch's order settings (PATCH /api/pos/settings answer). */
/** `delivery_limit_minutes`: Mahir 8.5 (T-5), written to the door. */
export interface OrderSettings { late_after_minutes: number; car_service_enabled: boolean; delivery_limit_minutes: number }
/**
 * What a branch has before its first setting is saved: the start values of the pos_setting columns (migrations
 * 202612130010 and 202612310690; owner PKQ-229: kitchen 15, delivery 40). The limits themselves are settings.
 */
export const SETTINGS_AT_START: OrderSettings = { late_after_minutes: 15, car_service_enabled: false, delivery_limit_minutes: 40 };

export interface PosStart {
  server_time: string;
  day: BusinessDay | null;
  /** POS-3 (pos-3-contract.md 6.3): each counter with its open shift's cashier. */
  counters: { id: string; name: string; open_shift: { cashier_name: string } | null }[];
  /** Mahir 9.2 (H-5): `default_waiter_id` = the only active waiter of the table's hall, else null. */
  tables: { id: string; name: string; default_waiter_id: string | null }[];
  /** Mahir 1.4 (5.1): the branch's active waiters (sort order), as the tables. */
  waiters: { id: string; name: string }[];
  /** Mahir 1.5 (5.1): the branch's active ready notes (sort order), as the tables. */
  ready_notes: { id: string; name: string; name_ur: string | null }[];
  late_after_minutes: number;
  /** Mahir 1.3 (6.3, D-8): the branch's Car Service switch (no setting row = false). */
  car_service_enabled: boolean;
  board: { in_kitchen: PosOrderRow[]; ready: PosOrderRow[]; truncated: boolean };
  /** POS-3 (6.3): the caller's OPEN shift (no figures), active methods, bill settings, unpaid orders of the open day. */
  my_shift: ShiftSummary | null;
  payment_methods: PaymentMethod[];
  bill_settings: ReadBillSettings;
  unpaid_count: number;
  /** POS-4 (6.3): active delivery areas (sort order); riders only for a holder of pos.rider.view (key absent otherwise). */
  delivery_areas: DeliveryArea[];
  riders?: RiderRow[];
  /** POS-5 (6.3): PENDING requests the caller may decide; what the caller does (direct, request or nothing). */
  pending_approvals: number;
  can: { discount: ActionMode; cancel: ActionMode; refund: ActionMode };
}

