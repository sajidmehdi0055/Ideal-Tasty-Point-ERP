import { z } from 'zod';
import { approverSchema } from '../../auth/approver-check.js';
import { AppError } from '../../errors.js';
import { num, text, type Cell } from '../../platform/text/csv.js';
import { plainText } from '../../platform/text/plain-text.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { cursorParam, dateParam, limitParam, searchParam, timestampText } from './paging.js';
import {
  CASH_FROM_LABEL, checkPaymentParts, INVALID_PART_MESSAGES, joined, METHOD_LABEL, partsText, PAYMENT_METHODS, PAYMENT_STATES, paymentPartsSchema,
  positiveRupees, STATE_LABEL, type CashSource, type ChequeMark, type InvalidPartReason, type MoneyAccount, type PaymentMethod, type PaymentPart,
  type PaymentState, type ShownPaymentMethod,
} from './payment-parts.js';
import { formatGrNumber, rupees } from './purchase-bill.js';
import { formatReturnNumber } from './purchase-return.js';
import { SUPPLIER_TYPES } from './supplier.js';

/**
 * Mahir parity slice 4.4 Part A, supplier ledger (docs/engineering/mahir-4.4-supplier-ledger-contract.md 2, 3, 5):
 * request schemas, answer shapes and the CSV files. Every figure is a decimal string read from the views
 * supplier_payment_state, supplier_payment_part_state and supplier_ledger_line (persistence/supplier-ledger.ts); nothing
 * here adds or compares money. Slice 10.4a: a payment is paid in parts, each with its account (payment-parts.ts).
 */

export const PAYMENT_DIRECTIONS = ['TO_SUPPLIER', 'FROM_SUPPLIER'] as const;
export type PaymentDirection = typeof PAYMENT_DIRECTIONS[number];
/** Filter `OPEN`: something is still to be done (the Owner's decision on a payment or a reversal, or a cheque to clear). */
export const OPEN_STATES: readonly PaymentState[] = ['WAITING_APPROVAL', 'REVERSAL_WAITING', 'CHEQUE_TO_CLEAR'];

/* ---------- requests (5) ---------- */

/**
 * Free text of a person: the shared plain-text rule (platform/text/plain-text), 1 … 500 characters as the database
 * CHECKs count them, at least one visible character; hidden and text-reversing characters (U+202E …) are refused,
 * as in `reference` (health check of 2026-12-24, row 2). The reason dialogs have a box of several lines, so line
 * breaks and tabs are first turned into one space each run (review S-MINOR-2): the text is kept on one line, not refused.
 */
export const sentenceOf = (field: string) => z.string().overwrite(value => value.replace(/[\r\n\t]+/g, ' ')).pipe(plainText(field, 1, 500));
/** The same rule without a field of its own in the refusal (kept for the callers that import it). */
export const sentence = sentenceOf('Text');

export const supplierPaymentInputSchema = z.object({
  direction: z.enum(PAYMENT_DIRECTIONS),
  supplier_id: idSchema,
  amount: positiveRupees('amount'),
  /** Mahir 10.4a: how it was paid, parts that add up to `amount`. */
  parts: paymentPartsSchema.min(1),
  note: sentenceOf('note').optional(),
  approver: approverSchema.optional(),
}).strict();
export type SupplierPaymentInput = Omit<z.infer<typeof supplierPaymentInputSchema>, 'approver'>;

export function invalidPayment(reason: InvalidPartReason, details: Record<string, unknown> = {}): AppError {
  return new AppError(400, 'INVALID_SUPPLIER_PAYMENT', INVALID_PART_MESSAGES[reason], { reason, ...details });
}

/** Mahir 10.4a (A-2, A-4): what each part needs by its method. */
export function checkPaymentInput(input: SupplierPaymentInput): void {
  checkPaymentParts(input.parts, invalidPayment);
}

export const supplierReversalInputSchema = z.object({ reason: sentenceOf('reason'), approver: approverSchema.optional() }).strict();

