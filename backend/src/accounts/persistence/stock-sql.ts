import type { PoolClient } from 'pg';
import { readEventSuppliers, readItemUnits, readSupplierNames, readUnratedWastage } from '../../inventory/application/accounts-read-contract.js';
import type { SystemKey } from '../domain/chart.js';
import { formatEntryNumber } from '../domain/ledger.js';
import type {
  ClosePreviewData, FoodFigures, LateEntry, MonthBlocker, MonthState, PendingEvent, PurchaseCheckFigures, PurchaseTax, UnbookedOpening, UncountedPlace,
} from '../domain/stock-entries.js';
import { booksStart, pendingDays } from './counter-sql.js';
import { figuresJson, withUnits, type StoredUnvalued } from './source-sql.js';
import { money, ymd } from './sql-text.js';

/**
 * Mahir parity slice 10.4b, reads (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 3 to 5). What is pending comes
 * only from acc_pending_events, the food cost only from acc_month_figures and acc_month_close; Inventory is read through its read
 * functions and its application read contract. The branch is always `$1`.
 */
type Db = Pick<PoolClient, 'query'>;

/** `month`: only those a lock of this month waits for, also a late paper whose goods are in its stock (as acc_check_month_lock). */
export async function pendingEvents(db: Db, branchId: string, month?: { start_date: string; end_date: string }): Promise<PendingEvent[]> {
  return (await db.query<PendingEvent>(
    `SELECT kind, source_id, step, number, ${ymd('event_date')} AS event_date, ${ymd('entry_date')} AS entry_date, reason FROM acc_pending_events($1)
     ${month ? 'WHERE entry_date >= $2::date AND counts_from <= $3::date' : ''}
     ORDER BY written_at, kind, step, source_id`, month ? [branchId, month.start_date, month.end_date] : [branchId])).rows;
}

/* ---------- purchase tax ---------- */

export async function purchaseTaxOf(db: Db, branchId: string): Promise<PurchaseTax> {
  const key: SystemKey = 'PURCHASE_TAX_CLAIM';
  const row = (await db.query<Omit<PurchaseTax, 'changed_at'> & { changed_at: Date | null }>(
    `SELECT acc_purchase_tax_claimed($1, now()) AS claimed_back, s.name AS changed_by, s.created_at AS changed_at,
            ${money(`COALESCE((SELECT sum(l.debit - l.credit) FROM acc_ledger_line l JOIN acc_account a ON a.id = l.account_id
              WHERE l.branch_id = $1 AND a.branch_id = $1 AND a.system_key = '${key}'), 0)`)} AS claim_balance
     FROM (SELECT 1) one LEFT JOIN LATERAL (SELECT u.display_name AS name, t.created_at FROM acc_purchase_tax_setting t JOIN app_user u ON u.id = t.created_by
       WHERE t.branch_id = $1 ORDER BY t.created_at DESC LIMIT 1) s ON true`, [branchId])).rows[0]!;
  return { ...row, changed_at: row.changed_at?.toISOString() ?? null };
}

/* ---------- month close ---------- */

/** What keeps the month from being locked (the checks of acc_check_month_lock, with their names); null: no such month in the branch. */
export async function monthState(db: Db, branchId: string, monthId: string): Promise<(MonthState & { of_books: boolean }) | null> {
  const month = (await db.query<Pick<MonthState, 'id' | 'start_date' | 'end_date' | 'status' | 'waiting_entries' | 'earlier_month'> & { year_closed: boolean; over: boolean; of_books: boolean }>(
    `SELECT m.id, ${ymd('m.start_date')} AS start_date, ${ymd('m.end_date')} AS end_date, m.status, y.status = 'CLOSED' AS year_closed, m.end_date < acc_today() AS over,
            (SELECT count(*) FROM acc_entry e WHERE e.branch_id = m.branch_id AND e.entry_date BETWEEN m.start_date AND m.end_date AND e.needs_decision
              AND NOT EXISTS (SELECT 1 FROM acc_entry_decision d WHERE d.entry_id = e.id))::int AS waiting_entries,
            COALESCE(m.start_date >= b.start_date, false) AS of_books,
            (SELECT ${ymd('min(o.start_date)')} FROM acc_month o WHERE o.branch_id = m.branch_id AND o.start_date >= b.start_date AND o.start_date < m.start_date
              AND (o.status = 'OPEN' OR NOT EXISTS (SELECT 1 FROM acc_month_close c WHERE c.month_id = o.id))) AS earlier_month
     FROM acc_month m JOIN acc_year y ON y.id = m.year_id LEFT JOIN acc_books_start($1) b ON true WHERE m.id = $2 AND m.branch_id = $1`, [branchId, monthId])).rows[0];
  if (!month) return null;
  const { year_closed: yearClosed, over, ...rest } = month;
  const inMonth = (date: string) => date >= month.start_date && date <= month.end_date;
  const unposted_days = (await pendingDays(db, branchId)).filter(day => inMonth(day.business_date)).map(({ day_id, business_date, reason }) => ({ day_id, business_date, reason }));
  const unposted_events = await pendingEvents(db, branchId, month);
  const blockers: [MonthBlocker, boolean][] = [
    ['MONTH_LOCKED', month.status === 'LOCKED'], ['YEAR_CLOSED', yearClosed], ['MONTH_NOT_OVER', !over], ['MONTH_HAS_WAITING', month.waiting_entries > 0],
    ['MONTH_HAS_UNPOSTED', unposted_days.length + unposted_events.length > 0], ['EARLIER_MONTH_OPEN', month.earlier_month !== null],
  ];
  return { ...rest, blocked_by: blockers.filter(([, holds]) => holds).map(([name]) => name), unposted_days, unposted_events };
}

