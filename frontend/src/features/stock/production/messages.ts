import { ApiError } from '../../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { codeSuffix } from '../format';
import type { ProductionDetail, ProductionMode } from './types';

/**
 * Texts of the Production screen (docs/engineering/mahir-5.4-production-contract.md 5;
 * design docs/design/mahir-5/Production.dc.html): English with the Roman Urdu
 * label next to it, as the PRD-0 batch screen did.
 */
export const PRODUCTION_TEXT = {
  title: ['Production', 'Production'],
  newProduction: ['+ New production', '+ Nayi production'],
  location: ['Location', 'Jagah'],
  output: ['Prepared item', 'Tayyar cheez'],
  make: ['How much to make', 'Kitna banana hai'],
  outputs: ['What was made', 'Kya bana'],
  actualOutput: ['Actual output', 'Asal output'],
  share: ['Cost %', 'Kharcha %'],
  addOutput: ['+ another item', '+ aur cheez'],
  inputs: ['Raw material', 'Kacha maal'],
  planned: ['As per recipe', 'Recipe ke hisaab se'],
  actual: ['Actually used (editable)', 'Asal laga (badal sakte hain)'],
  stockNow: ['Stock now', 'Stock abhi'],
  addInput: ['+ item', '+ cheez'],
  note: ['Note (optional)', 'Note (zaroori nahi)'],
  saveDraft: ['Save draft', 'Draft save karein'],
  finalize: ['Finalize', 'Finalize'],
  cancelDraft: ['Cancel draft', 'Draft khatam karein'],
  retry: ['Retry', 'Dobara bhejein'],
  send: ['Send to department', 'Department ko bhejein'],
  today: ['Today', 'Aaj'],
  reverse: ['Reverse', 'Wapas lein'],
  reason: ['Reason', 'Wajah'],
} as const satisfies Record<string, readonly [string, string]>;

/** Mode toggle with its help text (design). */
export const MODE_TEXT: Record<ProductionMode, { label: string; help: string }> = {
  RECIPE: {
    label: 'Recipe se',
    help: 'Batch recipe se saamaan bhar jayega; "Kitna banana hai" ke hisaab se kam / zyada. Asal miqdar badal sakte hain.',
  },
  MANUAL: {
    label: 'Manual',
    help: 'Poori list khali; kitchen khud likhe kya kya kitna dala (jaise chicken kaat kar boneless + haddi).',
  },
};

export const MODE_SHORT: Record<ProductionMode | 'OLD', string> = { RECIPE: 'Recipe', MANUAL: 'Manual', OLD: 'Batch (old)' };

const TEXT: Record<string, string> = {
  LOCATION_NOT_FOUND: 'This location is not yours or no longer exists. Reload the page.',
  LOCATION_REQUIRED: 'Choose the location (Jagah) first.',
  PRODUCTION_LOCATION_INVALID: 'Production is recorded at a store or a kitchen — not at a freezer.',
  LOCATION_INACTIVE: 'This location is switched off.',
  ITEM_NOT_FOUND: 'This item no longer exists. Reload the page.',
  ITEM_INACTIVE: 'An item of this production is switched off.',
  BATCH_ITEM_NOT_WIP: 'Recipe production is for a prepared (WIP) item.',
  PRODUCTION_OUTPUT_TYPE_INVALID: 'Manual production makes a raw or prepared (WIP) item.',
  PRODUCTION_NO_RECIPE: 'This item has no batch recipe in force. Use Manual, or approve its batch recipe first.',
  PRODUCTION_RECIPE_NOT_IN_FORCE: 'The batch recipe changed meanwhile. Start the production again.',
  PRODUCTION_RECIPE_LINES_MISMATCH: 'The recipe lines do not match the recipe. Start the production again.',
  PRODUCTION_INPUT_IS_OUTPUT: 'An item that is made cannot also be an input.',
  DUPLICATE_PRODUCTION_ITEM: 'An item is listed twice. Keep each item once.',
  PRODUCTION_SHARES_NOT_100: 'The cost shares must total exactly 100% (kul 100% hona zaroori).',
  PRODUCTION_OUTPUT_REQUIRED: 'Write how much was actually made for every item.',
  PRODUCTION_INPUT_REQUIRED: 'At least one input must be used (above 0).',
  PRODUCTION_OUTPUT_FIXED: 'The first item made cannot be changed after the first save.',
  PRODUCTION_NOT_DRAFT: 'This production is no longer a draft. Reload it.',
  PRODUCTION_NOT_FINALIZED: 'Only a finalized production can be reversed.',
  BATCH_PACK_INVALID: 'This unit is not an active pack of the item. Choose another unit.',
  APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY: 'Only the Owner or Manager can finalize this at a kitchen (an item needs kitchen approval).',
  IDEMPOTENCY_CONFLICT: 'This entry was already sent with other figures. Check the form and send it again.',
  REASON_REQUIRED: 'Write the reason (3 to 200 characters).',
  BATCH_NOT_FOUND: 'This production no longer exists. Reload the page.',
  BATCH_IS_REVERSAL: 'A reversal cannot be reversed — enter a new production instead.',
  BATCH_REVERSAL_DAY_PASSED: 'This production is from an earlier day. Only the Owner or Manager can take it back now.',
  BATCH_REVERSAL_OWNER_MANAGER_ONLY: 'Only the Owner or Manager can take this production back.',
  REVERSAL_WOULD_GO_NEGATIVE: 'Not enough left here to take this production back. Record the correct production first, then reverse this one.',
  PRODUCTION_CHANGED: 'Someone changed this draft first. The current draft is shown — check it and save again.',
};

export function describeProductionError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  if (error.code === 'NETWORK_ERROR') return error.message;
  if (error.status === 401) return 'Not signed in — your session has ended. Sign in again.';
  if (error.code === 'BATCH_ALREADY_REVERSED') {
    const reversal = error.details?.reversal as { batch_number?: string } | undefined;
    return `Already reversed${reversal?.batch_number ? ` by ${reversal.batch_number}` : ''}. ${codeSuffix(error)}`;
  }
  const known = TEXT[error.code];
  if (known) return `${known} ${codeSuffix(error)}`;
  if (error.status === 403) return NO_PERMISSION_MESSAGE;
  if (error.code === 'VALIDATION_ERROR') {
    return error.issues?.[0] ? `${error.issues[0].message}. ${codeSuffix(error)}` : `Some values are not valid. ${codeSuffix(error)}`;
  }
  return `${error.message} ${codeSuffix(error)}`;
}

/** 409 PRODUCTION_CHANGED carries `{ current: ProductionDetail }`. */
export function currentOfConflict(error: unknown): ProductionDetail | null {
  if (!(error instanceof ApiError) || error.code !== 'PRODUCTION_CHANGED') return null;
  const current = error.details?.current;
  return current && typeof current === 'object' ? (current as ProductionDetail) : null;
}
