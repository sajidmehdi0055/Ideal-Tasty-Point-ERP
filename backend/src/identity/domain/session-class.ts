import type { ApprovalDevice } from '../application/push-device-port.js';
import type { UserRecord } from './user.js';

/**
 * Approval-phone sessions (ADR-0014 update 2026-12-09; P1 notifications
 * design 4.5): the ONE eligibility rule. A session may be, and stay,
 * APPROVAL_PHONE only while all hold: the user is active, needs no password
 * change, is an Owner or Manager, holds requisition.approve now, and an
 * active push subscription bound to THIS session has the screen-lock tick.
 */
export type SessionClass = 'STANDARD' | 'APPROVAL_PHONE';

export const APPROVAL_PHONE_ROLES = new Set(['OWNER', 'MANAGER']);
/** The owner's maximums (15.1); settings may lower them, the database refuses more. */
export const APPROVAL_PHONE_MAX_IDLE_HOURS = 12;
export const APPROVAL_PHONE_MAX_DAYS = 7;

export type ApprovalPhoneEndReason =
  | 'SUBSCRIPTION_DISABLED' | 'ACK_REMOVED' | 'DEVICE_MOVED' | 'ROLE_CHANGED' | 'PERMISSION_CHANGED' | 'NOT_ELIGIBLE_AT_USE';

export function approvalPhoneEligible(
  user: Pick<UserRecord, 'active' | 'must_change_password' | 'role'>, permissions: readonly string[], device: ApprovalDevice | null,
): boolean {
  return user.active && !user.must_change_password && APPROVAL_PHONE_ROLES.has(user.role)
    && permissions.includes('requisition.approve') && device !== null;
}

/** The user-level part only (role, status, permission), for re-checks after a role or permission change. */
export function approvalPhoneUserEligible(user: Pick<UserRecord, 'active' | 'must_change_password' | 'role'>, permissions: readonly string[]): boolean {
  return user.active && !user.must_change_password && APPROVAL_PHONE_ROLES.has(user.role) && permissions.includes('requisition.approve');
}