/** A reason exactly when the answer is the negative one (REJECT, BOUNCED). */
const reasonOnlyWhen = (negative: string, value: string, reason: string | undefined, ctx: z.RefinementCtx) => {
  if (value === negative && reason === undefined) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Write the reason' });
  if (value !== negative && reason !== undefined) ctx.addIssue({ code: 'custom', path: ['reason'], message: `A reason is only given with ${negative}` });
};
export const supplierDecisionSchema = z.object({ decision: z.enum(['APPROVE', 'REJECT']), reason: sentenceOf('reason').optional() }).strict()
  .superRefine((value, ctx) => reasonOnlyWhen('REJECT', value.decision, value.reason, ctx));
export type SupplierDecisionInput = z.infer<typeof supplierDecisionSchema>;
export const supplierChequeSchema = z.object({
  outcome: z.enum(['CLEARED', 'BOUNCED']),
  reason: sentenceOf('reason').optional(),
  /** Mahir 10.4a: which cheque; needed only when more than one waits (400 CHEQUE_PART_REQUIRED). */
  part_id: idSchema.optional(),
}).strict()
  .superRefine((value, ctx) => reasonOnlyWhen('BOUNCED', value.outcome, value.reason, ctx));
export type SupplierChequeInput = z.infer<typeof supplierChequeSchema>;

/** D-5: version 0 → the first balance (more than 0, no reason); a correction (0 allowed) needs a reason. */
export const supplierOpeningSchema = z.object({
  side: z.enum(['WE_OWE', 'SUPPLIER_OWES']),
  amount: rupees('amount'),
  as_of_date: dateParam,
  note: sentenceOf('note').optional(),
  expected_version: z.number().int().min(0).max(1_000_000),
  reason: sentenceOf('reason').optional(),
}).strict().superRefine((value, ctx) => {
  if (value.expected_version === 0) {
    if (Number(value.amount) === 0) ctx.addIssue({ code: 'custom', path: ['amount'], message: 'amount must be greater than 0' });
    if (value.reason !== undefined) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'A reason is only given with a correction' });
  } else if (value.reason === undefined) {
    ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Write the reason of the correction' });
  }
});
export type SupplierOpeningInput = z.infer<typeof supplierOpeningSchema>;

const inOrder = (value: { date_from?: string | undefined; date_to?: string | undefined }) =>
  !value.date_from || !value.date_to || value.date_from <= value.date_to;
const ORDER_ISSUE = { message: 'date_from must not be after date_to', path: ['date_from'] };
const paymentFilters = {
  /** SP / GR number, supplier name or reference. */
  search: searchParam.optional(),
  supplier_id: idSchema.optional(),
  state: z.enum([...PAYMENT_STATES, 'OPEN']).optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
};
export const supplierPaymentExportQuerySchema = z.object(paymentFilters).strict().refine(inOrder, ORDER_ISSUE);
export type SupplierPaymentFilters = z.infer<typeof supplierPaymentExportQuerySchema>;
export const supplierPaymentListQuerySchema = z.object({
  ...paymentFilters,
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
  /** `true` adds `X-Supplier-Payment-Summary` (supplier.payment.view only). */
  summary: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
}).strict().refine(inOrder, ORDER_ISSUE);

export const supplierBalanceQuerySchema = z.object({
  filter: z.enum(['WITH_BALANCE', 'ALL', 'OWES_US']).default('WITH_BALANCE'),
  type: z.enum(SUPPLIER_TYPES).optional(),
  search: searchParam.optional(),
}).strict();
export type SupplierBalanceQuery = z.infer<typeof supplierBalanceQuerySchema>;

export const STATEMENT_FILTER_KINDS = ['BILL', 'PAYMENT', 'RETURN'] as const;
export const supplierStatementQuerySchema = z.object({
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  /** Hides the other lines and narrows the totals to them; the running balance and the closing balance stay those of every line. */
  kind: z.enum(STATEMENT_FILTER_KINDS).optional(),
}).strict().refine(inOrder, ORDER_ISSUE);
export type SupplierStatementQuery = z.infer<typeof supplierStatementQuerySchema>;

/* ---------- numbers ---------- */

/** `SP-000012`, one series per branch. */
export function formatPaymentNumber(paymentNumber: string): string {
  return `SP-${paymentNumber.padStart(6, '0')}`;
}

