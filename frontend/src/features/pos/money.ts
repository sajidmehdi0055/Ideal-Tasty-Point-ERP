import type { BillSettings, Money, TaxSetting } from './types';

/**
 * Menu money (contract 5.1, 8.4): decimal strings with two decimals on the
 * wire ("1250.00"), never JSON numbers, and no floating-point arithmetic here:
 * values are held as BigInt paisa (1 rupee = 100 paisa).
 */

/** What the server accepts for a price (0 … 9 999 999.99, at most two decimals). */
export const MONEY_INPUT_PATTERN = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$/;

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;
const GROUPING = new Intl.NumberFormat('en-US');

/** Paisa of a decimal string ("1250.5" → 125050n); null when it is not a plain non-negative decimal with ≤ 2 decimals. */
export function toPaisa(text: string): bigint | null {
  const match = DECIMAL.exec(text.trim());
  if (!match) return null;
  const [, whole = '0', fraction = ''] = match;
  if (fraction.length > 2) return null;
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

/** "1250.00" → "1,250"; "1250.50" → "1,250.50". The raw text is shown when it cannot be read. */
export function formatMoney(value: Money): string {
  const paisa = toPaisa(value);
  return paisa === null ? value : amountText(paisa, true);
}

/** An amount as the cashier types it: "1700", or "1700.50" when it has paisa. */
export function formatPlain(paisa: bigint): string {
  return amountText(paisa, false);
}

/** Rupees with paisa only when there are any; the rupees grouped ("1,250") or plain ("1250"). */
function amountText(paisa: bigint, grouped: boolean): string {
  const whole = paisa / 100n;
  const fraction = paisa % 100n;
  const body = grouped ? GROUPING.format(whole) : whole.toString();
  return fraction === 0n ? body : `${body}.${fraction.toString().padStart(2, '0')}`;
}

/** "1,200 – 1,650", or one price when both ends are equal. */
export function formatPriceRange(from: Money, to: Money): string {
  return sameMoney(from, to) ? formatMoney(from) : `${formatMoney(from)} – ${formatMoney(to)}`;
}

/** The two-decimal wire form of a valid input ("1700" → "1700.00"); null when the input is not a valid price. */
export function normalizeMoney(input: string): Money | null {
  const text = input.trim();
  if (!MONEY_INPUT_PATTERN.test(text)) return null;
  const paisa = toPaisa(text);
  if (paisa === null) return null;
  return `${(paisa / 100n).toString()}.${(paisa % 100n).toString().padStart(2, '0')}`;
}

/** Equal amounts ("1700" and "1700.00"); false when either cannot be read. */
export function sameMoney(a: string, b: string): boolean {
  const left = toPaisa(a);
  const right = toPaisa(b);
  return left !== null && right !== null && left === right;
}

/** Plain-English problem with a typed price, or null when it can be sent. */
export function moneyInputError(input: string): string | null {
  const text = input.trim();
  if (text === '') return 'Enter a price.';
  if (text.startsWith('-')) return 'A price cannot be below 0.';
  if (/^\d+\.\d{3,}$/.test(text)) return 'A price has at most 2 decimals (paisa).';
  if (!MONEY_INPUT_PATTERN.test(text)) return 'Enter a price like 1250 or 1250.50 (up to 9,999,999.99).';
  return null;
}

/** Mahir 3.2 (D-3, 5): a deal choice option's extra amount is 0 … 999,999 (paisa). */
export const EXTRA_PRICE_MAX_PAISA = 99_999_900n;

/** Plain-English problem with a typed extra amount, or null when it can be sent; empty = 0. */
export function extraInputError(input: string): string | null {
  const text = input.trim();
  if (text === '') return null;
  const paisa = MONEY_INPUT_PATTERN.test(text) ? toPaisa(text) : null;
  if (paisa === null || paisa > EXTRA_PRICE_MAX_PAISA) return 'Extra amount: enter 0 or an amount like 100 or 99.50 (up to 999,999).';
  return null;
}

/** The wire form of a typed extra amount ("" → "0.00", "100" → "100.00"); null when it is not valid. */
export function normalizeExtra(input: string): Money | null {
  if (extraInputError(input) !== null) return null;
  return normalizeMoney(input.trim() === '' ? '0' : input);
}

// ---------------------------------------------------------------------------
// POS-3 (docs/engineering/pos-3-contract.md 5.1, 5.2, 13.1): the bill's tax,
// split parts and change — BigInt paisa, never floats. The same algorithm as
// the database function `pos_bill_tax` and the service.
// ---------------------------------------------------------------------------

/** The two-decimal wire form of paisa (125050n → "1250.50"; negative → "-12.00"). */
export function fromPaisa(paisa: bigint): Money {
  const sign = paisa < 0n ? '-' : '';
  const value = paisa < 0n ? -paisa : paisa;
  return `${sign}${(value / 100n).toString()}.${(value % 100n).toString().padStart(2, '0')}`;
}

/** Paisa of a signed decimal string ("-300.00" → -30000n); null when unreadable. */
export function toSignedPaisa(text: string): bigint | null {
  const trimmed = text.trim();
  if (trimmed.startsWith('-')) {
    const value = toPaisa(trimmed.slice(1));
    return value === null ? null : -value;
  }
  return toPaisa(trimmed);
}

/** Paisa of a server amount; 0 when unreadable (server amounts always are). */
export function paisaOf(value: Money | null | undefined): bigint {
  return (value ? toSignedPaisa(value) : null) ?? 0n;
}

/** Σ of server amounts, as a server amount ("0.00" for none). */
export function sumMoney(values: readonly (Money | null | undefined)[]): Money {
  return fromPaisa(values.reduce((sum, value) => sum + paisaOf(value), 0n));
}

/** Mahir 1.9 (F-9): the BANK rows of a per-method list (shift, day report), for the "Bank (total)" row. */
export function bankRowsOf<T extends { kind: string }>(rows: readonly T[]): T[] {
  return rows.filter(row => row.kind === 'BANK');
}

/** "Rs 1,700" / "Rs 1,700.50" (a negative value keeps its sign: "Rs -50"). */
export function formatRs(value: Money | bigint): string {
  const paisa = typeof value === 'bigint' ? value : paisaOf(value);
  return paisa < 0n ? `Rs -${formatMoney(fromPaisa(-paisa))}` : `Rs ${formatMoney(fromPaisa(paisa))}`;
}

/** What the API accepts for a payment amount (6.1): up to 12 digits, at most 2 decimals. */
export const PAY_AMOUNT_PATTERN = /^[0-9]{1,12}(\.[0-9]{1,2})?$/;

/** Paisa of a typed amount ("1,700" and " 1700.5 " are read too); null when it is not a valid amount. */
export function parseAmount(input: string): bigint | null {
  const text = input.replace(/,/g, '').trim();
  if (!PAY_AMOUNT_PATTERN.test(text)) return null;
  return toPaisa(text);
}

export interface BillFigures {
  subtotal: Money;
  /** POS-4 (pos-4-contract 5.1): the delivery charge line; absent / "0.00" without one. */
  delivery_charge?: Money;
  /** The line's text ("Delivery charge (changed) (Gulberg)"), set by the screen. */
  delivery_label?: string;
  /** POS-5 (pos-5-contract 5.1): cancelled items before payment and the discount; absent / "0.00" without. */
  cancelled_total?: Money;
  discount_total?: Money;
  tax: (TaxSetting & { amount: Money }) | null;
  total: Money;
}

/** 5.1: the tax of a base under a setting (integer paisa, half up). */
export function taxPaisa(basePaisa: bigint, tax: TaxSetting | null): bigint {
  if (!tax) return 0n;
  const rate = toPaisa(tax.rate); // "16.00" → 1600 = hundredths of a percent
  if (rate === null || rate <= 0n) return 0n;
  if (tax.mode === 'EXCLUSIVE') return (2n * basePaisa * rate + 10_000n) / 20_000n;
  const net = (2n * basePaisa * 10_000n + (10_000n + rate)) / (2n * (10_000n + rate));
  return basePaisa - net;
}

/**
 * 5.1: subtotal (the order's items total), the tax line and the bill total. POS-4 (pos-4-contract 5.1): the
 * delivery charge is a line of its own, in the tax base (DEFAULT O-6) and in the total. POS-5 (pos-5-contract
 * 5.1): base = subtotal − cancelled + delivery − discount — the discount is taken before tax (PKQ-07).
 */
export function computeBill(
  subtotal: Money,
  settings: Pick<BillSettings, 'tax'> | null,
  deliveryCharge: Money = '0.00',
  cancelled: Money = '0.00',
  discount: Money = '0.00',
): BillFigures {
  const items = paisaOf(subtotal);
  const charge = paisaOf(deliveryCharge);
  const cancelledPaisa = paisaOf(cancelled);
  const discountPaisa = paisaOf(discount);
  const base = items - cancelledPaisa + charge - discountPaisa;
  const tax = settings?.tax ?? null;
  const delivery = charge > 0n ? { delivery_charge: fromPaisa(charge) } : {};
  const pos5 = {
    ...(cancelledPaisa > 0n ? { cancelled_total: fromPaisa(cancelledPaisa) } : {}),
    ...(discountPaisa > 0n ? { discount_total: fromPaisa(discountPaisa) } : {}),
  };
  if (!tax) return { subtotal: fromPaisa(items), ...delivery, ...pos5, tax: null, total: fromPaisa(base) };
  const amount = taxPaisa(base, tax);
  const total = tax.mode === 'EXCLUSIVE' ? base + amount : base;
  return { subtotal: fromPaisa(items), ...delivery, ...pos5, tax: { ...tax, amount: fromPaisa(amount) }, total: fromPaisa(total) };
}

/** "GST 16% 136.00" (exclusive, above the total) or "Includes GST 16% 234.48" (inclusive, below it). */
export function taxLineText(tax: TaxSetting & { amount: Money }): { label: string; amount: string } {
  const rate = formatMoney(tax.rate);
  return tax.mode === 'EXCLUSIVE'
    ? { label: `${tax.label} ${rate}%`, amount: formatMoney(tax.amount) }
    : { label: `Includes ${tax.label} ${rate}%`, amount: formatMoney(tax.amount) };
}
