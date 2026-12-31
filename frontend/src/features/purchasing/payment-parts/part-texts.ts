import type { BadgeTone } from '../../../design-system/components';
import { CASH_SOURCE_LABELS, PAYMENT_METHOD_LABELS, type PaymentPart } from '../../stock/receiving/types';
import { paisaOf } from '../../../lib/money';
import { amountText, shortDay } from '../supplier-ledger/messages';
import type { PaymentRow } from '../supplier-ledger/types';

/* The words of one saved part (Mahir 10.4a; pictures PayList and Receive). Records before it name no place. */

const NO_PLACE = 'jagah nahi likhi';
type Described = Pick<PaymentPart, 'method' | 'cash_from' | 'account_name' | 'reference'>;

/** "Galla", "Office cash", "Bank A"; null where an old record named none. */
export const partPlace = (part: Described): string | null => (part.method === 'CASH' ? part.cash_from && CASH_SOURCE_LABELS[part.cash_from] : part.account_name);
/** For its own column: the place, or that it was not written. */
export const placeText = (part: Described) => partPlace(part) ?? NO_PLACE;

/** "Cash, Galla", "Bank transfer, Bank A", "Cash (jagah nahi likhi)". */
export function partText(part: Described): string {
  const label = PAYMENT_METHOD_LABELS[part.method];
  const place = partPlace(part);
  return place ? `${label}, ${place}` : `${label} (${NO_PLACE})`;
}
/** With its number: "Cheque, Bank A · 004512". */
export const partTextWithNumber = (part: Described) => (part.reference ? `${partText(part)} · ${part.reference}` : partText(part));

/** "3 hisse: Bank A, Galla, Cheque" (picture PayList): the place of cash and transfers, a cheque or card by its name. */
export function partsSummary(parts: readonly Described[]): string {
  const only = parts.length === 1 ? parts[0] : undefined;
  if (only) return partText(only);
  return `${parts.length} hisse: ${parts.map(part => (part.method === 'CHEQUE' || part.method === 'CARD' ? PAYMENT_METHOD_LABELS[part.method] : (partPlace(part) ?? PAYMENT_METHOD_LABELS[part.method]))).join(', ')}`;
}

export function partState(part: Pick<PaymentPart, 'state' | 'counted_on'>): { label: string; tone: BadgeTone } {
  switch (part.state) {
    case 'COUNTED':
      return { label: part.counted_on ? `Lag gaya, ${shortDay(part.counted_on)}` : 'Lag gaya', tone: 'success' };
    case 'CHEQUE_TO_CLEAR':
      return { label: 'Clear hona baqi', tone: 'warning' };
    case 'BOUNCED':
      return { label: 'Cheque bounce', tone: 'danger' };
    case 'REJECTED':
      return { label: 'Radd', tone: 'danger' };
    case 'REVERSED':
      return { label: 'Ulti entry ho gayi', tone: 'neutral' };
    case 'REVERSAL_WAITING':
      return { label: 'Lag gaya, ulti entry ki OK baqi', tone: 'info' };
    case 'WAITING_APPROVAL':
      return { label: 'Owner ki OK ka intezar', tone: 'info' };
  }
}

/** Why a cheque bounced. */
export const partNote = (part: Pick<PaymentPart, 'cheque'>) => (part.cheque?.outcome === 'BOUNCED' ? part.cheque.reason : null);

/* ---------- a whole payment ---------- */

/** How it was paid in one line: its only part with the number, or the list of several. */
export const methodText = (row: Pick<PaymentRow, 'parts'>) => (row.parts.length === 1 ? partTextWithNumber(row.parts[0]!) : partsSummary(row.parts));
/** The numbers of its parts, for the small line under it. */
export const numbersText = (row: Pick<PaymentRow, 'parts'>) => row.parts.flatMap(part => part.reference ?? []).join(' · ') || null;
export const waitingCheques = (row: Pick<PaymentRow, 'parts'>) => row.parts.filter(part => part.state === 'CHEQUE_TO_CLEAR');

/** What an open payment means under its heading (as the server's statement CSV): the cheques that wait, or what a reversal takes back. */
export const openAmount = (row: PaymentRow) => (row.state === 'CHEQUE_TO_CLEAR' ? row.to_clear_amount : row.state === 'REVERSAL_WAITING' ? row.counted_amount : row.amount);
export const openText = (row: PaymentRow) => (row.state === 'CHEQUE_TO_CLEAR' && row.parts.length > 1 ? waitingCheques(row).map(partTextWithNumber).join(', ') : methodText(row));

/** What of a payment in parts counts and what does not; null when all of it is in one state. */
export function countedText(row: Pick<PaymentRow, 'parts' | 'counted_amount' | 'to_clear_amount'>): string | null {
  if (row.parts.length < 2) return null;
  const bounced = row.parts.filter(part => part.state === 'BOUNCED').map(part => amountText(part.amount));
  const texts = [
    ...(paisaOf(row.counted_amount) > 0n ? [`${amountText(row.counted_amount)} lag gaye`] : []),
    ...(paisaOf(row.to_clear_amount) > 0n ? [`${amountText(row.to_clear_amount)} baqi`] : []),
    ...(bounced.length > 0 ? [`${bounced.join(', ')} bounce`] : []),
  ];
  return texts.length > 1 ? texts.join(', ') : null;
}

/** The line under the state chip: the reason, what counts already, or who cleared the cheque and when. */
export function stateNote(row: PaymentRow): string | null {
  switch (row.state) {
    case 'REJECTED':
      return row.decision?.reason ?? null;
    case 'BOUNCED':
      return row.parts.flatMap(part => partNote(part) ?? []).join(', ') || null;
    case 'REVERSAL_WAITING':
    case 'REVERSED':
      return row.reversal?.reason ?? null;
    case 'CHEQUE_TO_CLEAR':
      return countedText(row);
    case 'COUNTED': {
      const cleared = row.parts.length === 1 ? row.parts[0]!.cheque : null;
      return countedText(row) ?? (cleared?.outcome === 'CLEARED' ? `Clear: ${shortDay(cleared.at)}${cleared.by ? `, ${cleared.by}` : ''}` : null);
    }
    default:
      return null;
  }
}
