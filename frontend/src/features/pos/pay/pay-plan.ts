import { formatPlain, formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import { CUSTOMER_DELIVERY_TEXT } from '../messages';
import type { CustomerRow, MethodKind, Money, PaymentInput, PaymentMethod, PaymentPartInput } from '../types';

/**
 * The payment plan of the pay dialog (docs/engineering/pos-3-contract.md
 * 5.2, 13.4), pure and BigInt-paisa only: parts as typed, the cash part that
 * "takes the rest", the remaining amount, the change, and every reason Pay
 * cannot be pressed. The server checks it all again (5.2).
 */
export const MAX_PARTS = 5;
/** 5.2 typo guard: tendered cash at most amount + 100 000.00. */
export const TENDER_GUARD_PAISA = 10_000_000n;
export const REFERENCE_MAX = 40;
export const CREDIT_NOTE_MAX = 200;

export interface PartDraft {
  key: string;
  methodId: string;
  kind: MethodKind;
  name: string;
  referenceRequired: boolean;
  /** The typed amount; ignored while `auto` (the part takes the rest: the cash part; with two tax rates any part, two-rates.ts). */
  amount: string;
  /** The cash part follows total − the other parts until the cashier types its amount. */
  auto: boolean;
  tendered: string;
  reference: string;
  customer: CustomerRow | null;
}

let counter = 0;
const newKey = () => `part-${(counter += 1)}`;

export function draftOf(method: PaymentMethod, amount: bigint, auto = false): PartDraft {
  return {
    key: newKey(),
    methodId: method.id,
    kind: method.kind,
    name: method.name,
    referenceRequired: method.reference_required,
    amount: amount > 0n ? fromPaisa(amount) : '',
    auto: auto && method.kind === 'CASH',
    tendered: '',
    reference: '',
    customer: null,
  };
}

/** Default (13.4): one Cash part = the total (the cash part takes the rest); no part for a total of 0. */
export function initialPlan(total: Money, methods: readonly PaymentMethod[]): PartDraft[] {
  if (paisaOf(total) === 0n) return [];
  const cash = methods.find(method => method.kind === 'CASH');
  const first = cash ?? methods[0];
  return first ? [draftOf(first, paisaOf(total), true)] : [];
}

/**
 * Mahir 1.7 (F-7, D-7): the first plan of "Cash & Send" — `initialPlan` with the Cash part's amount given set to
 * the total (what "Exact" sets), so the change is 0. Without a Cash method it is `initialPlan` unchanged.
 */
export function exactCashPlan(total: Money, methods: readonly PaymentMethod[]): PartDraft[] {
  return initialPlan(total, methods).map(part => (part.kind === 'CASH' ? { ...part, tendered: formatPlain(paisaOf(total)) } : part));
}

/**
 * Mahir 1.9 (F-1, D-3): the plan of "Pay in Bank" — one part of the chosen bank for the whole total (beside
 * `exactCashPlan`). The reference is typed in the dialog; `checkPlan` requires it when the bank says so.
 */
export function bankPlan(total: Money, method: PaymentMethod): PartDraft[] {
  return [draftOf(method, paisaOf(total), false)];
}

/** One method for the whole bill (the big method buttons). */
export function singleMethodPlan(method: PaymentMethod, total: Money): PartDraft[] {
  if (paisaOf(total) === 0n) return [];
  return [draftOf(method, paisaOf(total), method.kind === 'CASH')];
}

/** Can one more part of this method be added (at most one cash, one credit, five parts)? */
export function canAdd(parts: readonly PartDraft[], method: PaymentMethod): boolean {
  if (parts.length >= MAX_PARTS) return false;
  if (method.kind === 'CASH' || method.kind === 'CREDIT') return !parts.some(part => part.kind === method.kind);
  return true;
}

/** The amount of each part in paisa (null = not a valid amount); the auto cash part = total − the others. */
export function resolvedAmounts(parts: readonly PartDraft[], total: Money): (bigint | null)[] {
  const totalPaisa = paisaOf(total);
  const others = parts.reduce((sum, part) => (part.auto ? sum : sum + (parseAmount(part.amount) ?? 0n)), 0n);
  return parts.map(part => {
    if (part.auto) return others >= totalPaisa ? 0n : totalPaisa - others;
    return parseAmount(part.amount);
  });
}

/**
 * "+ Add method" (13.4): the new part gets the amount not covered by the
 * typed parts (the auto cash part gives it up and takes the rest again when
 * the cashier lowers the new part's amount).
 */
export function addPart(parts: readonly PartDraft[], method: PaymentMethod, total: Money): PartDraft[] {
  if (!canAdd(parts, method)) return [...parts];
  const typed = parts.reduce((sum, part) => (part.auto ? sum : sum + (parseAmount(part.amount) ?? 0n)), 0n);
  const uncovered = paisaOf(total) - typed;
  return [...parts, draftOf(method, uncovered > 0n ? uncovered : 0n, method.kind === 'CASH' && !parts.some(part => part.auto))];
}

export interface PartCheck {
  amount: bigint | null;
  /** Shown under the part; blocks Pay. */
  problem: string | null;
  /** CASH: tendered − amount when tendered ≥ amount. */
  change: bigint | null;
  /** CREDIT: over the customer's available credit by this much (approval needed; does not block Pay). */
  overBy: bigint | null;
}

export interface PlanCheck {
  parts: PartCheck[];
  totalPaisa: bigint;
  /** total − Σ parts (Pay needs 0). */
  remaining: bigint;
  /** The change to give (the cash part's), 0 without cash. */
  change: bigint;
  valid: boolean;
  /** The first reason Pay cannot be pressed, for the button's hint. */
  blocked: string | null;
  /** The cash part's amount that the customer handed over with a credit plan (the "keep it aside" line). */
  cashAmount: bigint;
}

export function checkPlan(parts: readonly PartDraft[], total: Money): PlanCheck {
  const totalPaisa = paisaOf(total);
  const amounts = resolvedAmounts(parts, total);
  let sum = 0n;
  let change = 0n;
  let cashAmount = 0n;
  const checks = parts.map((part, index): PartCheck => {
    const amount = amounts[index] ?? null;
    let problem: string | null = null;
    let partChange: bigint | null = null;
    let overBy: bigint | null = null;
    if (amount === null) problem = part.amount.trim() === '' ? 'Enter the amount.' : 'Enter an amount like 1700 or 1700.50.';
    else if (amount === 0n && !(part.auto && part.kind === 'CASH')) problem = 'Enter the amount, or remove this part.';
    if (amount !== null) sum += amount;
    if (part.kind === 'CASH' && amount !== null && amount > 0n) {
      cashAmount = amount;
      const tendered = part.tendered.trim() === '' ? null : parseAmount(part.tendered);
      if (part.tendered.trim() === '') problem ??= 'Type the amount given (or tap Exact).';
      else if (tendered === null) problem ??= 'Type the amount given like 2000.';
      else if (tendered < amount) problem ??= `The amount given is less than ${formatRs(amount)}.`;
      else if (tendered > amount + TENDER_GUARD_PAISA) problem ??= 'The amount given is too large — check the number.';
      else {
        partChange = tendered - amount;
        change = partChange;
      }
    }
    if ((part.kind === 'CARD' || part.kind === 'ONLINE' || part.kind === 'BANK') && part.referenceRequired && part.reference.trim() === '') {
      problem ??= `${part.name} needs a reference.`;
    }
    if (part.reference.trim().length > REFERENCE_MAX) problem ??= `A reference has at most ${REFERENCE_MAX} characters.`;
    if (part.kind === 'CREDIT') {
      if (!part.customer) problem ??= 'Choose the credit customer.';
      // Mahir 1.11 (D-2; PENDING PKQ-62): a blacklisted customer gets no credit (the server refuses it too).
      else if (part.customer.blacklisted) problem ??= `${CUSTOMER_DELIVERY_TEXT.noCredit}: ${part.customer.name}.`;
      else if (amount !== null) {
        const available = paisaOf(part.customer.available_credit);
        if (amount > available) overBy = amount - available;
      }
    }
    return { amount, problem, change: partChange, overBy };
  });
  const remaining = totalPaisa - sum;
  let blocked = checks.find(check => check.problem)?.problem ?? null;
  if (!blocked && remaining > 0n) blocked = `Remaining ${formatRs(remaining)}: add it to a part.`;
  if (!blocked && remaining < 0n) blocked = `The parts are ${formatRs(-remaining)} more than the total.`;
  if (!blocked && parts.length > MAX_PARTS) blocked = `At most ${MAX_PARTS} payment parts.`;
  return { parts: checks, totalPaisa, remaining, change, valid: blocked === null, blocked, cashAmount };
}

/** The request body of a valid plan (an auto cash part at 0 is left out). */
export function paymentInput(
  parts: readonly PartDraft[],
  total: Money,
  overLimit: { request: boolean; note: string } | null = null,
): PaymentInput {
  const amounts = resolvedAmounts(parts, total);
  const sent: PaymentPartInput[] = [];
  parts.forEach((part, index) => {
    const amount = amounts[index];
    if (amount === null || amount === undefined || amount === 0n) return;
    const base: PaymentPartInput = { method_id: part.methodId, amount: fromPaisa(amount) };
    if (part.kind === 'CASH') {
      const tendered = parseAmount(part.tendered);
      sent.push({ ...base, tendered: fromPaisa(tendered ?? amount) });
    } else if (part.kind === 'CREDIT') {
      sent.push({ ...base, customer_id: part.customer?.id ?? '' });
    } else {
      const reference = part.reference.trim();
      sent.push(reference ? { ...base, reference } : base);
    }
  });
  const input: PaymentInput = { expected_bill_total: fromPaisa(paisaOf(total)), parts: sent };
  if (overLimit?.request) {
    input.credit_over_limit = 'REQUEST_APPROVAL';
    const note = overLimit.note.trim();
    if (note) input.credit_note = note;
  }
  return input;
}

/** Quick "Amount given" buttons (13.4): Exact · next 100 · next 500 · next 1 000 · next 5 000 (no duplicates). */
export function quickTenders(amount: bigint): bigint[] {
  if (amount <= 0n) return [];
  const values = [amount];
  for (const step of [10_000n, 50_000n, 100_000n, 500_000n]) {
    let next = ((amount + step - 1n) / step) * step;
    if (next === amount) next += step;
    if (!values.includes(next)) values.push(next);
  }
  return values;
}

/** The plan without its credit part (Pay by cash / card instead): the cash part takes the rest again. */
export function withoutCredit(parts: readonly PartDraft[], methods: readonly PaymentMethod[], total: Money): PartDraft[] {
  const left = parts.filter(part => part.kind !== 'CREDIT');
  if (left.some(part => part.auto)) return left;
  const cashIndex = left.findIndex(part => part.kind === 'CASH');
  if (cashIndex >= 0) return left.map((part, index) => (index === cashIndex ? { ...part, auto: true } : part));
  const cash = methods.find(method => method.kind === 'CASH');
  if (!cash) return left.length > 0 ? left : initialPlan(total, methods);
  return [...left, draftOf(cash, 0n, true)];
}
