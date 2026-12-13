import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Recipient, RecipientDirectory } from '../application/ports.js';
import { definitionOf, type Rendered, type Resolution } from '../domain/templates.js';
import { drawSeqs, lockCursors, notifyUsers } from './cursor.js';
import { queuePushDeliveries } from './pg-push-store.js';

/**
 * The notification worker (P1 notifications design 2.4 - 2.6, 5.3). Runs in
 * every API process; PostgreSQL is the queue. One event per transaction,
 * claimed with FOR UPDATE SKIP LOCKED, so several processes never handle the
 * same event and a crash rolls everything back for another process to take.
 *
 * Lock order of every worker transaction (5.3): 1. the claimed event;
 * 2. resolve events only: the need events of that record, in entity_seq
 * order; 3. (P1c) escalation timers; 4. user cursors in user-id order;
 * 5. notification rows.
 */
export interface WorkerLog {
  warn: (details: Record<string, unknown>, message: string) => void;
  error: (details: Record<string, unknown>, message: string) => void;
}

export interface WorkerHooks {
  /** Test seam: runs inside the transaction right after an event is claimed. */
  afterClaim?: (event: ClaimedEvent, client: PoolClient) => Promise<void>;
}

/** Phone push (P1b): when set, every new notification version queues one push per active device of its recipient. */
export interface WorkerPush { delaySeconds: number }

export interface ClaimedEvent {
  id: string; event_type: string; home_node: string; branch_id: string; entity_type: string; entity_id: string;
  location_id: string | null; facts: unknown; actor_id: string | null; entity_seq: string; resolved_at: Date | null; attempts: number;
}

/** Retry delays after a failed attempt (5 s, 30 s, 2 min, 10 min, then hourly). */
const BACKOFF_SECONDS = [5, 30, 120, 600];
const STUCK_AFTER_ATTEMPTS = 10;

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code.slice(0, 60);
  if (error instanceof Error && error.name === 'ZodError') return 'INVALID_EVENT';
  return 'PROCESSING_FAILED';
}

/** The user id named by `fact` in the event's facts; undefined when absent or not a string. */
function namedRecipient(facts: unknown, fact: string): string | undefined {
  if (facts === null || typeof facts !== 'object') return undefined;
  const value = (facts as Record<string, unknown>)[fact];
  return typeof value === 'string' ? value : undefined;
}

export class NotificationEventProcessor {
  constructor(
    private readonly pool: Pool,
    private readonly directory: RecipientDirectory,
    private readonly node: string,
    private readonly log: WorkerLog,
    private readonly hooks: WorkerHooks = {},
    private readonly push: WorkerPush | null = null,
  ) {}

  private async queuePush(client: PoolClient, notificationId: string, userId: string, seq: number): Promise<void> {
    if (this.push) await queuePushDeliveries(client, notificationId, userId, seq, this.push.delaySeconds);
  }

  /** Claims and processes one due event of this node; false when none is due. */
  async processOne(): Promise<boolean> {
    const client = await this.pool.connect();
    // A connection lost while checked out (server restart, terminated backend) must
    // fail this attempt, not crash the process with an unhandled 'error' event.
    const onError = () => { broken = true; };
    client.on('error', onError);
    let broken = false;
    try {
      await client.query('BEGIN');
      const claimed = await client.query<ClaimedEvent>(
        `SELECT id, event_type, home_node, branch_id, entity_type, entity_id, location_id, facts, actor_id, entity_seq, resolved_at, attempts
         FROM outbox_event
         WHERE processed_at IS NULL AND next_attempt_at <= clock_timestamp() AND home_node = $1
         ORDER BY created_at, entity_seq
         FOR UPDATE SKIP LOCKED LIMIT 1`,
        [this.node],
      );
      const event = claimed.rows[0];
      if (!event) {
        await client.query('COMMIT');
        return false;
      }
      await client.query('SAVEPOINT process_event');
      try {
        await this.hooks.afterClaim?.(event, client);
        const users = await this.process(client, event);
        await client.query('UPDATE outbox_event SET processed_at = clock_timestamp(), last_error = NULL WHERE id = $1', [event.id]);
        await notifyUsers(client, users);
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT process_event');
        const attempts = event.attempts + 1;
        const delay = BACKOFF_SECONDS[attempts - 1] ?? 3600;
        await client.query(
          `UPDATE outbox_event SET attempts = $2, last_error = $3, next_attempt_at = clock_timestamp() + make_interval(secs => $4) WHERE id = $1`,
          [event.id, attempts, errorCode(error), delay],
        );
        const details = { eventId: event.id, eventType: event.event_type, attempts, code: errorCode(error) };
        if (attempts >= STUCK_AFTER_ATTEMPTS) this.log.error(details, 'NOTIFICATION_EVENT_STUCK');
        else this.log.warn(details, 'NOTIFICATION_EVENT_FAILED');
      }
      await client.query('COMMIT');
      return true;
    } catch (error) {
      broken = true;
      try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
      throw error;
    } finally {
      client.off('error', onError);
      client.release(broken);
    }
  }

