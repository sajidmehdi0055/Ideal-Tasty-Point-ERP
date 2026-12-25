import { ApiError } from '../../../lib/api-client';
import type { CurrentUser } from '../../../lib/auth-types';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { formatRs } from '../../pos/money';
import { cleanFreeText, freeTextError } from '../../recipes/text';
import { codeSuffix, describeStockError } from '../format';
import type { StockLocation } from '../types';
import type { AdjustmentReason, AdjustmentStatus, Direction, ReasonDirection } from './types';

/**
 * Texts and small rules of the stock adjustment screens
 * (docs/engineering/mahir-4.6-adjustment-contract.md; Roman Urdu wording of
 * docs/design/mahir-4.6/*.dc.html).
 */
export const ADJUSTMENTS_PATH = '/stock/adjustments';
export const NEW_ADJUSTMENT_PATH = '/stock/adjustments/new';
export const ADJUSTMENT_REASONS_PATH = '/stock/adjustment-reasons';

export const DIRECTIONS: readonly Direction[] = ['DOWN', 'UP'];
export const DIRECTION_TEXT: Record<Direction, string> = { DOWN: '− kam', UP: '+ zyada' };
export const DIRECTION_ACTION: Record<Direction, string> = { DOWN: '− Kam karein', UP: '+ Zyada karein' };
export const REASON_DIRECTION_LABELS: Record<ReasonDirection, string> = { DOWN: 'Kam', UP: 'Zyada', BOTH: 'Dono' };
export const REASON_DIRECTIONS: readonly ReasonDirection[] = ['DOWN', 'UP', 'BOTH'];

export const STATUS_CHIP: Record<AdjustmentStatus, { label: string; tone: 'info' | 'success' | 'danger' }> = {
  POSTED: { label: 'Lag gaya', tone: 'success' },
  PENDING: { label: 'OK ka intezar', tone: 'info' },
  REJECTED: { label: 'Radd', tone: 'danger' },
};
export const STATUSES: readonly AdjustmentStatus[] = ['POSTED', 'PENDING', 'REJECTED'];

export const NOTE_MAX = 500;
export const REJECT_REASON_LIMITS = { min: 3, max: 200 };
export const MAX_LINES = 100;
export const OLD_ENTRY = 'Purani entry';

/** Contract 3: a save counts at once only for an Owner / Manager login holding `stock.adjust`; the same login decides. */
export function countsAtOnce(user: Pick<CurrentUser, 'role' | 'permissions'>): boolean {
  return user.permissions.includes('stock.adjust') && (user.role === 'OWNER' || user.role === 'MANAGER');
}

/**
 * D-5: where this login reads and writes adjustments. Kitchen = its kitchen and
 * that kitchen's freezers; Store Keeper = not a kitchen or a kitchen freezer;
 * others = every location. The server is the guard (404 LOCATION_NOT_FOUND).
 */
export function placesFor(user: Pick<CurrentUser, 'role' | 'kitchen_location'>, locations: readonly StockLocation[]): StockLocation[] {
  if (user.role === 'KITCHEN') {
    const kitchenId = user.kitchen_location?.id;
    return locations.filter(location => kitchenId !== undefined && (location.id === kitchenId || (location.location_type === 'FREEZER' && location.parent_id === kitchenId)));
  }
  if (user.role === 'STORE_KEEPER') {
    const kitchens = new Set(locations.filter(location => location.location_type === 'KITCHEN').map(location => location.id));
    return locations.filter(location => !kitchens.has(location.id) && !(location.location_type === 'FREEZER' && location.parent_id !== null && kitchens.has(location.parent_id)));
  }
  return [...locations];
}

/** The reasons offered for a new line: open ones of this direction (or both). */
export function reasonsFor(reasons: readonly AdjustmentReason[], direction: Direction): AdjustmentReason[] {
  return reasons.filter(reason => reason.active && (reason.direction === 'BOTH' || reason.direction === direction));
}

/** Note ≤ 500, required where the reason says so. */
export function noteError(note: string, reason: Pick<AdjustmentReason, 'note_required'> | null | undefined): string | null {
  return freeTextError(note, 'Note', 1, NOTE_MAX, reason?.note_required === true);
}

