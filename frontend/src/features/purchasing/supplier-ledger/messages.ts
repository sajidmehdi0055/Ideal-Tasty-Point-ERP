import type { BadgeTone } from '../../../design-system/components';
import { ApiError, codeSuffix } from '../../../lib/api-client';
import { formatDate, karachiToday } from '../../../lib/format';
import { describeApproverError } from '../../pos/messages';
import { describeStockError } from '../../stock/format';
import { isNegativeQuantity } from '../../stock/quantity';
import { formatPlainDate, formatRsText } from '../../stock/receiving/helpers';
import { PAYMENT_METHOD_LABELS } from '../../stock/receiving/types';
import type { PaymentRow, PaymentState, StatementAnswer, StatementLine, StatementLineKind } from './types';

/* Texts of Mahir 4.4 (owner-approved pictures docs/design/mahir-4.4/*.dc.html; contract 5 for the codes). */

export const STATE_CHIP: Record<PaymentState, { label: string; tone: BadgeTone }> = {
  WAITING_APPROVAL: { label: 'Owner ki OK ka intezar', tone: 'info' },
  CHEQUE_TO_CLEAR: { label: 'Cheque clear hona baqi', tone: 'warning' },
  COUNTED: { label: 'Lag gayi', tone: 'success' },
  REJECTED: { label: 'Radd', tone: 'danger' },
  BOUNCED: { label: 'Cheque bounce', tone: 'danger' },
  REVERSAL_WAITING: { label: 'Ulti entry, OK baqi', tone: 'info' },
  REVERSED: { label: 'Ulti ho gayi', tone: 'neutral' },
};

export const LINE_LABELS: Record<StatementLineKind, string> = {
  OPENING: 'Purana baqaya',
  BILL: 'Bill',
  PAID_AT_RECEIVING: 'Maal lete waqt diya',
  RETURN: 'Maal wapas',
  PAYMENT: 'Payment',
  REVERSAL: 'Ulti entry',
};

export const OPENING_AFTER_FIRST = 'Purana baqaya ki tareekh pehle bill ke baad ki hai: check karein, kahin do dafa na gina jaye.';

/** A waiting reversal stays in the balance (D-4); the other waiting entries are not in it. */
export function splitPending(statement: Pick<StatementAnswer, 'pending' | 'reversals_waiting'>): { pending: PaymentRow[]; reversals: PaymentRow[] } {
  const waiting = statement.pending.filter(row => row.state !== 'REVERSAL_WAITING');
  const reversals = statement.reversals_waiting ?? statement.pending.filter(row => row.state === 'REVERSAL_WAITING');
  return { pending: waiting, reversals };
}

export const MONEY_BACK = 'Supplier ne wapas diya';

/** A payment that raises the balance is money the supplier gave back. */
export function lineLabel(line: StatementLine): string {
  return line.kind === 'PAYMENT' && line.up !== null ? MONEY_BACK : LINE_LABELS[line.kind];
}

/** "171,600" / "−3,200" (the Rs is in the column's head). */
export function amountText(text: string): string {
  return formatRsText(text).slice(3);
}

/** The server's balance in words: below zero the supplier owes us (shown without the sign). */
export function balanceWords(balance: string): { theyOwe: boolean; amount: string } {
  const theyOwe = isNegativeQuantity(balance);
  return { theyOwe, amount: formatRsText(theyOwe ? balance.replace('-', '') : balance) };
}

/** "Rs 22,760", or "Supplier se lena hai Rs 1,200" below zero. */
export function balanceLine(balance: string): string {
  const { theyOwe, amount } = balanceWords(balance);
  return theyOwe ? `Supplier se lena hai ${amount}` : amount;
}

/** "15 Dec" of a plain date or an instant; the year only when it is not this year. */
export function shortDay(value: string): string {
  const text = value.length === 10 ? formatPlainDate(value) : formatDate(value);
  return text.endsWith(` ${karachiToday().slice(0, 4)}`) ? text.slice(0, -5) : text;
}

export function methodText(row: PaymentRow): string {
  const label = PAYMENT_METHOD_LABELS[row.method];
  if (!row.reference) return label;
  return `${label} · ${row.method === 'CHEQUE' ? 'no. ' : ''}${row.reference}`;
}

