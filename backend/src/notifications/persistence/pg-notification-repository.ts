import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { withTransaction } from '../../inventory/persistence/transaction.js';
import type { ActionRecord, NotificationChange, NotificationRepository, Viewer } from '../application/ports.js';
import type { MarkReadInput, Notification, NotificationListQuery } from '../domain/notification.js';
import type { NotificationAction, NotificationKind, Resolution } from '../domain/templates.js';
import { drawSeqs, lockCursors, notifyUsers } from './cursor.js';
import { skipConfirmedDeliveries } from './pg-push-store.js';

const COLUMNS = `n.id, n.change_seq, n.event_type, n.kind, n.title, n.body, n.link, n.actions, n.entity_type, n.entity_id, n.payload,
  n.occurrences, n.escalation_step, n.created_at, n.updated_at, n.read_at, n.acted_at, n.resolved_at, n.resolution`;

/**
 * The viewer's own rows that they may still see (2.4): the required
 * permission is still effective, same branch, and for a Kitchen user the
 * record's location is in their kitchen set (S2 `inventory_kitchen_of`; fails
 * closed without a link or a location). Parameters $1 … $5 = viewerParams().
 */
const VISIBLE = `n.recipient_user_id = $1 AND n.branch_id = $2 AND n.required_permission = ANY($3::text[])
  AND ($4::text <> 'KITCHEN' OR ($5::uuid IS NOT NULL AND inventory_kitchen_of(n.location_id) = $5::uuid))`;

const viewerParams = (v: Viewer) => [v.userId, v.branchId, v.permissions, v.role, v.kitchenLocationId];

interface Row {
  id: string; change_seq: string; event_type: string; kind: NotificationKind; title: string; body: string; link: string;
  actions: NotificationAction[]; entity_type: string; entity_id: string; payload: Record<string, unknown>; occurrences: number;
  escalation_step: number; created_at: Date; updated_at: Date; read_at: Date | null; acted_at: Date | null; resolved_at: Date | null;
  resolution: Resolution | null;
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

export function toNotification(row: Row): Notification {
  return {
    id: row.id, seq: Number(row.change_seq), event_type: row.event_type, kind: row.kind, title: row.title, body: row.body,
    link: row.link, actions: row.resolved_at ? [] : row.actions, entity_type: row.entity_type, entity_id: row.entity_id,
    payload: row.payload, occurrences: row.occurrences, escalation_step: row.escalation_step,
    created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString(),
    read_at: iso(row.read_at), acted_at: iso(row.acted_at), resolved_at: iso(row.resolved_at), resolution: row.resolution,
  };
}

export class PgNotificationRepository implements NotificationRepository {
  constructor(private readonly pool: Pool) {}

  private async counts(viewer: Viewer) {
    const result = await this.pool.query<{ unread: number; action: number; last_seq: string | null }>(
      `SELECT count(*) FILTER (WHERE n.read_at IS NULL)::int AS unread,
              count(*) FILTER (WHERE n.kind = 'ACTION' AND n.resolved_at IS NULL)::int AS action,
              (SELECT last_seq FROM notification_user_cursor WHERE user_id = $1) AS last_seq
       FROM notification n WHERE ${VISIBLE}`,
      viewerParams(viewer),
    );
    const row = result.rows[0]!;
    return { unreadCount: row.unread, actionCount: row.action, lastSeq: Number(row.last_seq ?? 0) };
  }

  async list(viewer: Viewer, query: NotificationListQuery) {
    const items = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM notification n
       WHERE ${VISIBLE}
         AND n.created_at > clock_timestamp() - make_interval(days => $6)
         AND ($7 = 'all' OR ($7 = 'unread' AND n.read_at IS NULL) OR ($7 = 'action' AND n.kind = 'ACTION' AND n.resolved_at IS NULL))
         AND ($8::uuid IS NULL OR (n.created_at, n.id) < (SELECT b.created_at, b.id FROM notification b WHERE b.id = $8 AND b.recipient_user_id = $1))
       ORDER BY n.created_at DESC, n.id DESC
       LIMIT $9`,
      [...viewerParams(viewer), query.days, query.filter, query.before_id ?? null, query.limit],
    );
    const counts = await this.counts(viewer);
    return { items: items.rows.map(toNotification), unread_count: counts.unreadCount, action_count: counts.actionCount, last_seq: counts.lastSeq };
  }

  async get(viewer: Viewer, id: string): Promise<Notification | null> {
    const result = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM notification n WHERE ${VISIBLE} AND n.id = $6`, [...viewerParams(viewer), id]);
    return result.rows[0] ? toNotification(result.rows[0]) : null;
  }

