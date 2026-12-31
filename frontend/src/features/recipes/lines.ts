import { formatQuantity as formatQuantityText, unitLabel } from '../../lib/format';
import { formatRs, paisaOf } from '../pos/money';
import { multiplyQuantities } from '../stock/receiving/helpers';
import { parseQuantity, toDecimalString } from '../stock/quantity';
import { GENERIC_BRAND } from '../items/types';
import type { Money, Qty, RecipeLine } from './types';

/**
 * Editor arithmetic of RCP-1 (contract 5.1, 5.4, 5.5), exact (BigInt
 * millionths, never floats). The server stores the real base quantity
 * (quantity × the pack's factor, 6 decimals); these are previews only.
 */

/** API quantity rule (8.1): up to 6 digits and 6 decimals, above zero; a recipe line at most 100 000 (2.2). */
export const RECIPE_QUANTITY_PATTERN = /^[0-9]{1,6}(\.[0-9]{1,6})?$/;
export const MAX_LINE_QUANTITY = 100_000n * 1_000_000n;
export const MAX_RECIPE_LINES = 40;
export const CHANGE_NOTE_MIN = 3;
export const CHANGE_NOTE_MAX = 300;
export const DECISION_NOTE_MAX = 300;
export const MULTIPLIER_MIN = 10_000n; // 0.01
export const MULTIPLIER_MAX = 100_000_000n; // 100

/** The quantity in millionths, or an error text. */
export function checkLineQuantity(text: string): { value: bigint } | { error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { error: 'Enter the quantity.' };
  const value = RECIPE_QUANTITY_PATTERN.test(trimmed) ? parseQuantity(trimmed) : null;
  if (value === null) return { error: 'Use a plain number with up to 6 decimals, e.g. 0.18.' };
  if (value <= 0n) return { error: 'Must be above zero.' };
  if (value > MAX_LINE_QUANTITY) return { error: 'At most 100,000.' };
  return { value };
}

/** quantity × factor, 6 decimals (null while either is not a number). */
export function baseOf(quantity: string, factor: string): bigint | null {
  const q = parseQuantity(quantity.trim());
  const f = parseQuantity(factor);
  if (q === null || f === null || q <= 0n) return null;
  return multiplyQuantities(q, f);
}

/** "0.18 kg" — display rounded to 3 decimals (lib/format). */
export function quantityLabel(value: bigint | Qty, baseUom: string): string {
  const text = typeof value === 'bigint' ? toDecimalString(value) : value;
  return `${formatQuantityText(text).text} ${unitLabel(baseUom)}`;
}

/** The multiplier of "Copy from…" (0.01 … 100), in millionths, or an error text. */
export function checkMultiplier(text: string): { value: bigint } | { error: string } {
  const trimmed = text.trim();
  const value = /^[0-9]{1,3}(\.[0-9]{1,6})?$/.test(trimmed) ? parseQuantity(trimmed) : null;
  if (value === null || value < MULTIPLIER_MIN || value > MULTIPLIER_MAX) return { error: 'A number from 0.01 to 100, e.g. 1.5.' };
  return { value };
}

/** Mahir 5.2 "Scale %": 1 … 10 000 %, up to 2 decimals; 100 changes nothing. */
export const SCALE_PERCENT_PATTERN = /^[0-9]{1,5}(\.[0-9]{1,2})?$/;
const PERCENT_MIN = 1_000_000n; // 1 %
const PERCENT_MAX = 10_000_000_000n; // 10 000 %

/**
 * The Scale % field → the multiplier in millionths (120 → 1.2), or an error
 * text. Exact: a percent with ≤ 2 decimals divided by 100 fits 6 decimals.
 */
export function checkScalePercent(text: string): { value: bigint } | { error: string } {
  const trimmed = text.trim();
  const percent = SCALE_PERCENT_PATTERN.test(trimmed) ? parseQuantity(trimmed) : null;
  if (percent === null || percent < PERCENT_MIN || percent > PERCENT_MAX) return { error: 'A percent from 1 to 10,000 with up to 2 decimals, e.g. 120.' };
  if (percent === 100n * 1_000_000n) return { error: '100% is the same recipe — nothing to change.' };
  return { value: percent / 100n };
}

/** A copied quantity × the multiplier, 6 decimals stored (5.4), as the editor's text. */
export function multiplyText(quantity: Qty, multiplier: bigint): string {
  const value = parseQuantity(quantity);
  if (value === null) return quantity;
  return toDecimalString(multiplyQuantities(value, multiplier));
}

