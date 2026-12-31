import type { PoolClient } from 'pg';
import { likePattern } from '../../platform/validation/paging.js';
import { ACCOUNT_GROUPS, CASH_SYSTEM_KEYS } from '../domain/chart.js';
import {
  entryNumberOf, formatEntryNumber, MAX_REPORT_LINES, reportTooLarge, type Account, type AccountListQuery, type EntryDetailData, type EntryFile,
  type EntryFilters, type EntryLine, type EntryRecord, type Ledger, type LedgerLine, type LedgerQuery, type TrialBalance, type TrialBalanceFigures,
  type TrialBalanceQuery, type TrialBalanceRow, type YearData, type YearsData,
} from '../domain/ledger.js';
import { readItemUnits } from '../../inventory/application/accounts-read-contract.js';
import { closeJson, closeOf, sourceRefs, type CloseJson } from './source-sql.js';
import { money, ymd } from './sql-text.js';

/**
 * Mahir parity slice 10.1, reads of the ledger (docs/engineering/mahir-10.1-ledger-core-contract.md 3, 7). An entry's
 * state comes only from the view acc_entry_state, every balance only from the view acc_ledger_line; every sum is made
 * by PostgreSQL. Queries take the branch as `$1`.
 */
type Db = Pick<PoolClient, 'query'>;

export const GROUP_ORDER = `array_position(ARRAY[${ACCOUNT_GROUPS.map(group => `'${group}'`).join(', ')}], a.account_group)`;
export const ACCOUNT_COLUMNS = `a.id, a.code, a.name, a.account_group, a.system_key, a.hand_allowed, a.party_kind,
  CASE WHEN a.system_key IN (${CASH_SYSTEM_KEYS.map(key => `'${key}'`).join(', ')}) THEN 'CASH' ELSE a.money_kind END AS money_kind, a.active`;
/** An entry that still waits for the Owner (the month lock's condition, as acc_guard_month). */
const WAITING_IN_MONTH = `(SELECT count(*) FROM acc_entry e WHERE e.branch_id = m.branch_id AND e.entry_date BETWEEN m.start_date AND m.end_date
  AND e.needs_decision AND NOT EXISTS (SELECT 1 FROM acc_entry_decision d WHERE d.entry_id = e.id))::int`;

/** The chart in group order, then by code. */
export async function accountRows(db: Db, branchId: string, query: AccountListQuery & { id?: string } = {}): Promise<Account[]> {
  const params: unknown[] = [branchId];
  const where = ['a.branch_id = $1'];
  if (query.id) where.push(`a.id = $${params.push(query.id)}::uuid`);
  if (query.active !== undefined) where.push(`a.active = $${params.push(query.active)}`);
  return (await db.query<Account>(`SELECT ${ACCOUNT_COLUMNS} FROM acc_account a WHERE ${where.join(' AND ')} ORDER BY ${GROUP_ORDER}, a.code, a.id`, params)).rows;
}

interface YearMonthRow {
  id: string; name: string; start_date: string; end_date: string; status: YearData['status']; month_id: string; month_start: string; month_end: string;
  month_status: 'OPEN' | 'LOCKED'; changed_by_name: string | null; changed_at: Date | null; reason: string | null; over: boolean; waiting_entries: number;
  before_start: boolean; unposted_days: number; unposted_events: number; close: CloseJson | null;
}

