import { addDays, formatQuantity, formatSignedQuantity } from '../../../lib/format';
import { dayText, netRs, signedRs } from '../counts/closing';
import type { VarianceKind, VarianceRow } from './types';

/** Texts shared by the two Daily variance screens (Mahir 6.6; the Rs texts of Din ka hisaab, without the space after the sign). */
const tight = (text: string | null) => (text ?? '–').replace(/([−+]) /, '$1');
export const rsText = (value: string | null, estimated = false) => tight(signedRs(value, estimated));
export const netText = (value: string, estimated = false) => tight(netRs(value, estimated));
export const quantityText = (value: string | null) => (value === null ? '–' : formatQuantity(value).text);
/** Nothing came or went is a dash. */
export const movedText = (value: string) => (Number(value) === 0 ? '–' : quantityText(value));
/** The opening on paper; the screen has the same mark under the figure. */
export const openingText = (row: VarianceRow) => `${quantityText(row.opening)}${row.first_count ? ` (${SYSTEM_STOCK})` : ''}`;
export const SYSTEM_STOCK = 'system ka stock';
/** A difference is bold unless it is zero. */
export const isBold = (value: string | null) => value !== null && Number(value) !== 0;
export const differenceText = (value: string | null) => (value === null ? '–' : formatSignedQuantity(value).text);
export const percentText = (value: string | null) => (value === null ? '–' : Number(value) === 0 ? '0%' : `${value}%`);

export const KIND_OPTIONS: { value: VarianceKind | 'ALL'; label: string }[] = [
  { value: 'DAILY', label: 'Rozana ginti' },
  { value: 'SURPRISE', label: 'Achanak ginti' },
  { value: 'ALL', label: 'Dono' },
];
/** `?kind=` of both screens: the daily counts unless the other or both are asked for. */
export const kindOf = (value: string | null): VarianceKind | 'ALL' => (value === 'SURPRISE' || value === 'ALL' ? value : 'DAILY');
/** The kind of a row's count when more than daily counts are shown. */
export const kindText = (row: VarianceRow) => (!row.count ? 'Rozana' : row.count.type === null ? 'Purani ginti' : row.count.type === 'DAILY' ? 'Rozana' : 'Achanak');

/** A difference without a reason: still waiting for it, or posted before reasons were kept. */
export function reasonText(row: VarianceRow): string {
  if (row.reason !== null) return row.reason;
  if (row.difference === null || Number(row.difference) === 0) return '–';
  return row.estimated ? 'Wajah baqi' : 'Purani ginti';
}

const LONG_DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** "2026-12-24" → "24 December". */
export const longDay = (day: string) => LONG_DAY.format(new Date(`${day}T00:00:00Z`));
/** "18 se 24 December"; over two months "28 November se 4 December"; one day "24 December". */
export function longRange(from: string, to: string): string {
  if (from === to) return longDay(to);
  return `${from.slice(0, 7) === to.slice(0, 7) ? Number(from.slice(8)) : longDay(from)} se ${longDay(to)}`;
}

/** The days a row covers: a day without a count belongs to the next count ("21 aur 22 Dec"). */
export function coveredDays(row: Pick<VarianceRow, 'day' | 'last_day'>): string {
  const first = row.last_day === null ? row.day : addDays(row.last_day, 1);
  if (first >= row.day) return dayText(row.day);
  const from = first.slice(0, 7) === row.day.slice(0, 7) ? first.slice(8) : dayText(first);
  return `${from} ${addDays(first, 1) === row.day ? 'aur' : 'se'} ${dayText(row.day)}`;
}