/** The food cost the month would get now (contract 4). */
export async function monthFigures(db: Db, branchId: string, monthId: string): Promise<Pick<ClosePreviewData, 'uncounted' | 'unvalued'> & { figures: FoodFigures }> {
  const now = (await db.query<{ figures: FoodFigures; uncounted: UncountedPlace[]; unvalued: StoredUnvalued[] }>(
    `SELECT ${figuresJson('f')} AS figures, f.uncounted, f.unvalued
     FROM (SELECT x.*, x.posted_before + x.used + x.returned_lost AS food_used FROM acc_month_figures($1, $2, now()) x) f`, [branchId, monthId])).rows[0]!;
  return { ...now, unvalued: withUnits(now.unvalued, await readItemUnits(db, branchId, now.unvalued.map(item => item.item_id))) };
}

/* ---------- pairs ---------- */

/** The two lines of every proposed pair, the cash line first. */
export async function sortPairs(db: Db, branchId: string): Promise<{ lines: [string, string]; amount: string }[]> {
  return (await db.query<{ cash: string; supplier: string; amount: string }>(
    `SELECT cash_line_id AS cash, supplier_line_id AS supplier, ${money('amount')} AS amount FROM acc_sort_pairs($1) ORDER BY days_apart, cash_line_id`, [branchId])).rows
    .map(row => ({ lines: [row.cash, row.supplier], amount: row.amount }));
}

/* ---------- checks ---------- */

/** Opening stock written in the month (`YYYY-MM`) after the books began, which its last lock did not take: only of a locked month of the books. */
async function unbookedOpening(db: Db, branchId: string, month: string, booksFrom: string): Promise<UnbookedOpening[]> {
  const rows = (await db.query<Omit<UnbookedOpening, 'unit'> & { item_id: string }>(
    `WITH taken AS MATERIALIZED ( -- its ids once: NOT IN is then one hashed look per row
       SELECT (x->>'movement_id')::uuid AS id FROM jsonb_array_elements((SELECT c.late_items FROM acc_month_close c JOIN acc_month o ON o.id = c.month_id
         WHERE o.branch_id = $1 AND o.start_date = $2::date ORDER BY c.close_no DESC LIMIT 1)) x)
     SELECT r.item_id, r.item_name, r.location_name, ${ymd('r.day')} AS date, r.quantity::text AS quantity
     FROM acc_month m CROSS JOIN LATERAL inventory_accounts_late_opening_read($1, m.start_date, m.end_date, now(), NULL) r
     WHERE m.branch_id = $1 AND m.start_date = $2::date AND m.start_date >= $3::date AND m.status = 'LOCKED'
       AND r.movement_id NOT IN (SELECT t.id FROM taken t)
     ORDER BY r.day, r.item_name, r.location_name, r.movement_id`, [branchId, `${month}-01`, booksFrom])).rows;
  const units = await readItemUnits(db, branchId, rows.map(row => row.item_id));
  return rows.map(({ item_id: id, ...row }) => ({ ...row, unit: units.get(id)! }));
}

