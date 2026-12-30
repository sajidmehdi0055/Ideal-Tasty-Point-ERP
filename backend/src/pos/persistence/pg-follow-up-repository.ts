import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { fieldOf, isUniqueViolation } from '../../platform/pg-errors.js';
import type { FollowUpRepository, MadeCalls } from '../application/follow-up-service.js';
import type { Saved } from '../application/feedback-service.js';
import {
  FOLLOW_UP_DAYS_AHEAD, followUpNotFound,
  type FollowUpAction, type FollowUpAnswer, type FollowUpAnswerInput, type FollowUpCallDetail, type FollowUpCallRow, type FollowUpCancelInput,
  type FollowUpChangeInput, type FollowUpHistoryQuery, type FollowUpHistoryRow, type FollowUpListQuery, type FollowUpMakeInput, type FollowUpStatus,
  type FollowUpStep, type FollowUpSummary, type NoContactMark, type NotCallable,
} from '../domain/follow-up-calls.js';
import type { SpecialDayRow, SpecialDaysQuery } from '../domain/special-days.js';
import { readFigures, readLevelsOf, STATS_JSON } from './customer-figures-sql.js';
import { customerNotFound } from './customer-store.js';
import { readContact } from './follow-up-sql.js';
import { appendMoneyAudit } from './money-audit.js';
import type { Db } from './order-sql.js';
import { listSpecialDays } from './special-days-sql.js';
import { ts } from './sql-time.js';

type RetryKey = { key: string; hash: string };
/** R-7: the calendar day in Asia/Karachi, by the clock of the database (its guards use the same). */
const TODAY = `(clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date`;

type CallDb = Omit<FollowUpCallRow, 'customer'> & {
  customer: Omit<FollowUpCallRow['customer'], 'level' | 'first_order_at' | 'last_order_at'>; stats: { first_order_at: string | null; last_order_at: string | null };
};
const CALL_SELECT = `SELECT k.id, k.version, k.status, k.kind, k.subject, k.due_date::text AS due_date, (k.status = 'OPEN' AND k.due_date < ${TODAY}) AS overdue,
  t.tries, t.last_try_at, jsonb_build_object('id', au.id, 'name', au.display_name) AS assigned_to, cu.display_name AS created_by_name,
  ${ts('k.created_at')} AS created_at,
  jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone, 'active', c.active, 'blacklisted', c.blacklisted, 'preference', c.preference) AS customer,
  ${STATS_JSON} AS stats
FROM pos_follow_up_call k JOIN pos_customer c ON c.id = k.customer_id JOIN app_user au ON au.id = k.assigned_to JOIN app_user cu ON cu.id = k.created_by
CROSS JOIN LATERAL (SELECT count(*)::int AS tries, ${ts('max(e.created_at)')} AS last_try_at
                    FROM pos_follow_up_event e WHERE e.call_id = k.id AND e.answer = 'NO_ANSWER') t`;

/** The level is worked out for the customers of these calls only. */
async function withLevels(db: Db, branchId: string, rows: CallDb[]): Promise<FollowUpCallRow[]> {
  const levels = await readLevelsOf(db, branchId, [...new Set(rows.map(row => row.customer.id))]);
  return rows.map(({ stats, customer, ...row }) => {
    const level = levels.get(customer.id);
    return {
      ...row, customer: {
        ...customer, level: level ? { id: level.id, name: level.name, colour: level.colour } : null,
        first_order_at: stats.first_order_at, last_order_at: stats.last_order_at,
      },
    };
  });
}

async function readDetail(db: Db, branchId: string, id: string): Promise<FollowUpCallDetail> {
  const rows = (await db.query<CallDb>(`${CALL_SELECT} WHERE k.id = $1 AND k.branch_id = $2`, [id, branchId])).rows;
  if (rows.length === 0) throw followUpNotFound();
  const steps = (await db.query<FollowUpStep>(
    `SELECT e.event_no, ${ts('e.created_at')} AS at, e.action, e.answer, e.note, u.display_name AS by_name, au.display_name AS assigned_to_name,
       e.due_date::text AS due_date
     FROM pos_follow_up_event e JOIN app_user u ON u.id = e.created_by JOIN app_user au ON au.id = e.assigned_to
     WHERE e.call_id = $1 AND e.branch_id = $2 ORDER BY e.event_no`, [id, branchId])).rows;
  return { ...(await withLevels(db, branchId, rows))[0]!, steps };
}