export function noteLabel(reason: Pick<AdjustmentReason, 'name' | 'note_required'> | null | undefined): string {
  return reason?.note_required ? `Note ("${reason.name}" par lazmi)` : 'Note (marzi)';
}

export const cleanNote = cleanFreeText;

/** "4 kg", "2 Carton (12 x 1 L)". */
export function quantityText(line: { quantity: string; unit: string }): string {
  return `${formatQuantity(line.quantity).text} ${unitLabel(line.unit)}`;
}

/** Rs only when the server sent it: absent → null (no cell text at all), null → "—", estimated → "≈". */
export function rsText(value: string | null | undefined, estimated = false): string | null {
  if (value === undefined) return null;
  if (value === null) return '—';
  return `${estimated ? '≈ ' : ''}${formatRs(value)}`;
}

const TEXT: Record<string, string> = {
  LOCATION_NOT_FOUND: 'This location is not one you can use, or it no longer exists. Choose another.',
  LOCATION_INACTIVE: 'This location is switched off. Choose another.',
  ITEM_NOT_FOUND: 'A stock item no longer exists in your branch.',
  ITEM_INACTIVE: 'A stock item on this adjustment is switched off.',
  ADJUSTMENT_REASON_CLOSED: 'A reason on this adjustment was closed (band). Choose another reason.',
  ADJUSTMENT_REASON_DIRECTION: 'A reason does not fit its line: "kam" reasons only on a kam line, "zyada" reasons only on a zyada line.',
  ADJUSTMENT_NOTE_REQUIRED: 'This reason needs a note.',
  ADJUSTMENT_PACK_INVALID: 'A unit is not an active pack of its item. Choose another unit.',
  NEGATIVE_BALANCE: 'Not enough stock: a "kam" line would take the stock below zero.',
  OPENING_REQUIRED: 'An item has no stock history at this location. Record opening stock or a receipt first.',
  ADJUSTMENT_DECIDER_NOT_MANAGER: 'Only an Owner or Manager can OK or reject a stock adjustment.',
  ADJUSTMENT_ALREADY_DECIDED: 'This adjustment was already decided by someone else. The row now shows the decision.',
  ADJUSTMENT_NOT_FOUND: 'This adjustment no longer exists, or it is not one you can see.',
  ADJUSTMENT_REASON_NAME_TAKEN: 'Is naam ki wajah pehle se hai. Doosra naam likhein.',
  ADJUSTMENT_REASON_IN_USE: 'Yeh wajah istemal ho chuki hai: naam, taraf aur note ka qaida ab nahi badal sakta. Band karein aur nayi wajah banayein.',
  ADJUSTMENT_REASON_OTHER_FIXED: '"Doosri wajah" badli ya band nahi ho sakti.',
  RESERVED_REASON: 'This reason text is reserved for the stock count. Use another.',
  IDEMPOTENCY_CONFLICT: 'This adjustment was already sent with other figures. Save again.',
};

/** `details.line_nos` of a refused create / approval (D-1, D-3), when the server names the lines. */
export function failedLineNos(error: unknown): number[] {
  // `ApiError.details` is the whole error body: `{ details: { line_nos } }`, or `line_nos` beside the code.
  const body = error instanceof ApiError ? error.details : undefined;
  const lines = (body?.details as { line_nos?: unknown } | undefined)?.line_nos ?? body?.line_nos;
  return Array.isArray(lines) ? lines.filter((value): value is number => typeof value === 'number') : [];
}

export function describeAdjustmentError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  if (error.code === 'NETWORK_ERROR') return error.message;
  const known = TEXT[error.code];
  if (known) {
    const lines = failedLineNos(error);
    return `${known}${lines.length > 0 ? ` (line ${lines.join(', ')})` : ''} ${codeSuffix(error)}`;
  }
  if (error.status === 403) return NO_PERMISSION_MESSAGE;
  if (error.code === 'VALIDATION_ERROR') return error.issues?.[0] ? `${error.issues[0].message}. ${codeSuffix(error)}` : `Some values are not valid. ${codeSuffix(error)}`;
  return describeStockError(error);
}
