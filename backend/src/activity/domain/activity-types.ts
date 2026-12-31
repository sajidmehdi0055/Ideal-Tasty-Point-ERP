/**
 * Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md): the shapes of the activity list. Which section, which
 * kind and what is "Khaas kaam" is decided by the database view `activity_log` only (contract 2); this module names
 * the values and never decides them again.
 */
export const SECTIONS = ['ORDERS', 'SHIFTS', 'MENU', 'STOCK', 'PURCHASES', 'CUSTOMERS', 'ACCOUNTING', 'USERS'] as const;
export type Section = typeof SECTIONS[number];
export const SECTION_LABELS: Readonly<Record<Section, string>> = {
  ORDERS: 'Orders and bills', SHIFTS: 'Shift and day close', MENU: 'Menu', STOCK: 'Stock', PURCHASES: 'Purchases', CUSTOMERS: 'Customers',
  ACCOUNTING: 'Accounting', USERS: 'Users and logins',
};
/** Every entry is needed; an inner list means one of its codes is enough. */
export type Codes = readonly (string | readonly string[])[];
/** Contract 6: `activity.view` opens the screen; each section also needs these. What is narrower inside a section: access.ts. */
export const SECTION_CODES: Readonly<Record<Section, Codes>> = {
  ORDERS: ['pos.order.view'], SHIFTS: ['pos.shift.manage'], MENU: ['menu.view', ['menu.manage', 'menu.price', 'pos.setup']], STOCK: ['stock.view'],
  PURCHASES: ['purchase.view', 'supplier.payment.view'], CUSTOMERS: ['customer.view'], ACCOUNTING: ['accounts.ledger.view'], USERS: ['users.manage'],
};

/** The kinds of the filter "Kya kiya". OTHER (prints) appears only without a filter. */
export const FILTER_KINDS = ['CREATE', 'CHANGE', 'CANCEL', 'DECIDE', 'LOGIN'] as const;
export type FilterKind = typeof FILTER_KINDS[number];
export type ActivityKind = FilterKind | 'OTHER';
export const KIND_LABELS: Readonly<Record<ActivityKind, string>> = {
  CREATE: 'Naya', CHANGE: 'Badla', CANCEL: 'Cancel', DECIDE: 'Manzoor', LOGIN: 'Login', OTHER: 'Print',
};

export type Json = Record<string, unknown>;

/** One row of activity_log_page(); `at_text` is the microsecond text of the cursor. */
export interface ActivityLogRow {
  source: string; id: string; at: string; at_text: string; section: Section; kind: ActivityKind; important: boolean;
  actor_id: string | null; actor_role: string | null; entity_type: string; action: string; entity_id: string | null;
  before_data: unknown; after_data: unknown; ip: string | null;
}

export type ChangeKind = 'rs' | 'qty' | 'text' | 'yes_no' | 'date_time' | 'name' | 'hidden';
/** One field of a row, already as display text; null = there is nothing to show on that side. */
export interface Change { label: string; kind: ChangeKind; before: string | null; after: string | null }

export interface Activity {
  id: string; at: string; section: Section; kind: ActivityKind; important: boolean;
  who: { id: string; name: string; role: string | null } | null;
  /** The sentence without the name ("ne order #1042 se 1 × Zinger Burger cancel kiya"). */
  text: string;
  where: string | null;
  ip?: string;
  order_number?: string;
  changes: Change[];
  /** How many fields and lines are not in `changes` ("aur N"). */
  more_changes: number;
}

/**
 * The names a page needs, per entity, from the modules' read contracts (application/activity-read-contract.ts):
 * `name` is what is shown; some entities carry more (an item its unit, a shift its counter, a bill its order number).
 */
export type NameRow = Readonly<Record<string, string | null>>;
export type NamesByEntity = Readonly<Record<string, ReadonlyMap<string, NameRow>>>;
export type IdsByEntity = Readonly<Record<string, readonly string[]>>;
/** A record found by the search, with its time (the newest 50 of all modules are searched for). */
export interface FoundId { id: string; at: string }