  async markRead(viewer: Viewer, input: MarkReadInput) {
    const ids = 'ids' in input ? [...new Set(input.ids)] : null;
    const found = await withTransaction(this.pool, async (client) => {
      if (ids) {
        const visible = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM notification n WHERE ${VISIBLE} AND n.id = ANY($6::uuid[])`, [...viewerParams(viewer), ids],
        );
        if (visible.rows[0]!.n !== ids.length) return false;
      }
      await lockCursors(client, [viewer.userId]);
      const targets = await client.query<{ id: string }>(
        `SELECT n.id FROM notification n WHERE ${VISIBLE} AND n.read_at IS NULL AND ($6::uuid[] IS NULL OR n.id = ANY($6::uuid[]))
         ORDER BY n.change_seq FOR UPDATE`,
        [...viewerParams(viewer), ids],
      );
      if (targets.rows.length === 0) return true;
      const first = await drawSeqs(client, viewer.userId, targets.rows.length);
      await client.query(
        `UPDATE notification n SET read_at = clock_timestamp(), change_seq = t.seq, updated_at = clock_timestamp()
         FROM unnest($1::uuid[], $2::bigint[]) AS t(id, seq) WHERE n.id = t.id`,
        [targets.rows.map(r => r.id), targets.rows.map((_, i) => first + i)],
      );
      await notifyUsers(client, [viewer.userId]);
      return true;
    });
    return { found, unreadCount: (await this.counts(viewer)).unreadCount };
  }

  async markDelivered(viewer: Viewer, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    // Lock order (cursor.ts): the viewer's cursor before any notification row.
    await withTransaction(this.pool, async (client) => {
      await lockCursors(client, [viewer.userId]);
      await client.query(
        `UPDATE notification n SET live_delivered_at = clock_timestamp() WHERE ${VISIBLE} AND n.id = ANY($6::uuid[])`,
        [...viewerParams(viewer), ids],
      );
      // P1b: the visible app has it live, so its pending phone pushes of those versions are skipped (no double alert, 3.2).
      await skipConfirmedDeliveries(client, viewer.userId, ids);
    });
  }

  async summary(viewer: Viewer) {
    return this.counts(viewer);
  }

  async changesSince(viewer: Viewer, seq: number, limit: number): Promise<NotificationChange[]> {
    const result = await this.pool.query<Row & { visible: boolean }>(
      `SELECT ${COLUMNS}, (${VISIBLE}) AS visible FROM notification n
       WHERE n.recipient_user_id = $1 AND n.change_seq > $6 ORDER BY n.change_seq LIMIT $7`,
      [...viewerParams(viewer), seq, limit],
    );
    return result.rows.map(row => ({ seq: Number(row.change_seq), notification: row.visible ? toNotification(row) : null }));
  }

  /**
   * One notification_action row (and acted_at for APPLIED), in the lock order
   * of every notification transaction (cursor.ts): the user's cursor FIRST,
   * then the notification row, and only then the insert (its foreign key
   * takes KEY SHARE on that row, already held). The old order (insert, then
   * cursor) deadlocked with the worker resolving the same notification
   * (40P01, QA 2026-12-10). A deadlock or serialization failure is retried,
   * so the row is not lost; after the last attempt the error reaches the
   * caller, which logs NOTIFICATION_ACTION_NOT_RECORDED.
   */
  async recordAction(record: ActionRecord): Promise<'WRITTEN' | 'IGNORED'> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.recordActionOnce(record);
      } catch (error) {
        if (attempt >= RECORD_ACTION_ATTEMPTS || !isRetryable(error)) throw error;
      }
    }
  }

  private async recordActionOnce(record: ActionRecord): Promise<'WRITTEN' | 'IGNORED'> {
    return withTransaction(this.pool, async (client) => {
      const target = await client.query<{ recipient_user_id: string; entity_type: string; entity_id: string }>(
        'SELECT recipient_user_id, entity_type, entity_id FROM notification WHERE id = $1', [record.notificationId],
      );
      const row = target.rows[0];
      if (!row || row.recipient_user_id !== record.userId || row.entity_type !== record.entityType || row.entity_id !== record.entityId) {
        return 'IGNORED' as const;
      }
      // Lock order: 1. the user's cursor, 2. the notification row, 3. the action row.
      await lockCursors(client, [record.userId]);
      const locked = await client.query<{ acted_at: Date | null }>('SELECT acted_at FROM notification WHERE id = $1 FOR UPDATE', [record.notificationId]);
      await client.query(
        `INSERT INTO notification_action (id, notification_id, user_id, actor_role, action, channel, entity_type, entity_id, outcome, http_status, error_code)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [randomUUID(), record.notificationId, record.userId, record.role, record.action, record.channel, record.entityType, record.entityId,
          record.outcome, record.httpStatus, record.errorCode],
      );
      if (record.outcome === 'APPLIED' && locked.rows[0] && locked.rows[0].acted_at === null) {
        const seq = await drawSeqs(client, record.userId);
        await client.query('UPDATE notification SET acted_at = clock_timestamp(), change_seq = $2, updated_at = clock_timestamp() WHERE id = $1',
          [record.notificationId, seq]);
        await notifyUsers(client, [record.userId]);
      }
      return 'WRITTEN' as const;
    });
  }
}

/** recordAction: attempts in all when PostgreSQL reports a deadlock (40P01) or serialization failure (40001). */
export const RECORD_ACTION_ATTEMPTS = 3;

function isRetryable(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
  return code === '40P01' || code === '40001';
}