  /** Processes the claimed event in the open transaction; returns the users whose notifications changed. */
  private async process(client: PoolClient, event: ClaimedEvent): Promise<string[]> {
    const definition = definitionOf(event.event_type);
    if (!definition) {
      // Another module's event type that this version does not know: nothing to show.
      this.log.warn({ eventId: event.id, eventType: event.event_type }, 'NOTIFICATION_EVENT_TYPE_UNKNOWN');
      return [];
    }
    if (definition.role === 'RESOLVE') return this.resolve(client, event, definition.resolves, definition.resolution(event.facts));
    // A need whose resolve event (committed later, numbered higher) was processed first creates nothing (2.6).
    if (event.resolved_at) return [];
    const rendered = definition.render(event.facts);
    const named = definition.recipientFact === undefined ? undefined : namedRecipient(event.facts, definition.recipientFact);
    const recipients = (await this.recipients(client, event, definition.requiredPermission, definition.kitchenOnly))
      // PUR-1 (pur-1-contract.md 11): a definition naming its recipient keeps only that holder (fails closed).
      .filter(r => definition.recipientFact === undefined || (named !== undefined && r.userId === named));
    if (recipients.length === 0) {
      this.log.warn({ eventId: event.id, eventType: event.event_type }, 'NO_RECIPIENTS');
      return [];
    }
    const userIds = recipients.map(r => r.userId).sort();
    await lockCursors(client, userIds);
    for (const userId of userIds) {
      if (definition.kind === 'ACTION') await this.upsertAction(client, event, userId, definition.requiredPermission, rendered);
      else await this.insert(client, event, userId, definition.requiredPermission, 'INFO', rendered, await drawSeqs(client, userId));
    }
    return userIds;
  }

  /** 2.4: active users of the branch holding the code now; Kitchen users only for their kitchen set; never the actor. */
  private async recipients(client: PoolClient, event: ClaimedEvent, code: string, kitchenOnly: boolean): Promise<Recipient[]> {
    const holders = await this.directory.listUsersWithPermission(event.branch_id, code);
    let eventKitchen: string | null = null;
    if (event.location_id) {
      const kitchen = await client.query<{ kitchen: string | null }>('SELECT inventory_kitchen_of($1::uuid) AS kitchen', [event.location_id]);
      eventKitchen = kitchen.rows[0]?.kitchen ?? null;
    }
    return holders.filter((r) => {
      if (event.actor_id !== null && r.userId === event.actor_id) return false;
      if (r.role === 'KITCHEN') return eventKitchen !== null && r.kitchenLocationId === eventKitchen;
      return !kitchenOnly;
    });
  }

  private async insert(
    client: PoolClient, event: ClaimedEvent, userId: string, permission: string, kind: 'ACTION' | 'INFO', r: Rendered, seq: number,
  ): Promise<void> {
    const id = randomUUID();
    await client.query(
      `INSERT INTO notification (id, event_id, recipient_user_id, home_node, branch_id, event_type, entity_type, entity_id, location_id,
         entity_seq, required_permission, kind, actions, title, body, payload, link, change_seq)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17, $18)`,
      [id, event.id, userId, event.home_node, event.branch_id, event.event_type, event.entity_type, event.entity_id,
        event.location_id, event.entity_seq, permission, kind, r.actions, r.title, r.body, JSON.stringify(r.payload), r.link, seq],
    );
    await this.queuePush(client, id, userId, seq);
  }

