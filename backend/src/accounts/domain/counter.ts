import { z } from 'zod';
import { AppError } from '../../errors.js';
import { karachiDateTime, num, text, type Cell } from '../../platform/text/csv.js';
import { money, signedPaisa } from '../../platform/text/money.js';
import { plainText } from '../../platform/text/plain-text.js';
import { bigintText, cursorParam, dateParam, limitParam } from '../../platform/validation/paging.js';
import { idSchema, rupees } from '../../platform/validation/schemas.js';
import { formatEntryNumber, MAX_ENTRY_LINES, type Account, type EntryKind } from './ledger.js';
import type { PendingEvent } from './stock-entries.js';

/**
 * Mahir parity slice 10.3, entries from the counter (docs/engineering/mahir-10.3-counter-entries-contract.md 2, 5 to 8):
 * request schemas, answer shapes, the CSV of "to sort" and the comparison of the checks. The posting rules are in the
 * database (acc_counter_day_lines). Money travels as decimal strings; sums are exact (whole paisa).
 */

/* ---------- links ---------- */

export const linkInputSchema = z.object({ account_id: idSchema.nullable() }).strict();
export type LinkSource = 'HEAD' | 'METHOD';
/** The payment methods that lead to an account of the Owner's choice; the others have a fixed one (contract 5). */
export const LINKABLE_METHOD_KINDS: readonly string[] = ['ONLINE', 'BANK'];

export interface Link {
  id: string;
  name: string;
  active: boolean;
  account: Account | null;
  /** The account can still take the link; null without an account. false: its money goes to "to sort". */
  fits: boolean | null;
}
export interface Links { heads: Link[]; methods: (Link & { kind: string })[] }

/* ---------- posting ---------- */

/** The answers of acc_post_counter_day (contract 2.2). */
export type PostingAnswer = 'POSTED' | 'NOTHING_TO_POST' | 'ALREADY_POSTED' | 'DAY_OPEN' | 'DAY_NOT_FOUND' | 'NO_OPENING' | 'NOT_SETTLED' | 'BUSY' | 'READ_ONLY_COPY';
export type PendingReason = 'DAY_OPEN' | 'NO_YEAR' | 'YEAR_CLOSED' | 'MONTH_LOCKED' | 'WAITING';
export interface PendingDay { day_id: string; business_date: string; closed_at: string | null; reason: PendingReason }
/** `posted` and `nothing` count business days, `posted_events` and `nothing_events` bills, returns, supplier money and wastage (10.4b). */
export interface PostingRun {
  posted: number; nothing: number; pending: Omit<PendingDay, 'closed_at'>[]; busy: boolean;
  posted_events: number; nothing_events: number; pending_events: PendingEvent[];
}
export const postingRunSchema = z.object({}).strict();

/* ---------- to sort ---------- */

export const TO_SORT_KEYS = { CASH: 'CASH_TO_SORT', BANK: 'BANK_TO_SORT' } as const;
export type ToSortAccount = keyof typeof TO_SORT_KEYS;

const toSortFilters = {
  account: z.enum(['CASH', 'BANK']).optional(),
  /** OPEN: not yet sorted in full (what waits for the Owner is still open). */
  state: z.enum(['OPEN', 'ALL']).default('OPEN'),
  from: dateParam.optional(),
  to: dateParam.optional(),
};
const inOrder = (value: { from?: string | undefined; to?: string | undefined }) => !value.from || !value.to || value.from <= value.to;
const ORDER_ISSUE = { message: 'from must not be after to', path: ['from'] };
export const toSortExportQuerySchema = z.object(toSortFilters).strict().refine(inOrder, ORDER_ISSUE);
export type ToSortFilters = z.infer<typeof toSortExportQuerySchema>;
/** Entry date, series, number and line: the order of the list. */
const toSortCursor = z.tuple([dateParam, z.enum(['JV', 'AE']), bigintText, z.number().int().min(1).max(32767)]);
export type ToSortCursor = z.infer<typeof toSortCursor>;
export const toSortQuerySchema = z.object({ ...toSortFilters, limit: limitParam.optional(), cursor: cursorParam(toSortCursor).optional() })
  .strict().refine(inOrder, ORDER_ISSUE);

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
  /** The entry's text, only for a line without a remark: the reader may not be allowed to see the entry (PKQ-260). */
  narration: string | null;
  /** Debit: where the money went is to be found; credit: where it came from. An online payment without a link is a debit. */
  debit: string;
  credit: string;
  sorted_amount: string;
  /** In sorting entries the Owner has not decided. */
  waiting_amount: string;
  left_amount: string;
  /** A reversal of its entry waits for the Owner: it cannot be sorted now. */
  reversal_waiting: boolean;
}
/** Of the lines the filters choose, per account (both accounts always). */
export interface ToSortTotal {
  account: ToSortAccount; lines: number; debit: string; credit: string; sorted: string; waiting: string; left_debit: string; left_credit: string;
}
export interface ToSortPage { totals: ToSortTotal[]; lines: ToSortLine[]; next_cursor: string | null }

