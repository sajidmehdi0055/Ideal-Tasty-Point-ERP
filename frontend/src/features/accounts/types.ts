/**
 * Mahir 10.1 ledger core: the shapes of /api/accounts, exactly as backend/src/accounts/domain/ledger.ts
 * (docs/engineering/mahir-10.1-ledger-core-contract.md 7, 11). Money is a decimal string; every balance is the server's.
 */
export const ACCOUNT_GROUPS = ['ASSET', 'LIABILITY', 'OWNER', 'INCOME', 'FOOD_COST', 'EXPENSE'] as const;
export type AccountGroup = (typeof ACCOUNT_GROUPS)[number];

export const MONEY_KINDS = ['CASH', 'BANK', 'WALLET'] as const;
export type MoneyKind = (typeof MONEY_KINDS)[number];

export interface Account {
  id: string;
  code: string;
  name: string;
  account_group: AccountGroup;
  system_key: string | null;
  /** false: written by the software only (no hand-written line). */
  hand_allowed: boolean;
  party_kind: 'CUSTOMER' | 'SUPPLIER' | 'RIDER' | 'STAFF' | null;
  /** Cash box, bank account or wallet (Mahir 10.2); counter and office cash are always CASH. */
  money_kind: MoneyKind | null;
  active: boolean;
}
export interface AccountInput {
  code: string;
  name: string;
  account_group: AccountGroup;
  /** Only on an ordinary asset account; null takes the mark away. */
  money_kind?: MoneyKind | null;
}
export type AccountPatch = Partial<AccountInput> & { active?: boolean };
export const ACCOUNT_CODE_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.-]{0,11}$/;
export const ACCOUNT_NAME_MAX = 80;

export interface Month {
  id: string;
  start_date: string;
  end_date: string;
  status: 'OPEN' | 'LOCKED';
  changed_by_name: string | null;
  changed_at: string | null;
  reason: string | null;
  /** Its last day has passed. */
  over: boolean;
  /** Entries of the month that still wait for the Owner. */
  waiting_entries: number;
  /** Mahir 10.3: business days of the month that are open or have no entry yet; the month is not locked before. */
  unposted_days?: number;
  /** Mahir 10.4b: bills, supplier money, returns and wastage of the month without their entry yet. */
  unposted_events?: number;
  /** Mahir 10.4b: the food cost of its lock; null while it is open and for a month before the books begin. */
  close?: MonthClose | null;
  allowed: { lock: boolean; reopen: boolean };
}
export interface Year {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  status: 'OPEN' | 'CLOSED';
  months: Month[];
}
export interface YearsAnswer {
  today: string;
  years: Year[];
}

export const HAND_KINDS = ['EXPENSE', 'MONEY_IN', 'TRANSFER', 'OWNER_DREW', 'JOURNAL'] as const;
export type HandKind = (typeof HAND_KINDS)[number];
export type EntryKind = HandKind | 'SORT' | 'OPENING' | 'REVERSAL' | 'AUTO' | 'YEAR_CLOSE';
export const ENTRY_STATES = ['WAITING', 'REJECTED', 'POSTED', 'REVERSAL_WAITING', 'REVERSED'] as const;
export type EntryState = (typeof ENTRY_STATES)[number];
export const MAX_ENTRY_LINES = 100;
export const NARRATION_MAX = 500;
export const REFERENCE_MAX = 60;
export const REMARK_MAX = 200;

export interface EntryLineInput {
  account_id: string;
  /** Exactly one of `debit` and `credit`, above zero. */
  debit?: string;
  credit?: string;
  remark?: string;
}
export interface EntryInput {
  kind: HandKind;
  entry_date: string;
  narration: string;
  reference?: string;
  lines: EntryLineInput[];
}

export interface EntryFile {
  id: string;
  media_type: string;
  size_bytes: number;
  created_at: string;
  uploaded_by_name: string | null;
}
export interface EntryLine {
  line_no: number;
  account: { id: string; code: string; name: string };
  debit: string;
  credit: string;
  remark: string | null;
}
export interface EntryRow {
  id: string;
  number: string;
  kind: EntryKind;
  entry_date: string;
  narration: string;
  reference: string | null;
  state: EntryState;
  /** Σ debit of the entry. */
  amount: string;
  created_by_name: string | null;
  created_role: string | null;
  created_at: string;
  posted_at: string | null;
  decision: { outcome: 'APPROVED' | 'REJECTED'; reason: string | null; by: string | null; at: string } | null;
  /** A reversal: the entry it reverses. */
  reverses: { id: string; number: string } | null;
  /** The live reversal of this entry (waiting or counted). */
  reversal: { id: string; number: string } | null;
  file_count: number;
  /** Mahir 10.3: the business day of an automatic counter entry (its day report); else null. */
  source_day_id?: string | null;
  /** Mahir 10.4b: what an automatic entry was made from; `id` opens it. */
  source_ref?: SourceRef | null;
  allowed: { decide: boolean; reverse: boolean; add_file: boolean };
}
export interface EntryDetail extends EntryRow {
  lines: EntryLine[];
  files: EntryFile[];
}
export type DecisionInput = { decision: 'APPROVE' } | { decision: 'REJECT'; reason: string };
export interface EntryFilters {
  search?: string;
  state?: EntryState;
  kind?: EntryKind;
  date_from?: string;
  date_to?: string;
}

