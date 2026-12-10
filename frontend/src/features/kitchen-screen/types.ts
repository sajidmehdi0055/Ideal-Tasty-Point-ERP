/**
 * Department screen shapes — copied from docs/engineering/pos-2-contract.md 6.2
 * and 6.11 (the contract is the source; a change needs the Master).
 *
 * Owner O-5 (2026-12-11), contract 3.20: a department ticket carries the token
 * and the order type (Delivery / Takeaway / Dine-in with the table) and NO
 * price, customer name, phone or address. These types have no such field, so
 * the screen cannot show one.
 */

export type OrderType = 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
/** CANCELLED only from POS-5 (drawn struck through; POS-2 never sends one). */
export type LineStatus = 'NEW' | 'READY' | 'CANCELLED';
export type TicketStatus = 'NEW' | 'READY';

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

export interface KdsTicket {
  id: string;
  order_id: string;
  order_number: number;
  token_no: number | null;
  order_type: OrderType;
  table_name: string | null;
  department_id: string;
  department_name: string;
  /** batch > 1 = "Added items". */
  batch_no: number;
  status: TicketStatus;
  order_done: boolean;
  sent_at: string;
  ready_at: string | null;
  /** null only in a live event with lines_omitted (9.4): the screen reads that one ticket. */
  lines: KdsTicketLine[] | null;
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
}
