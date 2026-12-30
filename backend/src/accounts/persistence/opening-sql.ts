import type { PoolClient } from 'pg';
import type { Account } from '../domain/ledger.js';
import { formatEntryNumber } from '../domain/ledger.js';
import {
  openingFigures, type OpeningBlocker, type OpeningEntry, type OpeningFigures, type PosFigure, type StockFigure, type SupplierFigure,
} from '../domain/opening.js';
import { ACCOUNT_COLUMNS, GROUP_ORDER } from './ledger-sql.js';
import { money, ymd } from './sql-text.js';

/**
 * Mahir parity slice 10.2, reads (docs/engineering/mahir-10.2-opening-balances-contract.md 2 to 5). The figures of POS
 * and Inventory come only from the four read functions those modules own; no table of theirs is read here. The branch
 * is always the first parameter.
 */
type Db = Pick<PoolClient, 'query'>;

/** Where the branch's opening stands: what a save would meet now. */
export interface OpeningPlace {
  /** The day of the live opening entry, else the first day of the first month that is not locked; null when there is none. */
  start_date: string | null;
  live: { id: string } | null;
  /** The cut-off a corrected opening must keep, once an automatic entry exists. */
  fixed_cut_off_at: string | null;
  month_locked: boolean;
  too_early: boolean;
  entries_before: boolean;
  open_day_date: string | null;
}

export async function openingPlace(db: Db, branchId: string): Promise<OpeningPlace> {
  const row = (await db.query<Omit<OpeningPlace, 'live' | 'fixed_cut_off_at'> & { live_id: string | null; fixed: Date | null }>(
    `WITH opening AS (
       SELECT e.id, e.entry_date, e.entry_number, e.cut_off_at, s.state FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id
       WHERE e.branch_id = $1 AND e.kind = 'OPENING'
     ), live AS (SELECT id, entry_date FROM opening WHERE state <> 'REVERSED'),
     start AS (
       SELECT COALESCE((SELECT entry_date FROM live), (SELECT min(m.start_date) FROM acc_month m WHERE m.branch_id = $1 AND m.status <> 'LOCKED')) AS day)
     SELECT ${ymd('start.day')} AS start_date, (SELECT id FROM live) AS live_id,
            (SELECT o.cut_off_at FROM opening o WHERE EXISTS (SELECT 1 FROM acc_entry a WHERE a.branch_id = $1 AND a.kind = 'AUTO')
             ORDER BY o.entry_number DESC LIMIT 1) AS fixed,
            EXISTS (SELECT 1 FROM acc_month m WHERE m.branch_id = $1 AND m.start_date = start.day AND m.status = 'LOCKED') AS month_locked,
            COALESCE(start.day > acc_today(), false) AS too_early,
            EXISTS (SELECT 1 FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id WHERE e.branch_id = $1 AND e.entry_date < start.day
              AND e.kind <> 'REVERSAL' AND s.state NOT IN ('REVERSED', 'REJECTED')) AS entries_before,
            (SELECT ${ymd('c.open_day_date')} FROM pos_accounts_last_close_read($1, start.day) c) AS open_day_date
     FROM start`, [branchId])).rows[0]!;
  const { live_id: liveId, fixed, ...place } = row;
  return { ...place, live: liveId === null ? null : { id: liveId }, fixed_cut_off_at: fixed?.toISOString() ?? null };
}

export function openingBlockers(place: OpeningPlace): OpeningBlocker[] {
  const blockers: [OpeningBlocker, boolean][] = [
    ['OPENING_TOO_EARLY', place.too_early], ['MONTH_LOCKED', place.month_locked], ['ENTRIES_BEFORE_START', place.entries_before],
    ['OPENING_DAY_NOT_CLOSED', place.open_day_date !== null],
  ];
  return blockers.filter(([, met]) => met).map(([code]) => code);
}

/** The server's time in whole milliseconds, never after the snapshot the figures are read in (contract 2). */
export async function newCutOff(db: Db): Promise<string> {
  return (await db.query<{ at: Date }>(`SELECT date_trunc('milliseconds', now()) AS at`)).rows[0]!.at.toISOString();
}

export async function cutOffIsValid(db: Db, cutOffAt: string, startDate: string): Promise<boolean> {
  return (await db.query<{ valid: boolean }>(
    `SELECT $1::timestamptz <= now() AND $1::timestamptz >= ($2::date::timestamp AT TIME ZONE 'Asia/Karachi') AS valid`, [cutOffAt, startDate])).rows[0]!.valid;
}

