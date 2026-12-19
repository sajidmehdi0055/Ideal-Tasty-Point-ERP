import { formatQuantity, unitLabel } from '../../../lib/format';
import { parseQuantity, toDecimalString } from '../quantity';
import { multiplyQuantities } from '../receiving/helpers';
import type { PackOption, Qty } from './types';

/**
 * Form arithmetic of Mahir 5.4 (docs/engineering/mahir-5.4-production-contract.md 1.2,
 * 1.3, 5), exact (BigInt millionths / hundredths, never floats). Previews only:
 * the server computes the plan, the scale, the base quantities and every cost.
 */
const SCALE = 1_000_000n;
export const MAX_QUANTITY = 100_000n * SCALE;
export const MAX_OUTPUTS = 10;
export const MAX_LINES = 60;
export const NOTE_MAX = 200;
const QUANTITY_PATTERN = /^[0-9]{1,6}(\.[0-9]{1,6})?$/;
const SHARE_PATTERN = /^[0-9]{1,3}(\.[0-9]{1,2})?$/;
/** 100.00 % in hundredths. */
export const FULL_SHARE = 10_000n;

/** A quantity in millionths; `zero` allows 0 (an input line: 0 = not used). */
export function checkQuantity(text: string, { zero = false } = {}): { value: bigint } | { error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { error: 'Enter the quantity.' };
  const value = QUANTITY_PATTERN.test(trimmed) ? parseQuantity(trimmed) : null;
  if (value === null) return { error: 'Up to 6 decimals, e.g. 2.5.' };
  if (zero ? value < 0n : value <= 0n) return { error: 'Must be above zero.' };
  if (value > MAX_QUANTITY) return { error: 'At most 100,000.' };
  return { value };
}

/** A cost share "70" / "33.33" in hundredths (0.01 … 100), or an error text. */
export function checkShare(text: string): { value: bigint } | { error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { error: 'Enter the cost %.' };
  if (!SHARE_PATTERN.test(trimmed)) return { error: 'A number with up to 2 decimals.' };
  const [whole = '0', fraction = ''] = trimmed.split('.');
  const value = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (value <= 0n || value > FULL_SHARE) return { error: '0.01 to 100.' };
  return { value };
}

/** Hundredths as "70", "33.33". */
export function shareText(value: bigint): string {
  const whole = value / 100n;
  const fraction = (value % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

/** The typed shares: their sum, whether every row has a valid share, and the "70 + 30 = 100" text. */
export function shareSummary(shares: string[]): { total: bigint; complete: boolean; text: string; ok: boolean } {
  const checked = shares.map(checkShare);
  const values = checked.map(entry => ('value' in entry ? entry.value : 0n));
  const total = values.reduce((sum, value) => sum + value, 0n);
  const complete = checked.every(entry => 'value' in entry);
  const parts = checked.map((entry, index) => ('value' in entry ? shareText(values[index]!) : '?'));
  return { total, complete, ok: complete && total === FULL_SHARE, text: `${parts.join(' + ')} = ${shareText(total)}%` };
}

/** "200%": make ÷ recipe output, two decimals at most (display of the server's scale). */
export function scalePercent(make: Qty, output: Qty): string | null {
  const m = parseQuantity(make);
  const o = parseQuantity(output);
  if (m === null || o === null || o <= 0n || m <= 0n) return null;
  return `${shareText((m * 10_000n) / o)}%`;
}

/** Quick sizes: × 0.5, × 1, × 2 of the recipe output, then the last three amounts made here (distinct, in that order). */
export function quickSizes(output: Qty, recent: Qty[]): string[] {
  const base = parseQuantity(output);
  const values: bigint[] = base === null ? [] : [base / 2n, base, base * 2n];
  for (const text of recent.slice(0, 3)) {
    const value = parseQuantity(text);
    if (value !== null) values.push(value);
  }
  const seen = new Set<string>();
  const sizes: string[] = [];
  for (const value of values) {
    if (value <= 0n) continue;
    const text = toDecimalString(value);
    if (!seen.has(text)) {
      seen.add(text);
      sizes.push(text);
    }
  }
  return sizes;
}

/** quantity × the pack's factor (base unit when no pack); null when not a number. */
export function baseQuantity(quantity: string, pack: PackOption | null): bigint | null {
  const checked = checkQuantity(quantity, { zero: true });
  if ('error' in checked) return null;
  if (!pack) return checked.value;
  const factor = parseQuantity(pack.conversion_factor);
  return factor === null ? null : multiplyQuantities(checked.value, factor);
}

/** PKQ-122: an input may take stock below zero — the form only warns. */
export function goesBelowZero(stockNow: Qty | undefined, base: bigint | null): boolean {
  if (stockNow === undefined || base === null || base <= 0n) return false;
  const now = parseQuantity(stockNow);
  return now !== null && base > now;
}

/** A pack known only from a saved line: its factor from quantity_base ÷ quantity. */
export function packFromSaved(id: string, label: string, quantity: Qty, quantityBase: Qty): PackOption {
  const q = parseQuantity(quantity);
  const b = parseQuantity(quantityBase);
  const factor = q !== null && b !== null && q > 0n ? toDecimalString((b * SCALE) / q) : '1';
  return { id, label, conversion_factor: factor };
}

export function qtyLabel(quantity: Qty | null, packLabel: string | null, baseUom: string): string {
  if (quantity === null) return '—';
  return `${formatQuantity(quantity).text} ${packLabel ?? unitLabel(baseUom)}`;
}
