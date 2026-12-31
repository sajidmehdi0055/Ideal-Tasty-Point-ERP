import { paisaOf } from '../../lib/money';
import { amountText, shortDay } from '../purchasing/supplier-ledger/messages';
import { longDate } from './messages';
import type { CheckedDay, CheckKind, Checks, Compared, LateEntry, PartyCheck, PendingDay, StockCheck } from './types';

/* Mahir 10.3 Checks (contract 7, 9) with suppliers and stock (10.4b contract 5): what one day's comparison shows. Every figure is the server's. */

export const CHECK_COLUMNS = [
  { id: 'sales', label: 'Sale' },
  { id: 'counter_cash', label: 'Counter cash' },
  { id: 'methods', label: 'Payment' },
  { id: 'riders', label: 'Riders' },
  { id: 'customers', label: 'Customers' },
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
/** The software's own words of a wastage entry (acc_post_event); everything else late is a supplier's paper. */
const isWaste = (entry: LateEntry) => entry.narration.startsWith('Zaya maal');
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
    case 'counter_cash': {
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

export interface Place {
  row: string;
  column: CheckColumn;
}
/** Every cell with a difference, newest day first as the list. */
export function differencePlaces(rows: readonly CheckRow[]): Place[] {
  return rows.flatMap(row => CHECK_COLUMNS.filter(column => (cellOf(row, column.id)?.gaps.length ?? 0) > 0).map(column => ({ row: row.key, column: column.id })));
}

/** What has no entry yet and is not just an open day: "2 din aur 1 kaghaz"; '' for nothing. */
export function unwritten(days: readonly Pick<PendingDay, 'reason'>[], papers: readonly unknown[]): string {
  const count = days.filter(day => day.reason !== 'DAY_OPEN').length;
  return [...(count > 0 ? [`${count} din`] : []), ...(papers.length > 0 ? [`${papers.length} kaghaz`] : [])].join(' aur ');
}
export const isLate = (day: PendingDay, checkedAt: string) => day.reason === 'WAITING' && day.closed_at !== null && Date.parse(checkedAt) - Date.parse(day.closed_at) > LATE_MS;

/** The line on top of the page. */
export function headline(checks: Checks, rows: readonly CheckRow[], places: readonly Place[]): { tone: 'success' | 'warning' | 'danger'; text: string } {
  if (checks.differences > 0) {
    const [first] = places;
    const row = first && rows.find(entry => entry.key === first.row);
    const where = first && row ? `${longDate(row.date).replace(/ \d{4}$/, '')}, ${CHECK_COLUMNS.find(column => column.id === first.column)!.label.toLowerCase()}` : 'poore hisaab ki jaanch mein';
    if (checks.differences === 1) return { tone: 'danger', text: `1 farq mila: ${where}` };
    return { tone: 'danger', text: `${checks.differences} farq mile. ${first ? `Sab se naya: ${where}` : 'Neeche poore hisaab ki jaanch dekhein'}` };
  }
  const waiting = unwritten(checks.pending, checks.pending_events);
  if (waiting) return { tone: 'warning', text: `Jo likha gaya hai woh barabar hai, ${waiting} abhi likhe nahi gaye` };
  return { tone: 'success', text: 'Sab barabar' };
}

/** "7 Jan", or with the number of its place when two business days have one date. */
export function dayName(day: { day_id: string; business_date: string }, days: readonly { day_id: string; business_date: string }[]): string {
  const same = days.filter(entry => entry.business_date === day.business_date);
  return same.length < 2 ? shortDay(day.business_date) : `${shortDay(day.business_date)} (din ${same.findIndex(entry => entry.day_id === day.day_id) + 1})`;
}
export const rowName = (row: CheckRow, checks: Pick<Checks, 'days'>) => (row.day ? dayName(row.day, checks.days) : shortDay(row.date));
