import { ApiError } from '../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatDate, formatTime } from '../../lib/format';
import { ROLE_LABELS, type Role } from '../../lib/auth-types';
import { codeSuffix } from '../stock/format';
import type { RecipeTarget, RecipeVersionStatus, RecipeVersionSummary } from './types';

/** Messages of the recipe screens (contract 8.9, 12.2, 12.4). */
const TEXT: Record<string, string> = {
  RECIPE_TARGET_NOT_FOUND: 'This menu size or add-on no longer exists in your branch (a deal has no recipe of its own).',
  RECIPE_VERSION_NOT_FOUND: 'This recipe change no longer exists in your branch.',
  RECIPE_CHANGED: 'Someone changed this recipe meanwhile.',
  RECIPE_CHANGE_PENDING: 'A change of this recipe is already waiting for the Owner.',
  RECIPE_UNCHANGED: 'Nothing changed — the lines are the same as the recipe in force.',
  RECIPE_ITEM_INACTIVE: 'A stock item on a line is switched off. Choose an active item.',
  RECIPE_PACK_INVALID: 'A unit on a line is not an active pack of that item. Choose the base unit or another pack.',
  ITEM_NOT_FOUND: 'A stock item on a line no longer exists in your branch.',
  DUPLICATE_RECIPE_ITEM: 'The same stock item is on two lines — combine them into one line.',
  CHANGE_NOTE_REQUIRED: 'Write the reason for the change (3 to 300 characters).',
  RECIPE_DECIDER_NOT_OWNER: 'Only an active Owner of the branch approves or rejects recipe changes.',
  NOT_YOUR_CHANGE: 'Only the person who proposed this change can withdraw it.',
  ALREADY_DECIDED: 'This change was already decided.',
  IDEMPOTENCY_CONFLICT: 'This save was already sent with other lines. Reload the recipe and save again.',
  // Mahir 5.3 batch recipes (mahir-5.3-batch-recipe-contract.md 3).
  BATCH_ITEM_NOT_WIP: 'A batch recipe is only for a WIP / semi-finished item.',
  ITEM_INACTIVE: 'This WIP item is switched off, so its batch recipe cannot change.',
  RECIPE_CYCLE: 'A line uses this batch item itself (directly or through another batch recipe) — a recipe cannot contain itself.',
  // Mahir 5.2 recipe groups (mahir-5.2-recipe-tools-contract.md 3).
  RECIPE_GROUP_NOT_FOUND: 'This recipe group no longer exists in your branch. Reload the page.',
  RECIPE_GROUP_INACTIVE: 'This recipe group is switched off, so it cannot be given to a recipe. Choose another.',
  DUPLICATE_RECIPE_GROUP_NAME: 'A recipe group with this name already exists in this branch.',
};

export function describeRecipeError(error: unknown, batch = false): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  if (error.code === 'NETWORK_ERROR') return error.message;
  if (error.status === 401) return 'Not signed in — your session has ended. Sign in again.';
  const known = batch && error.code === 'RECIPE_TARGET_NOT_FOUND' ? 'This WIP item no longer exists in your branch.' : TEXT[error.code];
  if (known) return `${known} ${codeSuffix(error)}`;
  if (error.status === 403) return NO_PERMISSION_MESSAGE;
  if (error.code === 'VALIDATION_ERROR') {
    return error.issues?.[0] ? `${error.issues[0].message}. ${codeSuffix(error)}` : `Some values are not valid. ${codeSuffix(error)}`;
  }
  if (error.status === 404) return `This record no longer exists — reload the page. ${codeSuffix(error)}`;
  return `${error.message} ${codeSuffix(error)}`;
}

/** "Tikka Pizza · Large"; a batch recipe: "Biryani rice · Batch recipe" (Mahir 5.3). */
export function targetTitle(target: RecipeTarget): string {
  return `${target.item_name} · ${target.kind === 'BATCH' ? 'Batch recipe' : target.name}`;
}

/** Where the editor of a target lives. */
export function editorPath(target: Pick<RecipeTarget, 'kind' | 'id'>): string {
  return `${target.kind === 'BATCH' ? '/stock/batch-recipes' : '/stock/recipes'}/${encodeURIComponent(target.id)}`;
}

export function roleLabel(role: string): string {
  return ROLE_LABELS[role as Role] ?? role;
}

export const STATUS_LABELS: Record<RecipeVersionStatus, string> = {
  PENDING: 'Waiting approval',
  ACTIVE: 'In force',
  REPLACED: 'Replaced',
  REJECTED: 'Rejected',
  WITHDRAWN: 'Withdrawn',
};

export const STATUS_TONES: Record<RecipeVersionStatus, 'neutral' | 'info' | 'success' | 'warning' | 'danger'> = {
  PENDING: 'warning',
  ACTIVE: 'success',
  REPLACED: 'neutral',
  REJECTED: 'danger',
  WITHDRAWN: 'neutral',
};

/** "Already approved by Owner Two at 10:42" (12.4, from `409 ALREADY_DECIDED`'s `version`). */
export function alreadyDecidedText(version: RecipeVersionSummary | undefined): string {
  if (!version) return 'This change was already decided.';
  const by = version.decided_by_name ? ` by ${version.decided_by_name}` : '';
  const at = version.decided_at ? ` at ${formatTime(version.decided_at)}` : '';
  if (version.status === 'ACTIVE' || version.status === 'REPLACED') return `Already approved${by}${at}`;
  if (version.status === 'REJECTED') return `Already rejected${by}${at}`;
  if (version.status === 'WITHDRAWN') return `Already withdrawn${by}${at}`;
  return 'This change is still waiting.';
}

/** "v3 since 04 Dec 2026, by Owner" */
export function sinceText(versionNo: number, effectiveFrom: string | null, role: string): string {
  return `v${versionNo}${effectiveFrom ? ` since ${formatDate(effectiveFrom)}` : ''}, by ${roleLabel(role)}`;
}

/** "2 h ago" style age in minutes / hours / days. */
export function ageText(iso: string, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (Number.isNaN(minutes)) return '';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** POS-6 7.1: why a Ready line deducted nothing ("Sold without recipe"). */
export const SOLD_KIND_LABELS: Record<'NO_RECIPE' | 'NO_LOCATION', string> = {
  NO_RECIPE: 'No recipe',
  NO_LOCATION: 'Department not linked',
};
