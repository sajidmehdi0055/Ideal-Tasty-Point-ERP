import type { BadgeTone } from '../../../design-system/components';
import { ApiError, codeSuffix } from '../../../lib/api-client';
import { addDays, formatQuantity } from '../../../lib/format';
import { describeStockError } from '../../stock/format';
import { isNegativeQuantity, isZeroQuantity } from '../../stock/quantity';
import { formatPlainDate } from '../../stock/receiving/helpers';
import { amountText } from '../supplier-ledger/messages';
import type { PricePack, PriceRow, PriceState, PriceView } from './types';

/* Texts of Mahir 4.4 Part B (owner-approved pictures docs/design/mahir-4.4/PriceList.dc.html, Comparison.dc.html). */

export const VIEW_OPTIONS: { value: PriceView; label: string }[] = [
  { value: 'TODAY', label: 'Aaj ke rate' },
  { value: 'ALL', label: 'Purane rate bhi' },
  { value: 'DIFFERENT', label: 'Sirf jahan bill ka rate alag hai' },
];

export const STATE_LABELS: Record<PriceState, string> = {
  IN_FORCE: 'Aaj lagu',
  UPCOMING: 'Aage lagega',
  OLD: 'Purana',
  REPLACED: 'Durust kiya gaya',
};

/** "BAG × 50" and the brand: the pack as the server names it (the item's base unit is not in the answer). */
export function packText(pack: PricePack): { main: string; brand: string } {
  const factor = formatQuantity(pack.conversion_factor).text;
  return { main: factor === '1' ? pack.uom_name : `${pack.uom_name} × ${factor}`, brand: pack.brand.name };
}

/** The rate of a row: "860", or "Band" for a stop. */
export const rateText = (rate: string | null) => (rate === null ? 'Band' : amountText(rate));

/** Picture "Farq": "40 zyada" / "100 kam" / "Barabar" / "Bill nahi aaya"; nothing for a stop. */
export function farqChip(row: Pick<PriceRow, 'kind' | 'last_bill' | 'difference'>): { label: string; tone: BadgeTone } | null {
  if (row.kind === 'STOP') return null;
  if (!row.last_bill || row.difference === null) return { label: 'Bill nahi aaya', tone: 'neutral' };
  if (isZeroQuantity(row.difference)) return { label: 'Barabar', tone: 'success' };
  return isNegativeQuantity(row.difference)
    ? { label: `${amountText(row.difference.replace('-', ''))} kam`, tone: 'info' }
    : { label: `${amountText(row.difference)} zyada`, tone: 'warning' };
}

/** The small line under "Kab se": the state, the end, or the next rate (TODAY view). */
export function periodNote(row: PriceRow): string | null {
  if (row.upcoming) return `${formatPlainDate(row.upcoming.start_date)} se ${row.upcoming.rate === null ? 'band' : amountText(row.upcoming.rate)}`;
  // `end_date` is exclusive: the last day of the period is the day before.
  if ((row.state === 'IN_FORCE' || row.state === 'OLD') && row.end_date) return `${formatPlainDate(addDays(row.end_date, -1))} tak`;
  if (row.state === 'IN_FORCE') return null;
  return STATE_LABELS[row.state];
}

const CODES: Record<string, string> = {
  SUPPLIER_NOT_FOUND: 'Yeh supplier is branch mein nahi mila.',
  PACK_VARIANT_NOT_FOUND: 'Yeh pack is branch mein nahi mila.',
  SUPPLIER_INACTIVE: 'Yeh supplier band hai, is ka naya rate nahi likha ja sakta.',
  PACK_INACTIVE: 'Yeh pack band hai, is ka naya rate nahi likha ja sakta.',
  SUPPLIER_PRICE_CHANGED: 'Is dauran kisi ne yeh rate badal diya. Naya record dekh kar dobara save karein.',
  SUPPLIER_PRICE_NOT_IN_FORCE: 'Is tareekh par koi tay rate lagu nahi, is liye band nahi ho sakta.',
  SUPPLIER_PRICE_LIST_TOO_LARGE: 'List mein 5000 se zyada lines aa rahi hain. Item ya supplier chun kar kam karein.',
  IDEMPOTENCY_CONFLICT: 'Yeh form pehle hi doosri tafseel ke saath save ho chuka hai. Form band karein aur list dekh kar dobara likhein.',
  INVALID_DATE_RANGE: '"Kab se" ki tareekh "Kab tak" se pehle honi chahiye.',
};

const REASONS: Record<string, string> = {
  DATE_IN_PAST: 'Tareekh aaj ya us ke baad ki honi chahiye. Purana rate badla nahi ja sakta.',
  DATE_TOO_FAR: 'Tareekh aaj se 366 din ke andar honi chahiye.',
};

export function describePriceError(error: unknown): string {
  if (error instanceof ApiError) {
    const reason = typeof error.details?.reason === 'string' ? REASONS[error.details.reason] : undefined;
    const text = reason ?? CODES[error.code];
    if (text) return `${text} ${codeSuffix(error)}`;
  }
  return describeStockError(error);
}

/** True when the 409 means the record moved on: the dialog reads the history again. */
export const isPriceChanged = (error: unknown) => error instanceof ApiError && error.code === 'SUPPLIER_PRICE_CHANGED';
