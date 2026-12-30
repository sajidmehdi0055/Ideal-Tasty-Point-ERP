import type { OrderHistoryEvent } from '../pos/types';
import type { OrderType } from '../pos/order-types';
import type { PaymentState } from '../pos/types';
import type { PermissionCode } from '../../lib/auth-types';

/** Mahir 11.1 shapes: docs/engineering/mahir-11.1-activity-contract.md 7 and 8. */
export type SectionCode = 'ORDERS' | 'SHIFTS' | 'MENU' | 'STOCK' | 'PURCHASES' | 'CUSTOMERS' | 'ACCOUNTING' | 'USERS';
/** What the strip on the left offers: "Khaas kaam", everything, or one section. */
export type SectionChoice = 'important' | 'all' | SectionCode;

/** The sections in the order of the design; each needs the person's own view codes too, all of `permissions` and one of `anyOf` (contract 6; the server decides,
 * and leaves out inside a section what the person could not see on its own screen). */
export const SECTIONS: readonly { code: SectionCode; label: string; permissions: readonly PermissionCode[]; anyOf?: readonly PermissionCode[] }[] = [
  { code: 'ORDERS', label: 'Orders and bills', permissions: ['pos.order.view'] },
  { code: 'SHIFTS', label: 'Shift and day close', permissions: ['pos.shift.manage'] },
  { code: 'MENU', label: 'Menu', permissions: ['menu.view'], anyOf: ['menu.manage', 'menu.price', 'pos.setup'] },
  { code: 'STOCK', label: 'Stock', permissions: ['stock.view'] },
  { code: 'PURCHASES', label: 'Purchases', permissions: ['purchase.view', 'supplier.payment.view'] },
  { code: 'CUSTOMERS', label: 'Customers', permissions: ['customer.view'] },
  { code: 'ACCOUNTING', label: 'Accounting', permissions: ['accounts.ledger.view'] },
  { code: 'USERS', label: 'Users and logins', permissions: ['users.manage'] },
];

export type ActivityKind = 'CREATE' | 'CHANGE' | 'CANCEL' | 'DECIDE' | 'LOGIN' | 'OTHER';
export interface ActivityChange {
  label: string;
  kind: 'rs' | 'qty' | 'text' | 'yes_no' | 'date_time' | 'name' | 'hidden';
  /** Display text made by the server; null = nothing on that side. */
  before: string | null;
  after: string | null;
}
export interface ActivityRow {
  id: string;
  at: string;
  section: SectionCode;
  kind: ActivityKind;
  important: boolean;
  /** Null: a login that names nobody. */
  who: { id: string; name: string; role: string | null } | null;
  /** The sentence after the name: "ne order #1042 se 1 × Zinger Burger cancel kiya". */
  text: string;
  where: string | null;
  ip?: string;
  order_number?: string;
  changes: ActivityChange[];
  more_changes: number;
}
export interface ActivityCounts {
  important: number;
  all: number;
  sections: { section: SectionCode; count: number }[];
}
export interface ActivityPerson {
  id: string;
  name: string;
  active: boolean;
}
export interface ActivityFilters {
  section: SectionChoice;
  from?: string | undefined;
  to?: string | undefined;
  kind?: string | undefined;
  person?: string | undefined;
  search?: string | undefined;
}

export type TrailEvent = OrderHistoryEvent | (Omit<OrderHistoryEvent, 'kind'> & { kind: 'BILL_REPRINTED' | 'READY_BEFORE_TAKE_BACK' | 'READY_TAKEN_BACK' });
export interface OrderTrail {
  matched_by: 'ORDER' | 'BILL';
  /** The same number is also the bill of another order. */
  bill_match?: { order_number: number };
  order: {
    id: string;
    order_number: number;
    token_no: number | null;
    order_type: OrderType;
    table_name: string | null;
    total: string;
    payment_state: PaymentState;
  };
  events: TrailEvent[];
  server_time: string;
}
