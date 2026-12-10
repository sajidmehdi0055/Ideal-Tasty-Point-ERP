/**
 * What Identity needs from the Notifications module's push devices (P1
 * notifications design 4.5, 3.2), through a port: Identity never reads the
 * notification tables itself. Every call takes the caller's database client,
 * so it runs in the caller's transaction.
 */
export interface Queryable {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }>;
}

export interface ApprovalDevice { subscriptionId: string; deviceLabel: string | null }
export interface SessionDevice { deviceLabel: string | null; lockScreenAck: boolean }

/** Why a subscription is disabled (push_subscription.disabled_reason). */
export type DeviceDisableReason =
  | 'USER_TURNED_OFF' | 'LOGGED_OUT' | 'REPLACED' | 'GONE' | 'USER_DEACTIVATED' | 'SESSIONS_REVOKED' | 'PASSWORD_RESET' | 'TOO_MANY_FAILURES';

export interface PushDevicePort {
  /** The active subscription bound to this session WITH the screen-lock tick (4.5 condition 3), or null. */
  approvalDeviceOf(db: Queryable, sessionId: string): Promise<ApprovalDevice | null>;
  /** Active subscription per session (any tick), for the Owner's "Devices and logins". */
  devicesOf(db: Queryable, sessionIds: string[]): Promise<Map<string, SessionDevice>>;
  /** Disables the active subscriptions bound to these sessions. */
  disableForSessions(db: Queryable, sessionIds: string[], reason: DeviceDisableReason): Promise<number>;
  /** Disables every active subscription of the user. */
  disableForUser(db: Queryable, userId: string, reason: DeviceDisableReason): Promise<number>;
}