  /**
   * Collapse (2.5): one open actionable notification per recipient, type and
   * record. An older need (lower entity_seq) changes nothing; an unread open
   * row is updated in place; a read one (or one whose buttons change) is
   * resolved SUPERSEDED and a fresh unread row is inserted.
   */
  private async upsertAction(client: PoolClient, event: ClaimedEvent, userId: string, permission: string, r: Rendered): Promise<void> {
    const open = await client.query<{ id: string; entity_seq: string; read_at: Date | null; actions: string[] }>(
      `SELECT id, entity_seq, read_at, actions FROM notification
       WHERE recipient_user_id = $1 AND event_type = $2 AND entity_id = $3 AND kind = 'ACTION' AND resolved_at IS NULL
       FOR UPDATE`,
      [userId, event.event_type, event.entity_id],
    );
    const current = open.rows[0];
    if (!current) {
      await this.insert(client, event, userId, permission, 'ACTION', r, await drawSeqs(client, userId));
      return;
    }
    if (BigInt(current.entity_seq) >= BigInt(event.entity_seq)) return;
    const sameButtons = current.actions.length === r.actions.length && current.actions.every((a, i) => a === r.actions[i]);
    if (current.read_at === null && sameButtons) {
      const seq = await drawSeqs(client, userId);
      await client.query(
        `UPDATE notification SET event_id = $2, entity_seq = $3, title = $4, body = $5, payload = $6::jsonb, occurrences = occurrences + 1,
                change_seq = $7, updated_at = clock_timestamp()
         WHERE id = $1`,
        [current.id, event.id, event.entity_seq, r.title, r.body, JSON.stringify(r.payload), seq],
      );
      await this.queuePush(client, current.id, userId, seq);
      return;
    }
    const superseded: Resolution = { outcome: 'SUPERSEDED', by_name: null, at: new Date().toISOString() };
    await client.query(
      `UPDATE notification SET resolved_at = clock_timestamp(), resolution = $2::jsonb, change_seq = $3, updated_at = clock_timestamp()
       WHERE id = $1`,
      [current.id, JSON.stringify(superseded), await drawSeqs(client, userId)],
    );
    await this.insert(client, event, userId, permission, 'ACTION', r, await drawSeqs(client, userId));
  }

  /**
   * 2.6: resolves the need events and open notifications of this record and
   * paired type whose entity_seq is LOWER than the resolve event's; a higher
   * one (the need came back after the resolve) stays open.
   */
  private async resolve(client: PoolClient, event: ClaimedEvent, needType: string, resolution: Resolution): Promise<string[]> {
    // 2. Need events, FOR UPDATE (not SKIP LOCKED) in entity_seq order: waits for one being processed now.
    const needs = await client.query<{ id: string }>(
      `SELECT id FROM outbox_event
       WHERE entity_type = $1 AND entity_id = $2 AND event_type = $3 AND entity_seq < $4 AND resolved_at IS NULL
       ORDER BY entity_seq FOR UPDATE`,
      [event.entity_type, event.entity_id, needType, event.entity_seq],
    );
    if (needs.rows.length > 0) {
      await client.query('UPDATE outbox_event SET resolved_at = clock_timestamp() WHERE id = ANY($1::uuid[])', [needs.rows.map(n => n.id)]);
    }
    const open = await client.query<{ recipient_user_id: string }>(
      `SELECT DISTINCT recipient_user_id FROM notification
       WHERE entity_type = $1 AND entity_id = $2 AND event_type = $3 AND entity_seq < $4 AND resolved_at IS NULL`,
      [event.entity_type, event.entity_id, needType, event.entity_seq],
    );
    const userIds = open.rows.map(r => r.recipient_user_id).sort();
    if (userIds.length === 0) return [];
    // 4. Cursors in user-id order, then 5. the rows.
    await lockCursors(client, userIds);
    const changed: string[] = [];
    for (const userId of userIds) {
      const rows = await client.query<{ id: string }>(
        `SELECT id FROM notification
         WHERE recipient_user_id = $1 AND entity_type = $2 AND entity_id = $3 AND event_type = $4 AND entity_seq < $5 AND resolved_at IS NULL
         ORDER BY change_seq FOR UPDATE`,
        [userId, event.entity_type, event.entity_id, needType, event.entity_seq],
      );
      for (const row of rows.rows) {
        await client.query(
          `UPDATE notification SET resolved_at = clock_timestamp(), resolution = $2::jsonb, change_seq = $3, updated_at = clock_timestamp()
           WHERE id = $1`,
          [row.id, JSON.stringify(resolution), await drawSeqs(client, userId)],
        );
      }
      if (rows.rows.length > 0) changed.push(userId);
    }
    return changed;
  }
}
