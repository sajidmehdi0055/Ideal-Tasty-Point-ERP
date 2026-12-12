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

export interface BillFigures { subtotal: string; delivery_charge: string; discount_total: string; tax_amount: string; total: string }

/**
 * Subtotal = the order total; discount 0 (POS-5 hook); POS-4 (pos-4-contract.md
 * 5.1): the delivery charge is a line of its own, in the tax base (DEFAULT O-6);
 * base = subtotal + delivery charge − discount; total = base + tax when
 * EXCLUSIVE, else base.
 */
export function computeBill(subtotal: string, tax: Pick<TaxSetting, 'mode' | 'rate'> | null, deliveryCharge = '0.00'): BillFigures {
  const base = paisa(subtotal) + paisa(deliveryCharge);
  const taxAmount = billTax(money(base), tax);
  const total = tax?.mode === 'EXCLUSIVE' ? base + paisa(taxAmount) : base;
  return { subtotal: money(paisa(subtotal)), delivery_charge: money(paisa(deliveryCharge)), discount_total: '0.00', tax_amount: taxAmount, total: money(total) };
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
