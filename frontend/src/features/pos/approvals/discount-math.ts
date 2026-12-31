import { computeBill, fromPaisa, paisaOf, taxPaisa } from '../money';
import type { Bill, Discount, Money, OrderFigures, PayKind, PosOrder, TaxGroup, TaxSetting } from '../types';

/**
 * POS-5 money in the browser (docs/engineering/pos-5-contract.md 5.1 – 5.4):
 * the same formulas as the database functions `pos_discount_amount`,
 * `pos_order_discount_total` and `pos_refund_tax`, in BigInt paisa — never
 * floats. The server computes the money again and refuses a stale figure
 * (`DISCOUNT_CHANGED`, `CANCEL_CHANGED`, `REFUNDABLE_CHANGED`); these only
 * show the cashier what will happen before he presses the button.
 */

export type DiscountKind = 'AMOUNT' | 'PERCENT';
type OrderLine = PosOrder['lines'][number];

/**
 * 5.2: PERCENT = base × value / 100, half up to the paisa (POS-3's exclusive tax formula: 10 % of 2 550.00 =
 * 255.00, 7.5 % of 999.99 = 75.00); AMOUNT = the value, never more than the base.
 */
export function discountPaisa(basePaisa: bigint, kind: DiscountKind, valuePaisa: bigint): bigint {
  if (basePaisa <= 0n || valuePaisa <= 0n) return 0n;
  if (kind === 'PERCENT') return taxPaisa(basePaisa, { mode: 'EXCLUSIVE', rate: fromPaisa(valuePaisa), label: '' });
  return valuePaisa < basePaisa ? valuePaisa : basePaisa;
}

export function discountAmount(base: Money, kind: DiscountKind, value: Money): Money {
  return fromPaisa(discountPaisa(paisaOf(base), kind, paisaOf(value)));
}

/** (unit price + add-ons) × a quantity of an ITEM line. */
export function itemValuePaisa(line: Pick<OrderLine, 'unit_price' | 'addons_unit_total'>, quantity: number): bigint {
  return (paisaOf(line.unit_price) + paisaOf(line.addons_unit_total)) * BigInt(quantity);
}

/**
 * A deal's value (Mahir 3.2 D-6, 3.3a PKQ-115): its line total + each part's (extra + add-ons) × quantity — the base of
 * a discount on it and what cancelling it takes off the bill. Same rule as the backend's dealValue().
 */
export function dealValuePaisa(lines: readonly OrderLine[], deal: OrderLine): bigint {
  return lines.filter(part => part.parent_line_id === deal.id)
    .reduce((sum, part) => sum + itemValuePaisa(part, part.quantity), paisaOf(deal.line_total));
}

/** 5.2 / 5.3: what a line is worth now — ITEM: (unit + add-ons) × the quantity left; DEAL: its deal value (0 once cancelled); a deal part 0. */
export function lineValueLeftPaisa(line: OrderLine, lines: readonly OrderLine[]): bigint {
  if (line.kind === 'ITEM') return itemValuePaisa(line, line.left_quantity);
  if (line.kind === 'DEAL') return line.left_quantity > 0 ? dealValuePaisa(lines, line) : 0n;
  return 0n;
}

/** A line that can carry a discount (5.2): an ITEM or DEAL line with something left; never a deal part. */
export function discountableLine(line: OrderLine): boolean {
  return (line.kind === 'ITEM' || line.kind === 'DEAL') && line.left_quantity > 0;
}

/** The ACTIVE discount of a line, or (lineId null) the ACTIVE order discount. */
export function activeDiscount(discounts: readonly Discount[], lineId: string | null): Discount | null {
  return discounts.find(discount => discount.status === 'ACTIVE' && discount.line_id === lineId) ?? null;
}

/** Σ ACTIVE line discounts that count now (of lines not fully cancelled). */
export function lineDiscountsPaisa(order: Pick<PosOrder, 'discounts' | 'lines'>, without: ReadonlySet<string> = new Set()): bigint {
  const left = new Map(order.lines.map(line => [line.id, line.left_quantity]));
  return order.discounts
    .filter(discount => discount.status === 'ACTIVE' && discount.line_id !== null && !without.has(discount.line_id) && (left.get(discount.line_id) ?? 0) > 0)
    .reduce((sum, discount) => sum + paisaOf(discount.amount), 0n);
}

