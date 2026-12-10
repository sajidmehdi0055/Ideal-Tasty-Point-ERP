import { randomUUID } from 'node:crypto';
import type { Queryable } from '../application/push-device-port.js';
import type { ApprovalPhoneEndReason } from '../domain/session-class.js';

/** The standard lifetimes an approval phone falls back to (ADR-0014: 30 min idle, 12 h absolute by default). */
export interface StandardLifetimes { idleMinutes: number; maxHours: number }

/**
 * Ends the APPROVAL_PHONE class of one unrevoked session IN PLACE (design
 * 4.5 "Falling back"): idle at most last use + the standard idle time, and
 * absolute at most login + the standard maximum, so the session is judged
 * exactly as if it had always been standard (it ends at once if the
 * standard rule would already have ended it). Writes identity_audit
 * APPROVAL_PHONE_ENDED with the reason. Runs in the caller's transaction;
 * returns false when the session was not an approval phone.
 */
export async function endApprovalPhoneSql(
  db: Queryable, sessionId: string, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes,
): Promise<boolean> {
  const result = await db.query<{ user_id: string }>(
    `UPDATE user_session SET session_class = 'STANDARD', class_changed_at = $2,
       absolute_expires_at = least(absolute_expires_at, created_at + make_interval(hours => $4)),
       idle_expires_at = least(idle_expires_at, last_used_at + make_interval(mins => $3),
                               absolute_expires_at, created_at + make_interval(hours => $4))
     WHERE id = $1 AND session_class = 'APPROVAL_PHONE' AND revoked_at IS NULL
     RETURNING user_id`,
    [sessionId, now, standard.idleMinutes, standard.maxHours],
  );
  const row = result.rows[0];
  if (!row) return false;
  await db.query(
    `INSERT INTO identity_audit (id, event_type, target_user_id, details) VALUES ($1, 'APPROVAL_PHONE_ENDED', $2, $3::jsonb)`,
    [randomUUID(), row.user_id, JSON.stringify({ session_id: sessionId, reason })],
  );
  return true;
}
