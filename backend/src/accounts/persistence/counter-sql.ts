import type { PoolClient } from 'pg';
import { toPage } from '../../platform/validation/paging.js';
import { readDayReportMoney, readPartyNames, type AccountsHead, type AccountsMethod } from '../../pos/application/accounts-read-contract.js';
import {
  comparableDates, LINKABLE_METHOD_KINDS, TO_SORT_KEYS, type BalanceKey, type CheckFigures, type Links, type LinkSource, type PendingDay, type ToSortAccount,
  type ToSortCursor, type ToSortFilters, type ToSortLine, type ToSortPage, type ToSortTotal,
} from '../domain/counter.js';
import { formatEntryNumber, type Account } from '../domain/ledger.js';
import { accountRows } from './ledger-sql.js';
import { money, ymd } from './sql-text.js';

/**
 * Mahir parity slice 10.3, reads (docs/engineering/mahir-10.3-counter-entries-contract.md 2, 5 to 8). What is pending comes only
 * from acc_pending_days, what is to sort only from the view acc_to_sort_line; POS is read through its read functions and its
 * application read contract. The branch is always `$1`.
 */
type Db = Pick<PoolClient, 'query'>;

export async function pendingDays(db: Db, branchId: string): Promise<PendingDay[]> {
  const rows = (await db.query<Omit<PendingDay, 'closed_at'> & { closed_at: Date | null }>(
    `SELECT day_id, ${ymd('business_date')} AS business_date, closed_at, reason FROM acc_pending_days($1) ORDER BY business_date, closed_at NULLS LAST, day_id`,
    [branchId])).rows;
  return rows.map(row => ({ ...row, closed_at: row.closed_at?.toISOString() ?? null }));
}

/** Null: the branch has no live opening entry, so its books have not begun. */
export async function booksStart(db: Db, branchId: string): Promise<{ start_date: string; cut_off_at: Date } | null> {
  return (await db.query<{ start_date: string; cut_off_at: Date }>(`SELECT ${ymd('start_date')} AS start_date, cut_off_at FROM acc_books_start($1)`, [branchId])).rows[0] ?? null;
}

/* ---------- links ---------- */

export const LINK_COLUMN: Readonly<Record<LinkSource, 'expense_head_id' | 'payment_method_id'>> = { HEAD: 'expense_head_id', METHOD: 'payment_method_id' };

export async function linksOf(db: Db, branchId: string, sources: { heads: AccountsHead[]; methods: AccountsMethod[] }): Promise<Links> {
  const accounts = new Map((await accountRows(db, branchId)).map(account => [account.id, account]));
  const links = new Map((await db.query<{ source_id: string; account_id: string; fits: boolean }>(
    `SELECT COALESCE(expense_head_id, payment_method_id) AS source_id, account_id, acc_link_fits(account_id, payment_method_id IS NOT NULL) AS fits
     FROM acc_link WHERE branch_id = $1 AND account_id IS NOT NULL`, [branchId])).rows.map(row => [row.source_id, row]));
  const link = (id: string): { account: Account | null; fits: boolean | null } => {
    const row = links.get(id);
    return row ? { account: accounts.get(row.account_id)!, fits: row.fits } : { account: null, fits: null };
  };
  return {
    heads: sources.heads.map(head => ({ ...head, ...link(head.id) })),
    methods: sources.methods.filter(method => LINKABLE_METHOD_KINDS.includes(method.kind)).map(method => ({ ...method, ...link(method.id) })),
  };
}

/* ---------- to sort ---------- */

const TO_SORT_ACCOUNT = `CASE t.system_key WHEN '${TO_SORT_KEYS.CASH}' THEN 'CASH' ELSE 'BANK' END`;
interface ToSortDbRow extends Omit<ToSortLine, 'entry_number'> { series: ToSortCursor[1]; number: string; line_no: number }

function toSortWhere(branchId: string, filters: ToSortFilters): { params: unknown[]; where: string[]; at: (value: unknown) => string } {
  const params: unknown[] = [branchId];
  const at = (value: unknown) => `$${params.push(value)}`;
  const where = ['t.branch_id = $1'];
  if (filters.state === 'OPEN') where.push('t.debit + t.credit > t.sorted_amount');
  if (filters.from) where.push(`t.entry_date >= ${at(filters.from)}::date`);
  if (filters.to) where.push(`t.entry_date <= ${at(filters.to)}::date`);
  return { params, where, at };
}

