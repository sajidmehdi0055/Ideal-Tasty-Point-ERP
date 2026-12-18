import { ApiError } from '../../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { codeSuffix } from '../format';
import type { Reason, WastageKind, WastageRow } from './types';

/**
 * Texts of the wastage screen (docs/engineering/mahir-5.5-wastage-contract.md
 * 1, 5; design docs/design/mahir-5/Wastage.dc.html): the Roman Urdu labels of
 * the approved design, with English beside them where the screen has room
 * (as BATCH_TEXT).
 */
export const WASTAGE_TEXT = {
  title: ['Wastage', 'Wastage likhein'],
  location: ['Location', 'Jagah'],
  quantity: ['Quantity', 'Miqdar'],
  reason: ['Reason', 'Wajah'],
  note: ['Note', 'Note'],
  send: ['Send for approval', 'Manzoori ke liye bhejo'],
  sendApprove: ['Save and approve', 'Likho aur manzoor karo'],
} as const satisfies Record<string, readonly [string, string]>;

export const KIND_LABELS: Record<WastageKind, string> = {
  RAW: 'Kacha maal',
  WIP: 'Tayyar cheez (batch)',
  FOOD: 'Food item (bana khana)',
};

/** The short form of the list's "Qism" column (design). */
export const KIND_SHORT: Record<WastageKind, string> = { RAW: 'Kacha', WIP: 'Batch', FOOD: 'Food' };

export const REASON_LABELS: Record<Reason, string> = {
  SPOILED: 'Kharab ho gaya',
  DROPPED: 'Gir gaya',
  EXPIRED: 'Expiry guzar gayi',
  BURNT: 'Jal gaya',
  OTHER: 'Doosri',
};

/** The short form of the list and the "Sab se zyada wajah" card (design). */
export const REASON_SHORT: Record<Reason, string> = { SPOILED: 'Kharab', DROPPED: 'Gir gaya', EXPIRED: 'Expiry', BURNT: 'Jal gaya', OTHER: 'Doosri' };

export const REASONS: readonly Reason[] = ['SPOILED', 'DROPPED', 'EXPIRED', 'BURNT', 'OTHER'];
export const KINDS: readonly WastageKind[] = ['RAW', 'WIP', 'FOOD'];

export const STATUS_CHIP: Record<WastageRow['status'], { label: string; tone: 'warning' | 'success' | 'danger' | 'neutral' }> = {
  PENDING: { label: 'Baqi', tone: 'warning' },
  APPROVED: { label: 'Manzoor', tone: 'success' },
  REJECTED: { label: 'Rad', tone: 'danger' },
  SPARE: { label: 'POS-5', tone: 'neutral' },
};

export const NOTE_MAX = 200;
export const DECISION_NOTE_MIN = 3;
export const FOOD_MAX_PLATES = 1000;

const TEXT: Record<string, string> = {
  LOCATION_REQUIRED: 'Choose the location first.',
  LOCATION_NOT_FOUND: 'This location is not one you can use, or it no longer exists. Choose another.',
  LOCATION_INACTIVE: 'This location is switched off. Choose another.',
  WASTAGE_LOCATION_INVALID: 'Food wastage is written at a kitchen. Choose a kitchen.',
  ITEM_NOT_FOUND: 'This stock item no longer exists in your branch.',
  ITEM_INACTIVE: 'This stock item is switched off.',
  WASTAGE_ITEM_KIND: 'Tayyar cheez is a WIP (batch) item; Kacha maal is any other stock item. Choose the right kind.',
  WASTAGE_SIZE_NOT_FOUND: 'This menu size no longer exists in your branch (a deal is wasted as its item sizes).',
  WASTAGE_NO_RECIPE: 'This size has no recipe in force for this order type, so nothing can be taken out of stock.',
  BATCH_PACK_INVALID: 'This unit is not an active pack of the item. Choose another unit.',
  WASTAGE_NOTE_REQUIRED: 'Write a note (required for "Doosri", and to reject: 3 to 200 characters).',
  WASTAGE_DECIDER_NOT_MANAGER: 'Only an Owner or Manager approves or rejects wastage.',
  WASTAGE_NOT_PENDING: 'This wastage was already decided by someone else. The row now shows the decision.',
  WASTAGE_COUNT_OPEN: 'A stock count of this item at this place is still open. Approve this wastage after the count is finalised or cancelled.',
  WASTAGE_NOT_FOUND: 'This wastage entry no longer exists, or it is not one you can see.',
  WASTAGE_EXPORT_TOO_LARGE: 'Too many rows for one file (at most 5,000). Choose a shorter date range or more filters.',
  IDEMPOTENCY_CONFLICT: 'This entry was already sent with other figures. Start a new entry.',
};

export function describeWastageError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  if (error.code === 'NETWORK_ERROR') return error.message;
  if (error.status === 401) return 'Not signed in — your session has ended. Sign in again.';
  const known = TEXT[error.code];
  if (known) return `${known} ${codeSuffix(error)}`;
  if (error.status === 403) return NO_PERMISSION_MESSAGE;
  if (error.code === 'VALIDATION_ERROR') {
    return error.issues?.[0] ? `${error.issues[0].message}. ${codeSuffix(error)}` : `Some values are not valid. ${codeSuffix(error)}`;
  }
  if (error.status === 404) return `This record no longer exists — reload the page. ${codeSuffix(error)}`;
  return `${error.message} ${codeSuffix(error)}`;
}

/** "Chicken Biryani · Full", "Chicken", or the spare's size. */
export function thingName(row: Pick<WastageRow, 'item' | 'size'>): string {
  if (row.size) return `${row.size.item_name} · ${row.size.size_name}`;
  return row.item?.name ?? '—';
}
