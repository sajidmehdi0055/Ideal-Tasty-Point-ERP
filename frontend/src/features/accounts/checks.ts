import { paisaOf } from '../../lib/money';
import { amountText, shortDay } from '../purchasing/supplier-ledger/messages';
import { longDate } from './messages';
import type { CheckedDay, CheckKind, Checks, Compared, LateEntry, NamedDifference, PartyCheck, PendingDay, StockCheck } from './types';

/* Mahir 10.3 Checks (contract 7, 9) with suppliers and stock (10.4b contract 5): what one day's comparison shows. Every figure is the server's. */

export const CHECK_COLUMNS = [
  { id: 'sales', label: 'Sale' },
  { id: 'counter_cash', label: 'Counter cash' },
  { id: 'methods', label: 'Payment' },
  { id: 'riders', label: 'Riders' },
  { id: 'customers', label: 'Customers' },
  { id: 'due_orders', label: 'Due orders' },
  { id: 'suppliers', label: 'Suppliers' },
  { id: 'stock', label: 'Stock' },
] as const;
export type CheckColumn = (typeof CHECK_COLUMNS)[number]['id'];
export const METHOD_LABELS: Record<CheckKind, string> = { CASH: 'Cash', CARD: 'Card', BANK: 'Bank aur online', CREDIT: 'Udhaar' };
/** Contract 9: a day that closed longer ago than this should have its entry. */
export const LATE_MS = 10 * 60_000;

export const differs = (value: Compared) => paisaOf(value.difference) !== 0n;

export const STOCK_LABELS = { purchases: 'Kharid (tax ke baghair)', returned: 'Supplier ko wapas', wasted: 'Zaya maal' } as const;
const STOCK_PARTS = ['purchases', 'returned', 'wasted'] as const;
/** The three figures of a day's goods with their names; null while one of its papers has no entry. */
export const stockParts = (stock: StockCheck | null) => {
  const parts = STOCK_PARTS.flatMap(id => (stock?.[id] ? [{ id, name: STOCK_LABELS[id], value: stock[id] }] : []));
  return parts.length === STOCK_PARTS.length ? parts : null;
};

/** One line of the table: a business day, or a date without one. Suppliers and stock go by calendar day and stand on the last business day of a date. */
export interface CheckRow {
  key: string;
  date: string;
  day: CheckedDay | null;
  suppliers: PartyCheck | null;
  stock: StockCheck | null;
  /** Papers of that day that were written late. */
  late: LateEntry[];
}
/** Newest first. */
export function checkRows(checks: Checks): CheckRow[] {
  const suppliers = new Map(checks.suppliers.map(entry => [entry.date, entry.suppliers]));
  const stock = new Map(checks.stock.map(entry => [entry.date, entry]));
  const of = (date: string) => ({ suppliers: suppliers.get(date) ?? null, stock: stock.get(date) ?? null, late: checks.late.filter(entry => entry.event_date === date) });
  const last = new Map(checks.days.map(day => [day.business_date, day.day_id]));
  const rows = checks.days.map((day): CheckRow => {
    const { day_id: key, business_date: date } = day;
    return { key, date, day, ...(last.get(date) === key ? of(date) : { suppliers: null, stock: null, late: [] }) };
  });
  const dates = new Set([...suppliers.keys(), ...stock.keys()].filter(date => !last.has(date)));
  for (const date of dates) rows.push({ key: date, date, day: null, ...of(date) });
  // Stable: two business days of one date keep the server's order.
  return rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).reverse();
}
/** Everything else late is a supplier's paper. */
const isWaste = (entry: LateEntry) => entry.kind === 'WASTAGE';
export const lateIn = (row: CheckRow, column: CheckColumn) => (column === 'suppliers' ? row.late.filter(entry => !isWaste(entry)) : column === 'stock' ? row.late.filter(isWaste) : []).length;

