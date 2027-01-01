/**
 * POS-4 answer shapes (docs/engineering/pos-4-contract.md 6.2, the contract;
 * the frontend copies them into src/features/pos/types.ts). Money is a decimal
 * string; times are ISO strings (UTC, microseconds), as POS-2 / POS-3.
 */
import type { Money, OrderType, PosOrderRow } from './order-types.js';
import type { MethodKind, TaxSetting } from './pay-types.js';

/** PKQ-41: one change of an order's delivery charge. */
export interface DeliveryChargeChange {
  change_no: number; old_charge: Money; new_charge: Money; reason: string; changed_by_name: string; changed_at: string;
}

/** Mahir 1.11 (D-11, contract 5): one area / address correction of an order after send. */
export interface DeliveryCorrection {
  id: string; correction_no: number;
  old_area_id: string; old_area_name: string; new_area_id: string; new_area_name: string;
  old_area_charge: Money; new_area_charge: Money; old_delivery_charge: Money;
  old_address: string; new_address: string; reason: string;
  corrected_by: string; corrected_by_name: string; corrected_at: string;
}

/** Mahir 1.11 (B5): a hand-over candidate = the board row + the area, address and charge now (the plan is on the row). */
export interface HandoverCandidate extends PosOrderRow {
  delivery_area_id: string | null; delivery_area_name: string | null; delivery_address: string | null; delivery_charge: Money;
  /** Mahir 11.3: `grand_total` when paid digitally; null with one rate or when paid. */
  digital_total: Money | null;
}

export interface DeliveryArea {
  id: string; name: string; name_ur: string | null; delivery_charge: Money; return_minutes: number; sort_order: number; active: boolean;
}
export interface Rider { id: string; name: string; phone: string; note: string | null; active: boolean }

/** The POS_RIDER live row (11.2) and the outstanding list row. */
export interface RiderRow extends Rider {
  out_orders: number; orders_due: Money; change_out: Money; outstanding: Money;
  /** `next_due_at`: of the orders he is away with (UI Counter 8), so he is never late once back. */
  oldest_handed_at: string | null; next_due_at: string | null;
  /** UI Counter 8: his OUT orders without a return and since when; `returned_at`: his last return while he still has OUT orders and is not away. */
  away_orders: number; away_since: string | null; returned_at: string | null;
  /** POS-5 (PKQ-70): owes from write-offs ("0.00" when none); not in the POS_RIDER live row (10.3: unchanged shape). */
  debt: Money;
  live_version: string;
}

export interface RiderHandover {
  id: string; slip_id: string; slip_number: number; rider_id: string; rider_name: string;
  order_id: string; order_number: number; token_no: number | null;
  customer_name: string; customer_phone: string; delivery_address: string;
  area: { id: string; name: string; name_ur: string | null }; return_minutes: number;
  handed_at: string; due_at: string; handed_by_name: string;
  paid_before: boolean;
  subtotal: Money | null; delivery_charge: Money | null; tax: (TaxSetting & { amount: Money }) | null; amount_due: Money;
  /** Mahir 11.3: what the order comes to when the customer pays digitally; null with one rate. He owes `amount_due`, the cash total. */
  digital_total: Money | null;
  /** POS-5 (6.9): + CANCELLED (its order cancelled whole), WRITTEN_OFF (a write-off). */
  status: 'OUT' | 'SETTLED' | 'CANCELLED' | 'WRITTEN_OFF' | 'DUE'; settled_at: string | null;
  business_date: string;
  receipt: { id: string; receipt_number: number; received_by_name: string; counter_name: string } | null;
  /** Mahir parity 2.8 (owner answer 4): when the rider delivered the order and who marked it; null until then. Changes no money. */
  delivered_at: string | null; delivered_by_name: string | null;
  /** UI Counter 8: when the rider came back with it still unpaid ("Rider wapas") and who wrote it; null: then `settled_at` is his return. */
  returned_at: string | null; returned_by_name: string | null;
}
/** Review MINOR-3: no customer phone or address (409 bodies, day-close blockers, history, PosOrder.rider_handover). */
export type RiderHandoverBrief = Omit<RiderHandover, 'customer_phone' | 'delivery_address'>;
/** Review fix MINOR-1 (22): `PosOrder.rider_handover` for a caller without `pos.rider.view` (no rider name, no amounts). */
export type RiderHandoverRef = Pick<RiderHandoverBrief, 'rider_id' | 'status'>;

export interface ChangeOut { slip_id: string; slip_number: number; amount: Money; handed_at: string; handed_by_name: string; counter_name: string }
export interface RiderOutstanding { rider: RiderRow; handovers: RiderHandover[]; change: ChangeOut[]; server_time: string }

export interface RiderSlip {
  id: string; slip_number: number; business_day_id: string;
  rider: { id: string; name: string; phone: string };
  handed_by_name: string; counter_name: string | null;
  handed_at: string; change_amount: Money; change_back: { receipt_number: number; at: string } | null;
  handovers: RiderHandover[]; orders_due: Money; bring_back: Money; due_by: string;
}

