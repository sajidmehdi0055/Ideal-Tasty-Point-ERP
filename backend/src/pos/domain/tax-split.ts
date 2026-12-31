import { billTax, computeBill, money, refundTax, type BillFigures, type TaxMode } from './bill-math.js';
import { paisa } from './schemas.js';

/**
 * Tax by payment method (docs/engineering/mahir-11.3-tax-bill-number-contract.md 3; PKQ-276, PKQ-277): two rates, one for
 * the payments of the cash group and one for the digital group. Integer paisa, half up, the same rules as the CHECK
 * pos_bill_tax and the guards of migration 202612310820; the browser has a copy in money.ts. Amounts are per GROUP, never
 * per payment part, so the order and the number of the parts change nothing.
 */
export type TaxGroup = 'CASH' | 'DIGITAL';
export interface TaxRates { mode: TaxMode; rate: string; digital_rate: string | null }
export interface GroupFigures { amount: string; base: string; tax: string }

const none = (): GroupFigures => ({ amount: '0.00', base: '0.00', tax: '0.00' });
const minus = (a: string, b: string) => money(paisa(a) - paisa(b));

/** An amount that holds its tax -> base and tax: base = amount / (1 + rate). Exact back and forth with `onTop`. */
export function taxInside(amount: string, rate: string): GroupFigures {
  const tax = billTax(amount, { mode: 'INCLUSIVE', rate });
  return { amount: money(paisa(amount)), base: minus(amount, tax), tax };
}

/** A base -> what one group pays for it. */
export function onTop(base: string, mode: TaxMode, rate: string): GroupFigures {
  if (mode === 'INCLUSIVE') return taxInside(base, rate);
  const tax = billTax(base, { mode, rate });
  return { amount: money(paisa(base) + paisa(tax)), base: money(paisa(base)), tax };
}

/**
 * The other group's money when `typed` is what one group pays: `rest` is computed on what is left of the bill's base
 * (subtotal − cancelled + delivery − discount). Null: `typed` is more than the bill, or it covers the whole base without
 * being the group's full total (then that group pays the full total and there is no rest).
 */
export function restOfBill(base: string, rates: TaxRates, typedGroup: TaxGroup, typed: string): { typed: GroupFigures; rest: GroupFigures } | null {
  const digital = rates.digital_rate ?? rates.rate;
  const [typedRate, restRate] = typedGroup === 'DIGITAL' ? [digital, rates.rate] : [rates.rate, digital];
  if (paisa(typed) === 0n) return { typed: none(), rest: onTop(base, rates.mode, restRate) };
  const part = taxInside(typed, typedRate);
  const left = paisa(base) - paisa(rates.mode === 'EXCLUSIVE' ? part.base : part.amount);
  if (left < 0n) return null;
  if (left === 0n) return part.amount === onTop(base, rates.mode, typedRate).amount ? { typed: part, rest: none() } : null;
  return { typed: part, rest: onTop(money(left), rates.mode, restRate) };
}

export interface SplitTax {
  /** Null: one rate for every payment (also: tax off), as before this slice. */
  tax_group: TaxGroup | null;
  /** The rate of `tax_group`; of a two-rate bill the cash rate. */
  tax_rate: string | null;
  /** Both taxes together. */
  tax_amount: string; total: string;
  /** Only on a bill with payments of both groups. */
  digital: { rate: string; amount: string; tax: string } | null;
}

/**
 * The bill's tax for what each group pays, or null when the two amounts are not a payment of this bill. Both groups: one of
 * them must be exactly the rest of the other (either way round), so a cashier may type the card or the cash part.
 */
export function splitTax(base: string, rates: TaxRates | null, cash: string, digital: string): SplitTax | null {
  const paid = money(paisa(cash) + paisa(digital));
  if (!rates || rates.digital_rate === null || paisa(rates.digital_rate) === paisa(rates.rate)) {
    const full = rates ? onTop(base, rates.mode, rates.rate) : { amount: money(paisa(base)), base, tax: '0.00' };
    return paid === full.amount ? { tax_group: null, tax_rate: rates?.rate ?? null, tax_amount: full.tax, total: full.amount, digital: null } : null;
  }
  if (paisa(cash) === 0n || paisa(digital) === 0n) {
    const group: TaxGroup = paisa(digital) === 0n ? 'CASH' : 'DIGITAL';
    const rate = group === 'CASH' ? rates.rate : rates.digital_rate;
    const full = onTop(base, rates.mode, rate);
    return paid === full.amount ? { tax_group: group, tax_rate: rate, tax_amount: full.tax, total: full.amount, digital: null } : null;
  }
  const fromDigital = restOfBill(base, rates, 'DIGITAL', digital);
  const fromCash = restOfBill(base, rates, 'CASH', cash);
  const fits = (fromDigital !== null && fromDigital.rest.amount === money(paisa(cash))) || (fromCash !== null && fromCash.rest.amount === money(paisa(digital)));
  if (!fits) return null;
  const d = taxInside(digital, rates.digital_rate);
  const c = taxInside(cash, rates.rate);
  return {
    tax_group: 'CASH', tax_rate: rates.rate, tax_amount: money(paisa(c.tax) + paisa(d.tax)), total: paid,
    digital: { rate: rates.digital_rate, amount: d.amount, tax: d.tax },
  };
}

/** The base the tax is taken on (pos-5-contract.md 5.1). */
export function taxBase(f: Pick<BillFigures, 'subtotal' | 'cancelled_total' | 'delivery_charge' | 'discount_total'>): string {
  return computeBill(f.subtotal, null, f.delivery_charge, f.cancelled_total, f.discount_total).total;
}

/** The tax inside a refund of a two-rate bill: per group its own share, and the refund that empties a group takes its rest. */
export function splitRefundTax(input: {
  cash: string; digital: string;
  bill: { cash: string; cash_tax: string; digital: string; digital_tax: string };
  before: { cash: string; cash_tax: string; digital: string; digital_tax: string };
}): { tax_amount: string; digital_tax_amount: string } {
  const { bill, before } = input;
  const cashTax = refundTax(input.cash, bill.cash, bill.cash_tax, before.cash, before.cash_tax);
  const digitalTax = refundTax(input.digital, bill.digital, bill.digital_tax, before.digital, before.digital_tax);
  return { tax_amount: money(paisa(cashTax) + paisa(digitalTax)), digital_tax_amount: digitalTax };
}
