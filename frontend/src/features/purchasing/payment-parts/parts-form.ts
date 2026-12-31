import { ApiError } from '../../../lib/api-client';
import { formatPlain, fromPaisa, parseAmount } from '../../../lib/money';
import type { CashSource, MoneyAccount, PaymentMethod, PaymentPartInput } from '../../stock/receiving/types';

/*
 * Mahir 10.4a (contract 2): the parts of a supplier payment, or of the money given at receiving, while they are typed.
 * The only arithmetic is the live sum (whole paisa, no floats); the server compares it again.
 */

export interface PartDraft {
  id: number;
  amount: string;
  method: PaymentMethod;
  cashFrom: CashSource | '';
  accountId: string;
  reference: string;
}
export type PartField = 'amount' | 'method' | 'cashFrom' | 'accountId' | 'reference';
/** By part id; `sum` is about all of them together. */
export interface PartErrors {
  parts: Readonly<Record<number, Partial<Record<PartField, string>>>>;
  sum?: string | undefined;
}
export const NO_PART_ERRORS: PartErrors = { parts: {} };
export const AMOUNT_HINT = 'Raqam likhein, maslan 40000 ya 99.50.';
export const REFERENCE_LABELS: Record<PaymentMethod, string> = { CASH: '', BANK: 'Transaction number', CHEQUE: 'Cheque number', CARD: 'Card slip number (marzi)' };
export const REFERENCE_MAX = 60;

export const newPart = (id: number, amount = ''): PartDraft => ({ id, amount, method: 'CASH', cashFrom: '', accountId: '', reference: '' });
/** Nothing typed or chosen in it: at receiving it is no part ("Nahi diya to khali chhor dein"). */
export const isBlank = (part: PartDraft) => !part.amount.trim() && !part.reference.trim() && part.method === 'CASH' && !part.cashFrom;

/** A wallet only for a transfer; a cheque or a card is of a bank (contract A-2, A-3). */
export const accountsFor = (method: PaymentMethod, accounts: readonly MoneyAccount[]) => (method === 'BANK' ? [...accounts] : accounts.filter(account => account.kind === 'BANK'));

/** Another method keeps the amount, and the account when it still fits. */
export function withMethod(part: PartDraft, method: PaymentMethod, accounts: readonly MoneyAccount[]): PartDraft {
  const fits = method !== 'CASH' && accountsFor(method, accounts).some(account => account.id === part.accountId);
  return { ...part, method, cashFrom: method === 'CASH' ? part.cashFrom : '', accountId: fits ? part.accountId : '', reference: '' };
}

/** Σ of the typed amounts in paisa; unreadable ones count as zero (their field shows its own error on save). */
export const sumOfParts = (parts: readonly PartDraft[]): bigint => parts.reduce((sum, part) => sum + (parseAmount(part.amount) ?? 0n), 0n);

/**
 * One more part. The first "Aur hissa" of a payment turns its hidden amount into the total; a new part starts with what
 * is left of the total, when something is.
 */
export function addPart(parts: readonly PartDraft[], total: bigint | null): PartDraft[] {
  const id = Math.max(0, ...parts.map(part => part.id)) + 1;
  const rest = total === null ? 0n : total - sumOfParts(parts);
  return [...parts, newPart(id, rest > 0n ? formatPlain(rest) : '')];
}

/** Without this part; at receiving the last one leaves an empty one behind. */
export function withoutPart(parts: readonly PartDraft[], id: number): PartDraft[] {
  const left = parts.filter(part => part.id !== id);
  return left.length > 0 ? left : [newPart(id + 1)];
}

