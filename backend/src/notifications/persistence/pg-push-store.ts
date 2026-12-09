import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { endApprovalPhoneSql, type StandardLifetimes } from '../../identity/persistence/approval-phone-sql.js';
import type { ApprovalPhoneEndReason } from '../../identity/domain/session-class.js';
import { withTransaction } from '../../inventory/persistence/transaction.js';

/**
 * Push subscriptions, deliveries and their state (P1 notifications design
 * 3.2, 4.5). Disabling a subscription, removing its screen-lock tick or
 * moving it to a newer login ends the approval-phone class of its session in
 * the SAME transaction (through Identity's SQL, the 4.5 port).
 */
export type DisableReason =
  | 'USER_TURNED_OFF' | 'LOGGED_OUT' | 'REPLACED' | 'GONE' | 'USER_DEACTIVATED' | 'SESSIONS_REVOKED' | 'PASSWORD_RESET' | 'TOO_MANY_FAILURES';

export interface SubscriptionRow {
  id: string;
  user_id: string;
  session_id: string;
  endpoint: string;
  p256dh: string;
  auth_secret: string;
  device_label: string | null;
  user_agent: string | null;
  lock_screen_ack_at: Date | null;
  created_at: Date;
  last_success_at: Date | null;
  failure_count: number;
  disabled_at: Date | null;
}

export interface Caller { userId: string; sessionId: string }

export interface SubscribeInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  deviceLabel: string | null;
  userAgent: string | null;
  /** The screen-lock tick; only kept for a caller who can approve demands. */
  lockScreenAck: boolean | undefined;
}

const COLUMNS = `id, user_id, session_id, endpoint, p256dh, auth_secret, device_label, user_agent, lock_screen_ack_at, created_at,
  last_success_at, failure_count, disabled_at`;

export class PgPushStore {
  constructor(private readonly pool: Pool, private readonly standard: StandardLifetimes) {}

  private endApprovalPhone(client: PoolClient, sessionId: string, reason: ApprovalPhoneEndReason): Promise<boolean> {
    return endApprovalPhoneSql(client, sessionId, reason, new Date(), this.standard);
  }

  /** Disables one active subscription and ends its session's approval-phone class (4.5 "Falling back"). */
  async disableIn(client: PoolClient, subscriptionId: string, reason: DisableReason): Promise<boolean> {
    const result = await client.query<{ session_id: string }>(
      `UPDATE push_subscription SET disabled_at = clock_timestamp(), disabled_reason = $2
       WHERE id = $1 AND disabled_at IS NULL RETURNING session_id`,
      [subscriptionId, reason],
    );
    const row = result.rows[0];
    if (!row) return false;
    await this.endApprovalPhone(client, row.session_id, 'SUBSCRIPTION_DISABLED');
    return true;
  }

  /**
   * POST …/push/subscriptions (8.3). One active owner per endpoint: an
   * endpoint active for another user is disabled (REPLACED) first; the same
   * user's endpoint is renewed in place and bound to the current login (a
   * class on the old login ends: DEVICE_MOVED).
   */
  async subscribe(caller: Caller, input: SubscribeInput): Promise<{ row: SubscriptionRow; created: boolean }> {
    return withTransaction(this.pool, async (client) => {
      const existing = await client.query<SubscriptionRow>(
        `SELECT ${COLUMNS} FROM push_subscription WHERE endpoint = $1 AND disabled_at IS NULL FOR UPDATE`, [input.endpoint],
      );
      const current = existing.rows[0];
      if (current && current.user_id === caller.userId && current.p256dh === input.p256dh && current.auth_secret === input.auth) {
        if (current.session_id !== caller.sessionId) await this.endApprovalPhone(client, current.session_id, 'DEVICE_MOVED');
        const ack = input.lockScreenAck === undefined ? current.lock_screen_ack_at : input.lockScreenAck ? (current.lock_screen_ack_at ?? new Date()) : null;
        if (ack === null && current.lock_screen_ack_at !== null && current.session_id === caller.sessionId) {
          await this.endApprovalPhone(client, current.session_id, 'ACK_REMOVED');
        }
        const updated = await client.query<SubscriptionRow>(
          `UPDATE push_subscription SET session_id = $2, device_label = coalesce($3, device_label), user_agent = coalesce($4, user_agent),
             lock_screen_ack_at = $5, failure_count = 0
           WHERE id = $1 RETURNING ${COLUMNS}`,
          [current.id, caller.sessionId, input.deviceLabel, input.userAgent, ack],
        );
        return { row: updated.rows[0]!, created: false };
      }
      // Another user's (or changed keys): the old row stops, so a shared device only alerts the person logged in last.
      if (current) await this.disableIn(client, current.id, 'REPLACED');
      const inserted = await client.query<SubscriptionRow>(
        `INSERT INTO push_subscription (id, user_id, session_id, endpoint, p256dh, auth_secret, device_label, user_agent, lock_screen_ack_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLUMNS}`,
        [randomUUID(), caller.userId, caller.sessionId, input.endpoint, input.p256dh, input.auth, input.deviceLabel, input.userAgent,
          input.lockScreenAck ? new Date() : null],
      );
      return { row: inserted.rows[0]!, created: true };
    });
  }