/** At most `limit` + 1 lines, oldest first. */
async function toSortRows(db: Db, branchId: string, filters: ToSortFilters, limit: number, cursor?: ToSortCursor, lineIds?: readonly string[]): Promise<ToSortDbRow[]> {
  const { params, where, at } = toSortWhere(branchId, filters);
  if (filters.account) where.push(`t.system_key = ${at(TO_SORT_KEYS[filters.account])}`);
  if (lineIds) where.push(`t.line_id = ANY (${at(lineIds)}::uuid[])`);
  if (cursor) where.push(`(t.entry_date, t.series, t.entry_number, t.line_no) > (${at(cursor[0])}::date, ${at(cursor[1])}, ${at(cursor[2])}::bigint, ${at(cursor[3])}::int)`);
  return (await db.query<ToSortDbRow>(
    `SELECT t.line_id, ${TO_SORT_ACCOUNT} AS account, t.entry_id, t.series, t.entry_number::text AS number, t.line_no, t.kind, t.rule, ${ymd('t.entry_date')} AS date,
            acc_today() - t.entry_date AS days_old, t.remark, CASE WHEN t.remark IS NULL THEN e.narration END AS narration, ${money('t.debit')} AS debit, ${money('t.credit')} AS credit,
            ${money('t.sorted_amount')} AS sorted_amount, ${money('t.waiting_amount')} AS waiting_amount, ${money('t.left_amount')} AS left_amount, t.reversal_waiting
     FROM acc_to_sort_line t JOIN acc_entry e ON e.id = t.entry_id WHERE ${where.join(' AND ')}
     ORDER BY t.entry_date, t.series, t.entry_number, t.line_no LIMIT ${at(limit + 1)}`, params)).rows;
}
const toLine = ({ series, number, line_no: _lineNo, ...row }: ToSortDbRow): ToSortLine => { void _lineNo; return { ...row, entry_number: formatEntryNumber(series, number) }; };

export async function toSortPage(db: Db, branchId: string, filters: ToSortFilters, limit: number, cursor?: ToSortCursor): Promise<ToSortPage> {
  const page = toPage(await toSortRows(db, branchId, filters, limit, cursor), limit, row => [row.date, row.series, row.number, row.line_no], toLine);
  const { params, where } = toSortWhere(branchId, filters);
  const totals = new Map((await db.query<ToSortTotal>(
    `SELECT ${TO_SORT_ACCOUNT} AS account, count(*)::int AS lines, ${money('sum(t.debit)')} AS debit, ${money('sum(t.credit)')} AS credit, ${money('sum(t.sorted_amount)')} AS sorted,
            ${money('sum(t.waiting_amount)')} AS waiting, ${money('COALESCE(sum(t.left_amount) FILTER (WHERE t.debit > 0), 0)')} AS left_debit,
            ${money('COALESCE(sum(t.left_amount) FILTER (WHERE t.credit > 0), 0)')} AS left_credit
     FROM acc_to_sort_line t WHERE ${where.join(' AND ')} GROUP BY t.system_key`, params)).rows.map(row => [row.account, row]));
  const none = (account: ToSortAccount): ToSortTotal =>
    ({ account, lines: 0, debit: '0.00', credit: '0.00', sorted: '0.00', waiting: '0.00', left_debit: '0.00', left_credit: '0.00' });
  return { totals: (['CASH', 'BANK'] as const).map(account => totals.get(account) ?? none(account)), lines: page.rows, next_cursor: page.next_cursor };
}

export async function toSortExport(db: Db, branchId: string, filters: ToSortFilters, max: number): Promise<ToSortLine[]> {
  return (await toSortRows(db, branchId, filters, max)).map(toLine);
}

/** These lines, exactly as the list shows them. */
export async function toSortLines(db: Db, branchId: string, lineIds: readonly string[]): Promise<ToSortLine[]> {
  if (lineIds.length === 0) return [];
  return (await toSortRows(db, branchId, { state: 'ALL' }, lineIds.length, undefined, lineIds)).map(toLine);
}

export interface SortTarget { line_id: string; account_id: string; is_debit: boolean; left: string; date: string; reversal_waiting: boolean }
export async function sortTargets(db: Db, branchId: string, lineIds: readonly string[]): Promise<Map<string, SortTarget>> {
  return new Map((await db.query<SortTarget>(
    `SELECT line_id, account_id, debit > 0 AS is_debit, ${money('left_amount')} AS left, ${ymd('entry_date')} AS date, reversal_waiting
     FROM acc_to_sort_line WHERE branch_id = $1 AND line_id = ANY ($2::uuid[])`, [branchId, lineIds])).rows.map(row => [row.line_id, row]));
}

/* ---------- checks ---------- */

const BALANCE_KEYS: readonly BalanceKey[] = ['COUNTER_CASH', 'RIDER_CASH', 'RIDER_DEBT', 'CUSTOMERS', 'DUE_ORDERS'];