async function checkDay(db: Db, day: string): Promise<void> {
  const { ok } = (await db.query<{ ok: boolean }>(`SELECT $1::date BETWEEN ${TODAY} AND ${TODAY} + ${FOLLOW_UP_DAYS_AHEAD} AS ok`, [day])).rows[0]!;
  if (!ok) throw new AppError(400, 'FOLLOW_UP_DATE_INVALID', `The day of a call is from today to ${FOLLOW_UP_DAYS_AHEAD} days ahead`);
}

/** R-5: which of these customers (locked by the caller, or as they are now) cannot get a call; an unknown one is a 404. */
async function notCallable(db: Db, branchId: string, ids: readonly string[], lock: boolean): Promise<NotCallable[]> {
  const found = (await db.query<{ id: string; name: string; active: boolean; no_contact: boolean }>(
    `SELECT id, name, active, no_contact_via IS NOT NULL AS no_contact FROM pos_customer WHERE branch_id = $1 AND id = ANY($2::uuid[])
     ORDER BY id${lock ? ' FOR UPDATE' : ''}`, [branchId, ids])).rows;
  if (found.length !== ids.length) throw customerNotFound();
  // A statement of its own after the locks: it sees the call of a maker who was first.
  const open = new Set((await db.query<{ customer_id: string }>(
    `SELECT customer_id FROM pos_follow_up_call WHERE branch_id = $1 AND customer_id = ANY($2::uuid[]) AND status = 'OPEN'`, [branchId, ids])).rows.map(row => row.customer_id));
  return found.flatMap(({ id, name, active, no_contact }) => {
    const reason = no_contact ? 'NO_CONTACT' as const : !active ? 'INACTIVE' as const : open.has(id) ? 'OPEN_CALL' as const : null;
    return reason ? [{ id, name, reason }] : [];
  });
}
const customersNotCallable = (customers: NotCallable[]) =>
  new AppError(409, 'CUSTOMERS_NOT_CALLABLE', 'Some of these customers cannot get a follow-up call; nothing was made', { customers });

async function storedCalls(db: Db, retry: RetryKey, auth: AuthContext): Promise<MadeCalls | null> {
  const rows = (await db.query<{ id: string; customer_id: string; request_hash: string }>(
    'SELECT id, customer_id, request_hash FROM pos_follow_up_call WHERE branch_id = $1 AND created_by = $2 AND request_key = $3 ORDER BY customer_id',
    [auth.branchId, auth.userId, retry.key])).rows;
  if (rows.length === 0) return null;
  assertSameRequest(rows[0]!.request_hash, retry.hash);
  return { calls: rows.map(({ id, customer_id }) => ({ id, customer_id })) };
}

interface CallState { id: string; customer_id: string; assigned_to: string; due_date: string; status: FollowUpStatus; version: number }

