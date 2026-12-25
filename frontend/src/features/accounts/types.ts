/**
 * Mahir 10.1 ledger core: the shapes of /api/accounts, exactly as backend/src/accounts/domain/ledger.ts
 * (docs/engineering/mahir-10.1-ledger-core-contract.md 7, 11). Money is a decimal string; every balance is the server's.
 */
export const ACCOUNT_GROUPS = ['ASSET', 'LIABILITY', 'OWNER', 'INCOME', 'FOOD_COST', 'EXPENSE'] as const;
export type AccountGroup = (typeof ACCOUNT_GROUPS)[number];

export interface Account {
  id: string;
  code: string;
  name: string;
  account_group: AccountGroup;
  system_key: string | null;
  /** false: written by the software only (no hand-written line). */
  hand_allowed: boolean;
  party_kind: 'CUSTOMER' | 'SUPPLIER' | 'RIDER' | 'STAFF' | null;
  active: boolean;
}
export interface AccountInput {
  code: string;
  name: string;
  account_group: AccountGroup;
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