export interface LedgerFilters {
  account_id: string;
  date_from?: string;
  date_to?: string;
}
export interface LedgerLine {
  entry_id: string;
  number: string;
  kind: EntryKind;
  date: string;
  narration: string;
  remark: string | null;
  debit: string;
  credit: string;
  /** Running balance after the line: Σ debit − Σ credit (negative: a credit balance). */
  balance: string;
}
export interface Ledger {
  account: Account;
  date_from: string | null;
  date_to: string | null;
  opening_balance: string;
  lines: LedgerLine[];
  totals: { debit: string; credit: string };
  closing_balance: string;
}

export interface TrialBalanceFilters {
  date_from?: string;
  date_to?: string;
  /** Hide accounts with no opening balance and no movement (the server's default). */
  hide_empty?: boolean;
}
export interface TrialBalanceFigures {
  opening_debit: string;
  opening_credit: string;
  movement_debit: string;
  movement_credit: string;
  closing_debit: string;
  closing_credit: string;
}
export interface TrialBalanceRow extends TrialBalanceFigures {
  account: Pick<Account, 'id' | 'code' | 'name' | 'account_group'>;
}
export interface TrialBalance {
  date_from: string | null;
  date_to: string | null;
  rows: TrialBalanceRow[];
  /** Of every account, also the hidden ones. */
  totals: TrialBalanceFigures;
  /** closing debit − closing credit of the totals; 0.00 when the books balance. */
  difference: string;
}

/* Mahir 10.2 opening balances, exactly as backend/src/accounts/domain/opening.ts. Debit = "Hamare paas", credit = "Dena hai". */

/** One counter, customer, supplier or rider of a software row; exactly one side is above zero (a counter counted at 0: none). */
export interface OpeningPart {
  id: string;
  name: string;
  debit: string;
  credit: string;
  /** Counter cash only: when that counter's cash was counted; else null. */
  counted_at: string | null;
}
export interface OpeningSoftwareRow {
  account: Account;
  debit: string;
  credit: string;
  /** Empty for stock. */
  parts: OpeningPart[];
}
/** Stock that is in no total. `location_name` null: on the way between places. */
export interface UnvaluedStock {
  item_id: string;
  item_code: string;
  item_name: string;
  location_id: string | null;
  location_name: string | null;
  quantity: string;
  reason: 'NO_RATE' | 'MINUS';
}
export interface OpeningFigures {
  start_date: string;
  cut_off_at: string;
  figures_hash: string;
  software_rows: OpeningSoftwareRow[];
  unvalued_stock: UnvaluedStock[];
}
export interface OpeningTypedAccount extends Account {
  /** The save needs a line for it, 0 allowed. */
  required: boolean;
  /** A correction: the saved amounts, 0 where 0 was answered. null: a first entry, or an account to ask again. */
  saved: { debit: string; credit: string } | null;
}
export type OpeningBlocker = 'OPENING_TOO_EARLY' | 'MONTH_LOCKED' | 'ENTRIES_BEFORE_START' | 'OPENING_DAY_NOT_CLOSED';
export interface OpeningPreview extends OpeningFigures {
  typed_accounts: OpeningTypedAccount[];
  replaces_entry_id: string | null;
  /** That entry, to show old and new side by side; null = the first one. */
  saved_entry: OpeningEntry | null;
  /** The codes that would refuse a save now. */
  blocked_by: OpeningBlocker[];
  open_day_date: string | null;
}
export interface OpeningEntry {
  id: string;
  number: string;
  entry_date: string;
  cut_off_at: string;
  state: EntryState;
  created_by_name: string | null;
  created_at: string;
  rows: { account: Account; debit: string; credit: string; remark: string | null }[];
  totals: { debit: string; credit: string };
}
export interface OpeningBalances {
  start_date: string | null;
  entry: OpeningEntry | null;
}
export interface OpeningLineInput {
  account_id: string;
  /** Exactly one of `debit` and `credit`; 0 allowed. */
  debit?: string;
  credit?: string;
}
export interface OpeningInput {
  cut_off_at: string;
  figures_hash: string;
  lines: OpeningLineInput[];
  accept_unvalued_stock: boolean;
  /** A correction: both together. */
  replaces_entry_id?: string;
  reason?: string;
}