/** The years of the branch, newest first, each with its months in order; `yearId` narrows to one. */
export async function yearRows(db: Db, branchId: string, yearId?: string): Promise<YearData[]> {
  const result = await db.query<YearMonthRow>(
    `WITH pending AS MATERIALIZED (SELECT business_date FROM acc_pending_days($1)), event AS MATERIALIZED (SELECT entry_date, counts_from FROM acc_pending_events($1))
     SELECT y.id, y.name, ${ymd('y.start_date')} AS start_date, ${ymd('y.end_date')} AS end_date, y.status, m.id AS month_id,
            ${ymd('m.start_date')} AS month_start, ${ymd('m.end_date')} AS month_end, m.status AS month_status, u.display_name AS changed_by_name,
            m.changed_at, m.reason, (m.end_date < acc_today()) AS over, ${WAITING_IN_MONTH} AS waiting_entries,
            EXISTS (SELECT 1 FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id WHERE e.branch_id = m.branch_id AND e.kind = 'OPENING'
              AND e.entry_date > m.end_date AND s.state <> 'REVERSED') AS before_start,
            (SELECT count(*) FROM pending p WHERE p.business_date BETWEEN m.start_date AND m.end_date)::int AS unposted_days,
            (SELECT count(*) FROM event v WHERE v.entry_date >= m.start_date AND v.counts_from <= m.end_date AND (m.status = 'OPEN' OR v.entry_date <= m.end_date))::int AS unposted_events, ${closeJson('m')} AS close
     FROM acc_year y JOIN acc_month m ON m.year_id = y.id LEFT JOIN app_user u ON u.id = m.changed_by
     WHERE y.branch_id = $1 AND ($2::uuid IS NULL OR y.id = $2::uuid) ORDER BY y.start_date DESC, m.start_date`,
    [branchId, yearId ?? null],
  );
  const units = await readItemUnits(db, branchId, [...new Set(result.rows.flatMap(row => row.close?.unvalued.map(item => item.item_id) ?? []))]);
  const years = new Map<string, YearData>();
  for (const row of result.rows) {
    const year = years.get(row.id) ?? { id: row.id, name: row.name, start_date: row.start_date, end_date: row.end_date, status: row.status, months: [] };
    year.months.push({
      id: row.month_id, start_date: row.month_start, end_date: row.month_end, status: row.month_status, changed_by_name: row.changed_by_name,
      changed_at: row.changed_at?.toISOString() ?? null, reason: row.reason, over: row.over, waiting_entries: row.waiting_entries,
      before_start: row.before_start, unposted_days: row.unposted_days, unposted_events: row.unposted_events, close: closeOf(row.close, units),
    });
    years.set(row.id, year);
  }
  return [...years.values()];
}

export async function yearsData(db: Db, branchId: string): Promise<YearsData> {
  const today = (await db.query<{ today: string }>(`SELECT ${ymd('acc_today()')} AS today`)).rows[0]!.today;
  return { today, years: await yearRows(db, branchId) };
}

interface EntryDbRow {
  id: string; series: string; entry_number: string; kind: EntryRecord['kind']; entry_date: string; narration: string; reference: string | null;
  state: EntryRecord['state']; amount: string; created_by_name: string | null; created_role: string | null; created_at: Date; created_at_text: string;
  posted_at: Date | null; decision: 'APPROVED' | 'REJECTED' | null; decision_reason: string | null; decided_by_name: string | null; decided_at: Date | null;
  reverses_entry_id: string | null; reverses_series: string | null; reverses_number: string | null; reversal_id: string | null;
  reversal_series: string | null; reversal_number: string | null; file_count: number; source_kind: string | null; source_id: string | null;
}

const ENTRY_SELECT = `SELECT e.id, e.series, e.entry_number::text AS entry_number, e.kind, ${ymd('e.entry_date')} AS entry_date, e.narration, e.reference, s.state,
    ${money('(SELECT sum(l.debit) FROM acc_entry_line l WHERE l.entry_id = e.id)')} AS amount, uc.display_name AS created_by_name, e.created_role,
    e.created_at, e.created_at::text AS created_at_text, s.posted_at, s.decision, s.decision_reason, ud.display_name AS decided_by_name, s.decided_at,
    e.reverses_entry_id, o.series AS reverses_series, o.entry_number::text AS reverses_number, s.reversal_id, rv.series AS reversal_series,
    rv.entry_number::text AS reversal_number, (SELECT count(*) FROM acc_entry_file f WHERE f.entry_id = e.id)::int AS file_count,
    e.source_kind, e.source_id
  FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id
  LEFT JOIN app_user uc ON uc.id = e.created_by LEFT JOIN app_user ud ON ud.id = s.decided_by
  LEFT JOIN acc_entry o ON o.id = e.reverses_entry_id LEFT JOIN acc_entry rv ON rv.id = s.reversal_id`;

