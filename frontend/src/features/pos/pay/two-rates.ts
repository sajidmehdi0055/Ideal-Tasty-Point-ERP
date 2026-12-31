import { computeBill, formatPlain, fromPaisa, onTop, paisaOf, parseAmount, restOfBill, taxInside, twoRates, type BillFigures } from '../money';
import type { BillSettings, Money, PaymentMethod, TaxGroup, TaxLine } from '../types';
import { canAdd, draftOf, resolvedAmounts, type PartDraft } from './pay-plan';

/**
 * Mahir 11.3 (docs/engineering/mahir-11.3-tax-bill-number-contract.md 3, 7.2): the payment plan while cash and digital
 * payments carry a different tax. The bill's total then follows the parts; everything else of the plan (pay-plan.ts)
 * works on that total as ever. Exactly one part of a split takes the rest (`auto`): the cash part, else the last one —
 * the cashier types the others. Null rates (tax off, or one rate) never come here.
 */
export interface TwoRates {
  /** What the tax is taken on: items − cancelled + delivery − discount. */
  base: Money;
  mode: 'EXCLUSIVE' | 'INCLUSIVE';
  label: string;
  rate: Money;
  digital_rate: Money;
  groupOf: (methodId: string) => TaxGroup;
}

export function twoRatesOf(settings: Pick<BillSettings, 'tax'>, bill: BillFigures | null, methods: readonly PaymentMethod[]): TwoRates | null {
  if (!bill || !twoRates(settings.tax)) return null;
  const digital = new Set(methods.filter(method => method.tax_group === 'DIGITAL').map(method => method.id));
  return { ...settings.tax, base: computeBill(bill.subtotal, null, bill.delivery_charge, bill.cancelled_total, bill.discount_total).total, groupOf: id => (digital.has(id) ? 'DIGITAL' : 'CASH') };
}

const rateOf = (two: TwoRates, group: TaxGroup) => (group === 'DIGITAL' ? two.digital_rate : two.rate);

/** The whole bill paid by one method. */
export const wholeBill = (two: TwoRates, method: Pick<PaymentMethod, 'id'>): Money => onTop(two.base, two.mode, rateOf(two, two.groupOf(method.id))).amount;

/** Does an unpaid order's bill, read from the server, come from the setting this screen knows? */
export function sameTotals(two: TwoRates | null, receipt: { total: Money; digital_total?: Money | null }): boolean {
  if (!two || !receipt.digital_total) return !two && !receipt.digital_total;
  const [cash, digital] = [two.rate, two.digital_rate].map(rate => onTop(two.base, two.mode, rate).amount);
  return cash === receipt.total && digital === receipt.digital_total;
}

/** What the typed parts pay per group (a part that is empty or not an amount: 0). */
function typedOf(two: TwoRates, parts: readonly PartDraft[]): Record<TaxGroup, bigint> {
  const sum = { CASH: 0n, DIGITAL: 0n };
  for (const part of parts) if (!part.auto) sum[two.groupOf(part.methodId)] += parseAmount(part.amount) ?? 0n;
  return sum;
}

/** The bill for these parts. Parts that are too much or too little: the bill they should pay (the plan's "Remaining" / "Over by"). */
export function billOfParts(two: TwoRates, parts: readonly PartDraft[]): { total: Money; tax_lines: TaxLine[] } {
  const line = (group: TaxGroup, figures: { base: Money; tax: Money }): TaxLine => ({ tax_group: group, rate: rateOf(two, group), base: figures.base, amount: figures.tax });
  const typed = typedOf(two, parts);
  const last = parts.find(part => part.auto) ?? parts[0];
  const restGroup: TaxGroup = last ? two.groupOf(last.methodId) : 'CASH';
  const typedGroup: TaxGroup = restGroup === 'CASH' ? 'DIGITAL' : 'CASH';
  const split = typed[typedGroup] > 0n ? restOfBill(two.base, two, typedGroup, fromPaisa(typed[typedGroup])) : null;
  if (split && paisaOf(split.rest.amount) > 0n) {
    return { total: fromPaisa(paisaOf(split.typed.amount) + paisaOf(split.rest.amount)), tax_lines: [line(typedGroup, split.typed), line(restGroup, split.rest)] };
  }
  const payer = typed[typedGroup] > 0n ? typedGroup : restGroup;
  const whole = onTop(two.base, two.mode, rateOf(two, payer));
  return { total: whole.amount, tax_lines: [line(payer, whole)] };
}

/** The bill's figures as the window shows them for these parts. */
export function figuresOfParts(two: TwoRates, bill: BillFigures, parts: readonly PartDraft[]): BillFigures {
  const { total, tax_lines } = billOfParts(two, parts);
  const amount = fromPaisa(tax_lines.reduce((sum, line) => sum + paisaOf(line.amount), 0n));
  return { ...bill, tax: { mode: two.mode, label: two.label, rate: tax_lines[0]!.rate, amount }, tax_lines, total };
}

/** One part always takes the rest: the cash part, else the last (never the one just typed). */
export function withRest(parts: readonly PartDraft[], typedKey?: string): PartDraft[] {
  if (parts.some(part => part.auto)) return [...parts];
  const others = parts.filter(part => part.key !== typedKey);
  const rest = others.find(part => part.kind === 'CASH') ?? others[others.length - 1];
  return parts.map(part => (part === rest ? { ...part, auto: true } : part));
}

/** "+ Add method": beside a cash part that takes the rest the new part is typed (at first the whole of what is left); else it takes the rest. */
export function addPartTwoRates(two: TwoRates, parts: readonly PartDraft[], method: PaymentMethod): PartDraft[] {
  if (!canAdd(parts, method)) return [...parts];
  const added: PartDraft = { ...draftOf(method, 0n), auto: true };
  const restOf = (list: PartDraft[]) => resolvedAmounts(list, billOfParts(two, list).total);
  if (parts.some(part => part.auto && part.kind === 'CASH')) {
    const alone = [...parts.filter(part => !part.auto), added];
    const left = restOf(alone)[alone.length - 1] ?? 0n;
    return [...parts, { ...added, auto: false, amount: left > 0n ? fromPaisa(left) : '' }];
  }
  const amounts = restOf([...parts]);
  return [...parts.map((part, index) => (part.auto ? { ...part, auto: false, amount: fromPaisa(amounts[index] ?? 0n) } : part)), added];
}

/** The cashier types a part's amount. An amount that covers the whole bill but is a paisa off its total becomes that total (contract 3). */
export function typeAmount(two: TwoRates, parts: readonly PartDraft[], key: string, amount: string): PartDraft[] {
  const next = withRest(parts.map(part => (part.key === key ? { ...part, amount, auto: false } : part)), key);
  const typed = next.find(part => part.key === key);
  const own = typed ? parseAmount(typed.amount) : null;
  if (!typed || own === null || two.mode === 'INCLUSIVE') return next;
  const group = two.groupOf(typed.methodId);
  const paid = typedOf(two, next)[group];
  const off = paisaOf(onTop(two.base, two.mode, rateOf(two, group)).amount) - paid;
  if (off === 0n || paisaOf(taxInside(fromPaisa(paid), rateOf(two, group)).base) !== paisaOf(two.base)) return next;
  return next.map(part => (part.key === key ? { ...part, amount: formatPlain(own + off) } : part));
}
