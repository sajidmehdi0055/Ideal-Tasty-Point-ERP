import { z } from 'zod';
import { AppError } from '../../errors.js';
import { cursorParam, dateParam, limitParam, searchParam, timestampText } from '../../platform/validation/paging.js';
import type { UploadFileType } from '../../platform/files/file-types.js';
import { moment, num, text, type Cell } from '../../platform/text/csv.js';
import { money, paisa } from '../../platform/text/money.js';
import { hasVisible, plainText, VISIBLE_MESSAGE } from '../../platform/text/plain-text.js';
import { boolParam, idSchema, requiredTextMax, rupees } from '../../platform/validation/schemas.js';
import type { MonthClose, SourceRef } from './stock-entries.js';
import { ACCOUNT_GROUPS, MONEY_KINDS, type AccountGroup, type MoneyKind, type PartyKind, type SystemKey } from './chart.js';

/**
 * Mahir parity slice 10.1, ledger core (docs/engineering/mahir-10.1-ledger-core-contract.md 3, 7): request schemas,
 * answer shapes and the CSV files of /api/accounts. Money travels as decimal strings; every balance is computed by
 * PostgreSQL from the view acc_ledger_line. The only arithmetic here is the exact (whole paisa) check that a
 * hand-written entry balances before it is sent to the database, which checks it again at commit.
 */

/* ---------- chart ---------- */

export interface Account {
  id: string;
  code: string;
  name: string;
  account_group: AccountGroup;
  system_key: SystemKey | null;
  /** false: written by the software only (no hand-written line). */
  hand_allowed: boolean;
  party_kind: PartyKind | null;
  /** Cash box, bank account or wallet (Mahir 10.2); counter and office cash always CASH, by their system key. */
  money_kind: MoneyKind | null;
  active: boolean;
}

const accountCode = z.string().trim().regex(/^[0-9A-Za-z][0-9A-Za-z.-]{0,11}$/, 'code: 1 … 12 letters, digits, "." or "-", starting with a letter or digit');
const accountName = plainText('name', 1, 80);

export const accountListQuerySchema = z.object({ active: boolParam.optional() }).strict();
export type AccountListQuery = z.infer<typeof accountListQuerySchema>;

/** A new account is an ordinary one: it takes hand-written entries and has no system key and no name list. */
export const accountInputSchema = z.object({
  code: accountCode, name: accountName, account_group: z.enum(ACCOUNT_GROUPS), money_kind: z.enum(MONEY_KINDS).nullable().optional(),
}).strict();
export type AccountInput = z.infer<typeof accountInputSchema>;

