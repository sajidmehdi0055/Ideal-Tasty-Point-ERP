import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { runInSharedTransaction } from '../../inventory/persistence/transaction.js';
import { ALREADY_DONE_CODES } from '../domain/notification.js';
import { drawSeqs, lockCursors, notifyUsers } from '../persistence/cursor.js';
import type { PushActionLimiter } from '../push/rate-limit.js';
import { hashActionToken } from './push-sender.js';

/**
 * Approve from the lock screen (design 4.4, owner NQ-5):
 * POST /api/notifications/push-actions `{ token, endpoint }`, with NO
 * Authorization header: authorised only by the single-use action token, and
 * only for the exact decision stored with it, through the normal
 * RequisitionService.decide() with the approver's own fresh context.
 *
 * Steps 1–8 run in ONE transaction (runInSharedTransaction, so the S2 code
 * joins it); the token row lock is held to the commit. The business call runs
 * under SAVEPOINT push_action: a refusal or a database error rolls back only
 * the business part, and the token, its outcome and the notification_action
 * row still commit. A repeated tap replays the first answer.
 */
export interface SessionCheck {
  /** identity resolveSessionById (4.4 step 5): the approver's own context, or not ok. */
  (sessionId: string): Promise<{ ok: true; context: AuthContext } | { ok: false }>;
}

export interface Decider {
  /** RequisitionService.decide with an origin for the audit (`via`). */
  (requisitionId: string, body: unknown, context: AuthContext, via: Record<string, unknown>): Promise<unknown>;
}

export interface PushActionAnswer {
  status: number;
  body: {
    outcome: 'APPLIED' | 'ALREADY_DONE' | 'REFUSED';
    error?: string;
    message: string;
    requisition_number: string | null;
    resolution?: unknown;
    still_waiting?: number;
  };
}

const bodySchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  endpoint: z.string().min(1).max(1024),
}).strict();

interface TokenRow {
  id: string; notification_id: string; change_seq: string; user_id: string; session_id: string; subscription_id: string;
  entity_id: string; decision: { line_id: string; approved_quantity: string }[]; expires_at: Date; used_at: Date | null;
  outcome: string | null; http_status: number | null; error_code: string | null;
  sub_endpoint: string; sub_disabled: Date | null; sub_user: string; sub_session: string; device_label: string | null; user_agent: string | null;
  n_seq: string; n_resolved: Date | null; resolution: unknown; payload: Record<string, unknown>; actor_role: string;
}

const MESSAGES: Record<string, string> = {
  ACTION_TOKEN_INVALID: 'This alert can no longer approve — tap to open',
  ACTION_TOKEN_EXPIRED: 'This alert is too old to approve — tap to open',
  ACTION_TOKEN_REPLACED: 'A newer alert replaced this one',
  ACTION_TOKEN_DEVICE_MISMATCH: 'Approve works only on the phone that received the alert — tap to open',
  SESSION_ENDED: 'Log in on this phone to approve',
  NOTIFICATION_CHANGED: 'The demand changed after this alert — tap to open',
  PUSH_ACTION_RATE_LIMITED: 'Too many attempts — try again in a moment',
  PUSH_ACTION_RETRY: 'Busy — trying again',
};

class RetryWholeAction extends Error {}

const pgCode = (error: unknown) => (typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : '');

export class PushActionService {
  constructor(
    private readonly pool: Pool,
    private readonly limiter: PushActionLimiter,
    private readonly sessionById: SessionCheck,
    private readonly decide: Decider,
  ) {}

