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
