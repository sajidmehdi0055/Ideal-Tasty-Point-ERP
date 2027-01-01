import { billNumberText, formatRs, sumMoney } from '../pos/money';
import type { OrderTrail, TrailEvent } from './types';

/**
 * Order trail (docs/design/mahir-11.1/OrderTrail.dc.html, contract 8): one line of the table per event, from what the
 * server sent. What is not recorded (the counter of a print, the first print of a paid bill) is not shown.
 */
export interface TrailLine {
  who: string | null;
  /** Second line under the name: who allowed it, or who tapped Ready. */
  whoNote: string | null;
  what: string;
  tone: 'normal' | 'danger' | 'warning';
  detail: string;
}

type Json = Record<string, unknown>;
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' ? value : null);
const rs = (value: unknown): string | null => (typeof value === 'string' && /^-?[0-9]+(\.[0-9]+)?$/.test(value) ? formatRs(value) : null);
const rows = (value: unknown): Json[] => (Array.isArray(value) ? value.filter((entry): entry is Json => typeof entry === 'object' && entry !== null) : []);
/** "2 × Zinger Burger, 1 × Pepsi": the parts of a deal stand behind their deal. */
const items = (value: unknown): string =>
  rows(value)
    .filter(line => line.kind !== 'DEAL_PART')
    .map(line => [num(line.quantity) === null ? null : `${num(line.quantity)} ×`, text(line.item_name) ?? 'Item', text(line.size_name)].filter(Boolean).join(' '))
    .join(', ');
const one = (value: unknown) => (typeof value === 'object' && value !== null ? items([value]) : '');
const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join('. ');
const why = (value: unknown) => (text(value) ? `Wajah: ${text(value)}` : null);

const APPROVAL: Record<string, string> = { DISCOUNT: 'Discount', CANCEL: 'Cancel', REFUND: 'Wapsi', BLACKLIST: 'Blacklist' };
const DECIDED: Record<string, string> = { APPROVED: 'manzoor', REJECTED: 'radd', WITHDRAWN: 'wapas li', STALE: 'purani ho gayi', CANCELLED: 'khatam' };
const COPIES = ['Doosri', 'Teesri', 'Chauthi', 'Paanchwi'];

export function minutesText(from: string, to: string): string {
  const minutes = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours === 0 ? `${minutes} minute` : [`${hours} ${hours === 1 ? 'ghanta' : 'ghante'}`, minutes % 60 === 0 ? null : `${minutes % 60} minute`].filter(Boolean).join(' ');
}
/** "Shuru se aakhir tak": the last event minus the first. */
export const spanText = (events: readonly TrailEvent[]) => (events.length === 0 ? '—' : minutesText(events[0]!.at, events[events.length - 1]!.at));

/** When the batch of a ticket was sent, so that a Ready can say how long it took. */
function sentAt(events: readonly TrailEvent[], batch: number | null): string | null {
  return events.find(event => (event.kind === 'ORDER_CREATED' || event.kind === 'LINES_ADDED') && num(event.details.batch_no) === batch)?.at ?? null;
}