  async redeem(ip: string, raw: unknown): Promise<PushActionAnswer & { retryAfter?: number }> {
    // 0. Per-IP limits before any database work: the token is not looked up, so not used up.
    const wait = this.limiter.check(ip);
    if (wait !== null) return { ...refused(429, 'PUSH_ACTION_RATE_LIMITED', null), retryAfter: wait };
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) {
      this.limiter.invalid(ip);
      return refused(404, 'ACTION_TOKEN_INVALID', null);
    }
    try {
      const answer = await runInSharedTransaction(this.pool, client => this.inTransaction(client, parsed.data.token, parsed.data.endpoint), { liveDataBulk: false });
      if (answer.body.error === 'ACTION_TOKEN_INVALID' || answer.body.error === 'ACTION_TOKEN_DEVICE_MISMATCH') this.limiter.invalid(ip);
      return answer;
    } catch (error) {
      if (error instanceof RetryWholeAction) return refused(503, 'PUSH_ACTION_RETRY', null);
      throw error;
    }
  }

  private async inTransaction(client: PoolClient, token: string, endpoint: string): Promise<PushActionAnswer> {
    // 1. The token row, locked to the commit (a second tap of the same token waits here).
    const found = await client.query<TokenRow>(
      `SELECT t.id, t.notification_id, t.change_seq::text AS change_seq, t.user_id, t.session_id, t.subscription_id, t.entity_id, t.decision,
              t.expires_at, t.used_at, t.outcome, t.http_status, t.error_code,
              s.endpoint AS sub_endpoint, s.disabled_at AS sub_disabled, s.user_id AS sub_user, s.session_id AS sub_session,
              s.device_label, s.user_agent, n.change_seq::text AS n_seq, n.resolved_at AS n_resolved, n.resolution, n.payload,
              u.role AS actor_role
       FROM notification_action_token t
       JOIN push_subscription s ON s.id = t.subscription_id
       JOIN notification n ON n.id = t.notification_id
       JOIN app_user u ON u.id = t.user_id
       WHERE t.token_hash = $1
       FOR UPDATE OF t`,
      [hashActionToken(token)],
    );
    const row = found.rows[0];
    if (!row) return refused(404, 'ACTION_TOKEN_INVALID', null);
    const number = typeof row.payload.requisition_number === 'string' ? row.payload.requisition_number : null;

    // 2. Already used: the first answer again (a repeat never approves twice, nor turns a refusal into an approval).
    if (row.used_at) {
      if (row.outcome === 'REVOKED') return refused(409, 'ACTION_TOKEN_REPLACED', number);
      if (row.outcome === 'EXPIRED') return refused(410, 'ACTION_TOKEN_EXPIRED', number);
      if (row.outcome === 'APPLIED') return applied(number);
      if (row.outcome === 'ALREADY_DONE') return this.already(client, row, number);
      return refused(row.http_status ?? 409, row.error_code ?? 'REFUSED', number);
    }

    const finish = async (answer: PushActionAnswer, tokenOutcome: string): Promise<PushActionAnswer> => {
      await client.query(
        `UPDATE notification_action_token SET used_at = clock_timestamp(), outcome = $2, http_status = $3, error_code = $4 WHERE id = $1`,
        [row.id, tokenOutcome, answer.status, answer.body.error ?? null],
      );
      await this.writeAction(client, row, answer);
      return answer;
    };

    // 3. Expired.
    if (row.expires_at.getTime() <= Date.now()) return finish(refused(410, 'ACTION_TOKEN_EXPIRED', number), 'EXPIRED');
    // 4. The approver's own login on this phone is still active (identity, fresh permissions, approval-phone rule).
    //    Checked before the device, so after logout or the Owner's "End session" (which also turn the device off)
    //    the right phone is told to log in, not that it is the wrong phone.
    const session = await this.sessionById(row.session_id);
    if (!session.ok) return finish(refused(401, 'SESSION_ENDED', number), 'REFUSED');
    // 5. The same device: the posted endpoint is the bound subscription's, still active, same user and login.
    //    A wrong-device attempt is audited but does NOT use the token up: the right phone can still approve.
    //    No guessing risk follows: the caller already holds the 256-bit token, the decision is fixed in the token,
    //    and each such attempt counts toward the per-IP invalid limit (redeem).
    if (row.sub_endpoint !== endpoint || row.sub_disabled || row.sub_user !== row.user_id || row.sub_session !== row.session_id) {
      const answer = refused(403, 'ACTION_TOKEN_DEVICE_MISMATCH', number);
      await this.writeAction(client, row, answer);
      return answer;
    }
    // 6. The version the person saw.
    if (row.n_resolved) return finish(await this.already(client, row, number), 'ALREADY_DONE');
    if (row.n_seq !== row.change_seq) return finish(refused(409, 'NOTIFICATION_CHANGED', number), 'REFUSED');
    // 7. The business call, under a savepoint, with the stored decision only.
    const via = {
      channel: 'LOCK_SCREEN', notification_id: row.notification_id, subscription_id: row.subscription_id,
      device_label: row.device_label, user_agent: row.user_agent,
    };
    const body = { lines: row.decision.map(line => ({ line_id: line.line_id, decision: 'APPROVE', approved_quantity: line.approved_quantity })) };
    for (let attempt = 1; ; attempt += 1) {
      await client.query('SAVEPOINT push_action');
      try {
        await this.decide(row.entity_id, body, session.context, via);
        await client.query('RELEASE SAVEPOINT push_action');
        return finish(applied(number), 'APPLIED');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT push_action');
        if (error instanceof AppError) {
          if (ALREADY_DONE_CODES.has(error.code)) {
            return finish(await this.already(client, row, number, error.details), 'ALREADY_DONE');
          }
          return finish(refused(error.status, error.code, number, error.message), 'REFUSED');
        }
        const code = pgCode(error);
        if (code === '23505') return finish(await this.already(client, row, number), 'ALREADY_DONE');
        if ((code === '40001' || code === '40P01') && attempt === 1) continue;
        if (code === '40001' || code === '40P01') throw new RetryWholeAction();
        throw error;
      }
    }
  }

  /** ALREADY_DONE, naming who decided first (the same words on a repeated tap). */
  private async already(client: PoolClient, row: TokenRow, number: string | null, details?: Record<string, unknown>): Promise<PushActionAnswer> {
    const first = await client.query<{ name: string }>(
      `SELECT u.display_name AS name FROM stock_requisition_decision d JOIN app_user u ON u.id::text = d.decided_by
       WHERE d.stock_requisition_line_id = ANY($1::uuid[]) ORDER BY d.created_at, d.id LIMIT 1`,
      [row.decision.map(line => line.line_id)],
    );
    return alreadyDone(number, row.resolution, await this.stillWaiting(client, row.entity_id), details, first.rows[0]?.name ?? null);
  }

  private async stillWaiting(client: PoolClient, requisitionId: string): Promise<number> {
    const result = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM stock_requisition_line_progress p
       JOIN stock_requisition r ON r.id = p.stock_requisition_id
       WHERE p.stock_requisition_id = $1 AND p.approval_state = 'WAITING' AND NOT p.closed AND r.status IN ('OPEN', 'PARTLY_SENT')`,
      [requisitionId],
    );
    return result.rows[0]?.n ?? 0;
  }

  /** 4.4 "Audit": every attempt, with channel LOCK_SCREEN and the device; acted_at on APPLIED (cursor, then notification). */
  private async writeAction(client: PoolClient, row: TokenRow, answer: PushActionAnswer): Promise<void> {
    await lockCursors(client, [row.user_id]);
    const locked = await client.query<{ acted_at: Date | null }>('SELECT acted_at FROM notification WHERE id = $1 FOR UPDATE', [row.notification_id]);
    // APPLIED: the exact decisions this call wrote (one decision per line, so the token's lines decided by this user).
    const decisions = answer.body.outcome === 'APPLIED'
      ? (await client.query<{ id: string }>(
        `SELECT id FROM stock_requisition_decision WHERE stock_requisition_line_id = ANY($1::uuid[]) AND decided_by = $2`,
        [row.decision.map(line => line.line_id), row.user_id],
      )).rows.map(r => r.id)
      : null;
    await client.query(
      `INSERT INTO notification_action (id, notification_id, user_id, actor_role, action, channel, entity_type, entity_id, outcome, http_status,
         error_code, subscription_id, session_id, device_label, user_agent, decision_ids)
       VALUES ($1, $2, $3, $4, 'APPROVE', 'LOCK_SCREEN', 'REQUISITION', $5, $6, $7, $8, $9, $10, $11, $12, $13::uuid[])`,
      [randomUUID(), row.notification_id, row.user_id, row.actor_role, row.entity_id, answer.body.outcome, answer.status,
        answer.body.error ?? null, row.subscription_id, row.session_id, row.device_label, row.user_agent, decisions],
    );
    if (answer.body.outcome === 'APPLIED' && locked.rows[0] && locked.rows[0].acted_at === null) {
      const seq = await drawSeqs(client, row.user_id);
      await client.query('UPDATE notification SET acted_at = clock_timestamp(), change_seq = $2, updated_at = clock_timestamp() WHERE id = $1',
        [row.notification_id, seq]);
      await notifyUsers(client, [row.user_id]);
    }
  }
}

function refused(status: number, code: string, number: string | null, message?: string): PushActionAnswer {
  return { status, body: { outcome: 'REFUSED', error: code, message: MESSAGES[code] ?? message ?? 'Not approved — tap to open', requisition_number: number } };
}

function applied(number: string | null): PushActionAnswer {
  return { status: 200, body: { outcome: 'APPLIED', message: `Approved: ${number ?? 'demand'}`, requisition_number: number } };
}

function alreadyDone(number: string | null, resolution: unknown, stillWaiting: number, details: Record<string, unknown> | undefined,
  firstDecider: string | null): PushActionAnswer {
  const decided = Array.isArray(details?.lines) ? (details.lines as { decided_by_name?: string | null }[]).find(line => line.decided_by_name) : undefined;
  const by = firstDecider ?? decided?.decided_by_name ?? (resolution as { by_name?: string | null } | null)?.by_name ?? null;
  const more = stillWaiting > 0 ? ` — ${stillWaiting} more item${stillWaiting === 1 ? '' : 's'} waiting, tap to open` : '';
  return {
    status: 200,
    body: {
      outcome: 'ALREADY_DONE', message: `Already handled${by ? ` by ${by}` : ''}${more}`, requisition_number: number,
      ...(resolution ? { resolution } : {}), still_waiting: stillWaiting,
    },
  };
}