/** "SP-000012" → a payment's number, "gr12" → a bill's, "12" → either; null for any other text. */
export function ledgerNumberOf(search: string): { source: 'PAYMENT' | 'RECEIVING' | null; number: string } | null {
  const match = /^(?:(SP|GR)-?)?0*([0-9]{1,18})$/i.exec(search.trim());
  if (!match) return null;
  const prefix = match[1]?.toUpperCase();
  return { source: prefix === 'SP' ? 'PAYMENT' : prefix === 'GR' ? 'RECEIVING' : null, number: match[2]! };
}

/* ---------- answers (5) ---------- */

export interface CountAndAmount { count: number; amount: string }

/** A payment as stored; the service adds `allowed` (the caller's permission and the state together). */
export interface SupplierPaymentRecord {
  source: 'PAYMENT' | 'RECEIVING';
  /** RECEIVING: the purchase bill's id. */
  id: string;
  number: string;
  direction: PaymentDirection;
  supplier: { id: string; name: string };
  amount: string;
  method: ShownPaymentMethod;
  /** Every part of a payment (one of an old one); of a bill (RECEIVING) its cheques, which `amount` adds up. */
  parts: PaymentPart[];
  /** What of `amount` counts or counted in the balance, and what is a cheque still to clear. */
  counted_amount: string;
  to_clear_amount: string;
  /** The account of the only part, and its reference; null with several parts (see `parts`). */
  bank_name: string | null;
  reference: string | null;
  note: string | null;
  date: string;
  created_by_name: string | null;
  /** Null for a cheque given at receiving (the bill does not keep the role). */
  created_role: string | null;
  created_at: string;
  state: PaymentState;
  counted_on: string | null;
  decision: { outcome: 'APPROVED' | 'REJECTED'; reason: string | null; by: string | null; at: string; via_password: boolean } | null;
  /** Of its only cheque; null with several (see `parts`). */
  cheque: ChequeMark | null;
  reversal: { id: string; reason: string; by: string | null; at: string; reversed_at: string | null } | null;
  /** RECEIVING only. */
  receipt_id?: string;
}
export interface PaymentAllowed { decide: boolean; decide_reversal: boolean; cheque: boolean; reverse: boolean }
export interface PaymentRow extends SupplierPaymentRecord { allowed: PaymentAllowed }

export interface RejectedReversal {
  reason: string; by: string | null; at: string; decision_reason: string; decided_by: string | null; decided_at: string;
}
export interface SupplierPaymentDetail extends SupplierPaymentRecord { rejected_reversals: RejectedReversal[] }
export interface PaymentView extends PaymentRow { rejected_reversals: RejectedReversal[] }

export interface SupplierPaymentOptions {
  suppliers: { id: string; name: string }[];
  /** Active banks and wallets of the branch. */
  accounts: MoneyAccount[];
  today: string;
}

export const SUPPLIER_PAYMENT_SUMMARY_HEADER = 'x-supplier-payment-summary';
/**
 * `X-Supplier-Payment-Summary`, the whole branch whatever the filters: `waiting` = payments and reversals that wait for
 * the Owner; `cheques` = cheques still to clear, each one counted; `month` = money to suppliers that began to count this
 * Asia/Karachi month, not reversed. A half-counted payment is in each figure only with the parts that belong there.
 */
export interface SupplierPaymentSummary { waiting: CountAndAmount; cheques: CountAndAmount; month: CountAndAmount }

export type SupplierType = typeof SUPPLIER_TYPES[number];
export interface SupplierBalanceRow {
  supplier: { id: string; name: string; type: SupplierType; active: boolean };
  balance: string;
  last_bill: { date: string; amount: string } | null;
  /** The parts of the newest payment that began to count on that day (PARTS: several). */
  last_payment: { date: string; method: ShownPaymentMethod; amount: string } | null;
  waiting: CountAndAmount;
  cheques: CountAndAmount;
}
export interface SupplierBalances {
  totals: { we_owe: string; we_owe_count: number; they_owe: string; they_owe_count: number; waiting: CountAndAmount; cheques: CountAndAmount };
  rows: SupplierBalanceRow[];
  rows_balance: string;
}