/** Contract 7: both sides of every comparison of the month, in the caller's one read-only snapshot. */
export async function checkFigures(client: PoolClient, branchId: string, month: string, books: { start_date: string; cut_off_at: Date } | null): Promise<CheckFigures> {
  const first = `${month}-01`;
  const pending = await pendingDays(client, branchId);
  const days = books === null ? [] : (await client.query<{ day_id: string; business_date: string; closed_at: Date | null; entry_id: string | null; series: string; number: string }>(
    `SELECT d.day_id, ${ymd('d.business_date')} AS business_date, d.closed_at, e.id AS entry_id, e.series, e.entry_number::text AS number
     FROM pos_accounts_days_read($1, greatest($2::date, $3::date)) d
     LEFT JOIN acc_entry e ON e.branch_id = $1 AND e.source_kind = 'POS_DAY' AND e.source_id = d.day_id AND e.source_step = 'CLOSE'
     WHERE d.business_date < ($2::date + interval '1 month')::date ORDER BY d.business_date, d.closed_at NULLS LAST, d.day_id`, [branchId, first, books.start_date])).rows;
  const waiting = new Set(pending.map(day => day.day_id));
  const done = days.filter(day => !waiting.has(day.day_id));

  const rules = (await client.query<CheckFigures['rules'][number]>(
    `SELECT e.source_id AS day_id, l.rule, x.side, ${money('sum(l.debit - l.credit)')} AS amount
     FROM acc_entry e JOIN acc_ledger_line l ON l.entry_id = e.id JOIN acc_account a ON a.id = l.account_id
     CROSS JOIN LATERAL (SELECT CASE WHEN a.system_key IN ('SALES', 'DELIVERY_INCOME', 'SALES_TAX', 'DISCOUNT') THEN 'SALE' WHEN a.system_key = 'COUNTER_CASH' THEN 'CASH'
       WHEN a.system_key = 'CARD_CLEARING' THEN 'CARD' WHEN a.system_key = 'CUSTOMERS' THEN 'CREDIT'
       WHEN a.system_key IS NULL OR a.system_key = 'BANK_TO_SORT' THEN 'BANK' ELSE 'OTHER' END AS side) x
     WHERE e.branch_id = $1 AND e.source_kind = 'POS_DAY' AND e.source_step = 'CLOSE' AND e.source_id = ANY ($2::uuid[]) GROUP BY e.source_id, l.rule, x.side`,
    [branchId, done.map(day => day.day_id)])).rows;

  const dates = comparableDates(done, pending);
  const movements = dates.length === 0 ? [] : (await client.query<CheckFigures['movements'][number]>(
    `SELECT a.system_key AS key, CASE WHEN l.entry_date >= $2::date THEN ${ymd('l.entry_date')} END AS date, COALESCE(l.customer_id, l.rider_id) AS party_id,
            ${money('sum(l.debit - l.credit)')} AS amount
     FROM acc_account a JOIN acc_ledger_line l ON l.branch_id = a.branch_id AND l.account_id = a.id AND l.entry_date <= $3::date
     WHERE a.branch_id = $1 AND a.system_key = ANY ($4::text[]) GROUP BY 1, 2, 3`, [branchId, first, dates.at(-1), BALANCE_KEYS])).rows;
  const balances = dates.length === 0 ? [] : (await client.query<CheckFigures['balances'][number]>(
    `SELECT ${ymd('d.date')} AS date, r.part, r.party_id, r.party_name, r.amount::text AS amount
     FROM unnest($2::date[]) AS d(date) CROSS JOIN LATERAL pos_accounts_opening_read($1, d.date + 1, $3::timestamptz) r ORDER BY d.date, lower(r.party_name), r.party_id`,
    [branchId, dates, books!.cut_off_at])).rows;

  const reports = new Map<string, Awaited<ReturnType<typeof readDayReportMoney>>>();
  for (const day of done) reports.set(day.day_id, await readDayReportMoney(client, day.day_id));

  const toSort = (await client.query<CheckFigures['to_sort'][number]>(
    `SELECT CASE a.system_key WHEN '${TO_SORT_KEYS.CASH}' THEN 'CASH' ELSE 'BANK' END AS account,
            ${money('COALESCE((SELECT sum(l.debit - l.credit) FROM acc_ledger_line l WHERE l.branch_id = $1 AND l.account_id = a.id), 0)')} AS ledger,
            ${money(`COALESCE((SELECT sum((t.debit + t.credit - t.sorted_amount) * CASE WHEN t.debit > 0 THEN 1 ELSE -1 END) FROM acc_to_sort_line t
              WHERE t.branch_id = $1 AND t.account_id = a.id), 0)`)} AS listed
     FROM acc_account a WHERE a.branch_id = $1 AND a.system_key = ANY ($2::text[]) ORDER BY a.system_key DESC`, [branchId, Object.values(TO_SORT_KEYS)])).rows;
  const totals = (await client.query<{ debit: string; credit: string }>(
    `SELECT ${money('COALESCE(sum(debit), 0)')} AS debit, ${money('COALESCE(sum(credit), 0)')} AS credit FROM acc_ledger_line WHERE branch_id = $1`, [branchId])).rows[0]!;
  const partyIds = [...new Set(movements.flatMap(x => x.party_id ?? []))];
  return {
    days: days.map(({ entry_id: id, series, number, ...day }) => ({ ...day, closed_at: day.closed_at?.toISOString() ?? null, entry: id === null ? null : { id, series, number } })),
    pending, rules, movements, reports, balances, names: await readPartyNames(client, branchId, partyIds), to_sort: toSort, totals,
  };
}
