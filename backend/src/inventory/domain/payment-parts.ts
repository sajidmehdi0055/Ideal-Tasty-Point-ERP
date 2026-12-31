import { z } from 'zod';
import type { AppError } from '../../errors.js';
import { plainText } from '../../platform/text/plain-text.js';
import { idSchema, rupees } from '../../platform/validation/schemas.js';

/**
 * Mahir parity slice 10.4a (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 2; owner answers PKQ-257,
 * PKQ-258): the parts of a supplier payment, or of the money given at receiving. One definition of the request, the rules
 * that need no database and the answer for both. Amounts are decimal strings; nothing here adds or compares money.
 */

export const PAYMENT_METHODS = ['CASH', 'BANK', 'CHEQUE', 'CARD'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/** The method of a whole payment: its only part's, or `PARTS` when it has several. */
export const PAYMENT_METHODS_SHOWN = [...PAYMENT_METHODS, 'PARTS'] as const;
export type ShownPaymentMethod = (typeof PAYMENT_METHODS_SHOWN)[number];
export const CASH_SOURCES = ['COUNTER', 'OFFICE'] as const;
export type CashSource = (typeof CASH_SOURCES)[number];
/** A-1 (DEFAULT). */
export const MAX_PAYMENT_PARTS = 10;

export const PAYMENT_STATES = [
  'WAITING_APPROVAL', 'REJECTED', 'CHEQUE_TO_CLEAR', 'BOUNCED', 'COUNTED', 'REVERSAL_WAITING', 'REVERSED',
] as const;
export type PaymentState = typeof PAYMENT_STATES[number];

export const positiveRupees = (field: string) => rupees(field).refine(value => Number(value) > 0, `${field} must be greater than 0`);

export const paymentPartInputSchema = z.object({
  amount: positiveRupees('amount'),
  method: z.enum(PAYMENT_METHODS),
  /** CASH only (PKQ-257). */
  cash_from: z.enum(CASH_SOURCES).optional(),
  /** Every other method: a bank of the branch, for BANK also a wallet (pos_money_account_read). */
  account_id: idSchema.optional(),
  /** Cheque number, transaction id …; no control character (database CHECK). */
  reference: plainText('reference', 1, 60).optional(),
}).strict();
export type PaymentPartInput = z.infer<typeof paymentPartInputSchema>;
export const paymentPartsSchema = z.array(paymentPartInputSchema).max(MAX_PAYMENT_PARTS);

export type InvalidPartReason =
  | 'PARTS_NOT_EQUAL' | 'CASH_FROM_REQUIRED' | 'CASH_FROM_NOT_ALLOWED' | 'ACCOUNT_REQUIRED' | 'ACCOUNT_NOT_ALLOWED' | 'ACCOUNT_INVALID'
  | 'REFERENCE_REQUIRED' | 'REFERENCE_NOT_ALLOWED';
export const INVALID_PART_MESSAGES: Readonly<Record<InvalidPartReason, string>> = {
  PARTS_NOT_EQUAL: 'The parts must add up to the amount paid',
  CASH_FROM_REQUIRED: 'Choose where the cash came from (counter or office)',
  CASH_FROM_NOT_ALLOWED: 'Counter or office is only for a cash part',
  ACCOUNT_REQUIRED: 'Choose the account of this part',
  ACCOUNT_NOT_ALLOWED: 'A cash part has no account',
  ACCOUNT_INVALID: 'Choose an active bank of this branch; a wallet only for a transfer',
  REFERENCE_REQUIRED: 'Write the cheque number or the transaction id',
  REFERENCE_NOT_ALLOWED: 'A cash part has no reference',
};
/** How the caller refuses: INVALID_SUPPLIER_PAYMENT or INVALID_BILL, with the reason and (one part's fault) its `part_no`. */
export type RefusePart = (reason: InvalidPartReason, details?: Record<string, unknown>) => AppError;

/** A-2, A-4: what each method needs. The sum and the account itself are checked in the database (persistence/payment-parts.ts). */
export function checkPaymentParts(parts: readonly PaymentPartInput[], refuse: RefusePart): void {
  parts.forEach((part, i) => {
    const wrong = (reason: InvalidPartReason) => refuse(reason, { part_no: i + 1 });
    if (part.method === 'CASH') {
      if (part.cash_from === undefined) throw wrong('CASH_FROM_REQUIRED');
      if (part.account_id !== undefined) throw wrong('ACCOUNT_NOT_ALLOWED');
      if (part.reference !== undefined) throw wrong('REFERENCE_NOT_ALLOWED');
      return;
    }
    if (part.cash_from !== undefined) throw wrong('CASH_FROM_NOT_ALLOWED');
    if (part.account_id === undefined) throw wrong('ACCOUNT_REQUIRED');
    if (part.method !== 'CARD' && part.reference === undefined) throw wrong('REFERENCE_REQUIRED');
  });
}

/** An active account of the branch money can lie in (no account number, only its last 4). ONLINE = a wallet. */
export interface MoneyAccount { id: string; name: string; kind: 'BANK' | 'ONLINE'; account_last4: string | null }

export interface ChequeMark { outcome: 'CLEARED' | 'BOUNCED'; reason: string | null; by: string | null; at: string }

export interface PaymentPart {
  /** Of a record before slice 10.4a: the payment's or bill's own id. */
  id: string;
  part_no: number;
  amount: string;
  method: PaymentMethod;
  /** Null on every other method, and on cash written before slice 10.4a. */
  cash_from: CashSource | null;
  /** The account's name on the day of the payment; null for cash and where an old record named none. */
  account_name: string | null;
  reference: string | null;
  /** This part's own state: a waiting cheque leaves the other parts counted. */
  state: PaymentState;
  counted_on: string | null;
  cheque: ChequeMark | null;
}

/* ---------- texts (statement, CSV files) ---------- */

export const METHOD_LABEL: Readonly<Record<ShownPaymentMethod, string>> = { CASH: 'Cash', BANK: 'Bank', CHEQUE: 'Cheque', CARD: 'Card', PARTS: 'In parts' };
export const CASH_FROM_LABEL: Readonly<Record<CashSource, string>> = { COUNTER: 'Counter', OFFICE: 'Office' };
export const STATE_LABEL: Readonly<Record<PaymentState, string>> = {
  WAITING_APPROVAL: 'Waiting for the Owner', REJECTED: 'Rejected', CHEQUE_TO_CLEAR: 'Cheque to clear', BOUNCED: 'Cheque bounced',
  COUNTED: 'Counted', REVERSAL_WAITING: 'Reversal waiting for the Owner', REVERSED: 'Reversed',
};
export const joined = (texts: readonly (string | null | undefined)[]) => texts.filter(text => text !== null && text !== undefined && text !== '').join(' · ');

/** "Bank · Test Bank · TRX-1", "Cash · Counter". */
export const partDetails = (part: Pick<PaymentPart, 'method' | 'cash_from' | 'account_name' | 'reference'>): string =>
  joined([METHOD_LABEL[part.method], part.cash_from && CASH_FROM_LABEL[part.cash_from], part.account_name, part.reference]);

/** Every part with its amount and state in one text, for one cell of a CSV file. */
export const partsText = (parts: readonly PaymentPart[]): string =>
  parts.map(part => joined([`${part.part_no}) ${part.amount}`, partDetails(part), STATE_LABEL[part.state], part.cheque?.reason])).join('; ');