export function trailLine(event: TrailEvent, all: readonly TrailEvent[]): TrailLine {
  const d = event.details;
  const allowed = text(d.approved_by_name);
  const line = (what: string, detail: string, more: Partial<TrailLine> = {}): TrailLine => ({ who: event.by_name, whoNote: null, what, tone: 'normal', detail, ...more });
  const byLeave = allowed && allowed !== event.by_name ? { whoNote: `${allowed} ki ijazat se` } : {};
  switch (event.kind) {
    case 'ORDER_CREATED':
    case 'LINES_ADDED': {
      const total = rows(d.lines).map(entry => text(entry.line_total));
      return line(event.kind === 'ORDER_CREATED' ? 'Order banaya' : 'Aur items dale', join(items(d.lines), total.length > 0 && total.every(entry => entry !== null) ? formatRs(sumMoney(total)) : null, event.counter_name));
    }
    // The Ready that was taken back later: only the audit has its time (contract 8).
    case 'READY_BEFORE_TAKE_BACK':
    case 'TICKET_READY': {
      const sent = sentAt(all, num(d.batch_no));
      return line('Kitchen ne tayyar kiya', [items(d.lines), sent ? minutesText(sent, event.at) : null].filter(Boolean).join(', '), { who: event.department_name ?? event.by_name, whoNote: event.department_name ? event.by_name : null });
    }
    case 'READY_TAKEN_BACK':
      return line('Tayyar wapas liya', items(d.lines), { who: event.department_name ?? event.by_name, whoNote: event.department_name ? event.by_name : null, tone: 'warning' });
    case 'CANCELLED': {
      const what = d.scope === 'ORDER' ? 'Poora order cancel' : `${items(d.lines) || 'Items'} cancel`;
      return line(what, join(why(d.reason), rs(d.amount) ? `Cancel ki raqam: ${rs(d.amount)}` : null), { tone: 'danger', ...byLeave });
    }
    case 'CANCEL_SEEN':
      return line('Kitchen ne cancel dekha', one(d.line), { who: event.department_name ?? event.by_name, whoNote: event.department_name ? event.by_name : null });
    case 'SPARE_USED':
      return line('Bacha hua item diya', join(one(d.line)), { who: event.department_name ?? event.by_name, whoNote: event.department_name ? event.by_name : null });
    case 'DISCOUNT_APPLIED':
      return line('Discount diya', join(rs(d.amount), one(d.line), why(d.reason)), { tone: 'warning', ...byLeave });
    case 'DISCOUNT_REMOVED':
      return line('Discount hataya', join(rs(d.amount), why(d.reason)));
    case 'APPROVAL_REQUESTED':
      return line(`${APPROVAL[String(d.approval_kind)] ?? 'Kaam'} ki ijazat mangi`, join(rs(d.amount), why(d.reason)));
    case 'APPROVAL_DECIDED':
      return line(`${APPROVAL[String(d.approval_kind)] ?? 'Kaam'} ki darkhwast ${DECIDED[String(d.status)] ?? String(d.status)}`, join(text(d.note)));
    case 'CREDIT_REQUESTED':
      return line('Udhaar ki ijazat mangi', join(text(d.customer_name), rs(d.credit_amount)));
    case 'CREDIT_DECIDED':
      return line(`Udhaar ki darkhwast ${DECIDED[String(d.status)] ?? String(d.status)}`, join(text(d.note)));
    case 'ORDER_DONE':
      return line('Order de diya', '');
    case 'UNPAID_BILL_PRINTED':
      return line('Bill print kiya', join(rs(d.printed_total)));
    case 'PAID':
      return line(d.by_rider_receipt === true ? 'Payment rider se mili' : 'Payment li', join(rows(d.parts).map(part => [text(part.method_name), rs(part.amount)].filter(Boolean).join(' ')).join(', '), num(d.bill_number) === null ? null : `Bill ${billNumberText({ bill_number: num(d.bill_number), bill_label: text(d.bill_label) }, '#')}`, event.counter_name));
    case 'BILL_REPRINTED': {
      const copy = num(d.copy_no);
      return line('Bill dobara print kiya', copy === null ? '' : `${COPIES[copy - 1] ?? `${copy + 1}wi`} copy`, { tone: 'warning' });
    }
    case 'REFUNDED':
      return line('Paise wapas kiye', join(rows(d.parts).map(part => [text(part.method_name), rs(part.amount)].filter(Boolean).join(' ')).join(', ') || rs(d.amount), why(d.reason)), { tone: 'danger', ...byLeave });
    case 'DELIVERY_CHARGE_CHANGED':
      return line('Delivery charge badla', join(rs(d.old_charge) && rs(d.new_charge) ? `${rs(d.old_charge)} se ${rs(d.new_charge)}` : null, why(d.reason)), { tone: 'warning' });
    case 'RIDER_HANDOVER':
      return line('Rider ko diya', join(text(d.rider_name), d.paid_before === true ? 'Pehle se paid' : rs(d.amount_due), event.counter_name));
    case 'RIDER_DELIVERED':
      return line('Delivered', join(text(d.rider_name)));
    case 'RIDER_RETURNED':
      return line('Rider wapas aaya', join(text(d.rider_name)));
    case 'RIDER_RECEIVED':
      return line('Rider se paise liye', join(text(d.rider_name), rs(d.amount), event.counter_name));
    case 'RIDER_WRITTEN_OFF':
      return line('Rider ka hisaab maaf kiya', join(text(d.rider_name), rs(d.amount), why(d.reason)), { tone: 'danger' });
    case 'RIDER_HANDOVER_CANCELLED':
      return line('Rider ko dena cancel', join(text(d.rider_name), rs(d.amount), why(d.reason)), { tone: 'danger' });
    case 'DUE_MARKED':
      return line('Due mein dala', join(rs(d.amount), text(d.customer_name)), { tone: 'warning' });
    case 'DUE_REMOVED':
      return line('Due se nikala', '');
    default:
      return line('Aur kaam', '');
  }
}

export const PAYMENT_WORDS: Record<OrderTrail['order']['payment_state'], string> = {
  UNPAID: 'Unpaid', APPROVAL_PENDING: 'Manzoori ka intezar', WITH_RIDER: 'Rider ke paas', PAID: 'Paid', CANCELLED: 'Cancel', WRITTEN_OFF: 'Maaf kiya',
};