/** The line under the state chip: the reason, or who cleared the cheque and when. */
export function stateNote(row: PaymentRow): string | null {
  switch (row.state) {
    case 'REJECTED':
      return row.decision?.reason ?? null;
    case 'BOUNCED':
      return row.cheque?.reason ?? null;
    case 'REVERSAL_WAITING':
    case 'REVERSED':
      return row.reversal?.reason ?? null;
    case 'COUNTED':
      return row.cheque?.outcome === 'CLEARED' ? `Clear: ${shortDay(row.cheque.at)}, ${row.cheque.by}` : null;
    default:
      return null;
  }
}

export const REASON_LABELS = { reason: 'Wajah', missing: 'Wajah likhein.' } as const;

const CODES: Record<string, string> = {
  SUPPLIER_NOT_FOUND: 'Yeh supplier is branch mein nahi mila.',
  SUPPLIER_INACTIVE: 'Yeh supplier band hai, is par nayi payment nahi ho sakti.',
  SUPPLIER_PAYMENT_NOT_FOUND: 'Yeh payment nahi mili, ya aap ki likhi hui nahi.',
  SUPPLIER_PAYMENT_NOT_WAITING: 'Is ka faisla pehle hi ho chuka hai.',
  SUPPLIER_PAYMENT_NOT_COUNTED: 'Ulti entry sirf us payment ki hoti hai jo lag chuki ho.',
  SUPPLIER_PAYMENT_REVERSAL_EXISTS: 'Is payment ki ulti entry pehle se hai.',
  SUPPLIER_CHEQUE_NOT_WAITING: 'Is cheque ka clear ya bounce pehle hi likha ja chuka hai.',
  IDEMPOTENCY_CONFLICT: 'Yeh form pehle hi doosri raqam ya tafseel ke saath save ho chuka hai. Form band karein aur list dekh kar dobara likhein.',
  SUPPLIER_EXPORT_TOO_LARGE: 'File mein 5000 se zyada lines aa rahi hain. Tareekh ya filter kam karein.',
  STATEMENT_TOO_LARGE: 'Statement mein 5000 se zyada lines hain. Tareekh kam karein.',
  OPENING_CHANGED: 'Is dauran purana baqaya badal gaya. Nayi raqam neeche hai, dekh kar dobara save karein.',
  OPENING_DATE_INVALID: 'Tareekh 01 Jan 2000 ya us ke baad ki honi chahiye.',
  OPENING_DATE_IN_FUTURE: 'Tareekh aaj ke baad ki nahi ho sakti.',
  APPROVER_NOT_ACCEPTED: 'User name ya password ghalat hai, ya yeh user Owner nahi.',
  APPROVER_PASSWORD_REQUIRED: 'Owner apna password dobara likhe.',
  APPROVER_NOT_NEEDED: 'Aap khud Owner hain, password ki zaroorat nahi.',
  APPROVER_CHECK_UNAVAILABLE: 'Password abhi check nahi ho saka. Thori der baad dobara karein, ya Owner ko bhej dein.',
};

/** 409s that mean someone else was first: the list is read again. */
const STALE_CODES: readonly string[] = ['SUPPLIER_PAYMENT_NOT_WAITING', 'SUPPLIER_PAYMENT_NOT_COUNTED', 'SUPPLIER_PAYMENT_REVERSAL_EXISTS', 'SUPPLIER_CHEQUE_NOT_WAITING'];

export const isStale = (error: unknown) => error instanceof ApiError && STALE_CODES.includes(error.code);

export function describeLedgerError(error: unknown): string {
  if (error instanceof ApiError) {
    const text = CODES[error.code];
    if (text) return `${text} ${codeSuffix(error)}`;
    // Locked and too many tries: the same texts as every approval on the spot (Mahir 1.8).
    const approver = describeApproverError(error);
    if (approver) return approver;
  }
  return describeStockError(error);
}

/** The Owner's password on the spot (contract 5 "Approver"): the POS ApproverDialog with the Owner's words. */
export const OWNER_PASSWORD = {
  button: 'Owner yahin password se OK kare',
  title: 'Owner ki OK',
  heading: 'Owner ki OK',
  note: 'Password sirf isi kaam ke liye check hota hai, save nahi hota. Ghalat password baar baar dene par kuch der ke liye band.',
  labels: { username: 'Owner user name', password: 'Owner password', approve: 'OK karein', missing: 'Owner ka user name aur password likhein.' },
} as const;