/** null: not compared. `gaps`: the differences of the cell; '' when only names differ and their total is equal. */
export function cellOf({ day, suppliers, stock }: CheckRow, column: CheckColumn): { gaps: string[] } | null {
  if (column === 'suppliers') return suppliers && partyGaps([suppliers]);
  if (column === 'stock') {
    const parts = stockParts(stock);
    return parts && { gaps: parts.flatMap(({ value }) => (differs(value) ? [value.difference] : [])) };
  }
  if (!day) return null;
  switch (column) {
    case 'sales':
    case 'counter_cash':
    case 'due_orders': {
      const value = day[column];
      return value && { gaps: differs(value) ? [value.difference] : [] };
    }
    case 'methods':
      return day.methods && { gaps: day.methods.filter(differs).map(value => value.difference) };
    default: {
      const parts = column === 'customers' ? [day.customers] : [day.rider_cash, day.rider_debt];
      if (parts.some(part => part === null)) return null;
      return partyGaps(parts.map(part => part!));
    }
  }
}

const partyGaps = (parts: readonly PartyCheck[]) => ({ gaps: parts.flatMap(part => (part.equal ? [] : [differs(part) ? part.difference : ''])) });

/** "Barabar", "Farq 500", or how many when there are several. */
export function cellText(gaps: readonly string[]): string {
  if (gaps.length === 0) return 'Barabar';
  if (gaps.length > 1) return `${gaps.length} farq`;
  return gaps[0] ? `Farq ${amountText(gaps[0])}` : 'Naam ka farq';
}

/* ---------- differences that go on (balances of the counters, riders, customers, Due orders and suppliers) ---------- */

/**
 * These compare a balance at the end of a day, so one mistake shows again on every later day. One name with one unchanged
 * difference is one difference, from the day it began; another name or another amount is a new one.
 * The counters' cash and the Due orders are one total each.
 */
type NamedGap = Pick<NamedDifference, 'id' | 'difference'>;
const partiesOf = (part: PartyCheck | null | undefined): NamedGap[] | null => part?.differing ?? null;
const totalOf = (value: Compared | null | undefined): NamedGap[] | null => (value ? (differs(value) ? [{ id: 'total', difference: value.difference }] : []) : null);
const RUNNING = [
  { column: 'counter_cash', of: (row: CheckRow) => totalOf(row.day?.counter_cash) },
  { column: 'riders', of: (row: CheckRow) => partiesOf(row.day?.rider_cash) },
  { column: 'riders', of: (row: CheckRow) => partiesOf(row.day?.rider_debt) },
  { column: 'customers', of: (row: CheckRow) => partiesOf(row.day?.customers) },
  { column: 'due_orders', of: (row: CheckRow) => totalOf(row.day?.due_orders) },
  { column: 'suppliers', of: (row: CheckRow) => partiesOf(row.suppliers) },
] as const satisfies readonly { column: CheckColumn; of: (row: CheckRow) => NamedGap[] | null }[];

export interface RunningDifference {
  column: CheckColumn;
  difference: string;
  /** The first row that shows it. */
  row: string;
  date: string;
  /** EARLIER: the last compared day of the month before had it too. UNKNOWN: it stands on the first compared day and the month before could not be asked. */
  began: 'HERE' | 'EARLIER' | 'UNKNOWN';
  /** The last date that shows it; `stands`: that is the last compared one. */
  last: string;
  stands: boolean;
}
export interface Running {
  all: RunningDifference[];
  /** What a cell of the table holds. */
  at: (row: CheckRow, column: CheckColumn) => RunningDifference[];
}

const compareOldest = (rows: readonly CheckRow[], of: (row: CheckRow) => NamedGap[] | null) =>
  [...rows].reverse().flatMap(row => {
    const gaps = of(row);
    return gaps ? [{ row, gaps }] : [];
  });
