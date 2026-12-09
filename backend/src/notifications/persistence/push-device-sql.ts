import type {
  ApprovalDevice, DeviceDisableReason, PushDevicePort, Queryable, SessionDevice,
} from '../../identity/application/push-device-port.js';

/**
 * The Notifications side of Identity's PushDevicePort (design 4.5, 3.2): the
 * only SQL on push_subscription that Identity's flows trigger. One indexed
 * query each (push_subscription_session_idx / _user_idx).
 */
export const pushDeviceSql: PushDevicePort = {
  async approvalDeviceOf(db: Queryable, sessionId: string): Promise<ApprovalDevice | null> {
    const result = await db.query<{ id: string; device_label: string | null }>(
      `SELECT id, device_label FROM push_subscription
       WHERE session_id = $1 AND disabled_at IS NULL AND lock_screen_ack_at IS NOT NULL
       ORDER BY created_at DESC LIMIT 1`,
      [sessionId],
    );
    const row = result.rows[0];
    return row ? { subscriptionId: row.id, deviceLabel: row.device_label } : null;
  },

  async devicesOf(db: Queryable, sessionIds: string[]): Promise<Map<string, SessionDevice>> {
    const devices = new Map<string, SessionDevice>();
    if (sessionIds.length === 0) return devices;
    const result = await db.query<{ session_id: string; device_label: string | null; ack: boolean }>(
      `SELECT DISTINCT ON (session_id) session_id, device_label, lock_screen_ack_at IS NOT NULL AS ack
       FROM push_subscription WHERE session_id = ANY($1::uuid[]) AND disabled_at IS NULL
       ORDER BY session_id, created_at DESC`,
      [sessionIds],
    );
    for (const row of result.rows) devices.set(row.session_id, { deviceLabel: row.device_label, lockScreenAck: row.ack });
    return devices;
  },

  async disableForSessions(db: Queryable, sessionIds: string[], reason: DeviceDisableReason): Promise<number> {
    if (sessionIds.length === 0) return 0;
    const result = await db.query(
      `UPDATE push_subscription SET disabled_at = clock_timestamp(), disabled_reason = $2
       WHERE session_id = ANY($1::uuid[]) AND disabled_at IS NULL`,
      [sessionIds, reason],
    );
    return result.rowCount ?? 0;
  },

  async disableForUser(db: Queryable, userId: string, reason: DeviceDisableReason): Promise<number> {
    const result = await db.query(
      `UPDATE push_subscription SET disabled_at = clock_timestamp(), disabled_reason = $2
       WHERE user_id = $1 AND disabled_at IS NULL`,
      [userId, reason],
    );
    return result.rowCount ?? 0;
  },
};
