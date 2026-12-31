import { definitionOf } from '../domain/templates.js';
import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { holdClient } from '../../platform/db/held-client.js';
import { allowedEndpoint } from '../push/endpoint.js';
import { encryptPayload } from '../push/encrypt.js';
import { pushPayload, topicOf, type PushNotificationRow } from '../push/lock-screen.js';
import type { PushConfig } from '../push/config.js';
import { vapidAuthorization, vapidPrivateKey, vapidToken } from '../push/vapid.js';
import type { PgPushStore } from '../persistence/pg-push-store.js';
import { fromDbTime } from '../../identity/persistence/session-time.js';
import type { RecipientDirectory } from './ports.js';

/**
 * The push delivery loop (design 3.2, 4.4, 5.3). PostgreSQL is the queue:
 * one due delivery is claimed per short transaction (FOR UPDATE SKIP LOCKED),
 * re-checked (open, same version, still permitted, device active), leased
 * for 60 s and, for an eligible approval, given a NEW single-use action token
 * (any unused one of the delivery is revoked first: "revoke and mint"). The
 * HTTPS call happens outside any transaction; its result is written in a
 * second short transaction. A crash after sending re-sends after the lease
 * with the same Topic and tag, so the phone shows it once.
 */
export type PushTransport = (url: string, init: RequestInit) => Promise<Response>;

export interface PushLog {
  warn: (details: Record<string, unknown>, message: string) => void;
  error: (details: Record<string, unknown>, message: string) => void;
}

const LEASE_SECONDS = 60;
const MAX_ATTEMPTS = 5;
const DISABLE_AFTER_FAILURES = 10;
const RETRY_SECONDS = [5, 30, 120, 600];
const TTL_ACTION_SECONDS = 4 * 3600;
const TTL_INFO_SECONDS = 3600;
const SEND_TIMEOUT_MS = 10_000;
/** Approve on the lock screen is offered for at most this many waiting lines (design 4.4). */
export const MAX_TOKEN_LINES = 10;
/** iOS web notifications show no action buttons (design 3.2): no token for Apple's push service. */
const NO_BUTTON_HOSTS = new Set(['web.push.apple.com']);

interface Claimed extends PushNotificationRow {
  kitchen_id: string | null;
  delivery_id: string;
  subscription_id: string;
  delivery_seq: string;
  attempts: number;
  endpoint: string;
  p256dh: string;
  auth_secret: string;
  session_id: string;
  user_id: string;
  lock_screen_ack_at: Date | null;
  sub_disabled: Date | null;
  resolved_at: Date | null;
  required_permission: string;
  branch_id: string;
  entity_id: string;
  created_at: Date;
}

export interface SendResult { status: number | null; retryAfterSeconds: number | null }

export const hashActionToken = (token: string) => createHash('sha256').update(token, 'utf8').digest();