export const MAX_STATEMENT_LINES = 5000;
export type StatementKind = 'OPENING' | 'BILL' | 'PAID_AT_RECEIVING' | 'RETURN' | 'PAYMENT' | 'REVERSAL';
/** Which lines a `kind` filter keeps ("Sirf payments" is all money: later payments, money given at receiving, reversals). */
export const STATEMENT_KINDS_OF: Readonly<Record<typeof STATEMENT_FILTER_KINDS[number], readonly StatementKind[]>> = {
  BILL: ['BILL'], PAYMENT: ['PAYMENT', 'PAID_AT_RECEIVING', 'REVERSAL'], RETURN: ['RETURN'],
};
export interface StatementLine {
  kind: StatementKind;
  date: string;
  /** Null for the opening balance. */
  number: string | null;
  details: string;
  receipt_id?: string;
  up: string | null;
  down: string | null;
  balance: string;
}
export interface SupplierStatementData<Payment = SupplierPaymentRecord> {
  supplier: { id: string; name: string; type: SupplierType; active: boolean };
  brought_forward: { date: string; balance: string } | null;
  lines: StatementLine[];
  /** Of the lines shown: with `kind`, only those lines; brought forward and closing balance stay those of every line. */
  totals: { up: string; down: string };
  closing_balance: string;
  current_balance: string;
  /** Not in the balance yet: waiting for the Owner, or a cheque to clear (oldest first). */
  pending: Payment[];
  /** Reversals waiting for the Owner: the payment still counts in the balance (oldest first). */
  reversals_waiting: Payment[];
  balance_if_all_count: string;
  opening: { version_no: number; amount: string; as_of_date: string } | null;
}
export type SupplierStatement = SupplierStatementData<PaymentRow>;

export interface SupplierOpenings {
  first_entry_date: string | null;
  /** The opening in force is dated after the first bill or payment (a receipt saved later for an older day): the screen warns. */
  after_first_entry: boolean;
  /** Newest first; `amount` signed: more than 0 = we owe, below 0 = the supplier owes us. */
  versions: { version_no: number; amount: string; as_of_date: string; note: string | null; reason: string | null; by: string | null; at: string }[];
}

/* ---------- statement texts ---------- */

/** What the statement query knows about one line, before its texts. */
export interface StatementLineFacts {
  kind: StatementKind;
  doc_number: string | null;
  direction: PaymentDirection | null;
  method: PaymentMethod | null;
  /** Mahir 10.4a: cash of a part; null on every older line. */
  cash_from?: CashSource | null;
  bank_name: string | null;
  reference: string | null;
  note: string | null;
  reason: string | null;
  /** REVERSAL: the payment has several parts. */
  in_parts?: boolean;
  /** "15 Dec" when the payment was written on another day than it began to count (D-2). */
  written_on: string | null;
  supplier_bill_no: string | null;
  /** RETURN: the bill whose goods went back. */
  of_bill_number: string | null;
  by: string | null;
}

export function statementNumber(line: Pick<StatementLineFacts, 'kind' | 'doc_number'>): string | null {
  if (line.doc_number === null) return null;
  if (line.kind === 'RETURN') return formatReturnNumber(line.doc_number);
  return line.kind === 'PAYMENT' || line.kind === 'REVERSAL' ? formatPaymentNumber(line.doc_number) : formatGrNumber(line.doc_number);
}

const howPaid = (line: StatementLineFacts) => [
  line.method && METHOD_LABEL[line.method], line.cash_from && CASH_FROM_LABEL[line.cash_from], line.bank_name, line.reference,
];
export function statementDetails(line: StatementLineFacts): string {
  switch (line.kind) {
    case 'OPENING': return joined(['Owner ne likha', line.note]);
    case 'BILL': return line.supplier_bill_no === null ? '' : `Bill no. ${line.supplier_bill_no}`;
    case 'RETURN': return line.of_bill_number === null ? '' : `${formatGrNumber(line.of_bill_number)} se`;
    // Several parts: one line each, so each says which part it takes back.
    case 'REVERSAL': return joined([`${statementNumber(line) ?? ''} ki ulti entry`, ...(line.in_parts ? howPaid(line) : []), line.reason]);
    default: return joined([
      line.direction === 'FROM_SUPPLIER' ? 'Supplier se wapas mila' : null, ...howPaid(line), line.note, line.written_on === null ? null : `likhi: ${line.written_on}`,
    ]);
  }
}

/* ---------- CSV files (platform/text/csv.ts) ---------- */