/**
 * Σ ACTIVE line discounts as the server counts them (`counted_amount` above 0). For a paid order a line that came back
 * with a refund still counts its discount, as on the bill (fix-day-report-refund-discount contract 4), so `left_quantity`
 * does not tell it there.
 */
export function countedLineDiscountsPaisa(discounts: readonly Discount[]): bigint {
  return discounts.filter(discount => discount.status === 'ACTIVE' && discount.line_id !== null)
    .reduce((sum, discount) => sum + paisaOf(discount.counted_amount), 0n);
}

/** 5.2: the order discount's base = items − cancelled − the counted line discounts (never below 0; never the delivery charge). */
export function orderBasePaisa(itemsPaisa: bigint, cancelledPaisa: bigint, lineDiscounts: bigint): bigint {
  const base = itemsPaisa - cancelledPaisa - lineDiscounts;
  return base > 0n ? base : 0n;
}

/** 5.2: an order discount counts min(its amount, its percent of the base now, the base now) — it only goes down. */
export function countedOrderDiscountPaisa(discount: Pick<Discount, 'amount' | 'kind' | 'value'>, basePaisa: bigint): bigint {
  const fixed = paisaOf(discount.amount);
  const now = discountPaisa(basePaisa, discount.kind, paisaOf(discount.value));
  return fixed < now ? fixed : now;
}

/** The order's tax setting now (the figures carry it with its amount). */
export function taxSettingOf(figures: Pick<OrderFigures, 'tax'>): TaxSetting | null {
  return figures.tax ? { mode: figures.tax.mode, rate: figures.tax.rate, label: figures.tax.label } : null;
}

/** The bill total for the given cancelled and discount totals (5.1, discount before tax). */
export function billTotalWith(figures: OrderFigures, cancelled: bigint, discount: bigint): Money {
  return computeBill(figures.items_total, { tax: taxSettingOf(figures) }, figures.delivery_charge, fromPaisa(cancelled), fromPaisa(discount)).total;
}

export interface DiscountPreview {
  base: Money;
  amount: Money;
  newTotal: Money;
  /** Why it cannot be given (empty base, above the base, a discount there already), or null. */
  problem: string | null;
}

/** 14.2: "Discount Rs 255 · New total Rs 2,295" for a target (null = the whole order), kind and value. */
export function previewDiscount(order: Pick<PosOrder, 'figures' | 'discounts' | 'lines'>, lineId: string | null, kind: DiscountKind, value: bigint | null): DiscountPreview {
  const figures = order.figures;
  const cancelled = paisaOf(figures.cancelled_total);
  const lineDiscounts = lineDiscountsPaisa(order);
  const line = lineId ? order.lines.find(entry => entry.id === lineId) : undefined;
  const base = line ? lineValueLeftPaisa(line, order.lines) : orderBasePaisa(paisaOf(figures.items_total), cancelled, lineDiscounts);
  const amount = value === null ? 0n : discountPaisa(base, kind, value);
  const existing = activeDiscount(order.discounts, lineId);
  let problem: string | null = null;
  if (existing) problem = lineId ? 'This item already has a discount. Remove it first to give another.' : 'This order already has a discount. Remove it first to give another.';
  else if (base <= 0n) problem = 'Nothing is left to discount.';
  else if (kind === 'AMOUNT' && value !== null && value > base) problem = `Not more than Rs ${fromPaisa(base)} (what is left).`;
  else if (kind === 'PERCENT' && value !== null && value > 10_000n) problem = 'A percent discount is at most 100 %.';
  const discountNow = paisaOf(figures.discount_total);
  return { base: fromPaisa(base), amount: fromPaisa(amount), newTotal: billTotalWith(figures, cancelled, discountNow + amount), problem };
}

export interface CancelPick {
  line_id: string;
  quantity: number;
}

