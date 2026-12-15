/**
 * POS-2 answer shapes (docs/engineering/pos-2-contract.md 6.2, the contract;
 * the frontend copies them into src/features/pos/types.ts and
 * src/features/kitchen-screen/types.ts). Times are ISO strings (UTC, with
 * microseconds); money is a decimal string; live_version a decimal string.
 */
import type { BillSettings, CreditRequest, CreditRequestRef, PaymentMethod, ShiftSummary } from './pay-types.js';
import type { DeliveryArea, DeliveryChargeChange, RiderHandoverBrief, RiderHandoverRef, RiderRow, RidersCarried } from './rider-types.js';
import type {
  ActionMode, ApprovalKind, ApprovalRequest, ApprovalRequestRef, Cancellation, Discount, OrderFigures, RefundBrief, Spare, UnpaidBillPrinted,
} from './approval-types.js';

export type Money = string;
export type OrderType = 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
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
  items_total: Money; created_at: string; ready_at: string | null; done_at: string | null;
  /** POS-3 (pos-3-contract.md 11): the only payment field on the board row. */
  payment_state: PaymentState;
  /** POS-4 (11.1): the rider of the order's hand-over (OUT or SETTLED), else null. */
  rider_id: string | null;
  /** POS-5 (10.1): the kind of the order's PENDING approval request, else null. */
  pending_approval: ApprovalKind | null;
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
export interface PosOrder extends PosOrderRow {
  pos_table_id: string | null; pos_counter_id: string; customer_phone: string | null; delivery_address: string | null;
  taken_by: string; taken_by_name: string; done_by_name: string | null; last_batch_no: number;
  /** POS-5 (6.2): each line with what is cancelled and left. */
  lines: (OrderLine & { cancelled_quantity: number; left_quantity: number })[];
  tickets: OrderTicket[];
  /** POS-3 (pos-3-contract.md 6.2): the bill summary, and the PENDING credit request (else the newest). */
  bill: { id: string; bill_number: number; total: Money; paid_at: string } | null;
  /** The full request, or only `{ id, request_number, status }` for a caller without `customer.view` (MINOR-3). */
  credit_request: CreditRequest | CreditRequestRef | null;
  /** POS-4 (6.2): the delivery area, the area's charge the order took, the charge now, its changes (PKQ-41), the hand-over. */
  delivery_area: { id: string; name: string; name_ur: string | null } | null;
  area_delivery_charge: Money;
  delivery_charge: Money;
  delivery_charge_changes: DeliveryChargeChange[];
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
}
export interface KdsTicket {
  id: string; order_id: string; order_number: number; token_no: number | null; order_type: OrderType;
  table_name: string | null; department_id: string; department_name: string; batch_no: number;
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

export interface PosStart {
  server_time: string;
  day: BusinessDay | null;
  /** POS-3 (pos-3-contract.md 6.3): each counter with its open shift's cashier. */
  counters: { id: string; name: string; open_shift: { cashier_name: string } | null }[];
  tables: { id: string; name: string }[];
  late_after_minutes: number;
  board: { in_kitchen: PosOrderRow[]; ready: PosOrderRow[]; truncated: boolean };
  /** POS-3 (6.3): the caller's OPEN shift (no figures), active methods, bill settings, unpaid orders of the open day. */
  my_shift: ShiftSummary | null;
  payment_methods: PaymentMethod[];
  bill_settings: BillSettings;
  unpaid_count: number;
  /** POS-4 (6.3): active delivery areas (sort order); riders only for a holder of pos.rider.view (key absent otherwise). */
  delivery_areas: DeliveryArea[];
  riders?: RiderRow[];
  /** POS-5 (6.3): PENDING requests the caller may decide; what the caller does (direct, request or nothing). */
  pending_approvals: number;
  can: { discount: ActionMode; cancel: ActionMode; refund: ActionMode };
}

