import type { ApprovalDevice } from '../application/push-device-port.js';
import { holdsApproverCode } from './approver.js';
import type { UserRecord } from './user.js';

/**
 * Approval-phone sessions (ADR-0014 update 2026-12-09; P1 notifications
 * design 4.5): the ONE eligibility rule. A session may be, and stay,
 * APPROVAL_PHONE only while all hold: the user is active, needs no password
 * change, is an Owner or Manager, holds an approver code now (requisition.approve
 * or, since POS-3, pos.credit.approve: approver.ts), and an active push
 * subscription bound to THIS session has the screen-lock tick.
 */
export type SessionClass = 'STANDARD' | 'APPROVAL_PHONE' | 'STATION_SCREEN';

/**
 * ADR-0023 D-02 as updated 2026-12-11 (pos-2-contract.md 5.1): a
 * STATION_SCREEN session has no idle or absolute expiry ('infinity' in the
 * database); in memory that is the largest JS date. `now >= SESSION_NEVER`
 * is always false, so every expiry comparison stays as it is.
 */
export const SESSION_NEVER = new Date(8_640_000_000_000_000);
/** The refresh cookie of a department screen: 400 days, the longest cookie life current browsers keep. */
export const STATION_REFRESH_COOKIE_MAX_AGE_SECONDS = 34_560_000;

export function isSessionNever(value: Date): boolean {
  return value.getTime() === SESSION_NEVER.getTime();
}

/** Only and always a STATION user's session is STATION_SCREEN (5.2: a mismatch is refused at every use). */
export function sessionClassMatchesRole(role: string, sessionClass: SessionClass): boolean {
  return (role === 'STATION') === (sessionClass === 'STATION_SCREEN');
}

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
    && holdsApproverCode(permissions) && device !== null;
}

/** The user-level part only (role, status, permission), for re-checks after a role or permission change. */
export function approvalPhoneUserEligible(user: Pick<UserRecord, 'active' | 'must_change_password' | 'role'>, permissions: readonly string[]): boolean {
  return user.active && !user.must_change_password && APPROVAL_PHONE_ROLES.has(user.role) && holdsApproverCode(permissions);
}