function toEntry(row: EntryDbRow): EntryRecord {
  return {
    id: row.id, number: formatEntryNumber(row.series, row.entry_number), kind: row.kind, entry_date: row.entry_date, narration: row.narration,
    reference: row.reference, state: row.state, amount: row.amount, created_by_name: row.created_by_name, created_role: row.created_role,
    created_at: row.created_at.toISOString(), posted_at: row.posted_at?.toISOString() ?? null,
    decision: row.decision ? { outcome: row.decision, reason: row.decision_reason, by: row.decided_by_name, at: row.decided_at!.toISOString() } : null,
    reverses: row.reverses_entry_id ? { id: row.reverses_entry_id, number: formatEntryNumber(row.reverses_series!, row.reverses_number!) } : null,
    reversal: row.reversal_id ? { id: row.reversal_id, number: formatEntryNumber(row.reversal_series!, row.reversal_number!) } : null,
    file_count: row.file_count, source_day_id: row.source_kind === 'POS_DAY' ? row.source_id : null,
  };
}

export interface EntryRowsQuery extends EntryFilters {
  id?: string | undefined;
  /** Only the entries this user wrote. */
  writerId?: string | undefined;
  cursor?: [string, string] | undefined;
  limit?: number | undefined;
}

/** Entries of the branch, newest first by (created_at, id); `key` = the cursor values of the row. */
export async function entryRows(db: Db, branchId: string, query: EntryRowsQuery): Promise<{ key: [string, string]; row: EntryRecord }[]> {
  const params: unknown[] = [branchId];
  const at = (value: unknown) => `$${params.push(value)}`;
  const where = ['e.branch_id = $1'];
  if (query.id) where.push(`e.id = ${at(query.id)}::uuid`);
  if (query.writerId) where.push(`e.created_by::text = ${at(query.writerId)}`);
  if (query.state) where.push(`s.state = ${at(query.state)}`);
  if (query.kind) where.push(`e.kind = ${at(query.kind)}`);
  if (query.date_from) where.push(`e.entry_date >= ${at(query.date_from)}::date`);
  if (query.date_to) where.push(`e.entry_date <= ${at(query.date_to)}::date`);
  if (query.search) {
    const pattern = at(likePattern(query.search));
    const number = entryNumberOf(query.search);
    const byNumber = number === null ? '' : ` OR (e.entry_number = ${at(number.number)}::bigint${number.series ? ` AND e.series = ${at(number.series)}` : ''})`;
    where.push(`(e.narration ILIKE ${pattern} OR e.reference ILIKE ${pattern}${byNumber})`);
  }
  if (query.cursor) where.push(`(e.created_at, e.id) < (${at(query.cursor[0])}::timestamptz, ${at(query.cursor[1])}::uuid)`);
  const result = await db.query<EntryDbRow>(
    `${ENTRY_SELECT} WHERE ${where.join(' AND ')} ORDER BY e.created_at DESC, e.id DESC${query.limit === undefined ? '' : ` LIMIT ${at(query.limit)}`}`,
    params,
  );
  const refs = await sourceRefs(db, branchId, result.rows);
  return result.rows.map(row => ({ key: [row.created_at_text, row.id], row: { ...toEntry(row), source_ref: refs.get(row.id) ?? null } }));
}

export async function entryFiles(db: Db, entryId: string, fileId?: string): Promise<EntryFile[]> {
  const result = await db.query<Omit<EntryFile, 'created_at'> & { created_at: Date }>(
    `SELECT f.id, f.media_type, f.size_bytes, f.created_at, u.display_name AS uploaded_by_name
     FROM acc_entry_file f LEFT JOIN app_user u ON u.id = f.uploaded_by
     WHERE f.entry_id = $1 AND ($2::uuid IS NULL OR f.id = $2::uuid) ORDER BY f.created_at, f.id`,
    [entryId, fileId ?? null],
  );
  return result.rows.map(row => ({ ...row, created_at: row.created_at.toISOString() }));
}

