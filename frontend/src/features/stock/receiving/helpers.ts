import { MONTHS } from '../../../lib/format';
import { formatQuantityValue, parseQuantity, QUANTITY_DECIMALS, QUANTITY_INPUT_PATTERN, toDecimalString } from '../quantity';
import type { DiscountType, PaymentMethod, PaymentStatus, PurchaseBillInput } from './types';

const SCALE = 10n ** BigInt(QUANTITY_DECIMALS);
const PLAIN_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A plain calendar date "2026-12-05" → "05 Dec 2026" (no time zone involved). */
export function formatPlainDate(value: string): string {
  const match = PLAIN_DATE.exec(value);
  if (!match) return value;
  const [, year, month, day] = match;
  return `${day} ${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

/**
 * The server's decimal-string rule for pack_quantity and rate: up to 12
 * digits and 6 decimals, above zero. Returns the value in millionths, or an
 * error text for the field.
 */
export function checkPositiveDecimal(text: string, emptyMessage: string): { value: bigint } | { error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { error: emptyMessage };
  const value = QUANTITY_INPUT_PATTERN.test(trimmed) ? parseQuantity(trimmed) : null;
  if (value === null) return { error: 'Use a plain number with up to 12 digits and up to 6 decimals, e.g. 2.5.' };
  if (value <= 0n) return { error: 'Must be above zero.' };
  return { value };
}

/** a × b for two millionths values, rounded half away from zero to 6 decimals (server: round(…, 6)). */
export function multiplyQuantities(a: bigint, b: bigint): bigint {
  const product = a * b;
  const negative = product < 0n;
  const absolute = negative ? -product : product;
  const rounded = (absolute + SCALE / 2n) / SCALE;
  return negative ? -rounded : rounded;
}

/** D-2 line amount: round(pack_quantity × rate, 6), or null while either is not a valid number. */
export function lineAmount(quantity: string, rate: string): bigint | null {
  const packs = checkPositiveDecimal(quantity, '');
  const perPack = checkPositiveDecimal(rate, '');
  return 'value' in packs && 'value' in perPack ? multiplyQuantities(packs.value, perPack.value) : null;
}

/** A rate lookup while typing waits this long after the pack is chosen (contract F-4: once per pack, debounced). */
export const RATE_LOOKUP_DEBOUNCE_MS = 300;

/** Index from a server message such as "lines[2]: item is inactive". */
export function lineIndexFromMessage(message: string): number | null {
  const match = /^lines\[(\d+)\]/.exec(message);
  return match ? Number(match[1]) : null;
}

// --- Mahir 4.2 purchase bill sums (contract D-2, D-5, 7.1–7.2) ---
// Only the sums the Store Keeper sees while typing (items, discount, tax,
// charges, total, paid, balance). How the bill is spread over the lines and
// the landed cost come from the server only (contract 3, PKQ-118); nothing of
// that rule is computed here. Values are millionths (BigInt), never floats.

/** Rs on the wire: up to 12 digits and 2 decimals, so always below 1e12. */
export const MONEY_INPUT_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
const PAISA_STEP = 10n ** BigInt(QUANTITY_DECIMALS - 2);
const HUNDRED = 100n * SCALE;

/** round(value, 2) half away from zero, still in millionths (PostgreSQL NUMERIC round). */
export function roundToPaisa(value: bigint): bigint {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const rounded = ((absolute + PAISA_STEP / 2n) / PAISA_STEP) * PAISA_STEP;
  return negative ? -rounded : rounded;
}

/** "Rs 52,760" / "Rs 52,760.50" from millionths (shown to the paisa). */
export function formatRs(value: bigint): string {
  const rounded = roundToPaisa(value);
  const text = formatQuantityValue(rounded);
  return `Rs ${/\.\d$/.test(text) ? `${text}0` : text}`;
}

/** A server Rs string ("52760.00") as "Rs 52,760"; the raw text when it cannot be read. */
export function formatRsText(text: string): string {
  const value = parseQuantity(text);
  return value === null ? text : formatRs(value);
}

/** D-1: a GR no as `GR-000123` (a number or digits from the server; anything else is shown as sent). */
export function formatGrNumber(value: string | number): string {
  const text = String(value);
  return /^\d+$/.test(text) ? `GR-${text.padStart(6, '0')}` : text;
}

/** Payment choice of the form (D-5 statuses). */
export type PaymentChoice = PaymentStatus;

export interface BillForm {
  discountType: DiscountType;
  discount: string;
  tax: string;
  charges: string;
  payment: PaymentChoice;
  /** Typed amount for PARTLY; PAID uses the total, UNPAID 0. */
  paid: string;
  method: PaymentMethod | '';
}

export const EMPTY_BILL_FORM: BillForm = { discountType: 'AMOUNT', discount: '', tax: '', charges: '', payment: 'UNPAID', paid: '', method: '' };

export interface BillErrors {
  discount?: string | undefined;
  tax?: string | undefined;
  charges?: string | undefined;
  paid?: string | undefined;
  method?: string | undefined;
}

export interface BillSums {
  items: bigint;
  discount: bigint | null;
  tax: bigint | null;
  charges: bigint | null;
  total: bigint | null;
  paid: bigint | null;
  balance: bigint | null;
}

function money(text: string): { value: bigint } | { error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { value: 0n };
  if (!MONEY_INPUT_PATTERN.test(trimmed)) return { error: 'Enter Rs as a plain number with up to 2 decimals, e.g. 500 or 99.50.' };
  return { value: parseQuantity(trimmed) ?? 0n };
}

/**
 * The bill's sums and the client checks of contract 5.1 (the server stays the
 * final guard). `input` is the `bill` block to send when nothing is wrong.
 * With no items amount yet (no valid line) only the field formats are checked.
 */
export function computeBill(items: bigint, form: BillForm): { sums: BillSums; errors: BillErrors; input?: PurchaseBillInput } {
  const errors: BillErrors = {};
  const sums: BillSums = { items, discount: null, tax: null, charges: null, total: null, paid: null, balance: null };

  const discountValue = money(form.discount);
  if ('error' in discountValue) {
    errors.discount = form.discountType === 'PERCENT' ? 'Enter a percent from 0 to 100, with up to 2 decimals.' : discountValue.error;
  } else if (form.discountType === 'PERCENT') {
    if (discountValue.value > HUNDRED) errors.discount = 'A discount percent cannot be over 100.';
    else sums.discount = roundToPaisa((items * discountValue.value) / HUNDRED);
  } else {
    sums.discount = discountValue.value;
  }
  if (sums.discount !== null && items > 0n && sums.discount >= items) {
    errors.discount = 'The discount must be less than the items amount.';
    sums.discount = null;
  }
  const tax = money(form.tax);
  if ('error' in tax) errors.tax = tax.error;
  else sums.tax = tax.value;
  const charges = money(form.charges);
  if ('error' in charges) errors.charges = charges.error;
  else sums.charges = charges.value;

  if (sums.discount !== null && sums.tax !== null && sums.charges !== null && items > 0n) {
    sums.total = roundToPaisa(items - sums.discount + sums.tax + sums.charges);
  }

  if (form.payment === 'UNPAID') sums.paid = 0n;
  else if (form.payment === 'PAID') sums.paid = sums.total;
  else {
    const typed = money(form.paid);
    if ('error' in typed) errors.paid = typed.error;
    else if (typed.value <= 0n) errors.paid = 'Enter the amount paid, above zero.';
    else if (sums.total !== null && typed.value >= sums.total) errors.paid = 'Kuch diya is less than the bill total; choose Poora diya for the whole bill.';
    else sums.paid = typed.value;
  }
  if (sums.paid !== null && sums.total !== null) sums.balance = sums.total - sums.paid;
  if (sums.paid !== null && sums.paid > 0n && !form.method) errors.method = 'Choose how it was paid.';

  if (Object.keys(errors).length > 0 || sums.discount === null || sums.tax === null || sums.charges === null || sums.paid === null) {
    return { sums, errors };
  }
  const discountText = 'value' in discountValue ? toDecimalString(discountValue.value) : '0';
  const input: PurchaseBillInput = {
    discount_type: form.discountType,
    discount_value: discountText,
    tax_amount: toDecimalString(sums.tax),
    other_charges: toDecimalString(sums.charges),
    amount_paid: toDecimalString(sums.paid),
    ...(sums.paid > 0n && form.method ? { payment_method: form.method } : {}),
  };
  return { sums, errors, input };
}