export const accountPatchSchema = z.object({
  code: accountCode.optional(), name: accountName.optional(), account_group: z.enum(ACCOUNT_GROUPS).optional(), active: z.boolean().optional(),
  /** null takes the mark away. */
  money_kind: z.enum(MONEY_KINDS).nullable().optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'Send at least one field to change');
export type AccountPatch = z.infer<typeof accountPatchSchema>;

/* ---------- years and months ---------- */

export const YEAR_EARLIEST_START = '2000-01-01';
export const YEAR_LATEST_START = '2100-01-01';
/** The first day of a month, as the set-up's start date and the next year's first day. */
const monthStart = dateParam.refine(value => value.endsWith('-01'), 'must be the first day of a month')
  .refine(value => value >= YEAR_EARLIEST_START && value <= YEAR_LATEST_START, `must be between ${YEAR_EARLIEST_START} and ${YEAR_LATEST_START}`);
export const setupSchema = z.object({ start_date: monthStart }).strict();
export const yearInputSchema = z.object({ start_date: monthStart }).strict();
export const monthLockSchema = z.object({
  /** Mahir 10.4b (PKQ-261), Owner only: the places without a count he was shown and locks nevertheless. */
  accept_uncounted: z.array(idSchema).max(1000).optional(),
}).strict();
/** Free text of a person: trimmed, 1 … 500 characters, at least one visible character (as the database CHECKs). */
const sentence = requiredTextMax(500).refine(hasVisible, VISIBLE_MESSAGE);
export const monthReopenSchema = z.object({ reason: sentence }).strict();

/** PKQ-192 Q-2 (a): the financial year runs July to June, so the first year ends on the next 30 June. */
export function firstYearEnd(startDate: string): string {
  const year = Number(startDate.slice(0, 4));
  return `${Number(startDate.slice(5, 7)) <= 6 ? year : year + 1}-06-30`;
}

/** "2026-27" for the year that ends on 30 June 2027. */
export function yearName(endDate: string): string {
  const endYear = Number(endDate.slice(0, 4));
  return `${endYear - 1}-${String(endYear % 100).padStart(2, '0')}`;
}

export interface MonthData {
  id: string;
  start_date: string;
  end_date: string;
  status: 'OPEN' | 'LOCKED';
  changed_by_name: string | null;
  changed_at: string | null;
  reason: string | null;
  /** Its last day has passed (Asia/Karachi). */
  over: boolean;
  /** Entries of the month that still wait for the Owner. */
  waiting_entries: number;
  /** Mahir 10.3: business days of the month that are open or have no entry yet; the month is not locked before. */
  unposted_days?: number;
  /** Mahir 10.4b: bills, supplier money, returns and wastage whose entry would stand in the month and is not written yet. */
  unposted_events?: number;
  /** Mahir 10.4b: the food cost figures of its lock; null while it is open and for a month before the books begin. */
  close?: MonthClose | null;
}
/** `before_start`: the books begin after it (a live opening entry), so it is never reopened; not part of the answer. */
export interface StoredMonth extends MonthData { before_start?: boolean }
export interface Month extends MonthData { allowed: { lock: boolean; reopen: boolean } }
export interface YearData<M = StoredMonth> {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  status: 'OPEN' | 'CLOSED';
  months: M[];
}
export type Year = YearData<Month>;
export interface YearsData<M = StoredMonth> { today: string; years: YearData<M>[] }

/* ---------- entries ---------- */

export const HAND_KINDS = ['EXPENSE', 'MONEY_IN', 'TRANSFER', 'OWNER_DREW', 'JOURNAL'] as const;
export type HandKind = typeof HAND_KINDS[number];
export const ENTRY_KINDS = [...HAND_KINDS, 'SORT', 'OPENING', 'REVERSAL', 'AUTO', 'YEAR_CLOSE'] as const;
export type EntryKind = typeof ENTRY_KINDS[number];
export const ENTRY_STATES = ['WAITING', 'REJECTED', 'POSTED', 'REVERSAL_WAITING', 'REVERSED'] as const;
export type EntryState = typeof ENTRY_STATES[number];
export const MAX_ENTRY_LINES = 100;

const entryLineSchema = z.object({
  account_id: idSchema,
  /** Exactly one of `debit` and `credit`, above zero. */
  debit: rupees('debit').optional(),
  credit: rupees('credit').optional(),
  remark: plainText('remark', 1, 200).optional(),
  /** Only on an account that asks for that kind of name (`party_kind`), and then required. */
  customer_id: idSchema.optional(),
  supplier_id: idSchema.optional(),
  rider_id: idSchema.optional(),
  staff_id: idSchema.optional(),
}).strict();
export type EntryLineInput = z.infer<typeof entryLineSchema>;

export const entryInputSchema = z.object({
  kind: z.enum(HAND_KINDS),
  entry_date: dateParam,
  narration: plainText('narration', 1, 500),
  reference: plainText('reference', 1, 60).optional(),
  lines: z.array(entryLineSchema).max(MAX_ENTRY_LINES),
}).strict();
export type EntryInput = z.infer<typeof entryInputSchema>;

export type NotBalancedReason = 'TOO_FEW_LINES' | 'LINE_ONE_SIDE' | 'SIDES_DIFFER';
const NOT_BALANCED: Record<NotBalancedReason, string> = {
  TOO_FEW_LINES: 'An entry has at least two lines',
  LINE_ONE_SIDE: 'Every line has an amount above zero on exactly one side',
  SIDES_DIFFER: 'Both sides of an entry must be equal',
};
export function notBalanced(reason: NotBalancedReason, details: Record<string, unknown> = {}): AppError {
  return new AppError(400, 'ENTRY_NOT_BALANCED', NOT_BALANCED[reason], { reason, ...details });
}

/** Contract 3.1 rule 1, before the database: two lines or more, one side each, Σ debit = Σ credit > 0. */
export function checkBalanced(lines: readonly EntryLineInput[]): void {
  if (lines.length < 2) throw notBalanced('TOO_FEW_LINES');
  let debit = 0n;
  let credit = 0n;
  lines.forEach((line, index) => {
    const d = line.debit === undefined ? 0n : paisa(line.debit);
    const c = line.credit === undefined ? 0n : paisa(line.credit);
    if ((d > 0n) === (c > 0n)) throw notBalanced('LINE_ONE_SIDE', { line: index + 1 });
    debit += d;
    credit += c;
  });
  if (debit !== credit) throw notBalanced('SIDES_DIFFER', { debit: money(debit), credit: money(credit) });
}

export const partyRequired = (line: number, partyKind: PartyKind | null) => new AppError(400, 'PARTY_REQUIRED',
  partyKind === null ? 'This account takes no customer, supplier, rider or staff name' : `This account needs the name of a ${partyKind.toLowerCase()} on its line`,
  { line, party_kind: partyKind });

export const decisionSchema = z.object({ decision: z.enum(['APPROVE', 'REJECT']), reason: sentence.optional() }).strict()
  .superRefine((value, ctx) => {
    if (value.decision === 'REJECT' && value.reason === undefined) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Write the reason' });
    if (value.decision === 'APPROVE' && value.reason !== undefined) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'A reason is only given with REJECT' });
  });