/** 5.3: the value of a cancellation (ITEM (unit + add-ons) × quantity; DEAL its deal value, with its parts; a deal part 0 — it goes with its deal). */
export function cancelValuePaisa(order: Pick<PosOrder, 'lines'>, picks: readonly CancelPick[]): bigint {
  const byId = new Map(order.lines.map(line => [line.id, line]));
  return picks.reduce((sum, pick) => {
    const line = byId.get(pick.line_id);
    if (!line || pick.quantity <= 0) return sum;
    if (line.kind === 'ITEM') return sum + itemValuePaisa(line, pick.quantity);
    if (line.kind === 'DEAL') return sum + dealValuePaisa(order.lines, line);
    return sum;
  }, 0n);
}

/**
 * 14.3: "Rs 850 · New total Rs 1,445" — the bill after a cancellation of an unpaid order: the cancelled value
 * leaves the items, a discounted line cancelled whole takes its discount away (auto-removed), and the order
 * discount counts at most its percent of the smaller base.
 */
export function previewCancel(order: Pick<PosOrder, 'figures' | 'discounts' | 'lines'>, picks: readonly CancelPick[]): { amount: Money; newTotal: Money } {
  const figures = order.figures;
  const value = cancelValuePaisa(order, picks);
  const cancelled = paisaOf(figures.cancelled_total) + value;
  const byId = new Map(order.lines.map(line => [line.id, line]));
  const gone = new Set(picks.filter(pick => (byId.get(pick.line_id)?.left_quantity ?? 0) <= pick.quantity).map(pick => pick.line_id));
  const lineDiscounts = lineDiscountsPaisa(order, gone);
  const orderDiscount = activeDiscount(order.discounts, null);
  const base = orderBasePaisa(paisaOf(figures.items_total), cancelled, lineDiscounts);
  const counted = orderDiscount ? countedOrderDiscountPaisa(orderDiscount, base) : 0n;
  return { amount: fromPaisa(value), newTotal: billTotalWith(figures, cancelled, lineDiscounts + counted) };
}

/**
 * 5.4: the tax inside a refund = amount × bill tax / bill total, half up to the paisa; the refund that completes
 * the bill takes the rest of the bill's tax (500 of 1 305 with tax 180 → 68.97; then 805 → 111.03).
 */
export function refundTax(amount: Money, billTax: Money, billTotal: Money, taxRefundedBefore: Money = '0.00', completes = false): Money {
  const tax = paisaOf(billTax);
  if (tax <= 0n) return '0.00';
  if (completes) return fromPaisa(tax - paisaOf(taxRefundedBefore));
  const total = paisaOf(billTotal);
  if (total <= 0n) return '0.00';
  return fromPaisa((2n * paisaOf(amount) * tax + total) / (2n * total));
}

export interface RefundablePart {
  payment_id: string;
  method_kind: PayKind;
  /** What is left of the payment part (its amount less earlier refunds). */
  left: bigint;
}

/** 14.4 [DEFAULT]: the proposed split — credit first, then card / online, then cash, each up to what is left of it. */
export function proposeRefundSplit(parts: readonly RefundablePart[], amount: bigint): Map<string, bigint> {
  const rank = (kind: PayKind) => (kind === 'CREDIT' ? 0 : kind === 'CASH' ? 2 : 1);
  const ordered = [...parts].sort((a, b) => rank(a.method_kind) - rank(b.method_kind));
  const split = new Map<string, bigint>();
  let rest = amount;
  for (const part of ordered) {
    const take = rest < part.left ? rest : part.left;
    split.set(part.payment_id, take > 0n ? take : 0n);
    rest -= take > 0n ? take : 0n;
  }
  return split;
}

/**
 * Mahir 11.3 (contract 7.4): the proposed split of a bill paid at both tax rates — each part in proportion to what is left
 * of it, so that both taxes go back as they were taken; odd paisa to the first parts.
 */
export function spreadRefund(parts: readonly RefundablePart[], amount: bigint): Map<string, bigint> {
  const all = parts.reduce((sum, part) => sum + part.left, 0n);
  const wanted = amount < all ? amount : all;
  const split = new Map(parts.map(part => [part.payment_id, all > 0n ? (wanted * part.left) / all : 0n]));
  let odd = wanted - [...split.values()].reduce((sum, take) => sum + take, 0n);
  for (const part of parts) {
    const take = split.get(part.payment_id)!;
    if (odd <= 0n || take >= part.left) continue;
    split.set(part.payment_id, take + 1n);
    odd -= 1n;
  }
  return split;
}