const settleSchema = z.object({ line_id: idSchema, amount: rupees('amount') }).strict();
const sortLineSchema = z.object({
  account_id: idSchema, debit: rupees('debit').optional(), credit: rupees('credit').optional(), remark: plainText('remark', 1, 200).optional(),
}).strict();
export const sortInputSchema = z.object({
  entry_date: dateParam,
  narration: plainText('narration', 1, 500),
  settles: z.array(settleSchema).min(1).max(MAX_ENTRY_LINES)
    .refine(rows => new Set(rows.map(row => row.line_id)).size === rows.length, 'Name each line once'),
  lines: z.array(sortLineSchema).max(MAX_ENTRY_LINES),
}).strict();
export type SortInput = z.infer<typeof sortInputSchema>;

export const alreadySorted = (details?: Record<string, unknown>) =>
  new AppError(409, 'ALREADY_SORTED', 'Less than this amount is left to sort on this line', details);
export const sortBeforeLine = (details?: Record<string, unknown>) =>
  new AppError(409, 'SORT_BEFORE_LINE', 'A line is not sorted before its own day', details);

export const TO_SORT_CSV_COLUMNS = ['Date', 'Entry', 'Account', 'Rule', 'Reason', 'Where did it go?', 'Where did it come from?', 'Sorted', 'Waiting', 'Left', 'Days old'] as const;
export const toSortCells = (line: ToSortLine): Cell[] => [
  text(line.date), text(line.entry_number), text(line.account), text(line.rule ?? line.kind), text(line.remark ?? line.narration), num(line.debit), num(line.credit),
  num(line.sorted_amount), num(line.waiting_amount), num(line.left_amount), num(line.days_old),
];

/* ---------- checks ---------- */

export const checksQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month: YYYY-MM').refine(value => dateParam.safeParse(`${value}-01`).success, 'month: YYYY-MM'),
}).strict();

/** `difference` = ledger − source. */
export interface Compared { ledger: string; source: string; difference: string }
export interface NamedDifference extends Compared {
  id: string;
  /** null without the caller's right to see customers (customer.view) or riders (pos.rider.view). */
  name: string | null;
}
export const CHECK_KINDS = ['CASH', 'CARD', 'BANK', 'CREDIT'] as const;
export type CheckKind = typeof CHECK_KINDS[number];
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
  /** S-1. `cancelled_later`: sales of earlier days taken off on this day (C4); in no day report. */
  sales: (Compared & { cancelled_later: string }) | null;
  /** S-3. */
  methods: (Compared & { kind: CheckKind })[] | null;
  /** S-2, S-4, S-5: balances at the end of the date, on its last day; null while a day up to it has no entry. */
  counter_cash: (Compared & { counters: { id: string; name: string; counted: string }[] }) | null;
  rider_cash: PartyCheck | null;
  rider_debt: PartyCheck | null;
  customers: PartyCheck | null;
  /** PKQ-266: what is still to come from Due orders; a total, as the account's lines name no order. */
  due_orders: Compared | null;
}
/** What the counter's days are compared with; the whole answer adds purchase and stock (stock-entries.ts). */
export interface CounterChecks {
  month: string;
  /** The day the books start; null: no opening balances yet, so nothing is compared. */
  start_date: string | null;
  checked_at: string;
  /** How many of the comparisons below differ; pending days are not in it. */
  differences: number;
  /** No difference, and no pending day other than an open one (S-8). */
  all_equal: boolean;
  days: CheckedDay[];
  /** Every day without its entry, of any month. */
  pending: PendingDay[];
  /** S-7, now. */
  to_sort: (Compared & { account: ToSortAccount })[];
  /** S-8, now: Σ debit (ledger) and Σ credit (source) of everything that counts. */
  both_sides: Compared;
}

