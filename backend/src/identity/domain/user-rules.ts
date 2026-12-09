import { AppError } from '../../errors.js';
import type { PatchUserInput, UserRecord } from './user.js';

export type UserPatchPlan = Partial<Pick<UserRecord, 'display_name' | 'role' | 'active' | 'kitchen_location_id'>>;

export const kitchenLocationRequired = () =>
  new AppError(400, 'KITCHEN_LOCATION_REQUIRED', 'Choose the kitchen this Kitchen user works in');
export const kitchenLocationNotAllowed = () =>
  new AppError(400, 'KITCHEN_LOCATION_NOT_ALLOWED', 'Only a Kitchen user is linked to a kitchen');

/**
 * ADR-0019 D-02 on create: a Kitchen user needs a kitchen; any other role
 * must not send one (null counts as not sent).
 */
export function checkKitchenLinkOnCreate(role: string, kitchenLocationId: string | null | undefined): string | null {
  const id = kitchenLocationId ?? null;
  if (role === 'KITCHEN' && id === null) throw kitchenLocationRequired();
  if (role !== 'KITCHEN' && id !== null) throw kitchenLocationNotAllowed();
  return id;
}

/**
 * ADR-0019 D-02 on PATCH, after planUserUpdate: adds the kitchen link change to
 * `changes` and returns the location that must be checked (a new link, or the
 * existing one when a Kitchen user is reactivated), or null.
 * - becoming (or staying) KITCHEN: a new role needs a kitchen; null is refused;
 * - any other role: sending a kitchen is refused; an existing link is cleared.
 */
export function planKitchenLink(before: UserRecord, patch: PatchUserInput, changes: UserPatchPlan): string | null {
  const role = changes.role ?? before.role;
  const requested = patch.kitchen_location_id;
  if (role !== 'KITCHEN') {
    if (typeof requested === 'string') throw kitchenLocationNotAllowed();
    if (before.kitchen_location_id !== null) changes.kitchen_location_id = null;
    return null;
  }
  if (requested === null) throw kitchenLocationRequired();
  if (requested === undefined && before.role !== 'KITCHEN') throw kitchenLocationRequired();
  if (requested !== undefined && requested !== before.kitchen_location_id) changes.kitchen_location_id = requested;
  if (changes.kitchen_location_id) return changes.kitchen_location_id;
  // Reactivating a Kitchen user: their kitchen must still be active.
  if (changes.active === true && before.kitchen_location_id) return before.kitchen_location_id;
  return null;
}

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