const hasEarlierMonth = (checks: Checks) => checks.start_date !== null && checks.start_date < `${checks.month}-01`;
/** A balance already differs on the first compared day: only the month before tells whether that is new. */
export const needsMonthBefore = (checks: Checks, rows: readonly CheckRow[]) => hasEarlierMonth(checks) && RUNNING.some(({ of }) => (compareOldest(rows, of)[0]?.gaps.length ?? 0) > 0);

/** `before`: the checks of the month before, when they were needed and could be read. */
export function runningDifferences(checks: Checks, rows: readonly CheckRow[], before: Checks | null): Running {
  const all: RunningDifference[] = [];
  const cells = new Map<string, RunningDifference[]>();
  const beforeRows = before ? checkRows(before) : [];
  for (const { column, of } of RUNNING) {
    const days = compareOldest(rows, of);
    const earlier = compareOldest(beforeRows, of).at(-1)?.gaps;
    let open = new Map<string, RunningDifference>();
    days.forEach(({ row, gaps }, index) => {
      const now = new Map<string, RunningDifference>();
      for (const { id, difference } of gaps) {
        let entry = open.get(id);
        if (!entry || entry.difference !== difference) {
          const asked = index === 0 && hasEarlierMonth(checks);
          const began = !asked ? 'HERE' : !earlier ? 'UNKNOWN' : earlier.some(old => old.id === id && old.difference === difference) ? 'EARLIER' : 'HERE';
          entry = { column, difference, row: row.key, date: row.date, began, last: row.date, stands: false };
          all.push(entry);
        }
        entry.last = row.date;
        entry.stands = index === days.length - 1;
        now.set(id, entry);
        const key = `${row.key}:${column}`;
        cells.set(key, [...(cells.get(key) ?? []), entry]);
      }
      open = now;
    });
  }
  return { all, at: (row, column) => cells.get(`${row.key}:${column}`) ?? [] };
}

const beginsIn = (row: CheckRow) => (entry: RunningDifference) => entry.row === row.key && entry.began !== 'EARLIER';
const EARLIER_TEXTS = { EARLIER: 'pichle mahine se', UNKNOWN: 'mahine ke shuru se' } as const;
/** "Wahi farq, 6 Nov se" */
function sameText(entries: readonly RunningDifference[]): string {
  const since = new Set(entries.map(entry => (entry.began === 'HERE' ? `${shortDay(entry.date)} se` : EARLIER_TEXTS[entry.began])));
  return `Wahi ${entries.length > 1 ? `${entries.length} ` : ''}farq${since.size === 1 ? `, ${[...since][0]}` : ''}`;
}
/** One cell in words, on screen and on paper; null: not compared. `note`: what goes on beside something new. */
export function cellView(row: CheckRow, column: CheckColumn, running: Running): { state: 'EQUAL' | 'NEW' | 'SAME'; text: string; note: string } | null {
  const cell = cellOf(row, column);
  if (!cell) return null;
  const here = running.at(row, column);
  const fresh = here.filter(beginsIn(row));
  const same = here.filter(entry => !beginsIn(row)(entry));
  if (same.length === 0) return { state: cell.gaps.length > 0 ? 'NEW' : 'EQUAL', text: cellText(cell.gaps), note: '' };
  if (fresh.length === 0) return { state: 'SAME', text: sameText(same), note: '' };
  return { state: 'NEW', text: fresh.length > 1 ? `${fresh.length} naye farq` : `Naya farq ${amountText(fresh[0]!.difference)}`, note: sameText(same) };
}

export interface Place {
  row: string;
  column: CheckColumn;
}
/** Every cell where a difference begins, newest day first as the list. */
export function differencePlaces(rows: readonly CheckRow[], running: Running): Place[] {
  const begins = (row: CheckRow, column: CheckColumn) => {
    const here = running.at(row, column);
    return here.length > 0 ? here.some(entry => entry.row === row.key) : (cellOf(row, column)?.gaps.length ?? 0) > 0;
  };
  return rows.flatMap(row => CHECK_COLUMNS.filter(column => begins(row, column.id)).map(column => ({ row: row.key, column: column.id })));
}