/* Mahir 10.3 entries from the counter, exactly as backend/src/accounts/domain/counter.ts. */

export type LinkSource = 'HEAD' | 'METHOD';
export interface AccountLink {
  id: string;
  name: string;
  active: boolean;
  account: Account | null;
  /** The account can still take the link; null without an account. false: its money goes to "to sort". */
  fits: boolean | null;
}
export interface Links {
  heads: AccountLink[];
  methods: (AccountLink & { kind: string })[];
}

export type PendingReason = 'DAY_OPEN' | 'NO_YEAR' | 'YEAR_CLOSED' | 'MONTH_LOCKED' | 'WAITING';
export interface PendingDay {
  day_id: string;
  business_date: string;
  closed_at: string | null;
  reason: PendingReason;
}
export interface PostingRun {
  posted: number;
  nothing: number;
  pending: Omit<PendingDay, 'closed_at'>[];
  /** Mahir 10.4b: the same for bills, supplier money, returns and wastage. */
  posted_events: number;
  nothing_events: number;
  pending_events: PendingEvent[];
  busy: boolean;
}

export type ToSortAccount = 'CASH' | 'BANK';
export interface ToSortFilters {
  account: ToSortAccount;
  /** OPEN: not yet sorted in full (what waits for the Owner is still open). */
  state: 'OPEN' | 'ALL';
  from?: string;
  to?: string;
}
export interface ToSortLine {
  line_id: string;
  account: ToSortAccount;
  entry_id: string;
  entry_number: string;
  kind: EntryKind;
  /** The posting rule of an automatic line (C8, C10, C14 …); null on a hand-written one. */
  rule: string | null;
  date: string;
  days_old: number;
  remark: string | null;
  /** null when the line has its own remark. */
  narration: string | null;
  debit: string;
  credit: string;
  sorted_amount: string;
  waiting_amount: string;
  left_amount: string;
  /** A reversal of its entry waits for the Owner: it cannot be sorted now. */
  reversal_waiting: boolean;
}
export interface ToSortTotal {
  account: ToSortAccount;
  lines: number;
  debit: string;
  credit: string;
  sorted: string;
  waiting: string;
  left_debit: string;
  left_credit: string;
}
export interface ToSortPage {
  /** Of every line the filters choose, both accounts always. */
  totals: ToSortTotal[];
  lines: ToSortLine[];
  next_cursor: string | null;
}
export interface SortInput {
  entry_date: string;
  narration: string;
  settles: { line_id: string; amount: string }[];
  lines: EntryLineInput[];
}

/** `difference` = ledger − source. */
export interface Compared {
  ledger: string;
  source: string;
  difference: string;
}
export interface NamedDifference extends Compared {
  id: string;
  /** null without the caller's right to see customers (customer.view) or riders (pos.rider.view). */
  name: string | null;
}
export type CheckKind = 'CASH' | 'CARD' | 'BANK' | 'CREDIT';
export interface PartyCheck extends Compared {
  equal: boolean;
  /** Only the names that differ: two of them can cancel each other out in the total. */
  differing: NamedDifference[];
}
export interface CheckedDay {
  day_id: string;
  business_date: string;
  closed_at: string | null;
  state: 'POSTED' | 'NOTHING_TO_POST' | PendingReason;
  entry: { id: string; number: string } | null;
  sales: (Compared & { cancelled_later: string }) | null;
  methods: (Compared & { kind: CheckKind })[] | null;
  /** Balances at the end of the date, on its last day; null while a day up to it has no entry. */
  counter_cash: (Compared & { counters: { id: string; name: string; counted: string }[] }) | null;
  rider_cash: PartyCheck | null;
  rider_debt: PartyCheck | null;
  customers: PartyCheck | null;
  due_orders: Compared | null;
}
/** The checks of the counter (10.3); with purchase and stock: `Checks`. */
export interface CounterChecks {
  month: string;
  /** The day the books start; null: no opening balances yet, so nothing is compared. */
  start_date: string | null;
  checked_at: string;
  differences: number;
  all_equal: boolean;
  days: CheckedDay[];
  /** Every day without its entry, of any month. */
  pending: PendingDay[];
  to_sort: (Compared & { account: ToSortAccount })[];
  both_sides: Compared;
}

/* Mahir 10.4b entries from purchase and stock, exactly as backend/src/accounts/domain/stock-entries.ts. */

