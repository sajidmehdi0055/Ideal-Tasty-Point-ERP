import { paisaOf } from '../../lib/money';
import { amountText, shortDay } from '../purchasing/supplier-ledger/messages';
import { longDate } from './messages';
import type { CheckedDay, CheckKind, Checks, Compared, PendingDay } from './types';

/* Mahir 10.3 Checks (contract 7, 9): what one day's comparison shows. Every figure is the server's. */

export const CHECK_COLUMNS = [
  { id: 'sales', label: 'Sale' },
  { id: 'counter_cash', label: 'Counter ka cash' },
  { id: 'methods', label: 'Payment ke tareeqe' },
  { id: 'riders', label: 'Riders' },
  { id: 'customers', label: 'Customers ka udhaar' },
] as const;
export type CheckColumn = (typeof CHECK_COLUMNS)[number]['id'];
export const METHOD_LABELS: Record<CheckKind, string> = { CASH: 'Cash', CARD: 'Card', BANK: 'Bank aur online', CREDIT: 'Udhaar' };
/** Contract 9: a day that closed longer ago than this should have its entry. */
export const LATE_MS = 10 * 60_000;

export const differs = (value: Compared) => paisaOf(value.difference) !== 0n;

/** null: not compared. `gaps`: the differences of the cell; '' when only names differ and their total is equal. */
export function cellOf(day: CheckedDay, column: CheckColumn): { gaps: string[] } | null {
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
      return { gaps: parts.flatMap(part => (part!.equal ? [] : [differs(part!) ? part!.difference : ''])) };
    }
  }
}

/** "Barabar", "Farq 500", or how many when there are several. */
export function cellText(gaps: readonly string[]): string {
  if (gaps.length === 0) return 'Barabar';
  if (gaps.length > 1) return `${gaps.length} farq`;
  return gaps[0] ? `Farq ${amountText(gaps[0])}` : 'Naam ka farq';
}

export interface Place {
  dayId: string;
  column: CheckColumn;
}
/** Every cell with a difference, newest day first as the list. */
export function differencePlaces(days: readonly CheckedDay[]): Place[] {
  return days.flatMap(day => CHECK_COLUMNS.filter(column => (cellOf(day, column.id)?.gaps.length ?? 0) > 0).map(column => ({ dayId: day.day_id, column: column.id })));
}

/** Days without their entry that are not just open. */
export const unwritten = (checks: Pick<Checks, 'pending'>) => checks.pending.filter(day => day.reason !== 'DAY_OPEN');
export const isLate = (day: PendingDay, checkedAt: string) => day.reason === 'WAITING' && day.closed_at !== null && Date.parse(checkedAt) - Date.parse(day.closed_at) > LATE_MS;

/** The line on top of the page. */
export function headline(checks: Checks, places: readonly Place[]): { tone: 'success' | 'warning' | 'danger'; text: string } {
  if (checks.differences > 0) {
    const [first] = places;
    const day = first && checks.days.find(entry => entry.day_id === first.dayId);
    const where = first && day ? `${longDate(day.business_date).replace(/ \d{4}$/, '')}, ${CHECK_COLUMNS.find(column => column.id === first.column)!.label.toLowerCase()}` : 'poore hisaab ki jaanch mein';
    if (checks.differences === 1) return { tone: 'danger', text: `1 farq mila: ${where}` };
    return { tone: 'danger', text: `${checks.differences} farq mile. ${first ? `Sab se naya: ${where}` : 'Neeche poore hisaab ki jaanch dekhein'}` };
  }
  const waiting = unwritten(checks).length;
  if (waiting > 0) return { tone: 'warning', text: `Jo likha gaya hai woh barabar hai, ${waiting} din abhi likhe nahi gaye` };
  return { tone: 'success', text: 'Sab barabar' };
}

/** "7 Jan", or with the number of its place when two business days have one date. */
export function dayName(day: { day_id: string; business_date: string }, days: readonly { day_id: string; business_date: string }[]): string {
  const same = days.filter(entry => entry.business_date === day.business_date);
  return same.length < 2 ? shortDay(day.business_date) : `${shortDay(day.business_date)} (din ${same.findIndex(entry => entry.day_id === day.day_id) + 1})`;
}
