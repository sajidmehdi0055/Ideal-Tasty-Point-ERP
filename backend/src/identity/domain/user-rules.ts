import { AppError } from '../../errors.js';
import type { PatchUserInput, UserRecord } from './user.js';

export type UserPatchPlan = Partial<Pick<UserRecord, 'display_name' | 'role' | 'active'>>;

/**
 * Decides what an Owner's PATCH actually changes (contract rules):
 * - an Owner may not change their own role or active flag (409 CANNOT_CHANGE_SELF);
 * - no change may leave the system without an active Owner (409 LAST_OWNER).
 * Fields sent with their current value are not changes.
 */
export function planUserUpdate(actorUserId: string, before: UserRecord, patch: PatchUserInput, activeOwnerIds: string[]): UserPatchPlan {
  const changes: UserPatchPlan = {};
  if (patch.display_name !== undefined && patch.display_name !== before.display_name) changes.display_name = patch.display_name;
  if (patch.role !== undefined && patch.role !== before.role) changes.role = patch.role;
  if (patch.active !== undefined && patch.active !== before.active) changes.active = patch.active;
  if (before.id === actorUserId && (changes.role !== undefined || changes.active !== undefined)) {
    throw new AppError(409, 'CANNOT_CHANGE_SELF', 'An Owner cannot change their own role or active status');
  }
  const wasActiveOwner = before.active && before.role === 'OWNER';
  const staysActiveOwner = (changes.active ?? before.active) && (changes.role ?? before.role) === 'OWNER';
  if (wasActiveOwner && !staysActiveOwner && !activeOwnerIds.some(id => id !== before.id)) {
    throw new AppError(409, 'LAST_OWNER', 'At least one active Owner must remain');
  }
  return changes;
}

export function earliest(a: Date, b: Date): Date {
  return a.getTime() <= b.getTime() ? a : b;
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}