export class PushSender {
  private running = false;
  private stopped = true;
  private timer: NodeJS.Timeout | null = null;
  private loop: Promise<void> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly config: PushConfig,
    private readonly store: PgPushStore,
    private readonly directory: RecipientDirectory,
    private readonly log: PushLog,
    private readonly transport: PushTransport = (url, init) => fetch(url, init),
    private readonly pollMs = 1000,
  ) {}

  start(): void {
    if (!this.config.enabled || !this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  /** True between start() and stop(); always false while push is off. */
  get isRunning(): boolean {
    return !this.stopped;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.loop;
  }

  wake(): void {
    if (!this.stopped && !this.running) this.schedule(0);
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.loop = this.drain().finally(() => { this.loop = null; this.schedule(this.pollMs); });
    }, ms);
    this.timer.unref();
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (!this.stopped && await this.processOne()) { /* next */ }
    } catch (error) {
      this.log.error({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'PUSH_LOOP_FAILED');
    } finally {
      this.running = false;
    }
  }

  /** Claims, sends and records one due delivery; false when none is due. */
  async processOne(): Promise<boolean> {
    if (!this.config.enabled || !this.config.vapid) return false;
    const claim = await this.claim();
    if (!claim) return false;
    if (claim.kind === 'DONE') return true;
    const result = await this.send(claim.row, claim.payload);
    await this.record(claim.row, result);
    return true;
  }

  private async claim(): Promise<{ kind: 'DONE' } | { kind: 'SEND'; row: Claimed; payload: string } | null> {
    const held = await holdClient(this.pool);
    const { client } = held;
    let broken = false;
    try {
      await client.query('BEGIN');
      const found = await client.query<Claimed>(
        `SELECT d.id AS delivery_id, d.subscription_id, d.change_seq::text AS delivery_seq, d.attempts, d.created_at,
                s.endpoint, s.p256dh, s.auth_secret, s.session_id, s.user_id, s.lock_screen_ack_at, s.disabled_at AS sub_disabled,
                n.id, n.event_type, n.kind, n.link, n.actions, n.change_seq::text AS change_seq, n.resolved_at, n.payload,
                n.required_permission, n.branch_id, n.entity_id, inventory_kitchen_of(n.location_id) AS kitchen_id
         FROM push_delivery d
         JOIN push_subscription s ON s.id = d.subscription_id
         JOIN notification n ON n.id = d.notification_id
         WHERE d.status = 'PENDING' AND d.not_before <= clock_timestamp() AND d.next_attempt_at <= clock_timestamp()
           AND (d.lease_until IS NULL OR d.lease_until < clock_timestamp())
         ORDER BY d.next_attempt_at
         FOR UPDATE OF d SKIP LOCKED LIMIT 1`,
      );
      const row = found.rows[0];
      if (!row) {
        await client.query('COMMIT');
        return null;
      }
      const finish = async (status: 'SKIPPED' | 'FAILED') => {
        await client.query(`UPDATE push_delivery SET status = $2, lease_until = NULL WHERE id = $1`, [row.delivery_id, status]);
        await client.query('COMMIT');
        return { kind: 'DONE' as const };
      };
      // Resolved, replaced by a newer version (which has its own delivery), device off, or no longer permitted: nothing to send.
      if (row.sub_disabled || row.resolved_at || row.change_seq !== row.delivery_seq) return finish('SKIPPED');
      const holders = await this.directory.listUsersWithPermission(row.branch_id, row.required_permission);
      // The same rule as recipient selection (2.4): a Kitchen user only for their own kitchen; kitchen-only events only for Kitchen users.
      const definition = definitionOf(row.event_type);
      const kitchenOnly = definition !== undefined && 'kitchenOnly' in definition && definition.kitchenOnly;
      const holder = holders.find(candidate => candidate.userId === row.user_id);
      const roles = definition !== undefined && 'recipientRoles' in definition ? definition.recipientRoles : undefined;
      const inScope = holder !== undefined && (!roles || roles.includes(holder.role)) && (holder.role === 'KITCHEN'
        ? row.kitchen_id !== null && holder.kitchenLocationId === row.kitchen_id
        : !kitchenOnly);
      if (!inScope) return finish('SKIPPED');
      // The allow-list may have changed since the device subscribed.
      if (allowedEndpoint(row.endpoint, this.config.hosts) !== row.endpoint) return finish('FAILED');
      await client.query(
        `UPDATE push_delivery SET lease_until = clock_timestamp() + make_interval(secs => $2), attempts = attempts + 1 WHERE id = $1`,
        [row.delivery_id, LEASE_SECONDS],
      );
      // Revoke and mint (4.4 "Re-send"): never two usable tokens for one delivery.
      await client.query(
        `UPDATE notification_action_token SET used_at = clock_timestamp(), outcome = 'REVOKED'
         WHERE push_delivery_id = $1 AND used_at IS NULL`,
        [row.delivery_id],
      );
      const applied = await client.query(`SELECT 1 FROM notification_action_token WHERE push_delivery_id = $1 AND outcome = 'APPLIED'`, [row.delivery_id]);
      if ((applied.rowCount ?? 0) > 0) return finish('SKIPPED');
      const token = await this.mintToken(client, row);
      await client.query('COMMIT');
      return { kind: 'SEND', row, payload: pushPayload(row, { actionToken: token }) };
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { broken = true; }
      throw error;
    } finally {
      held.release(broken);
    }
  }

  /**
   * 4.4: a token only for an approval with ≤ 10 waiting lines listed, on a
   * device with the screen-lock tick whose login is active at send time,
   * not on iOS. Bound to user, session, device, version and the exact
   * decision (each listed line approved at its requested quantity).
   */
  private async mintToken(client: PoolClient, row: Claimed): Promise<string | null> {
    if (row.event_type !== 'requisition.approval_needed' || !row.actions.includes('APPROVE') || row.lock_screen_ack_at === null) return null;
    if (NO_BUTTON_HOSTS.has(new URL(row.endpoint).hostname)) return null;
    const lines = Array.isArray(row.payload.waiting_lines) ? row.payload.waiting_lines as { line_id: string; requested_quantity: string }[] : [];
    if (lines.length === 0 || lines.length > MAX_TOKEN_LINES || lines.length !== row.payload.waiting_count) return null;
    // A STATION_SCREEN session ('infinity' ends, pos-2-contract 5.2) never gets an action token,
    // and fromDbTime() keeps an 'infinity' end from ever reaching new Date(Infinity) (review N-1, 20).
    const session = await client.query<{ absolute_expires_at: unknown }>(
      `SELECT absolute_expires_at FROM user_session
       WHERE id = $1 AND revoked_at IS NULL AND session_class <> 'STATION_SCREEN'
         AND idle_expires_at > clock_timestamp() AND absolute_expires_at > clock_timestamp()`,
      [row.session_id],
    );
    const active = session.rows[0];
    if (!active) return null;
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const expires = new Date(Math.min(now + this.config.tokenMinutes * 60_000, now + TTL_ACTION_SECONDS * 1000, fromDbTime(active.absolute_expires_at).getTime()));
    if (expires.getTime() <= now + 1000) return null;
    await client.query(
      `INSERT INTO notification_action_token (id, token_hash, notification_id, change_seq, push_delivery_id, user_id, session_id, subscription_id,
         action, entity_type, entity_id, decision, expires_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'APPROVE', 'REQUISITION', $8, $9::jsonb, $10)`,
      [hashActionToken(token), row.id, row.change_seq, row.delivery_id, row.user_id, row.session_id, row.subscription_id, row.entity_id,
        JSON.stringify(lines.map(line => ({ line_id: line.line_id, approved_quantity: line.requested_quantity }))), expires],
    );
    return token;
  }

  /** One HTTPS POST to the push service: encrypted body, VAPID, TTL / Urgency / Topic, no redirects, 10 s timeout. */
  async send(target: { endpoint: string; p256dh: string; auth_secret: string; id?: string; kind?: string }, payload: string): Promise<SendResult> {
    const vapid = this.config.vapid!;
    const url = new URL(target.endpoint);
    const jwt = vapidToken(url.origin, this.config.subject, vapidPrivateKey(vapid), new Date());
    const body = encryptPayload(Buffer.from(payload, 'utf8'), {
      p256dh: Buffer.from(target.p256dh, 'base64url'), auth: Buffer.from(target.auth_secret, 'base64url'),
    });
    const action = target.kind === 'ACTION';
    try {
      const response = await this.transport(target.endpoint, {
        method: 'POST',
        headers: {
          TTL: String(action ? TTL_ACTION_SECONDS : TTL_INFO_SECONDS),
          Urgency: action ? 'high' : 'normal',
          ...(target.id ? { Topic: topicOf(target.id) } : {}),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          Authorization: vapidAuthorization(jwt, vapid.publicKey),
        },
        body: new Uint8Array(body),
        redirect: 'error',
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      const retry = Number(response.headers.get('retry-after'));
      return { status: response.status, retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? Math.min(retry, 3600) : null };
    } catch {
      return { status: null, retryAfterSeconds: null };
    }
  }

  /** 201 → SENT; 404 / 410 → GONE (device disabled); 413 → FAILED; 429 / 5xx / network → retry with back-off. */
  private async record(row: Claimed, result: SendResult): Promise<void> {
    const held = await holdClient(this.pool);
    const { client } = held;
    let broken = false;
    try {
      await client.query('BEGIN');
      const status = result.status;
      if (status !== null && status >= 200 && status < 300) {
        await client.query(
          `UPDATE push_delivery SET status = 'SENT', sent_at = clock_timestamp(), http_status = $2, lease_until = NULL WHERE id = $1 AND status = 'PENDING'`,
          [row.delivery_id, status],
        );
        await client.query(
          `UPDATE push_subscription SET last_success_at = clock_timestamp(), failure_count = 0 WHERE id = $1 AND disabled_at IS NULL`,
          [row.subscription_id],
        );
      } else if (status === 404 || status === 410) {
        await client.query(`UPDATE push_delivery SET status = 'GONE', http_status = $2, lease_until = NULL WHERE id = $1 AND status = 'PENDING'`,
          [row.delivery_id, status]);
        await this.store.disableIn(client, row.subscription_id, 'GONE');
      } else {
        const retriable = status === null || status === 429 || status >= 500;
        const expired = Date.now() - row.created_at.getTime() > (row.kind === 'ACTION' ? TTL_ACTION_SECONDS : TTL_INFO_SECONDS) * 1000;
        if (status === 413) this.log.error({ deliveryId: row.delivery_id }, 'PUSH_PAYLOAD_TOO_LARGE');
        if (retriable && row.attempts + 1 < MAX_ATTEMPTS && !expired) {
          const delay = result.retryAfterSeconds ?? RETRY_SECONDS[row.attempts] ?? 600;
          await client.query(
            `UPDATE push_delivery SET http_status = $2, lease_until = NULL, next_attempt_at = clock_timestamp() + make_interval(secs => $3)
             WHERE id = $1 AND status = 'PENDING'`,
            [row.delivery_id, status, delay],
          );
        } else {
          await client.query(`UPDATE push_delivery SET status = 'FAILED', http_status = $2, lease_until = NULL WHERE id = $1 AND status = 'PENDING'`,
            [row.delivery_id, status]);
        }
        const failures = await client.query<{ failure_count: number }>(
          `UPDATE push_subscription SET failure_count = failure_count + 1 WHERE id = $1 AND disabled_at IS NULL RETURNING failure_count`,
          [row.subscription_id],
        );
        if ((failures.rows[0]?.failure_count ?? 0) >= DISABLE_AFTER_FAILURES) await this.store.disableIn(client, row.subscription_id, 'TOO_MANY_FAILURES');
        this.log.warn({ deliveryId: row.delivery_id, status }, 'PUSH_SEND_FAILED');
      }
      await client.query('COMMIT');
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { broken = true; }
      throw error;
    } finally {
      held.release(broken);
    }
  }
}