/** The call locked; an unknown one, another branch's, or (`person`) somebody else's: 404. Then its version, then whether it is open. */
async function lockCall(db: Db, auth: AuthContext, id: string, expectedVersion: number, person: string | null): Promise<CallState> {
  const call = (await db.query<CallState>(
    `SELECT id, customer_id, assigned_to, due_date::text AS due_date, status, version FROM pos_follow_up_call WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
    [id, auth.branchId])).rows[0];
  if (!call || (person !== null && call.assigned_to !== person)) throw followUpNotFound();
  if (call.version !== expectedVersion) {
    throw new AppError(409, 'FOLLOW_UP_CALL_CHANGED', 'Someone else changed this call; look at it again', { current: await readDetail(db, auth.branchId, id) });
  }
  if (call.status !== 'OPEN') throw new AppError(409, 'FOLLOW_UP_CALL_CLOSED', 'This call is closed; make a new one');
  return call;
}

async function insertSteps(db: Db, auth: AuthContext, callIds: readonly string[], action: FollowUpAction, answer: FollowUpAnswer | null, note: string | null) {
  await db.query(
    `INSERT INTO pos_follow_up_event (id, branch_id, call_id, event_no, action, answer, note, status, assigned_to, due_date, created_by)
     SELECT gen_random_uuid(), k.branch_id, k.id, k.version, $3, $4, $5, k.status, k.assigned_to, k.due_date, $6
     FROM pos_follow_up_call k WHERE k.branch_id = $1 AND k.id = ANY($2::uuid[])`, [auth.branchId, callIds, action, answer, note, auth.userId]);
}

/** One step: the call's next state and its row, together. */
async function step(db: Db, auth: AuthContext, call: CallState, next: Partial<Pick<CallState, 'assigned_to' | 'due_date' | 'status'>>,
  action: FollowUpAction, answer: FollowUpAnswer | null, note: string | null): Promise<void> {
  const { assigned_to, due_date, status } = { ...call, ...next };
  await db.query('UPDATE pos_follow_up_call SET assigned_to = $2, due_date = $3, status = $4, version = $5 WHERE id = $1',
    [call.id, assigned_to, due_date, status, call.version + 1]);
  await insertSteps(db, auth, [call.id], action, answer, note);
}

interface Mark { no_contact_via: 'CALL' | 'PAGE' | null; no_contact_by: string | null }
/** R-16: the only write of "do not contact", on a customer the caller locked; audited like every change of a customer. */
async function writeMark(db: Db, auth: AuthContext, customerId: string, before: Mark, via: Mark['no_contact_via']): Promise<void> {
  const after = (await db.query<Mark>(
    'UPDATE pos_customer SET no_contact_via = $2, no_contact_by = $3, updated_by = $4 WHERE id = $1 RETURNING no_contact_via, no_contact_by',
    [customerId, via, via === null ? null : auth.userId, auth.userId])).rows[0]!;
  await appendMoneyAudit(db, auth, { entityType: 'CUSTOMER', entityId: customerId, action: 'UPDATE', before, after });
}
async function lockMark(db: Db, branchId: string, customerId: string): Promise<Mark> {
  const mark = (await db.query<Mark>('SELECT no_contact_via, no_contact_by FROM pos_customer WHERE id = $1 AND branch_id = $2 FOR UPDATE', [customerId, branchId])).rows[0];
  if (!mark) throw customerNotFound();
  return mark;
}

/** Numbered parameters of one statement; $1 is the caller's branch. */
function parameters(branchId: string) {
  const values: unknown[] = [branchId];
  return { values, p: (value: unknown, type: string) => `$${values.push(value)}::${type}` };
}

/**
 * CRM-3 on PostgreSQL (docs/engineering/crm-3-follow-up-calls-contract.md 3, 4). Locks: the customers first, by id, then the
 * call. `person` = the only user whose calls the caller sees (R-3), null = all; the guards of the tables repeat the rules.
 */
export class PgFollowUpRepository implements FollowUpRepository {
  constructor(private readonly pool: Pool) {}

  list(query: FollowUpListQuery, person: string | null, auth: AuthContext): Promise<Page<FollowUpCallRow>> {
    const { values, p } = parameters(auth.branchId);
    const where = [`k.branch_id = $1`, `k.status = 'OPEN'`];
    if (person !== null) where.push(`k.assigned_to = ${p(person, 'uuid')}`);
    if (query.customer_id !== undefined) where.push(`k.customer_id = ${p(query.customer_id, 'uuid')}`);
    if (query.view) where.push(`k.due_date ${query.view === 'DUE' ? '<=' : '>'} ${TODAY}`);
    if (query.cursor) where.push(`(k.due_date, k.id) > (${p(query.cursor[0], 'date')}, ${p(query.cursor[1], 'uuid')})`);
    return readFigures(this.pool, async db => {
      const rows = (await db.query<CallDb>(`${CALL_SELECT} WHERE ${where.join(' AND ')} ORDER BY k.due_date, k.id LIMIT ${p(query.limit + 1, 'bigint')}`, values)).rows;
      const page = toPage(rows, query.limit, row => [row.due_date, row.id], row => row);
      return { ...page, rows: await withLevels(db, auth.branchId, page.rows) };
    });
  }

  async summary(person: string | null, auth: AuthContext): Promise<FollowUpSummary> {
    return (await readerFor(this.pool).query<FollowUpSummary>(
      `SELECT count(*) FILTER (WHERE k.due_date = ${TODAY})::int AS due_today, count(*) FILTER (WHERE k.due_date < ${TODAY})::int AS overdue,
              count(*) FILTER (WHERE k.due_date > ${TODAY})::int AS later,
              (SELECT count(*)::int FROM pos_follow_up_event e WHERE e.branch_id = $1 AND e.action = 'ANSWERED' AND ($2::uuid IS NULL OR e.created_by = $2)
                 AND e.created_at >= ${TODAY}::timestamp AT TIME ZONE 'Asia/Karachi') AS done_today
       FROM pos_follow_up_call k WHERE k.branch_id = $1 AND k.status = 'OPEN' AND ($2::uuid IS NULL OR k.assigned_to = $2)`, [auth.branchId, person])).rows[0]!;
  }

  async history(query: FollowUpHistoryQuery, person: string | null, answersOnly: boolean, auth: AuthContext): Promise<Page<FollowUpHistoryRow>> {
    const { values, p } = parameters(auth.branchId);
    const where = ['e.branch_id = $1', query.customer_id === undefined || answersOnly ? `e.action = 'ANSWERED'` : `e.action IN ('ANSWERED', 'CANCELLED', 'STOPPED')`];
    if (person !== null) where.push(`e.created_by = ${p(person, 'uuid')}`);
    if (query.customer_id !== undefined) where.push(`k.customer_id = ${p(query.customer_id, 'uuid')}`);
    if (query.from !== undefined) {
      where.push(`e.created_at >= ${p(query.from, 'date')}::timestamp AT TIME ZONE 'Asia/Karachi'`,
        `e.created_at < (${p(query.to, 'date')} + 1)::timestamp AT TIME ZONE 'Asia/Karachi'`);
    }
    if (query.cursor) where.push(`(e.created_at, e.id) < (${p(query.cursor[0], 'timestamptz')}, ${p(query.cursor[1], 'uuid')})`);
    const rows = (await readerFor(this.pool).query<FollowUpHistoryRow & { sort_text: string }>(
      `SELECT e.id, e.call_id, ${ts('e.created_at')} AS at, e.created_at::text AS sort_text, e.action, k.kind, k.subject, e.answer, e.note, u.display_name AS by_name,
         CASE WHEN e.answer = 'NO_ANSWER' THEN e.due_date::text END AS next_date, jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone) AS customer
       FROM pos_follow_up_event e JOIN pos_follow_up_call k ON k.id = e.call_id JOIN pos_customer c ON c.id = k.customer_id JOIN app_user u ON u.id = e.created_by
       WHERE ${where.join(' AND ')} ORDER BY e.created_at DESC, e.id DESC LIMIT ${p(query.limit + 1, 'bigint')}`, values)).rows;
    return toPage(rows, query.limit, row => [row.sort_text, row.id], ({ sort_text: _s, ...row }) => { void _s; return row; });
  }

  get(id: string, person: string | null, auth: AuthContext): Promise<FollowUpCallDetail> {
    return readFigures(this.pool, async db => {
      if (person !== null) {
        // R-3: his open call, or one that his own answer closed; not what a colleague wrote after the call went to him.
        const seen = (await db.query(
          `SELECT 1 FROM pos_follow_up_call k WHERE k.id = $1 AND k.branch_id = $2 AND CASE WHEN k.status = 'OPEN' THEN k.assigned_to = $3
             ELSE EXISTS (SELECT 1 FROM pos_follow_up_event e WHERE e.call_id = k.id AND e.event_no = k.version AND e.action = 'ANSWERED' AND e.created_by = $3) END`,
          [id, auth.branchId, person])).rows;
        if (seen.length === 0) throw followUpNotFound();
      }
      return readDetail(db, auth.branchId, id);
    });
  }

  findRequest(retry: RetryKey, auth: AuthContext): Promise<MadeCalls | null> {
    return storedCalls(readerFor(this.pool), retry, auth);
  }

  async make(input: FollowUpMakeInput, retry: RetryKey, auth: AuthContext): Promise<Saved<MadeCalls>> {
    try {
      return await withRetriedTransaction(this.pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`pos_follow_up_call:${auth.branchId}:${auth.userId}:${retry.key}`]);
        const earlier = await storedCalls(client, retry, auth);
        if (earlier) return { value: earlier, replay: true };
        await checkDay(client, input.due_date);
        if (input.special_date !== undefined) await checkDay(client, input.special_date);
        const blocked = await notCallable(client, auth.branchId, input.customer_ids, true);
        if (blocked.length > 0) throw customersNotCallable(blocked);
        const calls = [...input.customer_ids].sort().map(customer_id => ({ id: randomUUID(), customer_id }));
        await client.query(
          `INSERT INTO pos_follow_up_call (id, branch_id, customer_id, kind, subject, assigned_to, due_date, request_key, request_hash, created_by, special_date)
           SELECT x.id, $1, x.customer_id, $4, $5, $6, $7, $8, $9, $10, $11 FROM unnest($2::uuid[], $3::uuid[]) AS x(id, customer_id)`,
          [auth.branchId, calls.map(call => call.id), calls.map(call => call.customer_id), input.kind, input.subject ?? null, input.assigned_to, input.due_date,
            retry.key, retry.hash, auth.userId, input.special_date ?? null]);
        await insertSteps(client, auth, calls.map(call => call.id), 'MADE', null, null);
        return { value: { calls }, replay: false };
      });
    } catch (error) {
      if (isUniqueViolation(error) && fieldOf(error, 'constraint') === 'pos_follow_up_call_one_open') {
        throw customersNotCallable(await notCallable(readerFor(this.pool), auth.branchId, input.customer_ids, false));
      }
      throw error;
    }
  }

  answer(id: string, input: FollowUpAnswerInput, person: string | null, auth: AuthContext): Promise<FollowUpCallDetail> {
    return withRetriedTransaction(this.pool, async client => {
      let mark: Mark | null = null;
      if (input.answer === 'NO_CONTACT') {
        // The customer of a call never changes: he is locked before the call.
        const customer = (await client.query<{ customer_id: string }>(
          'SELECT customer_id FROM pos_follow_up_call WHERE id = $1 AND branch_id = $2', [id, auth.branchId])).rows[0];
        if (!customer) throw followUpNotFound();
        mark = await lockMark(client, auth.branchId, customer.customer_id);
      }
      const call = await lockCall(client, auth, id, input.expected_version, person);
      if (input.next_date !== undefined) await checkDay(client, input.next_date);
      await step(client, auth, call, input.next_date !== undefined ? { due_date: input.next_date } : { status: 'DONE' }, 'ANSWERED', input.answer, input.note ?? null);
      if (mark) await writeMark(client, auth, call.customer_id, mark, 'CALL');
      return readDetail(client, auth.branchId, id);
    });
  }

  change(id: string, input: FollowUpChangeInput, auth: AuthContext): Promise<FollowUpCallDetail> {
    return withRetriedTransaction(this.pool, async client => {
      const call = await lockCall(client, auth, id, input.expected_version, null);
      const next = { assigned_to: input.assigned_to ?? call.assigned_to, due_date: input.due_date ?? call.due_date };
      if (next.due_date !== call.due_date) await checkDay(client, next.due_date);
      if (next.assigned_to !== call.assigned_to || next.due_date !== call.due_date) await step(client, auth, call, next, 'CHANGED', null, null);
      return readDetail(client, auth.branchId, id);
    });
  }

  cancel(id: string, input: FollowUpCancelInput, auth: AuthContext): Promise<FollowUpCallDetail> {
    return withRetriedTransaction(this.pool, async client => {
      const call = await lockCall(client, auth, id, input.expected_version, null);
      await step(client, auth, call, { status: 'CANCELLED' }, 'CANCELLED', null, input.reason);
      return readDetail(client, auth.branchId, id);
    });
  }

  setNoContact(customerId: string, noContact: boolean, auth: AuthContext): Promise<{ no_contact: NoContactMark | null; stopped_call: boolean }> {
    return withRetriedTransaction(this.pool, async client => {
      const mark = await lockMark(client, auth.branchId, customerId);
      let stopped = false;
      if ((mark.no_contact_via !== null) !== noContact) {
        const open = noContact ? (await client.query<CallState>(
          `SELECT id, customer_id, assigned_to, due_date::text AS due_date, status, version FROM pos_follow_up_call
           WHERE branch_id = $1 AND customer_id = $2 AND status = 'OPEN' FOR UPDATE`, [auth.branchId, customerId])).rows[0] : undefined;
        if (open) await step(client, auth, open, { status: 'CANCELLED' }, 'STOPPED', null, null);
        stopped = open !== undefined;
        await writeMark(client, auth, customerId, mark, noContact ? 'PAGE' : null);
      }
      return { no_contact: (await readContact(client, auth.branchId, customerId)).no_contact, stopped_call: stopped };
    });
  }

  specialDays(query: SpecialDaysQuery, auth: AuthContext): Promise<Page<SpecialDayRow>> {
    return listSpecialDays(this.pool, auth.branchId, query);
  }

  async userNames(ids: readonly string[], auth: AuthContext): Promise<{ id: string; name: string }[]> {
    return (await readerFor(this.pool).query<{ id: string; name: string }>(
      'SELECT id, display_name AS name FROM app_user WHERE branch_id = $1 AND id = ANY($2::uuid[]) ORDER BY lower(display_name), id', [auth.branchId, ids])).rows;
  }
}
