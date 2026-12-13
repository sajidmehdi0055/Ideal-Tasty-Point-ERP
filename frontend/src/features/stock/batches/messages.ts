import { ApiError } from '../../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { codeSuffix } from '../format';
import type { BatchRow } from './types';

/**
 * Texts of the batch screen (docs/engineering/rcp-1-prd-0-contract.md 12.6,
 * 7.3): English with the Roman Urdu label next to it for the kitchen staff
 * (the owner's own wording style, as KITCHEN_APPROVAL_HELP_URDU).
 */
export const BATCH_TEXT = {
  title: ['Batches', 'Batch entry'],
  kitchen: ['Kitchen', 'Kitchen'],
  item: ['What was made?', 'Kya bana?'],
  search: ['Search prepared items', 'Tayyar cheez dhoondein'],
  quantity: ['How many?', 'Kitni miqdar?'],
  note: ['Note (optional)', 'Note (zaroori nahi)'],
  save: ['Save batch', 'Batch save karein'],
  retry: ['Retry', 'Dobara bhejein'],
  newBatch: ['New batch', 'Naya batch'],
  send: ['Send to department', 'Department ko bhejein'],
  today: ['Today', 'Aaj'],
  reverse: ['Reverse', 'Wapas lein'],
  reason: ['Reason', 'Wajah'],
} as const satisfies Record<string, readonly [string, string]>;

const TEXT: Record<string, string> = {
  LOCATION_NOT_FOUND: 'This kitchen is not yours or no longer exists. Reload the page.',
  LOCATION_REQUIRED: 'Choose the kitchen first.',
  BATCH_LOCATION_NOT_KITCHEN: 'A batch is recorded at a kitchen — not at a store or a freezer.',
  LOCATION_INACTIVE: 'This kitchen is switched off.',
  ITEM_NOT_FOUND: 'This item no longer exists. Reload the page.',
  ITEM_INACTIVE: 'This item is switched off.',
  BATCH_ITEM_NOT_WIP: 'Only prepared (WIP) items are recorded as batches.',
  BATCH_PACK_INVALID: 'This unit is not an active pack of the item. Choose another unit.',
  APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY: 'Only the Owner or Manager can record a batch of this item (it needs approval before a kitchen gets it).',
  IDEMPOTENCY_CONFLICT: 'This entry was already sent with other figures. Tap New batch and enter it again.',
  REASON_REQUIRED: 'Write the reason (3 to 200 characters).',
  BATCH_NOT_FOUND: 'This batch no longer exists. Reload the page.',
  BATCH_IS_REVERSAL: 'A reversal cannot be reversed — enter a new batch instead.',
  BATCH_REVERSAL_DAY_PASSED: 'This batch is from an earlier day. Only the Owner or Manager can take it back now.',
  BATCH_REVERSAL_OWNER_MANAGER_ONLY: 'Only the Owner or Manager can take this batch back.',
  REVERSAL_WOULD_GO_NEGATIVE: 'Not enough left here to take this batch back. Record the correct batch first, then reverse this one.',
};

export function describeBatchError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  if (error.code === 'NETWORK_ERROR') return error.message;
  if (error.status === 401) return 'Not signed in — your session has ended. Sign in again.';
  if (error.code === 'BATCH_ALREADY_REVERSED') {
    const reversal = error.details?.reversal as BatchRow | undefined;
    return `Already reversed${reversal ? ` by ${reversal.batch_number}` : ''}. ${codeSuffix(error)}`;
  }
  const known = TEXT[error.code];
  if (known) return `${known} ${codeSuffix(error)}`;
  if (error.status === 403) return NO_PERMISSION_MESSAGE;
  if (error.code === 'VALIDATION_ERROR') {
    return error.issues?.[0] ? `${error.issues[0].message}. ${codeSuffix(error)}` : `Some values are not valid. ${codeSuffix(error)}`;
  }
  return `${error.message} ${codeSuffix(error)}`;
}