/** What has no entry yet and is not just an open day: "2 din aur 1 kaghaz"; '' for nothing. */
export function unwritten(days: readonly Pick<PendingDay, 'reason'>[], papers: readonly unknown[]): string {
  const count = days.filter(day => day.reason !== 'DAY_OPEN').length;
  return [...(count > 0 ? [`${count} din`] : []), ...(papers.length > 0 ? [`${papers.length} kaghaz`] : [])].join(' aur ');
}
export const isLate = (day: PendingDay, checkedAt: string) => day.reason === 'WAITING' && day.closed_at !== null && Date.parse(checkedAt) - Date.parse(day.closed_at) > LATE_MS;

const dayAndMonth = (date: string) => longDate(date).replace(/ \d{4}$/, '');
/** "6 November se", "6 November se 9 November tak", or the one day. */
function whenText(row: CheckRow, column: CheckColumn, running: Running): string {
  const begun = running.at(row, column).filter(entry => entry.row === row.key);
  const entry = begun.find(({ stands }) => stands) ?? begun[0];
  if (!entry) return dayAndMonth(row.date);
  const from = entry.began === 'HERE' ? `${dayAndMonth(entry.date)} se` : EARLIER_TEXTS[entry.began];
  if (entry.stands) return from;
  return entry.last === entry.date && entry.began === 'HERE' ? dayAndMonth(entry.date) : `${from} ${dayAndMonth(entry.last)} tak`;
}
/** The server counts a balance that differs once a day; here it counts once. */
function countOf(checks: Checks, rows: readonly CheckRow[], running: Running): number {
  const repeated = rows.reduce((sum, row) => sum + RUNNING.filter(({ of }) => (of(row)?.length ?? 0) > 0).length, 0);
  return checks.differences - repeated + running.all.length;
}

/** The heading of its block, and the line on top when nothing else is wrong: the page is then not "Sab barabar". */
export const UNBOOKED_OPENING = 'Shuru ka stock jo hisaab mein nahi laga';

/** The line on top of the page. */
export function headline(checks: Checks, rows: readonly CheckRow[], places: readonly Place[], running: Running): { tone: 'success' | 'warning' | 'danger'; text: string } {
  const count = countOf(checks, rows, running);
  if (count > 0) {
    const [first] = places;
    const row = first && rows.find(entry => entry.key === first.row);
    const where = first && row ? `${whenText(row, first.column, running)}, ${CHECK_COLUMNS.find(column => column.id === first.column)!.label.toLowerCase()}` : 'poore hisaab ki jaanch mein';
    if (count === 1) return { tone: 'danger', text: `1 farq mila: ${where}` };
    return { tone: 'danger', text: `${count} farq mile. ${first ? `Sab se naya: ${where}` : 'Neeche poore hisaab ki jaanch dekhein'}` };
  }
  const waiting = unwritten(checks.pending, checks.pending_events);
  if (waiting) return { tone: 'warning', text: `Jo likha gaya hai woh barabar hai, ${waiting} abhi likhe nahi gaye` };
  if (checks.unbooked_opening.length > 0) return { tone: 'warning', text: UNBOOKED_OPENING };
  return { tone: 'success', text: 'Sab barabar' };
}

/** "7 Jan", or with the number of its place when two business days have one date. */
export function dayName(day: { day_id: string; business_date: string }, days: readonly { day_id: string; business_date: string }[]): string {
  const same = days.filter(entry => entry.business_date === day.business_date);
  return same.length < 2 ? shortDay(day.business_date) : `${shortDay(day.business_date)} (din ${same.findIndex(entry => entry.day_id === day.day_id) + 1})`;
}
export const rowName = (row: CheckRow, checks: Pick<Checks, 'days'>) => (row.day ? dayName(row.day, checks.days) : shortDay(row.date));