export const PAYMENT_CSV_COLUMNS = [
  'Number', 'Date', 'Supplier', 'Direction', 'Method', 'Bank', 'Reference', 'Amount', 'Written by', 'State', 'Counted on', 'Decided by',
  'Decision reason', 'Cheque marked by', 'Bounce reason', 'Reversal reason', 'Note', 'Parts',
] as const;
export function paymentCells(row: SupplierPaymentRecord): Cell[] {
  return [
    text(row.number), text(row.date), text(row.supplier.name), text(row.direction === 'TO_SUPPLIER' ? 'To supplier' : 'From supplier'),
    text(METHOD_LABEL[row.method]), text(row.bank_name), text(row.reference), num(row.amount), text(row.created_by_name), text(STATE_LABEL[row.state]),
    text(row.counted_on), text(row.decision?.by), text(row.decision?.reason), text(row.cheque?.by), text(row.cheque?.reason),
    text(row.reversal?.reason), text(row.note), text(partsText(row.parts)),
  ];
}

export const BALANCE_CSV_COLUMNS = [
  'Supplier', 'Type', 'Active', 'Last bill date', 'Last bill', 'Last payment date', 'Last payment method', 'Last payment',
  'Waiting for the Owner', 'Waiting amount', 'Cheques to clear', 'Cheque amount', 'Balance',
] as const;
export function balanceCells(row: SupplierBalanceRow): Cell[] {
  return [
    text(row.supplier.name), text(row.supplier.type === 'CASH' ? 'Cash' : 'Credit'), text(row.supplier.active ? 'Yes' : 'No'),
    text(row.last_bill?.date), num(row.last_bill?.amount), text(row.last_payment?.date),
    text(row.last_payment ? METHOD_LABEL[row.last_payment.method] : null), num(row.last_payment?.amount),
    num(row.waiting.count), num(row.waiting.amount), num(row.cheques.count), num(row.cheques.amount), num(row.balance),
  ];
}

export const STATEMENT_CSV_COLUMNS = ['Date', 'What', 'Number', 'Details', 'Up', 'Down', 'Balance'] as const;
const KIND_LABEL: Readonly<Record<StatementKind, string>> = {
  OPENING: 'Opening balance', BILL: 'Bill', PAID_AT_RECEIVING: 'Given at receiving', RETURN: 'Goods returned', PAYMENT: 'Payment', REVERSAL: 'Reversal',
};
const cashFromOf = (row: SupplierPaymentRecord) => (row.parts[0]?.cash_from ? CASH_FROM_LABEL[row.parts[0].cash_from] : null);
/** What of an open payment is meant by its heading: the cheques that wait, or for a waiting reversal what still counts. */
const openAmountOf = (row: SupplierPaymentRecord): string =>
  row.state === 'CHEQUE_TO_CLEAR' ? row.to_clear_amount : row.state === 'REVERSAL_WAITING' ? row.counted_amount : row.amount;
/** The lines, the totals, then what is not in the balance yet and the waiting reversals, each under its own heading row (contract 5). */
export function statementCells(statement: SupplierStatementData): Cell[][] {
  const rows: Cell[][] = [];
  if (statement.brought_forward) {
    const { date, balance } = statement.brought_forward;
    rows.push([text(date), text('Brought forward'), text(null), text(null), num(null), num(null), num(balance)]);
  }
  for (const line of statement.lines) {
    rows.push([text(line.date), text(KIND_LABEL[line.kind]), text(line.number), text(line.details), num(line.up), num(line.down), num(line.balance)]);
  }
  rows.push([text(null), text('Total'), text(null), text(null), num(statement.totals.up), num(statement.totals.down), num(statement.closing_balance)]);
  const section = (heading: string, entries: readonly SupplierPaymentRecord[]) => {
    rows.push([text(heading), text('State'), text('Number'), text('Details'), text('Amount')]);
    for (const row of entries) {
      rows.push([
        text(row.date), text(STATE_LABEL[row.state]), text(row.number),
        text(joined([
          row.direction === 'FROM_SUPPLIER' ? 'Supplier se wapas mila' : null, METHOD_LABEL[row.method],
          row.method === 'PARTS' ? partsText(row.parts) : cashFromOf(row), row.bank_name, row.reference,
        ])),
        num(openAmountOf(row)),
      ]);
    }
  };
  section('Not in the balance yet', statement.pending);
  section('Reversal waiting for the Owner (still in the balance)', statement.reversals_waiting);
  return rows;
}