/** The parts to send, or what is still wrong with them. `total` null: only each part itself is checked. */
export function checkParts(parts: readonly PartDraft[], accounts: readonly MoneyAccount[], total: bigint | null): { parts: PaymentPartInput[] } | { errors: PartErrors } {
  const errors: Record<number, Partial<Record<PartField, string>>> = {};
  const checked = parts.map((part): PaymentPartInput => {
    const wrong: Partial<Record<PartField, string>> = {};
    const paisa = parseAmount(part.amount);
    const reference = part.reference.trim();
    if (paisa === null || paisa <= 0n) wrong.amount = AMOUNT_HINT;
    if (part.method === 'CASH') {
      if (!part.cashFrom) wrong.cashFrom = 'Galla ya Office cash chunein.';
    } else {
      if (!accountsFor(part.method, accounts).some(account => account.id === part.accountId)) wrong.accountId = 'Khata chunein.';
      if (part.method !== 'CARD' && !reference) wrong.reference = `${REFERENCE_LABELS[part.method]} likhein.`;
    }
    if (Object.keys(wrong).length > 0) errors[part.id] = wrong;
    return {
      amount: fromPaisa(paisa ?? 0n),
      method: part.method,
      ...(part.method === 'CASH' ? (part.cashFrom ? { cash_from: part.cashFrom } : {}) : { account_id: part.accountId, ...(reference ? { reference } : {}) }),
    };
  });
  const sum = total !== null && Object.values(errors).every(wrong => !wrong.amount) && sumOfParts(parts) !== total ? PARTS_NOT_EQUAL : undefined;
  if (sum || Object.keys(errors).length > 0) return { errors: { parts: errors, sum } };
  return { parts: checked };
}

const PARTS_NOT_EQUAL = 'Hisson ka total kul raqam ke barabar nahi. Baqi 0 hona chahiye.';
const NOT_ALLOWED: [PartField, string] = ['method', 'Is tareeqe ke saath yeh tafseel nahi lagti. Tareeqa dobara chunein.'];
/** 400 INVALID_SUPPLIER_PAYMENT / INVALID_BILL `reason` → its field in the part `part_no`. */
const SERVER_REASONS: Record<string, [PartField, string]> = {
  CASH_FROM_REQUIRED: ['cashFrom', 'Galla ya Office cash chunein.'],
  ACCOUNT_REQUIRED: ['accountId', 'Khata chunein.'],
  ACCOUNT_INVALID: ['accountId', 'Yeh khata ab chalu nahi, ya is tareeqe ke liye nahi. Doosra chunein.'],
  REFERENCE_REQUIRED: ['reference', 'Number likhein.'],
  CASH_FROM_NOT_ALLOWED: NOT_ALLOWED,
  ACCOUNT_NOT_ALLOWED: NOT_ALLOWED,
  REFERENCE_NOT_ALLOWED: NOT_ALLOWED,
};
const ISSUE_FIELDS: Record<string, PartField> = { amount: 'amount', method: 'method', cash_from: 'cashFrom', account_id: 'accountId', reference: 'reference' };

/**
 * A server refusal at its part, or null when it is not about the parts. `sent`: the parts of the request, in its order
 * (part_no 1 is the first). `listPath`: where they stand in the request, for the path of a refused field.
 */
export function serverPartErrors(error: unknown, sent: readonly PartDraft[], listPath: readonly string[]): PartErrors | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === 'VALIDATION_ERROR') {
    const found: Record<number, Partial<Record<PartField, string>>> = {};
    for (const issue of error.issues ?? []) {
      const [index, field] = issue.path.slice(listPath.length);
      const part = listPath.every((name, at) => issue.path[at] === name) && typeof index === 'number' ? sent[index] : undefined;
      if (part) found[part.id] = { ...found[part.id], [ISSUE_FIELDS[String(field)] ?? 'method']: issue.message };
    }
    return Object.keys(found).length > 0 ? { parts: found } : null;
  }
  const reason = typeof error.details?.reason === 'string' ? error.details.reason : '';
  if (reason === 'PARTS_NOT_EQUAL') return { parts: {}, sum: PARTS_NOT_EQUAL };
  const known = SERVER_REASONS[reason];
  if (!known) return null;
  const part = sent[Number(error.details?.part_no) - 1];
  return part ? { parts: { [part.id]: { [known[0]]: known[1] } } } : { parts: {}, sum: known[1] };
}
