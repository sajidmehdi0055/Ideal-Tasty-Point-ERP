import { z } from 'zod';
import { AppError } from '../../errors.js';
import type { PatchUserInput, UserRecord } from './user.js';

export type UserPatchPlan = Partial<Pick<UserRecord, 'display_name' | 'role' | 'active' | 'kitchen_location_id' | 'pos_department_id' | 'custom_role_id'>>;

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

export const stationDepartmentRequired = () =>
  new AppError(400, 'STATION_DEPARTMENT_REQUIRED', 'Choose the department this department screen shows');
/** 400 VALIDATION_ERROR (pos-2-contract.md 5.4): only a STATION user is linked to a department. */
const stationDepartmentNotAllowed = () => new z.ZodError([{
  code: 'custom', path: ['pos_department_id'], message: 'Only a department screen (STATION) is linked to a department', input: undefined,
}]);

/** ADR-0023 D-01 on create: a STATION user needs a department; any other role must not send one (null = not sent). */
export function checkStationLinkOnCreate(role: string, posDepartmentId: string | null | undefined): string | null {
  const id = posDepartmentId ?? null;
  if (role === 'STATION' && id === null) throw stationDepartmentRequired();
  if (role !== 'STATION' && id !== null) throw stationDepartmentNotAllowed();
  return id;
}

/**
 * ADR-0023 D-01 on PATCH, after planUserUpdate (same rules as the Kitchen
 * link): adds the department link change to `changes` and returns the
 * department that must be checked (a new link, or the existing one when a
 * STATION user is reactivated), or null. Changing the role away from STATION
 * clears the link (the request may omit it).
 */
export function planStationLink(before: UserRecord, patch: PatchUserInput, changes: UserPatchPlan): string | null {
  const role = changes.role ?? before.role;
  const requested = patch.pos_department_id;
  if (role !== 'STATION') {
    if (typeof requested === 'string') throw stationDepartmentNotAllowed();
    if (before.pos_department_id !== null) changes.pos_department_id = null;
    return null;
  }
  if (requested === null) throw stationDepartmentRequired();
  if (requested === undefined && before.role !== 'STATION') throw stationDepartmentRequired();
  if (requested !== undefined && requested !== before.pos_department_id) changes.pos_department_id = requested;
  if (changes.pos_department_id) return changes.pos_department_id;
  if (changes.active === true && before.pos_department_id) return before.pos_department_id;
  return null;
}

/** pos-2-contract.md 5.2: a change of role to or from STATION, or of a STATION user's department, ends every session. */
export function isStationChange(before: Pick<UserRecord, 'role'>, changes: UserPatchPlan): boolean {
  const roleChanged = changes.role !== undefined && changes.role !== before.role;
  const touchesStation = before.role === 'STATION' || changes.role === 'STATION';
  return touchesStation && (roleChanged || changes.pos_department_id !== undefined);
}

/** A person's rights start afresh: another kind of login, or another list on the same one. */
export function isRoleChange(changes: UserPatchPlan): boolean {
  return changes.role !== undefined || changes.custom_role_id !== undefined;
}

/** 400 VALIDATION_ERROR (Mahir 7.1): a `role` sent with a custom role must be its base. */
export function checkRoleMatchesBase(role: string | undefined, baseRole: string): void {
  if (role !== undefined && role !== baseRole) {
    throw new z.ZodError([{ code: 'custom', path: ['role'], message: 'The role must be the one the custom role is based on', input: undefined }]);
  }
}

/**
 * Decides what an Owner's PATCH actually changes (contract rules):
 * - an Owner may not change their own role or active flag (409 CANNOT_CHANGE_SELF);
 * - no change may leave the system without an active Owner (409 LAST_OWNER).
 * Fields sent with their current value are not changes.
 * Mahir 7.1: `patch.role` is already the base of a custom role sent with it.
 * Changing the role alone clears the custom role; the same role sent without
 * `custom_role_id` keeps it (an old screen must not silently widen a person).
 */
export function planUserUpdate(actorUserId: string, before: UserRecord, patch: PatchUserInput, activeOwnerIds: string[]): UserPatchPlan {
  const changes: UserPatchPlan = {};
  if (patch.display_name !== undefined && patch.display_name !== before.display_name) changes.display_name = patch.display_name;
  if (patch.role !== undefined && patch.role !== before.role) changes.role = patch.role;
  const customRoleId = patch.custom_role_id !== undefined ? patch.custom_role_id : changes.role !== undefined ? null : before.custom_role_id;
  if (customRoleId !== before.custom_role_id) changes.custom_role_id = customRoleId;
  if (patch.active !== undefined && patch.active !== before.active) changes.active = patch.active;
  if (before.id === actorUserId && (isRoleChange(changes) || changes.active !== undefined)) {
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
