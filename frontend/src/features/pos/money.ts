import { formatMoney, fromPaisa, paisaOf, toPaisa } from '../../lib/money';
import type { BillSettings, Money, TaxGroup, TaxLine, TaxRatesSetting, TaxSetting } from './types';

/**
 * Menu money (contract 5.1, 8.4): decimal strings with two decimals on the
 * wire ("1250.00"), never JSON numbers, and no floating-point arithmetic here:
 * values are held as BigInt paisa (1 rupee = 100 paisa).
 */

// The general amount helpers live in lib/money.ts; the POS screens keep this one import.
export { PAY_AMOUNT_PATTERN, formatMoney, formatPlain, fromPaisa, paisaOf, parseAmount, sumMoney, toPaisa, toSignedPaisa } from '../../lib/money';

/** What the server accepts for a price (0 … 9 999 999.99, at most two decimals). */
export const MONEY_INPUT_PATTERN = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$/;

/** "1,200 – 1,650", or one price when both ends are equal. */
export function formatPriceRange(from: Money, to: Money): string {
  return sameMoney(from, to) ? formatMoney(from) : `${formatMoney(from)} – ${formatMoney(to)}`;
}

/** The two-decimal wire form of a valid input ("1700" → "1700.00"); null when the input is not a valid price. */
export function normalizeMoney(input: string): Money | null {
  const text = input.trim();
  if (!MONEY_INPUT_PATTERN.test(text)) return null;
  const paisa = toPaisa(text);
  return paisa === null ? null : fromPaisa(paisa);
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

/** Mahir 1.9 (F-9): the BANK rows of a per-method list (shift, day report), for the "Bank (total)" row. */
export function bankRowsOf<T extends { kind: string }>(rows: readonly T[]): T[] {
  return rows.filter(row => row.kind === 'BANK');
}

/** "Rs 1,700" / "Rs 1,700.50" (a negative value keeps its sign: "Rs -50"). */
export function formatRs(value: Money | bigint): string {
  const paisa = typeof value === 'bigint' ? value : paisaOf(value);
  return paisa < 0n ? `Rs -${formatMoney(fromPaisa(-paisa))}` : `Rs ${formatMoney(fromPaisa(paisa))}`;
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
  /** Mahir 11.3: `tax.amount` per rate, on a bill paid at two rates. */
  tax_lines?: TaxLine[];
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

/** The tax lines a bill shows: one as ever, or one per rate ("GST 8% (500 par)") when it was paid at both rates (Mahir 11.3). */
export function taxLineTexts(tax: TaxSetting & { amount: Money }, lines: readonly TaxLine[] = []): { label: string; amount: string }[] {
  if (lines.length < 2) return [taxLineText(tax)];
  return [...lines]
    .sort((a, b) => Number(a.tax_group === 'CASH') - Number(b.tax_group === 'CASH'))
    .map(line => {
      const text = taxLineText({ ...tax, rate: line.rate, amount: line.amount });
      return { ...text, label: `${text.label} (${formatMoney(line.base)} par)` };
    });
}

/** The bill's number as it is printed: with its mark "ITP-15240", without one the plain number (with the screen's own prefix). */
export function billNumberText(bill: { bill_number: number | null; bill_label?: string | null }, prefix = ''): string {
  const plain = String(bill.bill_number ?? '');
  return bill.bill_label && bill.bill_label !== plain ? bill.bill_label : `${prefix}${plain}`;
}

/** A bill number as the server reads one that is typed: 15240, #15240, ITP-15240, itp15240 (Mahir 11.3). */
export const isBillNumber = (typed: string): boolean => /^#?(?:[A-Za-z][A-Za-z0-9]{0,7}-|[A-Za-z]{1,8})?[0-9]{1,15}$/.test(typed.trim());

// ---------------------------------------------------------------------------
// Mahir 11.3 (docs/engineering/mahir-11.3-tax-bill-number-contract.md 3): tax by payment method. THE ONE COPY of
// backend/src/pos/domain/tax-split.ts, function by function; __tests__/tax-split.test.ts runs both on the same bills.
// A change there is made here in the same commit.
// ---------------------------------------------------------------------------

export interface TaxRates { mode: TaxSetting['mode']; rate: Money; digital_rate: Money | null }
export interface GroupFigures { amount: Money; base: Money; tax: Money }

const plus = (a: Money, b: Money) => fromPaisa(paisaOf(a) + paisaOf(b));
const minus = (a: Money, b: Money) => fromPaisa(paisaOf(a) - paisaOf(b));
const wire = (value: Money) => fromPaisa(paisaOf(value));
const taxOf = (base: Money, mode: TaxSetting['mode'], rate: Money) => fromPaisa(taxPaisa(paisaOf(base), { mode, rate, label: '' }));

/** An amount that holds its tax → base and tax. */
export function taxInside(amount: Money, rate: Money): GroupFigures {
  const tax = taxOf(amount, 'INCLUSIVE', rate);
  return { amount: wire(amount), base: minus(amount, tax), tax };
}

/** A base → what one group pays for it. */
export function onTop(base: Money, mode: TaxSetting['mode'], rate: Money): GroupFigures {
  if (mode === 'INCLUSIVE') return taxInside(base, rate);
  const tax = taxOf(base, mode, rate);
  return { amount: plus(base, tax), base: wire(base), tax };
}

/** The other group's money when `typed` is what one group pays; null: more than the bill, or the whole base without being the group's full total. */
export function restOfBill(base: Money, rates: TaxRates, typedGroup: TaxGroup, typed: Money): { typed: GroupFigures; rest: GroupFigures } | null {
  const digital = rates.digital_rate ?? rates.rate;
  const [typedRate, restRate] = typedGroup === 'DIGITAL' ? [digital, rates.rate] : [rates.rate, digital];
  if (paisaOf(typed) === 0n) return { typed: { amount: '0.00', base: '0.00', tax: '0.00' }, rest: onTop(base, rates.mode, restRate) };
  const part = taxInside(typed, typedRate);
  const left = paisaOf(base) - paisaOf(rates.mode === 'EXCLUSIVE' ? part.base : part.amount);
  if (left < 0n) return null;
  if (left === 0n) return part.amount === onTop(base, rates.mode, typedRate).amount ? { typed: part, rest: { amount: '0.00', base: '0.00', tax: '0.00' } } : null;
  return { typed: part, rest: onTop(fromPaisa(left), rates.mode, restRate) };
}

/**
 * pos-5-contract 5.4 (the copy of `refundTax` in bill-math.ts): the tax inside a refund = amount × tax / total, half up; the refund
 * that completes the total takes the rest (500 of 1 305 with tax 180 → 68.97; then 805 → 111.03).
 */
export function refundTax(amount: Money, total: Money, tax: Money, refundedBefore: Money, taxRefundedBefore: Money): Money {
  const [a, all, whole] = [paisaOf(amount), paisaOf(total), paisaOf(tax)];
  const rest = whole > paisaOf(taxRefundedBefore) ? whole - paisaOf(taxRefundedBefore) : 0n;
  if (whole <= 0n || all <= 0n) return '0.00';
  if (paisaOf(refundedBefore) + a >= all) return fromPaisa(rest);
  const share = (2n * a * whole + all) / (2n * all);
  return fromPaisa(share < rest ? share : rest);
}

export interface GroupMoney { cash: Money; cash_tax: Money; digital: Money; digital_tax: Money }
/** The tax inside a refund of a two-rate bill: per group its own share, and the refund that empties a group takes its rest. */
export function splitRefundTax(input: { cash: Money; digital: Money; bill: GroupMoney; before: GroupMoney }): { tax_amount: Money; digital_tax_amount: Money } {
  const { bill, before } = input;
  const cashTax = refundTax(input.cash, bill.cash, bill.cash_tax, before.cash, before.cash_tax);
  const digitalTax = refundTax(input.digital, bill.digital, bill.digital_tax, before.digital, before.digital_tax);
  return { tax_amount: plus(cashTax, digitalTax), digital_tax_amount: digitalTax };
}

/** True when the two groups pay a different rate; only then does anything on a screen or a slip differ from one rate. */
export const twoRates = (tax: TaxRatesSetting | null | undefined): tax is TaxRatesSetting & { digital_rate: Money } =>
  !!tax && tax.digital_rate !== undefined && paisaOf(tax.digital_rate) !== paisaOf(tax.rate);