  /** The screen-lock tick of a subscription of mine bound to my current login; clearing it ends the approval phone. */
  async setLockScreenAck(caller: Caller, id: string, ack: boolean): Promise<SubscriptionRow | null> {
    return withTransaction(this.pool, async (client) => {
      const found = await client.query<SubscriptionRow>(
        `SELECT ${COLUMNS} FROM push_subscription
         WHERE id = $1 AND user_id = $2 AND session_id = $3 AND disabled_at IS NULL FOR UPDATE`,
        [id, caller.userId, caller.sessionId],
      );
      const current = found.rows[0];
      if (!current) return null;
      if (!ack && current.lock_screen_ack_at !== null) await this.endApprovalPhone(client, current.session_id, 'ACK_REMOVED');
      const updated = await client.query<SubscriptionRow>(
        `UPDATE push_subscription SET lock_screen_ack_at = $2 WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, ack ? (current.lock_screen_ack_at ?? new Date()) : null],
      );
      return updated.rows[0] ?? null;
    });
  }

  async listActive(userId: string): Promise<SubscriptionRow[]> {
    const result = await this.pool.query<SubscriptionRow>(
      `SELECT ${COLUMNS} FROM push_subscription WHERE user_id = $1 AND disabled_at IS NULL ORDER BY created_at DESC`, [userId],
    );
    return result.rows;
  }

  /** Turn off one of my devices (USER_TURNED_OFF), or the logout flow's LOGGED_OUT. */
  async disableMine(userId: string, id: string, reason: 'USER_TURNED_OFF' | 'LOGGED_OUT'): Promise<boolean> {
    return withTransaction(this.pool, async (client) => {
      const owned = await client.query('SELECT 1 FROM push_subscription WHERE id = $1 AND user_id = $2 AND disabled_at IS NULL FOR UPDATE', [id, userId]);
      if ((owned.rowCount ?? 0) === 0) return false;
      return this.disableIn(client, id, reason);
    });
  }
}

/**
 * Queues one push per active device of the recipient for a new notification
 * version (design 3.2), in the worker's transaction: not before
 * now + PUSH_DELAY_SECONDS, so a visible app that confirms the live delivery
 * first prevents a double alert.
 */
export async function queuePushDeliveries(
  client: PoolClient, notificationId: string, userId: string, changeSeq: number, delaySeconds: number,
): Promise<void> {
  await client.query(
    `INSERT INTO push_delivery (id, notification_id, subscription_id, change_seq, not_before, next_attempt_at)
     SELECT gen_random_uuid(), $1, s.id, $3, clock_timestamp() + make_interval(secs => $4), clock_timestamp() + make_interval(secs => $4)
     FROM push_subscription s WHERE s.user_id = $2 AND s.disabled_at IS NULL
     ON CONFLICT (notification_id, subscription_id, change_seq) DO NOTHING`,
    [notificationId, userId, changeSeq, delaySeconds],
  );
}

/** A live confirmation (POST /api/notifications/delivered) skips the pending pushes of those versions. */
export async function skipConfirmedDeliveries(client: PoolClient, userId: string, notificationIds: string[]): Promise<void> {
  if (notificationIds.length === 0) return;
  await client.query(
    `UPDATE push_delivery d SET status = 'SKIPPED'
     FROM notification n
     WHERE n.id = d.notification_id AND n.recipient_user_id = $1 AND d.notification_id = ANY($2::uuid[])
       AND d.status = 'PENDING' AND d.change_seq <= n.change_seq
       AND (d.lease_until IS NULL OR d.lease_until < clock_timestamp())`,
    [userId, notificationIds],
  );
}
