/**
 * Department screen shapes — copied from docs/engineering/pos-2-contract.md 6.2
 * and 6.11 (the contract is the source; a change needs the Master).
 *
 * Owner O-5 (2026-12-11), contract 3.20: a department ticket carries the token
 * and the order type (Delivery / Takeaway / Dine-in with the table) and NO
 * price, phone or address. These types have no such field, so the screen
 * cannot show one. Mahir 2.1 (PKQ-107, owner 2026-12-18 "Customer aur cashier
 * dono"): + the customer name and the order taker's name.
 */

import type { OrderType } from '../pos/order-types';

/** Mahir 1.3 (contract 4): the one list of order types (a leaf module: it pulls nothing else into this chunk). */
export type { OrderType } from '../pos/order-types';
/** CANCELLED only from POS-5 (drawn struck through; POS-2 never sends one). */
export type LineStatus = 'NEW' | 'READY' | 'CANCELLED';
/** POS-5 (pos-5-contract 6.2, 10.2): + CANCELLED (every line of the ticket cancelled). */
export type TicketStatus = 'NEW' | 'READY' | 'CANCELLED';

/** Department screen: the KDS_TICKET live fields (strict). */
export interface KdsTicketLine {
  id: string;
  kind: 'ITEM' | 'DEAL_PART';
  item_name: string;
  item_name_ur: string | null;
  size_name: string;
  size_name_ur: string | null;
  quantity: number;
  /** DEAL_PART only. */
  deal_name: string | null;
  deal_name_ur: string | null;
  part_label: string | null;
  addons: { name: string; name_ur: string | null }[];
  instruction: string | null;
  status: LineStatus;
}

/** The POS-5 contract's name for a POS-2 ticket line. */
export type KdsLine = KdsTicketLine;

export interface KdsTicket {
  id: string;
  order_id: string;
  order_number: number;
  token_no: number | null;
  order_type: OrderType;
  table_name: string | null;
  /** Mahir 1.3 (6.4, D-9): the Reference / Token / Car no. (no price, no customer). */
  order_reference: string | null;
  /** Mahir 1.4 (5.4, D-8): the dine-in order's waiter and covers (no money, no customer). */
  waiter_name: string | null;
  covers: number | null;
  /** Mahir 1.5 (5.3, D-6, D-7): the order's kitchen remark (every ticket of the order). Never the bill remark. */
  kitchen_remark: string | null;
  /** Mahir 2.1 (PKQ-107): the order's customer name (null when none) and the name of the user who took the order. */
  customer_name: string | null;
  taken_by_name: string;
  /** CRM-6 (R-4): the allergy the order kept (null when none; absent from an older live row). Never the preference. */
  customer_allergy?: string | null;
  department_id: string;
  department_name: string;
  /** batch > 1 = "Added items". */
  batch_no: number;
  status: 'NEW' | 'READY' | 'CANCELLED';
  /** POS-5 (6.2, 10.2): unseen cancellations on this ticket. */
  cancel_alert: boolean;
  order_done: boolean;
  sent_at: string;
  ready_at: string | null;
  /** null only in a live event with lines_omitted (9.4): the screen reads that one ticket. */
  /** POS-5 (6.2): spare_available: an OPEN spare of the line's size ("Use spare"); from_spare: made Ready from a spare;
   *  takeback_allowed (20 d): false when the Ready's food became a spare or came from one ("Take back" hidden; the server refuses too). */
  lines: (KdsLine & { cancelled_quantity: number; spare_available: string | null; from_spare: boolean; takeback_allowed: boolean;
    /** The item's own preparation time (item-preparation-time-contract.md 4); null, or absent from an older live row = the general limit. */
    prep_minutes?: number | null })[] | null;
  lines_omitted?: true;
  live_version: string;
}

export interface KdsDepartment {
  id: string;
  name: string;
}

export interface KdsBoard {
  server_time: string;
  late_after_minutes: number;
  /** null = all departments. */
  department: KdsDepartment | null;
  /** Active; a STATION gets only its own. */
  departments: KdsDepartment[];
  day: { id: string; business_date: string; status: 'OPEN' | 'CLOSED' } | null;
  /** Status NEW, oldest first (created_at, id), ≤ 500. */
  open: KdsTicket[];
  /** READY and order not Done, newest ready first, ≤ 20. */
  recent_ready: KdsTicket[];
  /** More than 500 open. */
  truncated: boolean;
  /** POS-5 (6.2, 6.13): the department's OPEN spares, oldest first (a STATION: its own department). */
  spares: Spare[];
}

/** POS-5 (pos-5-contract 6.2; PKQ-69): a spare — also the KDS_SPARE live row (no price). The same shape as features/pos/types.ts. */
export interface Spare {   // PKQ-69; also the KDS_SPARE live row (no price)
  id: string; department_id: string; menu_item_id: string; menu_item_size_id: string; item_name: string; size_name: string;
  quantity: number; used: number; status: 'OPEN' | 'USED' | 'WASTED'; order_number: number; token_no: number | null;   // the cancelled order ("cancelled #45")
  created_at: string; closed_by_name: string | null; closed_at: string | null; close_reason: string | null }