/** Differences only (ledger − source). `Names that differ`: riders and customers, as two of them can cancel out in their column. */
export const CHECKS_CSV_COLUMNS = ['Date', 'Closed at', 'Entry', 'State', 'Sales', 'Counter cash', 'Paid in cash', 'Paid by card', 'Paid online or bank', 'Paid on credit',
  'Rider cash', 'Rider debt', 'Customers', 'Due orders', 'Names that differ', 'Cancelled later'] as const;
/** One day per row; empty: not compared. */
export const checkCells = (day: CheckedDay): Cell[] => {
  const parties = [day.rider_cash, day.rider_debt, day.customers];
  const names = parties.every(x => x === null) ? null : parties.reduce((sum, x) => sum + (x?.differing.length ?? 0), 0);
  return [
    text(day.business_date), text(day.closed_at && karachiDateTime(day.closed_at)), text(day.entry?.number), text(day.state), num(day.sales?.difference), num(day.counter_cash?.difference),
    ...CHECK_KINDS.map(kind => num(day.methods?.find(x => x.kind === kind)?.difference)), ...parties.map(x => num(x?.difference)), num(day.due_orders?.difference), num(names), num(day.sales?.cancelled_later),
  ];
};

export type BalanceKey = 'COUNTER_CASH' | 'RIDER_CASH' | 'RIDER_DEBT' | 'CUSTOMERS' | 'DUE_ORDERS';
export interface CheckFigures {
  days: { day_id: string; business_date: string; closed_at: string | null; entry: { id: string; series: string; number: string } | null }[];
  pending: PendingDay[];
  /** Debit − credit of the day's entry per rule and side: SALE = sales, delivery, tax and discount. */
  rules: { day_id: string; rule: string; side: CheckKind | 'SALE' | 'OTHER'; amount: string }[];
  /** Debit − credit per date of the month and name; date null = before the month. */
  movements: { key: BalanceKey; date: string | null; party_id: string | null; amount: string }[];
  /** The day report's money per day id. */
  reports: ReadonlyMap<string, { sales_total: string; methods: { kind: string; amount: string }[] }>;
  /** pos_accounts_opening_read at the end of each date; DUE_ORDERS is one sum without a party. */
  balances: { date: string; part: 'COUNTER_CASH' | 'CUSTOMER' | 'RIDER_CASH' | 'RIDER_DEBT' | 'DUE_ORDERS'; party_id: string | null; party_name: string | null; amount: string }[];
  names: ReadonlyMap<string, string>;
  to_sort: { account: ToSortAccount; ledger: string; listed: string }[];
  totals: { debit: string; credit: string };
}

const S1_RULES = ['C1', 'C2'];
const S3_RULES = ['C1', 'C3', 'C11', 'C13'];
export const compared = (ledger: bigint, source: bigint): Compared => ({ ledger: money(ledger), source: money(source), difference: money(ledger - source) });
const total = (amounts: Iterable<string>) => { let sum = 0n; for (const amount of amounts) sum += signedPaisa(amount); return sum; };
const reportKind = (kind: string): CheckKind => (kind === 'ONLINE' || kind === 'BANK' ? 'BANK' : kind as CheckKind);

/** The dates whose balances can be compared: closed days only, and no day up to the date is still without its entry. */
export function comparableDates(days: readonly { business_date: string }[], pending: readonly PendingDay[]): string[] {
  const first = pending.reduce<string | null>((min, day) => (min === null || day.business_date < min ? day.business_date : min), null);
  return [...new Set(days.map(day => day.business_date))].filter(date => first === null || date < first).sort();
}

