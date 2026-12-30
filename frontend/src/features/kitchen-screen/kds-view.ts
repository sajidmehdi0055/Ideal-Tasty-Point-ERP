import { getLocalStorage, safeStorageGet, safeStorageSet } from '../../lib/safe-storage';
import { ORDER_TYPES, type OrderType } from '../pos/order-types';
import type { KdsTicket } from './types';

/**
 * Mahir slice 2.1 (docs/engineering/mahir-2.1-kds-cards-contract.md): the
 * board's filters and the "Kul items" totals. Pure helpers (no React).
 */

/** K-1: "All" and the five order types (the one list in features/pos/order-types.ts). */
export type KdsTab = 'ALL' | OrderType;
export const KDS_TABS: readonly KdsTab[] = ['ALL', ...ORDER_TYPES];

/** K-1: Classic (tall cards) or Compact; kept per device. */
export type KdsViewMode = 'classic' | 'compact';
export const KDS_VIEW_KEY = 'kds.view';

export function readViewMode(): KdsViewMode {
  const storage = getLocalStorage();
  return storage && safeStorageGet(storage, KDS_VIEW_KEY) === 'compact' ? 'compact' : 'classic';
}

export function saveViewMode(mode: KdsViewMode): void {
  const storage = getLocalStorage();
  if (storage) safeStorageSet(storage, KDS_VIEW_KEY, mode);
}

export function fitsTab(ticket: Pick<KdsTicket, 'order_type'>, tab: KdsTab): boolean {
  return tab === 'ALL' || ticket.order_type === tab;
}

/** K-1: the token box — the exact token, table name or order number (case and spaces ignored); empty = every card. */
export function fitsToken(ticket: Pick<KdsTicket, 'token_no' | 'table_name' | 'order_number'>, typed: string): boolean {
  const text = typed.trim().toLowerCase();
  if (!text) return true;
  return (
    String(ticket.token_no ?? '') === text ||
    String(ticket.order_number) === text ||
    (ticket.table_name ?? '').trim().toLowerCase() === text
  );
}

/**
 * Preparation time (item-preparation-time-contract.md R-1 to R-4): the limit a line is judged by, whether it is late
 * (still to make and its limit reached), and whether the whole card is red (every line still to make is late; without
 * its lines yet, the general limit judges the card).
 */
type CardLine = NonNullable<KdsTicket['lines']>[number];
export const lineLimit = (line: Pick<CardLine, 'prep_minutes'>, general: number): number => line.prep_minutes ?? general;
export const lineLate = (line: Pick<CardLine, 'prep_minutes' | 'status'>, minutes: number, general: number): boolean =>
  line.status === 'NEW' && minutes >= lineLimit(line, general);
export function cardLate(ticket: Pick<KdsTicket, 'status' | 'lines'>, minutes: number, general: number): boolean {
  if (ticket.status === 'CANCELLED') return false;
  if (!ticket.lines) return minutes >= general;
  const open = ticket.lines.filter(line => line.status === 'NEW');
  return open.length > 0 && open.every(line => lineLate(line, minutes, general));
}
/** R-5: the text under a line; null = nothing (a cancelled line). */
export function lineTimeText(line: Pick<CardLine, 'prep_minutes' | 'status'>, minutes: number, general: number): string | null {
  if (line.status === 'CANCELLED') return null;
  if (line.status === 'READY') return 'Tayyar';
  const limit = lineLimit(line, general);
  return minutes >= limit ? `${limit} min tha · ${minutes - limit} min upar` : `Waqt ${limit} min`;
}

export interface ItemTotal {
  key: string;
  name: string;
  name_ur: string | null;
  quantity: number;
}

/**
 * K-2: totals of what is still to make — NEW lines (quantity minus cancelled) of open tickets that are not
 * cancelled, by item and size, largest first (then by name).
 */
export function itemTotals(tickets: readonly KdsTicket[]): ItemTotal[] {
  const totals = new Map<string, ItemTotal>();
  for (const ticket of tickets) {
    if (ticket.status === 'CANCELLED') continue;
    for (const line of ticket.lines ?? []) {
      if (line.status !== 'NEW') continue;
      const left = line.quantity - (line.cancelled_quantity ?? 0);
      if (left <= 0) continue;
      const regular = line.size_name.trim().toLowerCase() === 'regular';
      const name = regular ? line.item_name : `${line.item_name} · ${line.size_name}`;
      const name_ur = line.item_name_ur ? (regular || !line.size_name_ur ? line.item_name_ur : `${line.item_name_ur} · ${line.size_name_ur}`) : null;
      const key = `${line.item_name}\u0000${regular ? '' : line.size_name}`;
      const entry = totals.get(key);
      if (entry) entry.quantity += left;
      else totals.set(key, { key, name, name_ur, quantity: left });
    }
  }
  return [...totals.values()].sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name));
}