export async function openingFiguresOf(db: Db, branchId: string, startDate: string, cutOffAt: string, chart: readonly Account[]): Promise<OpeningFigures> {
  const params = [branchId, startDate, cutOffAt];
  const pos = (await db.query<PosFigure>(
    'SELECT part, party_id, party_name, amount::text AS amount, counted_at FROM pos_accounts_opening_read($1, $2::date, $3::timestamptz)', params)).rows;
  const suppliers = (await db.query<SupplierFigure>(
    'SELECT supplier_id, supplier_name, amount::text AS amount FROM inventory_accounts_supplier_read($1, $2::date, $3::timestamptz)', params)).rows;
  const stock = (await db.query<StockFigure>(
    `SELECT item_id, item_code, item_name, location_id, location_name, quantity::numeric(18,6)::text AS quantity, unit_cost::text AS unit_cost, cost_source,
            value::text AS value
     FROM inventory_accounts_stock_read($1, $2::date, $3::timestamptz)`, params)).rows;
  return openingFigures(startDate, cutOffAt, { pos, suppliers, stock }, chart);
}

/**
 * The money accounts without a line in this opening entry whose answer was 0: a save needs an answer for every one, and 0
 * gets no line. Only accounts that already were money accounts then: made before the entry, and, where the mark can be
 * changed, not touched since (when it was set is not known, so such an account is asked again rather than taken as 0).
 */
export async function answeredZero(db: Db, branchId: string, entryId: string): Promise<Set<string>> {
  const rows = (await db.query<{ id: string }>(
    `SELECT a.id FROM acc_entry e JOIN acc_account a ON a.branch_id = e.branch_id AND a.active AND a.created_at < e.created_at
     WHERE e.id = $1 AND e.branch_id = $2 AND (a.system_key = 'OFFICE_CASH' OR (a.money_kind IS NOT NULL AND a.updated_at < e.created_at))
       AND NOT EXISTS (SELECT 1 FROM acc_entry_line l WHERE l.entry_id = e.id AND l.account_id = a.id)`, [entryId, branchId])).rows;
  return new Set(rows.map(row => row.id));
}

/** One opening entry of the branch, summed per account in chart order (no names). */
export async function openingEntry(db: Db, branchId: string, id: string): Promise<OpeningEntry> {
  const head = (await db.query<{ series: string; entry_number: string; entry_date: string; cut_off_at: Date; state: OpeningEntry['state'];
    created_by_name: string | null; created_at: Date; total_debit: string; total_credit: string }>(
    `SELECT e.series, e.entry_number::text AS entry_number, ${ymd('e.entry_date')} AS entry_date, e.cut_off_at, s.state, u.display_name AS created_by_name,
            e.created_at, t.debit::text AS total_debit, t.credit::text AS total_credit
     FROM acc_entry e JOIN acc_entry_state s ON s.id = e.id LEFT JOIN app_user u ON u.id = e.created_by
     CROSS JOIN LATERAL (SELECT sum(l.debit) AS debit, sum(l.credit) AS credit FROM acc_entry_line l WHERE l.entry_id = e.id) t
     WHERE e.id = $1 AND e.branch_id = $2 AND e.kind = 'OPENING'`, [id, branchId])).rows[0]!;
  const rows = (await db.query<Account & { debit: string; credit: string; remark: string | null }>(
    `SELECT ${ACCOUNT_COLUMNS}, ${money('l.debit')} AS debit, ${money('l.credit')} AS credit, l.remark
     FROM (SELECT account_id, sum(debit) AS debit, sum(credit) AS credit, max(remark) AS remark FROM acc_entry_line WHERE entry_id = $1 GROUP BY account_id) l
     JOIN acc_account a ON a.id = l.account_id ORDER BY ${GROUP_ORDER}, a.code, a.id`, [id])).rows;
  return {
    id, number: formatEntryNumber(head.series, head.entry_number), entry_date: head.entry_date, cut_off_at: head.cut_off_at.toISOString(), state: head.state,
    created_by_name: head.created_by_name, created_at: head.created_at.toISOString(),
    rows: rows.map(({ debit, credit, remark, ...account }) => ({ account, debit, credit, remark })),
    totals: { debit: head.total_debit, credit: head.total_credit },
  };
}