/** Contract 7: every comparison of the month. `may`: whose names the caller may see. */
export function buildChecks(month: string, startDate: string | null, checkedAt: string, f: CheckFigures, may: { customers: boolean; riders: boolean }): CounterChecks {
  const reasons = new Map(f.pending.map(day => [day.day_id, day.reason]));
  const dates = new Set(comparableDates(f.days, f.pending));
  const lastOfDate = new Map(f.days.map(day => [day.business_date, day.day_id]));

  const parties = (date: string, key: BalanceKey, part: string, mayName: boolean): PartyCheck => {
    const both = new Map<string, { ledger: bigint; source: bigint; name: string | null }>();
    const of = (id: string) => both.get(id) ?? both.set(id, { ledger: 0n, source: 0n, name: f.names.get(id) ?? null }).get(id)!;
    for (const x of f.movements) if (x.key === key && (x.date === null || x.date <= date)) of(x.party_id!).ledger += signedPaisa(x.amount);
    for (const x of f.balances) {
      if (x.part !== part || x.date !== date) continue;
      const row = of(x.party_id!);
      row.source += signedPaisa(x.amount);
      row.name = x.party_name;
    }
    const rows = [...both].map(([id, x]) => ({ id, name: mayName ? x.name : null, ledger: x.ledger, source: x.source }));
    const differing = rows.filter(x => x.ledger !== x.source).map(x => ({ id: x.id, name: x.name, ...compared(x.ledger, x.source) }));
    return { ...compared(rows.reduce((sum, x) => sum + x.ledger, 0n), rows.reduce((sum, x) => sum + x.source, 0n)), equal: differing.length === 0, differing };
  };
  const whole = (date: string, key: 'COUNTER_CASH' | 'DUE_ORDERS') => compared(
    total(f.movements.filter(x => x.key === key && (x.date === null || x.date <= date)).map(x => x.amount)), total(f.balances.filter(x => x.part === key && x.date === date).map(x => x.amount)));
  const counterCash = (date: string) => {
    const counters = f.balances.filter(x => x.date === date && x.part === 'COUNTER_CASH').map(x => ({ id: x.party_id!, name: x.party_name!, counted: money(signedPaisa(x.amount)) }));
    return { ...whole(date, 'COUNTER_CASH'), counters };
  };

  const days = f.days.map((day): CheckedDay => {
    const reason = reasons.get(day.day_id);
    const entry = day.entry && { id: day.entry.id, number: formatEntryNumber(day.entry.series, day.entry.number) };
    const head = { day_id: day.day_id, business_date: day.business_date, closed_at: day.closed_at, state: reason ?? (entry ? 'POSTED' as const : 'NOTHING_TO_POST' as const), entry };
    if (reason !== undefined) return { ...head, sales: null, methods: null, counter_cash: null, rider_cash: null, rider_debt: null, customers: null, due_orders: null };
    const own = f.rules.filter(x => x.day_id === day.day_id);
    const sum = (rules: readonly string[], side: string) => total(own.filter(x => rules.includes(x.rule) && x.side === side).map(x => x.amount));
    const report = f.reports.get(day.day_id)!;
    const balances = dates.has(day.business_date) && lastOfDate.get(day.business_date) === day.day_id;
    return {
      ...head,
      sales: { ...compared(-sum(S1_RULES, 'SALE'), signedPaisa(report.sales_total)), cancelled_later: money(sum(['C4'], 'SALE')) },
      methods: CHECK_KINDS.map(kind => ({
        kind,
        // A collection's own line on the customer (C11, credit side) is no payment by credit.
        ...compared(sum(kind === 'CREDIT' ? S3_RULES.filter(rule => rule !== 'C11') : S3_RULES, kind), total(report.methods.filter(x => reportKind(x.kind) === kind).map(x => x.amount))),
      })),
      counter_cash: balances ? counterCash(day.business_date) : null,
      rider_cash: balances ? parties(day.business_date, 'RIDER_CASH', 'RIDER_CASH', may.riders) : null,
      rider_debt: balances ? parties(day.business_date, 'RIDER_DEBT', 'RIDER_DEBT', may.riders) : null,
      customers: balances ? parties(day.business_date, 'CUSTOMERS', 'CUSTOMER', may.customers) : null,
      due_orders: balances ? whole(day.business_date, 'DUE_ORDERS') : null,
    };
  });

  const toSort = f.to_sort.map(x => ({ account: x.account, ...compared(signedPaisa(x.ledger), signedPaisa(x.listed)) }));
  const bothSides = compared(signedPaisa(f.totals.debit), signedPaisa(f.totals.credit));
  const plain = [...days.flatMap(day => [day.sales, day.counter_cash, day.due_orders, ...(day.methods ?? [])]), ...toSort, bothSides];
  const differences = plain.filter(x => x !== null && x.difference !== '0.00').length
    + days.flatMap(day => [day.rider_cash, day.rider_debt, day.customers]).filter(x => x !== null && !x.equal).length;
  return {
    month, start_date: startDate, checked_at: checkedAt, differences, all_equal: differences === 0 && f.pending.every(day => day.reason === 'DAY_OPEN'),
    days, pending: f.pending, to_sort: toSort, both_sides: bothSides,
  };
}
