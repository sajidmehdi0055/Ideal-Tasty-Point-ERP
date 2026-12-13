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

/** Line cost = base quantity × rate per base unit, rounded to 2 decimals (5.5). */
export function lineCostPaisa(base: bigint, rate: Money): bigint {
  const ratePaisa = paisaOf(rate);
  // millionths × paisa → paisa × 1e6; round half up.
  return (base * ratePaisa + 500_000n) / 1_000_000n;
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
export function totalCost(lines: { base: bigint | null; rate: Money | null | undefined }[]): CostTotal {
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