/** "BOX of 10 pcs" (with the brand unless generic) for a pack variant of the item. */
export function packLabelOf(pack: { pack_uom_name: string; conversion_factor: string; brand_name: string }, baseUom: string): string {
  const brand = pack.brand_name && pack.brand_name !== GENERIC_BRAND ? ` (${pack.brand_name})` : '';
  return `${pack.pack_uom_name} of ${formatQuantityText(pack.conversion_factor).text} ${unitLabel(baseUom)}${brand}`;
}

/** Line cost = base quantity × rate per base unit (6 decimals), rounded to 2 decimals half up, as the server does. */
export function lineCostPaisa(base: bigint, rate: Qty): bigint {
  // millionths × millionths → paisa × 1e10.
  return (base * (parseQuantity(rate) ?? 0n) + 5_000_000_000n) / 10_000_000_000n;
}

export function costText(paisa: bigint): string {
  return formatRs(paisa);
}

/** "Rs 1,450 / kg" */
export function rateText(rate: Money, baseUom: string): string {
  return `${formatRs(rate)} / ${unitLabel(baseUom)}`;
}

export interface CostTotal {
  known: bigint;
  withoutPrice: number;
}

/** Total of the known line costs and the count of lines without a price. */
export function totalCost(lines: { base: bigint | null; rate: Qty | null | undefined }[]): CostTotal {
  let known = 0n;
  let withoutPrice = 0;
  for (const line of lines) {
    if (line.base === null) continue;
    if (!line.rate) withoutPrice += 1;
    else known += lineCostPaisa(line.base, line.rate);
  }
  return { known, withoutPrice };
}

/** "Rs 312.40 known · 1 line without price" */
export function totalText(total: CostTotal): string {
  const tail = total.withoutPrice > 0 ? ` · ${total.withoutPrice} ${total.withoutPrice === 1 ? 'line' : 'lines'} without price` : '';
  return `${costText(total.known)}${total.withoutPrice > 0 ? ' known' : ''}${tail}`;
}

/** A saved line's base quantity as stored (never recomputed, re-check N-4). */
export function storedBase(line: Pick<RecipeLine, 'quantity_base'>): bigint {
  return parseQuantity(line.quantity_base) ?? 0n;
}

// --- Mahir 5.3 batch recipe (mahir-5.3-batch-recipe-contract.md 1, 3, 7) ---------

/** Waste % "0" … "99.99", up to 2 decimals (API `wastePctSchema`). */
export const WASTE_PATTERN = /^[0-9]{1,2}(\.[0-9]{1,2})?$/;
/** Extra cost per batch: Rs 0 … 10,000,000, up to 2 decimals (7.8). */
export const EXTRA_COST_PATTERN = /^[0-9]{1,8}(\.[0-9]{1,2})?$/;
export const MAX_EXTRA_COST_PAISA = 1_000_000_000n;
export const INSTRUCTIONS_MAX = 2000;

/** Waste % text → millionths of a percent, or an error text. Blank = 0 (the default). */
export function checkWaste(text: string): { value: bigint } | { error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { value: 0n };
  const value = WASTE_PATTERN.test(trimmed) ? parseQuantity(trimmed) : null;
  if (value === null) return { error: 'Waste %: 0 to 99.99, up to 2 decimals.' };
  return { value };
}

/** Extra cost text → paisa, or an error text. Blank = 0 (the default). */
export function checkExtraCost(text: string): { value: bigint } | { error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { value: 0n };
  if (!EXTRA_COST_PATTERN.test(trimmed)) return { error: 'A plain amount in Rs with up to 2 decimals, e.g. 300.' };
  const value = paisaOf(trimmed);
  if (value > MAX_EXTRA_COST_PAISA) return { error: 'At most Rs 10,000,000.' };
  return { value };
}

/**
 * "Stock se kam hoga" = base × (1 + waste % / 100), 6 decimals rounded half
 * up (as the server's generated `quantity_stock_base`). A preview only; the
 * saved value comes from the server. Null while the waste is not a number.
 */
export function stockBaseOf(base: bigint, waste: string | null | undefined): bigint | null {
  if (waste === null || waste === undefined) return base;
  const checked = checkWaste(waste);
  if ('error' in checked) return null;
  // waste in millionths of a percent: factor = (100e6 + w) / 100e6.
  const scale = 100_000_000n;
  return (base * (scale + checked.value) + scale / 2n) / scale;
}

/** Unit cost = total ÷ output (output in millionths), in paisa rounded half up. */
export function unitCostPaisa(totalPaisa: bigint, output: bigint): bigint | null {
  if (output <= 0n) return null;
  return (totalPaisa * 1_000_000n + output / 2n) / output;
}
