import { onTop, restOfBill, splitTax, taxBase, type SplitTax, type TaxGroup, type TaxRates } from './tax-split.js';
import { money, type BillFigures } from './bill-math.js';
import { paisa } from './schemas.js';

/**
 * Mahir 11.3 (docs/engineering/mahir-11.3-tax-bill-number-contract.md 5): what the answers say about the tax and the number of
 * a bill. Every figure comes from tax-split.ts; nothing is worked out here a second time.
 */

/** One rate of a bill or refund: `amount` is the tax, `base` what it was taken on. A stored document's lines: view pos_tax_line. */
export interface TaxLine { tax_group: TaxGroup | null; rate: string; base: string; amount: string }

/** True when the payment methods of the two groups pay a different rate (one rate for all: digital_rate = rate, or null). */
export const twoRates = <T extends TaxRates>(rates: T | null): rates is T & { digital_rate: string } =>
  rates !== null && rates.digital_rate !== null && paisa(rates.digital_rate) !== paisa(rates.rate);

/** What an unpaid bill comes to when all of it is paid digitally; null with one rate (then there is only its total). */
export const digitalTotal = (figures: Parameters<typeof taxBase>[0], rates: TaxRates | null): string | null =>
  (twoRates(rates) ? onTop(taxBase(figures), rates.mode, rates.digital_rate).amount : null);

const line = (tax_group: TaxGroup | null, rate: string, total: string, tax: string): TaxLine =>
  ({ tax_group, rate, base: money(paisa(total) - paisa(tax)), amount: tax });

/** The lines of a bill that is not stored (yet). */
export function taxLines(split: SplitTax): TaxLine[] {
  if (split.tax_rate === null) return [];
  const { digital } = split;
  if (!digital) return [line(split.tax_group, split.tax_rate, split.total, split.tax_amount)];
  return [
    line('CASH', split.tax_rate, money(paisa(split.total) - paisa(digital.amount)), money(paisa(split.tax_amount) - paisa(digital.tax))),
    line('DIGITAL', digital.rate, digital.amount, digital.tax),
  ];
}
/** The one line of an unpaid bill: its cash total. */
export const unpaidTaxLines = (tax: { rate: string; amount: string } | null, total: string, two: boolean): TaxLine[] =>
  (tax ? [line(two ? 'CASH' : null, tax.rate, total, tax.amount)] : []);

/** A bill worked out for a payment plan. */
export interface TaxedBill { figures: BillFigures; split: SplitTax }

/**
 * The bill of `untaxed` (its figures without a tax) for what each group pays (null: no part of that group). `paid` false: the
 * parts are not a payment of this bill, and the figures are the right ones for the digital amount typed (contract 5).
 */
export function billForParts(untaxed: BillFigures, rates: TaxRates | null, typed: Record<TaxGroup, string | null>): TaxedBill & { paid: boolean } {
  const base = untaxed.total;
  const paid = splitTax(base, rates, typed.CASH ?? '0.00', typed.DIGITAL ?? '0.00');
  const split = paid ?? rightSplit(base, rates, typed);
  return { figures: { ...untaxed, tax_amount: split.tax_amount, total: split.total }, split, paid: paid !== null };
}

function rightSplit(base: string, rates: TaxRates | null, typed: Record<TaxGroup, string | null>): SplitTax {
  if (!twoRates(rates)) return splitTax(base, rates, rates ? onTop(base, rates.mode, rates.rate).amount : base, '0.00')!;
  const rest = typed.CASH !== null && typed.DIGITAL !== null ? restOfBill(base, rates, 'DIGITAL', typed.DIGITAL) : null;
  if (rest) return splitTax(base, rates, rest.rest.amount, rest.typed.amount)!;
  // One group pays all; also when the digital amount typed is more than the bill.
  return typed.DIGITAL === null ? splitTax(base, rates, onTop(base, rates.mode, rates.rate).amount, '0.00')!
    : splitTax(base, rates, '0.00', onTop(base, rates.mode, rates.digital_rate).amount)!;
}

/** What each group pays of a plan (null: no part of that group). */
export function paidByGroup(parts: readonly { amount: string; tax_group: TaxGroup }[]): Record<TaxGroup, string | null> {
  const of = (group: TaxGroup) => {
    const own = parts.filter(part => part.tax_group === group);
    return own.length === 0 ? null : money(own.reduce((sum, part) => sum + paisa(part.amount), 0n));
  };
  return { CASH: of('CASH'), DIGITAL: of('DIGITAL') };
}

/* ---------- the bill number ---------- */

export const BILL_MARK = /^[A-Z][A-Z0-9]{0,7}$/;
/** The number as it stands on the bill, built only here: "ITP-15240", without a mark "15240". */
export const billLabel = (mark: string | null, number: number | string): string => (mark === null ? String(number) : `${mark}-${number}`);
/** A record that may name a bill, as it is answered: the bill's mark becomes the number as printed (null without a bill). */
export function withLabel<T extends { bill_mark: string | null; bill_number: number | null }>(row: T): Omit<T, 'bill_mark'> & { bill_label: string | null } {
  const { bill_mark: mark, ...rest } = row;
  return { ...rest, bill_label: row.bill_number === null ? null : billLabel(mark, row.bill_number) };
}

export interface BillNo { mark: string | null; number: string }
/** A bill number as a person types it: "15240", "#15240", "ITP-15240", "itp15240" (a mark of letters only); else null. */
export function parseBillNo(typed: string): BillNo | null {
  const match = /^#?(?:([A-Za-z][A-Za-z0-9]{0,7})-|([A-Za-z]{1,8}))?([0-9]{1,15})$/.exec(typed.trim());
  if (!match) return null;
  return { mark: (match[1] ?? match[2])?.toUpperCase() ?? null, number: match[3]!.replace(/^0+(?=.)/, '') };
}
