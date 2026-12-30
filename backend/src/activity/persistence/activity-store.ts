import type { PoolClient } from 'pg';
import type { ActivityLogRow, FilterKind, Section } from '../domain/activity-types.js';

/**
 * Mahir 11.1 (contract 2): the only three reads of audit rows, each a SECURITY DEFINER function that limits itself to
 * one branch, 31 days and 501 rows. The runtime role can read neither the view nor the audit tables.
 */
type Db = Pick<PoolClient, 'query'>;
const iso = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export interface LogFilter {
  branchId: string; from: string; to: string; sections: readonly Section[];
  /** What the person may not see inside those sections (contract 6); null = nothing is left out. */
  hidden: readonly string[] | null; kind: FilterKind | null; person: string | null;
}
export async function readLogPage(db: Db, filter: LogFilter & {
  important: boolean; ids: readonly string[] | null; before: { at: string; id: string } | null; limit: number;
}): Promise<ActivityLogRow[]> {
  return (await db.query<ActivityLogRow>({
    name: 'mahir111-log-page',
    text: `SELECT p.source, p.id, ${iso('p.occurred_at')} AS at, p.occurred_at::text AS at_text, p.section, p.kind, p.important, p.actor_id, p.actor_role, p.entity_type,
             p.action, p.entity_id, p.before_data, p.after_data, p.ip
           FROM activity_log_page($1, $2::timestamptz, $3::timestamptz, $4::text[], $5::text[], $6::text[], $7::boolean, $8::text, $9::uuid[], $10::timestamptz, $11::uuid, $12::integer) p`,
    values: [filter.branchId, new Date(filter.from), new Date(filter.to), filter.sections, filter.hidden, filter.kind === null ? null : [filter.kind], filter.important,
      filter.person, filter.ids, filter.before?.at ?? null, filter.before?.id ?? null, filter.limit],
  })).rows;
}

export async function readLogCounts(db: Db, filter: LogFilter): Promise<Map<string, { total: number; important: number }>> {
  const { rows } = await db.query<{ section: string; total: string; important: string }>({
    name: 'mahir111-log-counts',
    text: `SELECT c.section, c.total::text AS total, c.important::text AS important
           FROM activity_log_counts($1, $2::timestamptz, $3::timestamptz, $4::text[], $5::text[], $6::text[], $7::text) c`,
    values: [filter.branchId, new Date(filter.from), new Date(filter.to), filter.sections, filter.hidden, filter.kind === null ? null : [filter.kind], filter.person],
  });
  return new Map(rows.map(row => [row.section, { total: Number(row.total), important: Number(row.important) }]));
}

export interface OrderEventRow {
  at: string; kind: 'BILL_REPRINTED' | 'READY_BEFORE_TAKE_BACK' | 'READY_TAKEN_BACK'; actor_id: string; department_id: string | null;
  copy_no: number | null; batch_no: number | null; line_ids: string[] | null;
}
export async function readOrderEvents(db: Db, branchId: string, orderId: string): Promise<OrderEventRow[]> {
  return (await db.query<OrderEventRow>({
    name: 'mahir111-order-events',
    text: `SELECT ${iso('e.occurred_at')} AS at, e.kind, e.actor_id, e.department_id, e.copy_no, e.batch_no, e.line_ids FROM activity_order_events($1, $2::uuid) e ORDER BY e.occurred_at, e.id`,
    values: [branchId, orderId],
  })).rows;
}