/** One entry with its lines and files; null when missing, of another branch or (with `writerId`) written by somebody else. */
export async function entryDetail(db: Db, id: string, branchId: string, writerId?: string): Promise<EntryDetailData | null> {
  const found = (await entryRows(db, branchId, { id, writerId }))[0];
  if (!found) return null;
  const lines = await db.query<Omit<EntryLine, 'account'> & { account_id: string; code: string; name: string }>(
    `SELECT l.line_no, l.account_id, a.code, a.name, l.debit::text AS debit, l.credit::text AS credit, l.remark, l.customer_id, l.supplier_id, l.rider_id,
            l.staff_id
     FROM acc_entry_line l JOIN acc_account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`,
    [id],
  );
  return {
    ...found.row,
    lines: lines.rows.map(({ account_id: accountId, code, name, ...line }) => ({ ...line, account: { id: accountId, code, name } })),
    files: await entryFiles(db, id),
  };
}

interface LedgerHead { opening: string; closing: string; total_debit: string; total_credit: string }
type LedgerDbLine = Omit<LedgerLine, 'number' | 'kind'> & { kind: LedgerLine['kind'] | null; series: string; entry_number: string };

/**
 * GET /ledger (one snapshot). The balance runs over every line of the account that counts, in the order entry date,
 * written at, entry, line; the dates cut a piece out of it, so opening + debit − credit = closing always holds.
 */
export async function ledgerOf(db: Db, query: LedgerQuery, branchId: string): Promise<Ledger | null> {
  const account = (await accountRows(db, branchId, { id: query.account_id }))[0];
  if (!account) return null;
  const result = await db.query<LedgerHead & LedgerDbLine>(
    `WITH line AS (
       SELECT l.entry_id, l.series, l.entry_number, l.kind, l.entry_date, l.narration, l.remark, l.debit, l.credit, row_number() OVER ordered AS n,
              sum(l.debit - l.credit) OVER ordered AS running, ($3::date IS NULL OR l.entry_date >= $3::date) AS shown
       FROM acc_ledger_line l
       WHERE l.branch_id = $1 AND l.account_id = $2 AND ($4::date IS NULL OR l.entry_date <= $4::date)
       WINDOW ordered AS (ORDER BY l.entry_date, l.created_at, l.entry_id, l.line_no ROWS UNBOUNDED PRECEDING)
     ), head AS (
       SELECT ${money('COALESCE(sum(debit - credit) FILTER (WHERE NOT shown), 0)')} AS opening, ${money('COALESCE(sum(debit - credit), 0)')} AS closing,
              ${money('COALESCE(sum(debit) FILTER (WHERE shown), 0)')} AS total_debit, ${money('COALESCE(sum(credit) FILTER (WHERE shown), 0)')} AS total_credit
       FROM line
     ), shown AS (
       SELECT * FROM line WHERE shown ORDER BY n LIMIT ${MAX_REPORT_LINES + 1}
     )
     SELECT head.*, s.entry_id, s.series, s.entry_number::text AS entry_number, s.kind, ${ymd('s.entry_date')} AS date, s.narration, s.remark,
            s.debit::text AS debit, s.credit::text AS credit, ${money('s.running')} AS balance
     FROM head LEFT JOIN shown s ON true ORDER BY s.n`,
    [branchId, query.account_id, query.date_from ?? null, query.date_to ?? null],
  );
  const head = result.rows[0]!;
  const lines = result.rows.filter((row): row is typeof row & { kind: LedgerLine['kind'] } => row.kind !== null);
  if (lines.length > MAX_REPORT_LINES) throw reportTooLarge();
  return {
    account, date_from: query.date_from ?? null, date_to: query.date_to ?? null, opening_balance: head.opening,
    lines: lines.map(row => ({
      entry_id: row.entry_id, number: formatEntryNumber(row.series, row.entry_number), kind: row.kind, date: row.date, narration: row.narration,
      remark: row.remark, debit: row.debit, credit: row.credit, balance: row.balance,
    })),
    totals: { debit: head.total_debit, credit: head.total_credit }, closing_balance: head.closing,
  };
}

