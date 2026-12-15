import { paisa } from './schemas.js';

/**
 * Bill and tax arithmetic (docs/engineering/pos-3-contract.md 5.1, PKQ-07,
 * PKQ-37): exact integers (paisa, BigInt), half up, the same algorithm as the
 * database function pos_bill_tax and the browser's money.ts. No rounding of
 * the total to whole rupees.
 */
export type TaxMode = 'EXCLUSIVE' | 'INCLUSIVE';
export interface TaxSetting { mode: TaxMode; rate: string; label: string }

/** Integer paisa -> "1234.56" (negative values keep their sign). */
export function money(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** The tax of a base (both money strings) under a setting; "0.00" without a setting. */
export function billTax(base: string, tax: Pick<TaxSetting, 'mode' | 'rate'> | null): string {
  if (!tax) return '0.00';
  const b = paisa(base);
  const r = paisa(tax.rate); // the rate in hundredths of a percent: 16.00 % -> 1600
  if (tax.mode === 'EXCLUSIVE') return money((2n * b * r + 10_000n) / 20_000n);
  const net = (2n * b * 10_000n + (10_000n + r)) / (2n * (10_000n + r));
  return money(b - net);
}

export interface BillFigures {
  subtotal: string; delivery_charge: string; discount_total: string; tax_amount: string; total: string;
  /** POS-5 (pos-5-contract.md 5.1): the value cancelled before payment. */
  cancelled_total: string;
}

/**
 * POS-3 / POS-4 / POS-5 (pos-5-contract.md 5.1): subtotal = the order's items
 * as sent; base = subtotal − cancelled + delivery charge − discount (the
 * discount is taken before tax); total = base + tax when EXCLUSIVE, else base.
 */
export function computeBill(subtotal: string, tax: Pick<TaxSetting, 'mode' | 'rate'> | null, deliveryCharge = '0.00', cancelled = '0.00',
  discount = '0.00'): BillFigures {
  const base = paisa(subtotal) - paisa(cancelled) + paisa(deliveryCharge) - paisa(discount);
  const taxAmount = billTax(money(base), tax);
  const total = tax?.mode === 'EXCLUSIVE' ? base + paisa(taxAmount) : base;
  return {
    subtotal: money(paisa(subtotal)), delivery_charge: money(paisa(deliveryCharge)), discount_total: money(paisa(discount)), tax_amount: taxAmount,
    total: money(total), cancelled_total: money(paisa(cancelled)),
  };
}

/**
 * POS-5 (5.2): the money of a discount, the same as pos_discount_amount:
 * PERCENT = base × value / 100, half up to the paisa (the exclusive tax
 * formula); AMOUNT = the value, never more than the base.
 */
export function discountAmount(base: string, kind: 'AMOUNT' | 'PERCENT', value: string): string {
  if (kind === 'PERCENT') return billTax(base, { mode: 'EXCLUSIVE', rate: value });
  return money(paisa(value) < paisa(base) ? paisa(value) : paisa(base));
}

/**
 * POS-5 (5.4): the tax inside a refund, the same as pos_refund_tax: in
 * proportion, half up; the refund that completes the bill takes the rest.
 */
export function refundTax(amount: string, billTotal: string, billTax: string, refundedBefore: string, taxRefundedBefore: string): string {
  const a = paisa(amount);
  const total = paisa(billTotal);
  const tax = paisa(billTax);
  const rest = tax - paisa(taxRefundedBefore) > 0n ? tax - paisa(taxRefundedBefore) : 0n;
  if (tax === 0n || total === 0n) return '0.00';
  if (paisa(refundedBefore) + a >= total) return money(rest);
  const share = (2n * a * tax + total) / (2n * total);
  return money(share < rest ? share : rest);
}

/** Signed ledger balance -> what the screens show (PKQ-38): outstanding = max(b, 0), advance = max(-b, 0). */
export function splitBalance(balance: string): { outstanding: string; advance: string } {
  const b = paisa(balance.startsWith('-') ? balance.slice(1) : balance) * (balance.startsWith('-') ? -1n : 1n);
  return { outstanding: money(b > 0n ? b : 0n), advance: money(b < 0n ? -b : 0n) };
}

/** A signed money string as paisa. */
export function signedPaisa(value: string): bigint {
  return value.startsWith('-') ? -paisa(value.slice(1)) : paisa(value);
}

/** POS-5 (5.2): what pos_order_discount_total computes, for the "bill after" of a request (no rounding beyond the database's). */
export interface DiscountState { line_id: string | null; kind: 'AMOUNT' | 'PERCENT'; value: string; amount: string }
export interface LineState { id: string; quantity: number; cancelled: number }
export function orderDiscountTotal(itemsTotal: string, cancelledTotal: string, lines: LineState[], discounts: DiscountState[]): string {
  const live = new Set(lines.filter(line => line.quantity > line.cancelled).map(line => line.id));
  const lineDiscounts = discounts.filter(d => d.line_id !== null && live.has(d.line_id)).reduce((sum, d) => sum + paisa(d.amount), 0n);
  const rawBase = paisa(itemsTotal) - paisa(cancelledTotal) - lineDiscounts;
  const base = rawBase > 0n ? rawBase : 0n;
  const order = discounts.find(d => d.line_id === null);
  let orderDiscount = 0n;
  if (order) {
    const now = paisa(discountAmount(money(base), order.kind, order.value));
    orderDiscount = paisa(order.amount) < now ? paisa(order.amount) : now;
  }
  return money(lineDiscounts + orderDiscount);
}