export type DecisionInput = z.infer<typeof decisionSchema>;
export const reversalInputSchema = z.object({ reason: plainText('reason', 1, 500) }).strict();

const inOrder = (value: { date_from?: string | undefined; date_to?: string | undefined }) =>
  !value.date_from || !value.date_to || value.date_from <= value.date_to;
const ORDER_ISSUE = { message: 'date_from must not be after date_to', path: ['date_from'] };
const entryFilters = {
  /** JV / AE number, narration or reference. */
  search: searchParam.optional(),
  state: z.enum(ENTRY_STATES).optional(),
  kind: z.enum(ENTRY_KINDS).optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
};
export const entryExportQuerySchema = z.object(entryFilters).strict().refine(inOrder, ORDER_ISSUE);
export type EntryFilters = z.infer<typeof entryExportQuerySchema>;
export const entryListQuerySchema = z.object({
  ...entryFilters, limit: limitParam.optional(), cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().refine(inOrder, ORDER_ISSUE);

/** `JV-000012` (hand-written) or `AE-000012` (automatic), one series each per branch. */
export function formatEntryNumber(series: string, entryNumber: string): string {
  return `${series}-${entryNumber.padStart(6, '0')}`;
}
/** A search text that names an entry: "JV-12", "ae 000012", "12". */
export function entryNumberOf(search: string): { series: 'JV' | 'AE' | null; number: string } | null {
  const match = /^(?:(JV|AE)[\s-]*)?0*([0-9]{1,15})$/i.exec(search.trim());
  return match ? { series: match[1] ? match[1].toUpperCase() as 'JV' | 'AE' : null, number: match[2]! } : null;
}

export interface EntryFile { id: string; media_type: UploadFileType; size_bytes: number; created_at: string; uploaded_by_name: string | null }
export interface EntryLine {
  line_no: number;
  account: { id: string; code: string; name: string };
  debit: string;
  credit: string;
  remark: string | null;
  customer_id: string | null;
  supplier_id: string | null;
  rider_id: string | null;
  staff_id: string | null;
}
export interface EntryRecord {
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
  /** When it began to count: written by an Owner, or approved. */
  posted_at: string | null;
  decision: { outcome: 'APPROVED' | 'REJECTED'; reason: string | null; by: string | null; at: string } | null;
  /** A reversal: the entry it reverses. */
  reverses: { id: string; number: string } | null;
  /** The live reversal of this entry (waiting or counted). */
  reversal: { id: string; number: string } | null;
  file_count: number;
  /** Mahir 10.3: the business day of an automatic counter entry (its day report); else null. */
  source_day_id?: string | null;
  /** Mahir 10.4b: the paper an automatic entry was made from; else null. */
  source_ref?: SourceRef | null;
}
export interface EntryDetailData extends EntryRecord { lines: EntryLine[]; files: EntryFile[] }
export interface EntryAllowed { decide: boolean; reverse: boolean; add_file: boolean }
export type EntryRow = EntryRecord & { allowed: EntryAllowed };
export type EntryDetail = EntryDetailData & { allowed: EntryAllowed };
export const ENTRY_FILE_LIMIT = 5;

/* ---------- ledger and trial balance ---------- */

/** At most this many lines in one ledger or rows in one trial balance (400 REPORT_TOO_LARGE). */
export const MAX_REPORT_LINES = 5000;
export const reportTooLarge = () => new AppError(400, 'REPORT_TOO_LARGE', `At most ${MAX_REPORT_LINES} lines in one report; choose fewer days`,
  { max_lines: MAX_REPORT_LINES });

export const ledgerQuerySchema = z.object({ account_id: idSchema, date_from: dateParam.optional(), date_to: dateParam.optional() })
  .strict().refine(inOrder, ORDER_ISSUE);
export type LedgerQuery = z.infer<typeof ledgerQuerySchema>;
export interface LedgerLine {
  entry_id: string;
  number: string;
  kind: EntryKind;
  date: string;
  narration: string;
  remark: string | null;
  debit: string;
  credit: string;
  /** Running balance after the line: Σ debit − Σ credit of the account so far (negative: a credit balance). */
  balance: string;
}
export interface Ledger {
  account: Account;
  date_from: string | null;
  date_to: string | null;
  /** Balance before `date_from` (0.00 without it), signed as `LedgerLine.balance`. */
  opening_balance: string;
  lines: LedgerLine[];
  totals: { debit: string; credit: string };
  closing_balance: string;
}

export const trialBalanceQuerySchema = z.object({
  date_from: dateParam.optional(), date_to: dateParam.optional(),
  /** Hide accounts with no opening balance and no movement (the default). */
  hide_empty: boolParam.optional(),
}).strict().refine(inOrder, ORDER_ISSUE);
export type TrialBalanceQuery = z.infer<typeof trialBalanceQuerySchema>;
export interface TrialBalanceFigures {
  opening_debit: string; opening_credit: string; movement_debit: string; movement_credit: string; closing_debit: string; closing_credit: string;
}
export interface TrialBalanceRow extends TrialBalanceFigures { account: Pick<Account, 'id' | 'code' | 'name' | 'account_group'> }
export interface TrialBalance {
  date_from: string | null;
  date_to: string | null;
  rows: TrialBalanceRow[];
  /** Of every account, also the hidden ones. */
  totals: TrialBalanceFigures;
  /** closing debit − closing credit of the totals; 0.00 when the books balance. */
  difference: string;
}

/* ---------- CSV ---------- */

export const ACCOUNT_CSV_COLUMNS = ['Code', 'Account', 'Group', 'Written by', 'Names', 'Active'] as const;
export const accountCells = (account: Account): Cell[] => [
  text(account.code), text(account.name), text(account.account_group), text(account.hand_allowed ? (account.system_key ? 'Software and hand' : 'Hand') : 'Software'),
  text(account.party_kind), text(account.active ? 'Yes' : 'No'),
];

export const ENTRY_CSV_COLUMNS = ['Number', 'Date', 'Kind', 'Narration', 'Reference', 'Amount', 'State', 'Written by', 'Written at', 'Decided by', 'Reason'] as const;
export const entryCells = (entry: EntryRecord): Cell[] => [
  text(entry.number), text(entry.entry_date), text(entry.kind), text(entry.narration), text(entry.reference), num(entry.amount), text(entry.state),
  text(entry.created_by_name), moment(entry.created_at), text(entry.decision?.by), text(entry.decision?.reason),
];

export const LEDGER_CSV_COLUMNS = ['Date', 'Number', 'Narration', 'Remark', 'Debit', 'Credit', 'Balance'] as const;
export function ledgerCells(ledger: Ledger): Cell[][] {
  return [
    [text(ledger.date_from), text(null), text('Opening balance'), text(null), num(null), num(null), num(ledger.opening_balance)],
    ...ledger.lines.map(line => [text(line.date), text(line.number), text(line.narration), text(line.remark), num(line.debit), num(line.credit), num(line.balance)]),
    [text(ledger.date_to), text(null), text('Total'), text(null), num(ledger.totals.debit), num(ledger.totals.credit), num(ledger.closing_balance)],
  ];
}

export const TRIAL_BALANCE_CSV_COLUMNS = ['Code', 'Account', 'Opening Dr', 'Opening Cr', 'Dr', 'Cr', 'Closing Dr', 'Closing Cr'] as const;
const figureCells = (row: TrialBalanceFigures): Cell[] => [
  num(row.opening_debit), num(row.opening_credit), num(row.movement_debit), num(row.movement_credit), num(row.closing_debit), num(row.closing_credit),
];
export function trialBalanceCells(report: TrialBalance): Cell[][] {
  return [
    ...report.rows.map(row => [text(row.account.code), text(row.account.name), ...figureCells(row)]),
    [text(null), text('Total'), ...figureCells(report.totals)],
  ];
}