/** S-6 and S-9 of the month in the caller's snapshot (contract 5); `reportValue`: the Stock value report at the end of a locked month. */
export async function purchaseCheckFigures(client: PoolClient, branchId: string, month: string, reportValue: string | null): Promise<PurchaseCheckFigures | null> {
  const books = await booksStart(client, branchId);
  if (books === null) return null;
  const dates = (await client.query<{ date: string }>(
    `SELECT ${ymd('d')} AS date FROM generate_series(greatest($1::date, $2::date)::timestamp, least(($1::date + interval '1 month')::date - 1, acc_today())::timestamp, interval '1 day') d ORDER BY d`,
    [`${month}-01`, books.start_date])).rows.map(row => row.date);
  const events = await pendingEvents(client, branchId);
  const suppliers = await readEventSuppliers(client, branchId, events);
  const pending = events.map(event => ({ ...event, supplier_name: suppliers.get(`${event.kind}:${event.source_id}`) ?? null }));
  const nothing = { dates, pending, supplier_ledger: [], supplier_list: [], names: new Map<string, string>(), stock_ledger: [], stock_list: [], closing_stock: null, late: [], unrated_wastage: [], unbooked_opening: [] };
  const [from, to] = [dates[0], dates.at(-1)];
  if (from === undefined || to === undefined) return nothing;

  // A late entry counts from its own day, as the list has it; `late` names it.
  const supplierLedger = (await client.query<PurchaseCheckFigures['supplier_ledger'][number]>(
    `SELECT CASE WHEN x.day >= $2::date THEN ${ymd('x.day')} END AS date, x.supplier_id, ${money('sum(x.amount)')} AS amount
     FROM (SELECT l.supplier_id, l.credit - l.debit AS amount, CASE WHEN l.kind = 'AUTO' THEN least(l.event_date, l.entry_date) ELSE l.entry_date END AS day
           FROM acc_ledger_line l JOIN acc_account a ON a.id = l.account_id WHERE l.branch_id = $1 AND a.system_key = 'SUPPLIERS') x
     WHERE x.day <= $3::date GROUP BY 1, 2`, [branchId, from, to])).rows;
  const supplierList = (await client.query<PurchaseCheckFigures['supplier_list'][number]>(
    `SELECT ${ymd('day')} AS date, supplier_id, supplier_name, balance::text AS balance FROM inventory_accounts_supplier_days_read($1, $2::date, $3::date, $4)`,
    [branchId, from, to, books.cut_off_at])).rows;
  const stockLedger = (await client.query<PurchaseCheckFigures['stock_ledger'][number]>(
    `SELECT ${ymd('l.event_date')} AS date, ${money(`COALESCE(sum(l.debit - l.credit) FILTER (WHERE l.rule = 'P1'), 0)`)} AS purchases,
            ${money(`COALESCE(sum(l.credit - l.debit) FILTER (WHERE l.rule = 'P3'), 0)`)} AS returned, ${money(`COALESCE(sum(l.credit - l.debit) FILTER (WHERE l.rule = 'P10'), 0)`)} AS wasted
     FROM acc_ledger_line l JOIN acc_account a ON a.id = l.account_id
     WHERE l.branch_id = $1 AND a.system_key = 'STOCK' AND l.rule IN ('P1', 'P3', 'P10') AND l.event_date BETWEEN $2::date AND $3::date GROUP BY l.event_date`, [branchId, from, to])).rows;
  const stockList = (await client.query<PurchaseCheckFigures['stock_list'][number]>(
    `SELECT ${ymd('day')} AS date, purchases::text AS purchases, returned::text AS returned, wasted::text AS wasted FROM inventory_accounts_stock_days_read($1, $2::date, $3::date)`,
    [branchId, from, to])).rows;
  const closed = (await client.query<{ ledger: string; closed: string }>(
    `SELECT ${money(`COALESCE((SELECT sum(l.debit - l.credit) FROM acc_ledger_line l JOIN acc_account a ON a.id = l.account_id
              WHERE l.branch_id = $1 AND a.system_key = 'STOCK' AND l.entry_date <= m.end_date), 0)`)} AS ledger, ${money('c.closing_stock')} AS closed
     FROM acc_month m JOIN acc_month_close c ON c.month_id = m.id WHERE m.branch_id = $1 AND m.start_date = $2::date AND m.status = 'LOCKED' ORDER BY c.close_no DESC LIMIT 1`,
    [branchId, `${month}-01`])).rows[0];
  const late = (await client.query<Omit<LateEntry, 'number'> & { series: string; entry_number: string }>(
    `SELECT e.id, e.series, e.entry_number::text AS entry_number, e.source_kind AS kind, e.narration, ${ymd('e.event_date')} AS event_date, ${ymd('e.entry_date')} AS entry_date
     FROM acc_entry e WHERE e.branch_id = $1 AND e.kind = 'AUTO' AND e.source_kind NOT IN ('POS_DAY', 'STOCK_MONTH') AND e.event_date < e.entry_date
       AND e.entry_date > $2::date AND e.event_date <= $3::date ORDER BY e.event_date, e.entry_number`, [branchId, from, to])).rows;
  return {
    ...nothing, supplier_ledger: supplierLedger, supplier_list: supplierList, stock_ledger: stockLedger, stock_list: stockList,
    names: await readSupplierNames(client, [...new Set(supplierLedger.map(x => x.supplier_id))]),
    closing_stock: closed && reportValue !== null ? { ...closed, report: reportValue } : null,
    late: late.map(({ series, entry_number: number, ...entry }) => ({ ...entry, number: formatEntryNumber(series, number) })),
    unrated_wastage: await readUnratedWastage(client, branchId, from, to),
    unbooked_opening: await unbookedOpening(client, branchId, month, books.start_date),
  };
}