const FIGURES = ['opening_debit', 'opening_credit', 'movement_debit', 'movement_credit', 'closing_debit', 'closing_credit'] as const;
type TrialDbRow = TrialBalanceFigures & Record<`total_${typeof FIGURES[number]}`, string> & TrialBalanceRow['account'] & { difference: string; empty: boolean };
const ZERO: TrialBalanceFigures = {
  opening_debit: '0.00', opening_credit: '0.00', movement_debit: '0.00', movement_credit: '0.00', closing_debit: '0.00', closing_credit: '0.00',
};

/**
 * GET /trial-balance. Per account: the net balance before `date_from` on its side, the debits and credits of the dates,
 * and the net closing balance on its side, so opening + movement = closing per account and both sides of every pair
 * are equal in total (every entry balances). The totals cover every account, also the hidden empty ones.
 */
export async function trialBalanceOf(db: Db, query: TrialBalanceQuery, branchId: string): Promise<TrialBalance> {
  const inDates = '($2::date IS NULL OR l.entry_date >= $2::date)';
  const result = await db.query<TrialDbRow>(
    `WITH bal AS (
       SELECT a.id, a.code, a.name, a.account_group,
              COALESCE(sum(l.debit - l.credit) FILTER (WHERE NOT ${inDates}), 0) AS opening,
              COALESCE(sum(l.debit) FILTER (WHERE ${inDates}), 0) AS movement_debit, COALESCE(sum(l.credit) FILTER (WHERE ${inDates}), 0) AS movement_credit
       FROM acc_account a
       LEFT JOIN acc_ledger_line l ON l.account_id = a.id AND l.branch_id = a.branch_id AND ($3::date IS NULL OR l.entry_date <= $3::date)
       WHERE a.branch_id = $1 GROUP BY a.id
     ), fig AS (
       SELECT id, code, name, account_group, greatest(opening, 0) AS opening_debit, greatest(-opening, 0) AS opening_credit, movement_debit, movement_credit,
              greatest(opening + movement_debit - movement_credit, 0) AS closing_debit, greatest(movement_credit - movement_debit - opening, 0) AS closing_credit
       FROM bal
     ), total AS (
       SELECT fig.*, ${FIGURES.map(name => `sum(${name}) OVER () AS total_${name}`).join(', ')} FROM fig
     )
     SELECT id, code, name, account_group, ${FIGURES.map(name => `${money(name)} AS ${name}, ${money(`total_${name}`)} AS total_${name}`).join(', ')},
            ${money('total_closing_debit - total_closing_credit')} AS difference,
            (opening_debit = 0 AND opening_credit = 0 AND movement_debit = 0 AND movement_credit = 0) AS empty
     FROM total ORDER BY code, id`,
    [branchId, query.date_from ?? null, query.date_to ?? null],
  );
  const first = result.rows[0];
  const hideEmpty = query.hide_empty ?? true;
  const rows = result.rows.filter(row => !hideEmpty || !row.empty);
  if (rows.length > MAX_REPORT_LINES) throw reportTooLarge();
  const pick = (source: Record<string, string>, prefix: string) =>
    Object.fromEntries(FIGURES.map(name => [name, source[`${prefix}${name}`]!])) as unknown as TrialBalanceFigures;
  return {
    date_from: query.date_from ?? null, date_to: query.date_to ?? null,
    rows: rows.map(row => ({ account: { id: row.id, code: row.code, name: row.name, account_group: row.account_group }, ...pick(row as unknown as Record<string, string>, '') })),
    totals: first ? pick(first as unknown as Record<string, string>, 'total_') : ZERO,
    difference: first?.difference ?? '0.00',
  };
}
