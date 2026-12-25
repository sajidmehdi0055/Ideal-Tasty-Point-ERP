import type { BadgeTone } from '../../../design-system/components';
import { addDays, formatTime, karachiDayKey, karachiToday } from '../../../lib/format';
import { cleanFreeText, REFUSED_CHARACTERS, textLength } from '../../recipes/text';
import { clock, dayMonth } from '../reports/sales-format';
import { KARACHI_OFFSET } from '../time-range';
import type { ComplaintCategory, ComplaintEvent, ComplaintPriority, ComplaintRow, ComplaintStatus, ReceivedVia } from './types';

/** Texts of Mahir 9.1, exactly as in the approved boards (docs/design/mahir-9.1/*.dc.html). */
export const STATUS: Record<ComplaintStatus | 'OVERDUE', { label: string; tone: BadgeTone }> = {
  OPEN: { label: 'Khuli', tone: 'warning' },
  IN_PROGRESS: { label: 'Kaam ho raha hai', tone: 'info' },
  OVERDUE: { label: 'Waqt guzar gaya', tone: 'danger' },
  RESOLVED: { label: 'Hal ho gayi', tone: 'success' },
  CLOSED: { label: 'Band', tone: 'neutral' },
  CANCELLED: { label: 'Mansookh', tone: 'neutral' },
};
/** R-5: a late complaint shows "Waqt guzar gaya" in place of its status. */
export const statusOf = (row: Pick<ComplaintRow, 'status' | 'overdue'>) => STATUS[row.overdue ? 'OVERDUE' : row.status];

export const PRIORITY: Record<ComplaintPriority, { label: string; tone: BadgeTone }> = {
  MEDIUM: { label: 'Darmiyani', tone: 'warning' },
  LOW: { label: 'Kam', tone: 'neutral' },
  HIGH: { label: 'Zyada', tone: 'danger' },
  CRITICAL: { label: 'Bohat zyada', tone: 'danger' },
};
export const CATEGORY: Record<ComplaintCategory, string> = {
  WRONG_ITEM: 'Ghalat / kam item',
  FOOD_QUALITY: 'Khane ka mayar',
  LATE_DELIVERY: 'Dair se delivery',
  STAFF_BEHAVIOUR: 'Staff ka rawaiya',
  BILLING: 'Bill ka masla',
  HYGIENE: 'Safai',
  PACKING: 'Packing',
  OTHER: 'Doosra',
};
export const RECEIVED_VIA: Record<ReceivedVia, { label: string; told: string }> = {
  PHONE: { label: 'Phone', told: 'phone par batayi' },
  IN_PERSON: { label: 'Khud aaye', told: 'khud aa kar batayi' },
  WHATSAPP: { label: 'WhatsApp', told: 'WhatsApp par batayi' },
  RIDER: { label: 'Rider ke zariye', told: 'rider ke zariye batayi' },
};
export const NOBODY = 'Abhi koi nahi';

/** The options of a select, in the order of the design. */
export const optionsOf = <K extends string>(labels: Record<K, string | { label: string }>) =>
  (Object.entries(labels) as [K, string | { label: string }][]).map(([value, entry]) => ({ value, label: typeof entry === 'string' ? entry : entry.label }));

// --- Days and times (Asia/Karachi) ----------------------------------------------------------------------------

/** "Aaj 9:00 PM", tomorrow "Kal 2:00 PM", else "24 Dec 2:00 PM" ("Kal" is never yesterday, so it has one meaning). */
export function whenText(iso: string, now: Date = new Date()): string {
  const day = karachiDayKey(iso);
  const today = karachiToday(now);
  if (day === today) return `Aaj ${clock(iso)}`;
  if (day === addDays(today, 1)) return `Kal ${clock(iso)}`;
  return `${dayMonth(iso)}${day.slice(0, 4) === today.slice(0, 4) ? '' : ` ${day.slice(0, 4)}`} ${clock(iso)}`;
}
/** Inside a sentence: "aaj 7:12 PM". */
export const whenInText = (iso: string) => whenText(iso).replace(/^(Aaj|Kal)/, word => word.toLowerCase());

/** The value of a `datetime-local` field, and back to an instant. */
export const localOf = (iso: string | null) => (iso ? `${karachiDayKey(iso)}T${formatTime(iso)}` : '');
export const instantOf = (local: string) => `${local}:00${KARACHI_OFFSET}`;

// --- Text -----------------------------------------------------------------------------------------------------

export const NOTE_MAX = 1000;
export const TEXTAREA =
  'w-full resize-y rounded-control border border-line-strong bg-canvas px-3 py-2 text-[13px] text-ink outline-none transition-colors focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:bg-canvas-muted';

/** What is sent: line breaks become spaces (contract 3), trimmed; empty is left out. */
export const cleanText = (raw: string): string | undefined => cleanFreeText(raw.replace(/[\r\n\t\u2028\u2029]+/g, ' ')) || undefined;
export function textError(raw: string, min: number, max: number, required = false): string | undefined {
  const text = cleanText(raw);
  if (text === undefined) return required ? `Yeh likhna zaroori hai (${min} se ${max} haroof).` : undefined;
  if (REFUSED_CHARACTERS.test(text)) return 'Is mein koi chhupa hua ya khaas nishan hai; dobara likhein.';
  const length = textLength(text);
  return length < min || length > max ? `${min} se ${max} haroof likhein.` : undefined;
}

/** "1 x Zinger burger", "2 x Pizza (Large)". */
export const itemText = (line: { quantity: number; item_name: string; size_name: string }) =>
  `${line.quantity} x ${line.item_name}${line.size_name !== 'Regular' ? ` (${line.size_name})` : ''}`;

/** A history line after its time: the first one is the writing, the others the note and what changed since `before`. */
export function eventText(event: ComplaintEvent, before: ComplaintEvent | undefined): string {
  if (!before) return `${event.by_name} ne darj ki${event.assigned_to_name ? ` · Zimmedar: ${event.assigned_to_name}` : ''}`;
  const reopened = event.status === 'IN_PROGRESS' && before.status !== 'OPEN';
  const changes = [
    event.status !== before.status ? (reopened ? 'Dobara kholi' : STATUS[event.status].label) : null,
    event.assigned_to_name !== before.assigned_to_name ? `Zimmedar: ${event.assigned_to_name ?? NOBODY}` : null,
    event.due_at !== before.due_at ? `Kab tak: ${event.due_at ? whenText(event.due_at) : '—'}` : null,
    event.priority !== before.priority ? `Ahmiyat: ${PRIORITY[event.priority].label}` : null,
  ];
  return `${event.by_name}: ${[event.note ? `"${event.note}"` : null, ...changes].filter(Boolean).join(' · ')}`;
}
