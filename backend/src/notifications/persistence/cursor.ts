import type { PoolClient } from 'pg';

/**
 * Per-user change counters (P1 notifications design 3.1). Each user's
 * notification changes get a gap-free number drawn under the cursor row lock,
 * held until commit, so numbers commit in order and a reconnecting stream can
 * never skip a change.
 *
 * LOCK ORDER (5.3) — every transaction that locks a notification row, in the
 * worker AND in the API: 1. user cursors (this function, user-id order),
 * 2. notification rows (FOR UPDATE, or an UPDATE), 3. rows that reference a
 * notification (an insert into notification_action takes KEY SHARE on its
 * notification through the foreign key). Never take a notification row lock,
 * or insert a referencing row, before the cursor: that order deadlocked with
 * the worker (40P01). The worker additionally takes its outbox event rows
 * before the cursors (notification-worker.ts).
 */
export async function lockCursors(client: Pick<PoolClient, 'query'>, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  await client.query(
    `INSERT INTO notification_user_cursor (user_id)
     SELECT u FROM unnest($1::uuid[]) AS u ORDER BY u ON CONFLICT (user_id) DO NOTHING`,
    [userIds],
  );
  await client.query('SELECT user_id FROM notification_user_cursor WHERE user_id = ANY($1::uuid[]) ORDER BY user_id FOR UPDATE', [userIds]);
}

/** Draws `count` consecutive change numbers for a user whose cursor this transaction holds; returns the first. */
export async function drawSeqs(client: Pick<PoolClient, 'query'>, userId: string, count = 1): Promise<number> {
  const result = await client.query<{ last_seq: string }>(
    'UPDATE notification_user_cursor SET last_seq = last_seq + $2 WHERE user_id = $1 RETURNING last_seq', [userId, count],
  );
  const last = result.rows[0];
  if (!last) throw new Error('Notification cursor is not locked');
  return Number(last.last_seq) - count + 1;
}

/** Tells every API process that this user's notifications changed (delivered at commit; payload = user id only). */
export async function notifyUsers(client: Pick<PoolClient, 'query'>, userIds: Iterable<string>): Promise<void> {
  for (const userId of new Set(userIds)) await client.query("SELECT pg_notify('notification_user', $1)", [userId]);
}