export type EventKind = 'PURCHASE_BILL' | 'PURCHASE_RETURN' | 'SUPPLIER_PART' | 'SUPPLIER_OPENING' | 'WASTAGE';
export interface PendingEvent {
  kind: EventKind;
  source_id: string;
  step: 'SAVED' | 'COUNTED' | 'REVERSED' | 'APPROVED';
  /** GR-, RT-, SP- or WST- number; null for a supplier's old balance. */
  number: string | null;
  event_date: string;
  /** The day the entry would get now: today when the month of `event_date` is locked. */
  entry_date: string;
  reason: 'WAITING' | 'NO_YEAR';
}
/** In the checks only; null: no supplier (wastage). */
export interface NamedPendingEvent extends PendingEvent {
  supplier_name: string | null;
}
export interface SourceRef {
  kind: 'POS_DAY' | 'RECEIPT' | 'PURCHASE_RETURN' | 'SUPPLIER_PAYMENT' | 'SUPPLIER' | 'WASTAGE' | 'MONTH';
  id: string;
}

export interface PurchaseTax {
  claimed_back: boolean;
  /** Both null: nobody changed it yet (yes from the start). */
  changed_by: string | null;
  changed_at: string | null;
  claim_balance: string;
}

/** First the cash line, then the supplier's; the software only proposes. */
export interface SortPair {
  lines: [ToSortLine, ToSortLine];
  amount: string;
}

export interface UncountedPlace {
  location_id: string;
  name: string;
  items: number;
  open_counts: number;
}
export type UnvaluedItem = Omit<UnvaluedStock, 'item_code'> & { unit: string | null };
/** food_used = opening + purchases - returned + returned_lost - wasted + late_opening - closing = adjusted + count_difference + returned_lost + other_used. */
export interface FoodFigures {
  opening_stock: string;
  purchases: string;
  returned: string;
  returned_lost: string;
  wasted: string;
  adjusted: string;
  count_difference: string;
  other_used: string;
  /** Opening stock written after the books began: to the Owner's capital. */
  late_opening: string;
  closing_stock: string;
  food_used: string;
  /** Food used + wastage. */
  food_cost: string;
}
export interface MonthClose {
  close_no: number;
  entry: { id: string; number: string } | null;
  figures: FoodFigures;
  /** Not empty: "ginti poori nahi", closed by the Owner nevertheless. */
  uncounted: UncountedPlace[];
  unvalued: UnvaluedItem[];
  closed_by: string | null;
  closed_at: string;
}
export type MonthBlocker = 'MONTH_LOCKED' | 'YEAR_CLOSED' | 'MONTH_NOT_OVER' | 'MONTH_HAS_WAITING' | 'MONTH_HAS_UNPOSTED' | 'EARLIER_MONTH_OPEN';
/** PKQ-265. Name and phone are null without `customer.view` and `pos.order.view`. */
export interface DueOrdersLeft {
  count: number;
  total: string;
  rows: { order_id: string; order_number: number; business_date: string; customer_name: string | null; customer_phone: string | null; due_by_name: string | null; due: string }[];
}
export interface ClosePreview {
  id: string;
  start_date: string;
  end_date: string;
  status: 'OPEN' | 'LOCKED';
  blocked_by: MonthBlocker[];
  waiting_entries: number;
  unposted_days: Omit<PendingDay, 'closed_at'>[];
  unposted_events: PendingEvent[];
  earlier_month: string | null;
  /** null: a month before the books begin; it is locked without a food cost. */
  figures: FoodFigures | null;
  uncounted: UncountedPlace[];
  unvalued: UnvaluedItem[];
  /** Orders of the month and earlier still in Due orders: a warning, it never keeps the month open. */
  due_orders: DueOrdersLeft;
  can_lock: boolean;
  /** A place was not counted: only an Owner locks, naming the places. */
  needs_owner: boolean;
}

/** Per calendar day; null while an entry up to it is missing. */
export interface SupplierCheck {
  date: string;
  suppliers: PartyCheck | null;
}
export interface StockCheck {
  date: string;
  purchases: Compared | null;
  returned: Compared | null;
  wasted: Compared | null;
}
export interface LateEntry {
  id: string;
  number: string;
  kind: EventKind;
  narration: string;
  event_date: string;
  entry_date: string;
}
export interface UnratedWastage {
  number: string;
  date: string;
  /** Without a rate; `quantity` in `unit`. */
  items: { name: string; quantity: string; unit: string }[];
  /** Some items had a rate and are in an entry. */
  partly: boolean;
}
/** Opening stock of a locked month that its close does not hold; closing it again puts it right. */
export interface UnbookedOpening {
  item_name: string;
  location_name: string;
  date: string;
  quantity: string;
  unit: string;
}
export interface Checks extends CounterChecks {
  suppliers: SupplierCheck[];
  stock: StockCheck[];
  /** Only of a locked month; `report_value`: the Stock value report, for information. */
  closing_stock: (Compared & { report_value: string }) | null;
  late: LateEntry[];
  unrated_wastage: UnratedWastage[];
  /** Not counted in `differences`. */
  unbooked_opening: UnbookedOpening[];
  /** Every event without its entry, of any month. */
  pending_events: NamedPendingEvent[];
}
