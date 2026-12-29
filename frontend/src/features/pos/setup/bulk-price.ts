import { fromPaisa, toPaisa, toSignedPaisa } from '../money';
import type { BulkCell, BulkSummary, Money } from '../types';

/**
 * Mahir 3.6a (docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md B-5, B-6): the bulk price change maths
 * and the save summary — integer paisa only, never floating point (ADR-0021 D-01.5).
 */
export type BulkPriceMode = 'PERCENT' | 'RS';
export type BulkRounding = 0 | 5 | 10;
/** The highest price the server accepts (9 999 999.99). */
const PRICE_MAX_PAISA = 999_999_999n;
/** B-6 DEFAULT (Master): % from -99 to 1000. */
const PERCENT_MIN = -9_900n;
const PERCENT_MAX = 100_000n;
const SIGNED_AMOUNT = /^-?(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$/;

/** The typed change in hundredths (% · 100, or paisa), or an error text. */
export function parseChange(mode: BulkPriceMode, input: string): { value: bigint } | { error: string } {
  const text = input.trim();
  if (!SIGNED_AMOUNT.test(text)) return { error: mode === 'PERCENT' ? 'Enter a % like 10, -5 or 7.5.' : 'Enter an amount like 50 or -20.' };
  const value = toSignedPaisa(text)!;
  if (value === 0n) return { error: 'Enter a change other than 0.' };
  if (mode === 'PERCENT' && (value < PERCENT_MIN || value > PERCENT_MAX)) return { error: 'Use a % from -99 to 1000.' };
  return { value };
}

/** a / b rounded half up, for a >= 0 and b > 0. */
const divideHalfUp = (a: bigint, b: bigint) => (a * 2n + b) / (2n * b);

/**
 * The new price of `old` (B-6): + / - % (hundredths) or + / - paisa, then rounded to the nearest 5 or 10 rupees
 * (half up; 0 = to the paisa). Null when the result is below 0 or above the price limit (not put in the grid).
 */
export function newPrice(old: Money, mode: BulkPriceMode, change: bigint, rounding: BulkRounding): Money | null {
  const base = toPaisa(old);
  if (base === null) return null;
  // A % is at least -99 (parseChange), so the factor stays above 0.
  // One exact half-up rounding (review NOTE): a % is rounded straight to the step, not first to the paisa.
  const step = BigInt(rounding) * 100n;
  const scaled = mode === 'PERCENT' ? base * (10_000n + change) : (base + change) * 10_000n;
  if (scaled < 0n) return null;
  const rounded = divideHalfUp(scaled, (step === 0n ? 1n : step) * 10_000n) * (step === 0n ? 1n : step);
  return rounded > PRICE_MAX_PAISA ? null : fromPaisa(rounded);
}

const SUMMARY_FIELD: Record<BulkCell['field'], keyof BulkSummary> = {
  price: 'prices', name: 'names', name_ur: 'urdu_names', code: 'codes', category_id: 'categories', department_id: 'departments', active: 'on_off',
  prep_minutes: 'prep_times',
};
const SUMMARY_TEXT: Record<keyof BulkSummary, [string, string]> = {
  prices: ['qeemat', 'qeematein'], names: ['naam', 'naam'], urdu_names: ['Urdu naam', 'Urdu naam'], codes: ['code', 'codes'],
  categories: ['category', 'categories'], departments: ['department', 'departments'], on_off: ['on / off', 'on / off'],
  prep_times: ['tayyari ka waqt', 'tayyari ke waqt'],
};

export function summaryOf(cells: readonly Pick<BulkCell, 'field'>[]): BulkSummary {
  const summary: BulkSummary = { prices: 0, names: 0, urdu_names: 0, codes: 0, categories: 0, departments: 0, on_off: 0, prep_times: 0 };
  for (const cell of cells) summary[SUMMARY_FIELD[cell.field]] += 1;
  return summary;
}

/** "2 qeematein, 1 Urdu naam" (kinds with 0 left out). */
export function summaryText(summary: BulkSummary): string {
  return (Object.keys(SUMMARY_TEXT) as (keyof BulkSummary)[])
    .filter(key => summary[key] > 0)
    .map(key => `${summary[key]} ${SUMMARY_TEXT[key][summary[key] === 1 ? 0 : 1]}`)
    .join(', ');
}