export interface RiderReceiptLine {
  handover_id: string; order_number: number; token_no: number | null; customer_name: string; area_name: string;
  paid_before: boolean; amount: Money; method_name: string | null; method_kind: Exclude<MethodKind, 'CREDIT'> | null;
  reference: string | null; bill_number: number | null;
  /** Mahir 11.3: what was received for it (the bill's total); `amount` stays the slip's amount; the bill's number as printed. */
  received: Money; bill_label: string | null;
}
export interface RiderReceipt {
  id: string; receipt_number: number; rider: { id: string; name: string; phone: string };
  received_by_name: string; counter_name: string; shift_id: string; created_at: string;
  lines: RiderReceiptLine[];
  change_back: { slip_number: number; amount: Money }[];
  orders_total: Money; change_total: Money; cash_total: Money; non_cash_total: Money; note: string | null;
}

/** What the closer confirms (6.10); `out_digest`: build note MINOR-2 (19). */
export interface RidersOutConfirm { handovers: number; orders_due: Money; change_slips: number; change_out: Money; out_digest: string }

/** POS-3 DayCloseBlockers + riders out (6.10). */
export interface RidersOut {
  count: number;
  handovers: RiderHandoverBrief[];
  change: (ChangeOut & { rider_name: string })[];
  riders: { rider_id: string; name: string; out_orders: number; orders_due: Money; change_out: Money; outstanding: Money }[];
  /** `null` for a caller without `pos.rider.view` (review fix MINOR-1, 22): the lists are empty too, only `count` stays. */
  confirm: RidersOutConfirm | null;
  /** The caller holds `pos.day.close.override` and `pos.rider.view` (without the view there is nothing to confirm, 22). */
  can_close_with_riders_out: boolean;
}

/** A day closed with riders out (6.10): on the close answer and on GET /api/pos/days. */
export interface RidersCarried { handovers: number; orders_due: Money; change_slips: number; change_out: Money; confirmed_by_name: string }

/* ---------- Mahir parity 2.8: the Dispatcher (docs/engineering/mahir-2-order-lists-contract.md, slice 2.8) ---------- */

/**
 * One hand-over on the Dispatcher. Times are ISO strings; minutes are whole minutes (rounded down). The customer's
 * name, phone and address are null for a caller without `customer.view`.
 * - `back_at`: his written return (UI Counter 8), else his receipt.
 * - `late_minutes`: back: minutes past `due_at` at `back_at` (0 when not late); OUT and not back: minutes past it now; else null.
 * - `round_trip_minutes`: rider out (`handed_at`) to rider back (`back_at`); null until then.
 * - `delivery_minutes`: `handed_at` to `delivered_at`; null until Delivered.
 * - `amount`: what the order is worth to the rider: the hand-over's amount to collect, or (paid before) the bill total.
 * - `to_collect`: cash the rider still brings for it (OUT, not paid before), else "0.00".
 * - `credit_amount`: the CREDIT part of the order's bill (Market Delivery on credit), else "0.00".
 * - `carried`: handed over on an earlier business day and still OUT (PKQ-43).
 */
export interface DispatcherOrder {
  handover_id: string; slip_id: string; slip_number: number; order_id: string; order_number: number; token_no: number | null;
  order_type: OrderType;
  customer_name: string | null; customer_phone: string | null; delivery_address: string | null;
  area: { id: string; name: string; name_ur: string | null };
  placed_at: string; ready_at: string | null; handed_at: string; delivered_at: string | null; delivered_by_name: string | null;
  due_at: string; back_at: string | null; closed_at: string | null;
  status: RiderHandover['status']; late: boolean; late_minutes: number | null; round_trip_minutes: number | null; delivery_minutes: number | null;
  paid_before: boolean; amount: Money; to_collect: Money; credit_amount: Money; carried: boolean;
}

/**
 * One rider on the Dispatcher: state LATE (an OUT hand-over without a return past its due time), OUT (none late) or BACK (none
 * out without a return; he may still owe); `trips`: his rider slips of the day; `avg_round_trip_minutes`: the average out-to-back of his hand-overs of
 * the day received so far (null: none); money with him: the existing outstanding (RiderRow: orders due + change out).
 */
export interface DispatcherRider {
  rider: { id: string; name: string; phone: string; active: boolean };
  state: 'OUT' | 'LATE' | 'BACK';
  trips: number; avg_round_trip_minutes: number | null;
  orders_due: Money; change_out: Money; outstanding: Money;
  orders: DispatcherOrder[];
}

/**
 * GET /api/pos/dispatcher: the riders with a hand-over of the business day (and, on the OPEN day, every rider with a
 * hand-over still OUT from an earlier day), LATE first, then OUT, then BACK, by name. `avg_delivery_minutes`: the
 * day's average rider-out to Delivered of the hand-overs marked Delivered (`delivered_count`); null when none.
 */
export interface Dispatcher {
  business_day_id: string | null; business_date: string | null; day_open: boolean;
  riders: DispatcherRider[];
  avg_delivery_minutes: number | null; delivered_count: number; riders_out: number; riders_back: number;
  server_time: string;
}