/** A bill that was paid at both tax rates (Mahir 11.3). */
export const paidAtTwoRates = (bill: Pick<Bill, 'tax_lines'>): boolean => (bill.tax_lines ?? []).length > 1;

/**
 * Mahir 11.3 (contract 3.5): the tax inside a refund of such a bill — per group its own share, the refund that empties a
 * group takes the rest of that group's tax. Null when the screen cannot know it to the paisa: a group is emptied and
 * earlier refunds, whose tax it knows only together, took from both.
 */
export function refundTaxTwoRates(bill: Pick<Bill, 'payments' | 'tax_lines' | 'tax'>, amounts: ReadonlyMap<string, bigint>, taxBefore: Money): Money | null {
  const groups = (['CASH', 'DIGITAL'] as const).map((group: TaxGroup) => {
    const payments = bill.payments.filter(payment => payment.tax_group === group);
    const sum = (of: (payment: Bill['payments'][number]) => bigint) => payments.reduce((total, payment) => total + of(payment), 0n);
    const [paid, before, now] = [sum(payment => paisaOf(payment.amount)), sum(payment => paisaOf(payment.refunded)), sum(payment => amounts.get(payment.id) ?? 0n)];
    return { paid, before, now, empties: now > 0n && before + now >= paid, tax: bill.tax_lines?.find(line => line.tax_group === group)?.amount ?? '0.00' };
  });
  if (groups.every(group => group.before + group.now >= group.paid)) return fromPaisa(paisaOf(bill.tax?.amount) - paisaOf(taxBefore));
  const bothBefore = groups.every(group => group.before > 0n);
  let total = 0n;
  for (const group of groups) {
    if (group.empties && bothBefore) return null;
    total += paisaOf(refundTax(fromPaisa(group.now), group.tax, fromPaisa(group.paid), group.before > 0n ? taxBefore : '0.00', group.empties));
  }
  return fromPaisa(total);
}

/**
 * 14.4: the default refund for returned items — their value less their discount share (the line's own discount
 * when the whole line comes back; the order discount in proportion), plus the exclusive tax on it, at most the
 * refundable. The cashier may lower it. Mahir 11.3 (contract 7.4): `twoRates` = the bill was paid at both tax rates; then the
 * items carry the bill's average tax, value × bill total / base.
 */
export function returnedItemsRefund(order: Pick<PosOrder, 'figures' | 'discounts' | 'lines'>, picks: readonly CancelPick[], twoRates = false): Money {
  const figures = order.figures;
  const value = cancelValuePaisa(order, picks);
  if (value <= 0n) return '0.00';
  const byId = new Map(order.lines.map(line => [line.id, line]));
  let lineShare = 0n;
  for (const pick of picks) {
    const line = byId.get(pick.line_id);
    const own = activeDiscount(order.discounts, pick.line_id);
    if (line && own && pick.quantity >= line.left_quantity) lineShare += paisaOf(own.amount);
  }
  const orderDiscount = activeDiscount(order.discounts, null);
  // The base the order discount's counted amount was taken from: the bill's (a paid order), also after an earlier refund.
  const base = orderBasePaisa(paisaOf(figures.items_total), paisaOf(figures.cancelled_total), countedLineDiscountsPaisa(order.discounts));
  const orderShare = orderDiscount && base > 0n ? (2n * (value - lineShare) * paisaOf(orderDiscount.counted_amount) + base) / (2n * base) : 0n;
  let net = value - lineShare - orderShare;
  if (net < 0n) net = 0n;
  const tax = taxSettingOf(figures);
  let gross = net;
  if (tax && tax.mode === 'EXCLUSIVE') {
    const total = paisaOf(figures.bill_total);
    const taxed = total - paisaOf(figures.tax?.amount);
    gross = !twoRates ? net + taxPaisa(net, tax) : taxed > 0n ? (2n * net * total + taxed) / (2n * taxed) : 0n;
  }
  const refundable = paisaOf(figures.refundable);
  return fromPaisa(gross < refundable ? gross : refundable);
}
