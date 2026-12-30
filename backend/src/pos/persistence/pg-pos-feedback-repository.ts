import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { likePattern, toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { fieldOf, isUniqueViolation } from '../../platform/pg-errors.js';
import type { PosFeedbackRepository, Saved } from '../application/feedback-service.js';
import {
  complaintNo, complaintNotFound, complaintSearch, LOW_RATING_BELOW, nextComplaintState, type ComplaintCreateInput, type ComplaintDetail, type ComplaintFilters,
  type ComplaintListQuery, type ComplaintRow, type ComplaintState, type ComplaintStepInput, type ComplaintSummary, type ReviewCreateInput,
  type ReviewFilters, type ReviewListQuery, type ReviewRow, type ReviewSummary,
} from '../domain/feedback-schemas.js';
import { phoneOwner } from './customer-store.js';
import { drawDocNumber } from './money-audit.js';
import type { Db } from './order-sql.js';
import { ts } from './sql-time.js';

type RetryKey = { key: string; hash: string };
type Cursor = [string, string];

/** R-5: worked out at the moment of reading, never stored. */
const OVERDUE = `(c.status IN ('OPEN', 'IN_PROGRESS') AND COALESCE(c.due_at < now(), false))`;
/** R-9. LEAST ignores the ratings that were not given. */
const LOW = `(LEAST(r.food, r.delivery, r.staff) < ${LOW_RATING_BELOW})`;
const ORDER_JSON = `CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('id', o.id, 'order_number', o.order_number) END`;

const COMPLAINT_SELECT = `SELECT c.id, c.complaint_number::text AS complaint_number, ${ts('c.created_at')} AS created_at, c.created_at::text AS sort_text,
  ${ORDER_JSON} AS "order", c.contact_name, c.contact_phone, c.category, c.subject, c.priority, c.status, ${OVERDUE} AS overdue,
  CASE WHEN au.id IS NULL THEN NULL ELSE jsonb_build_object('id', au.id, 'name', au.display_name) END AS assigned_to,
  ${ts('c.due_at')} AS due_at, c.version`;
const COMPLAINT_FROM = `FROM pos_complaint c LEFT JOIN pos_order o ON o.id = c.order_id LEFT JOIN app_user au ON au.id = c.assigned_to`;
type ComplaintDb = Omit<ComplaintRow, 'complaint_no'> & { complaint_number: string; sort_text: string };
const toComplaint = <T extends { complaint_number: string; sort_text: string }>({ complaint_number, sort_text: _s, ...row }: T) => {
  void _s;
  return { ...row, complaint_no: complaintNo(Number(complaint_number)) };
};

const REVIEW_SELECT = `SELECT r.id, ${ts('r.created_at')} AS created_at, r.created_at::text AS sort_text, ${ORDER_JSON} AS "order", r.contact_name,
  r.contact_phone, r.food, r.delivery, r.staff, r.remark, ${LOW} AS low, u.display_name AS created_by_name,
  c.id AS complaint_id, c.complaint_number::text AS complaint_number
FROM pos_review r JOIN app_user u ON u.id = r.created_by LEFT JOIN pos_order o ON o.id = r.order_id LEFT JOIN pos_complaint c ON c.review_id = r.id`;
type ReviewDb = Omit<ReviewRow, 'complaint' | 'complaint_made'> & { sort_text: string; complaint_id: string | null; complaint_number: string | null };
const toReview = ({ sort_text: _s, complaint_id, complaint_number, ...row }: ReviewDb): ReviewRow => {
  void _s;
  return {
    ...row, complaint: complaint_id === null ? null : { id: complaint_id, complaint_no: complaintNo(Number(complaint_number)) }, complaint_made: complaint_id !== null,
  };
};

/** Numbered parameters of one statement; `$1` is always the caller's branch. */
function conditions(alias: 'c' | 'r', branchId: string, filters: { customer_id?: string | undefined; from?: string | undefined; to?: string | undefined }) {
  const values: unknown[] = [branchId];
  const p = (value: unknown) => { values.push(value); return `$${values.length}`; };
  const where = [`${alias}.branch_id = $1`];
  if (filters.customer_id !== undefined) where.push(`${alias}.customer_id = ${p(filters.customer_id)}::uuid`);
  // R-10: calendar days in Asia/Karachi.
  if (filters.from !== undefined) where.push(`${alias}.created_at >= (${p(filters.from)}::date::timestamp AT TIME ZONE 'Asia/Karachi')`);
  if (filters.to !== undefined) where.push(`${alias}.created_at < ((${p(filters.to)}::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi')`);
  const newest = (cursor: Cursor | undefined, limit: number) => {
    if (cursor) where.push(`(${alias}.created_at, ${alias}.id) < (${p(cursor[0])}::timestamptz, ${p(cursor[1])}::uuid)`);
    return `WHERE ${where.join(' AND ')} ORDER BY ${alias}.created_at DESC, ${alias}.id DESC LIMIT ${p(limit)}`;
  };
  return { values, p, where, newest };
}

/** The complaint filters; `status` only for the list and the CSV (the summary counts every status). */
function complaintConditions(branchId: string, filters: ComplaintFilters, withStatus: boolean) {
  const built = conditions('c', branchId, filters);
  const { p, where } = built;
  if (withStatus && filters.status !== undefined) {
    where.push(`(c.status = ANY(${p(filters.status)}::text[])${filters.status.includes('OVERDUE') ? ` OR ${OVERDUE}` : ''})`);
  }
  if (filters.category !== undefined) where.push(`c.category = ANY(${p(filters.category)}::text[])`);
  if (filters.priority !== undefined) where.push(`c.priority = ANY(${p(filters.priority)}::text[])`);
  if (filters.assigned_to === 'none') where.push('c.assigned_to IS NULL');
  else if (filters.assigned_to !== undefined) where.push(`c.assigned_to = ${p(filters.assigned_to)}::uuid`);
  if (filters.search !== undefined) {
    const search = complaintSearch(filters.search);
    const any: string[] = [];
    if (search.number !== null) any.push(`c.complaint_number = ${p(search.number)}::bigint`);
    if (!search.only_complaint) {
      if (search.number !== null) any.push(`o.order_number = ${p(search.number)}::bigint`);
      any.push(`c.contact_name ILIKE ${p(likePattern(filters.search))}`);
      if (search.phone !== null) {
        const digits = p(search.phone);
        any.push(`regexp_replace(c.contact_phone, '[^0-9]', '', 'g') LIKE '%' || ${digits}::text || '%'`,
          `pos_phone_key(c.contact_phone) LIKE '%' || pos_phone_key(${digits}::text) || '%'`);
      }
    }
    where.push(`(${any.join(' OR ')})`);
  }
  return built;
}

/** The transaction lock and the stored row of an earlier request with this key (409 for another body). */
async function earlierRequest(db: Db, table: 'pos_complaint' | 'pos_review', retry: RetryKey, auth: AuthContext, lock: boolean): Promise<string | null> {
  if (lock) {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`${table}:${auth.branchId}:${auth.userId}:${retry.key}`]);
  }
  const stored = (await db.query<{ id: string; request_hash: string }>(
    `SELECT id, request_hash FROM ${table} WHERE branch_id = $1 AND created_by = $2 AND request_key = $3`, [auth.branchId, auth.userId, retry.key])).rows[0];
  if (!stored) return null;
  assertSameRequest(stored.request_hash, retry.hash);
  return stored.id;
}

/** The order's customer (undefined: no such order in this branch). */
async function orderCustomer(db: Db, branchId: string, orderId: string): Promise<string | null | undefined> {
  return (await db.query<{ customer_id: string | null }>('SELECT customer_id FROM pos_order WHERE id = $1 AND branch_id = $2', [orderId, branchId])).rows[0]?.customer_id;
}

/** R-7: the order's customer, else the customer with exactly this phone, else none. */
async function customerOf(db: Db, branchId: string, orderCustomerId: string | null | undefined, phone: string | null | undefined): Promise<string | null> {
  return orderCustomerId ?? (phone ? await phoneOwner(db, branchId, phone, null) : null);
}

async function readDetail(db: Db, branchId: string, id: string): Promise<ComplaintDetail> {
  const row = (await db.query<Omit<ComplaintDetail, 'complaint_no'> & { complaint_number: string; sort_text: string }>(
    `${COMPLAINT_SELECT}, c.description, c.received_via, cu.display_name AS created_by_name, c.review_id,
       CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('id', o.id, 'order_number', o.order_number, 'order_type', o.order_type,
         'created_at', ${ts('o.created_at')}) END AS "order",
       COALESCE((SELECT jsonb_agg(jsonb_build_object('order_line_id', l.id, 'item_name', l.item_name, 'size_name', l.size_name, 'quantity', l.quantity)
                   ORDER BY l.line_no)
                 FROM pos_complaint_line cl JOIN pos_order_line l ON l.id = cl.order_line_id WHERE cl.complaint_id = c.id), '[]'::jsonb) AS lines,
       (SELECT jsonb_agg(jsonb_build_object('event_no', e.event_no, 'at', ${ts('e.created_at')}, 'by_name', eu.display_name, 'note', e.note,
                 'status', e.status, 'priority', e.priority, 'assigned_to_name', ea.display_name, 'due_at', ${ts('e.due_at')}) ORDER BY e.event_no)
        FROM pos_complaint_event e JOIN app_user eu ON eu.id = e.created_by LEFT JOIN app_user ea ON ea.id = e.assigned_to
        WHERE e.complaint_id = c.id) AS events
     ${COMPLAINT_FROM} JOIN app_user cu ON cu.id = c.created_by
     WHERE c.id = $1 AND c.branch_id = $2`, [id, branchId])).rows[0];
  if (!row) throw complaintNotFound();
  return toComplaint(row);
}

async function readReview(db: Db, branchId: string, id: string): Promise<ReviewRow> {
  return toReview((await db.query<ReviewDb>(`${REVIEW_SELECT} WHERE r.id = $1 AND r.branch_id = $2`, [id, branchId])).rows[0]!);
}

async function insertEvent(db: Db, auth: AuthContext, complaintId: string, eventNo: number, state: ComplaintState, note: string | null): Promise<void> {
  await db.query(
    `INSERT INTO pos_complaint_event (id, branch_id, complaint_id, event_no, note, status, priority, assigned_to, due_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [randomUUID(), auth.branchId, complaintId, eventNo, note, state.status, state.priority, state.assigned_to, state.due_at, auth.userId]);
}

async function alreadyComplaint(db: Db, branchId: string, reviewId: string): Promise<AppError | null> {
  const row = (await db.query<{ id: string; complaint_number: string }>(
    'SELECT id, complaint_number::text AS complaint_number FROM pos_complaint WHERE review_id = $1 AND branch_id = $2', [reviewId, branchId])).rows[0];
  return row ? new AppError(409, 'REVIEW_ALREADY_COMPLAINT', 'This review already has a complaint',
    { complaint: { id: row.id, complaint_no: complaintNo(Number(row.complaint_number)) } }) : null;
}

/** Mahir 9.1 on PostgreSQL (docs/engineering/mahir-9.1-complaints-reviews-contract.md 3, 5); the guards of the tables repeat the rules. */
export class PgPosFeedbackRepository implements PosFeedbackRepository {
  constructor(private readonly pool: Pool) {}

  async listComplaints(query: ComplaintListQuery, auth: AuthContext): Promise<Page<ComplaintRow>> {
    const rows = await this.complaintRows(query, query.cursor, query.limit + 1, auth);
    return toPage(rows, query.limit, row => [row.sort_text, row.id], toComplaint);
  }

  async exportComplaints(filters: ComplaintFilters, limit: number, auth: AuthContext): Promise<ComplaintRow[]> {
    return (await this.complaintRows(filters, undefined, limit, auth)).map(toComplaint);
  }

  private async complaintRows(filters: ComplaintFilters, cursor: Cursor | undefined, limit: number, auth: AuthContext): Promise<ComplaintDb[]> {
    const { values, newest } = complaintConditions(auth.branchId, filters, true);
    const tail = newest(cursor, limit);
    return (await readerFor(this.pool).query<ComplaintDb>(`${COMPLAINT_SELECT} ${COMPLAINT_FROM} ${tail}`, values)).rows;
  }

  async complaintSummary(filters: ComplaintFilters, auth: AuthContext): Promise<ComplaintSummary> {
    const { values, where } = complaintConditions(auth.branchId, filters, false);
    const of = (status: string) => `count(*) FILTER (WHERE c.status = '${status}')::int`;
    return (await readerFor(this.pool).query<ComplaintSummary>(
      `SELECT ${of('OPEN')} AS open, ${of('IN_PROGRESS')} AS in_progress, count(*) FILTER (WHERE ${OVERDUE})::int AS overdue,
              ${of('RESOLVED')} AS resolved, ${of('CLOSED')} AS closed, ${of('CANCELLED')} AS cancelled
       ${COMPLAINT_FROM} WHERE ${where.join(' AND ')}`, values)).rows[0]!;
  }

  getComplaint(id: string, auth: AuthContext): Promise<ComplaintDetail> {
    return readDetail(readerFor(this.pool), auth.branchId, id);
  }

  async findComplaintRequest(retry: RetryKey, auth: AuthContext): Promise<ComplaintDetail | null> {
    const db = readerFor(this.pool);
    const earlier = await earlierRequest(db, 'pos_complaint', retry, auth, false);
    return earlier === null ? null : readDetail(db, auth.branchId, earlier);
  }

  async createComplaint(input: ComplaintCreateInput, retry: RetryKey, auth: AuthContext): Promise<Saved<ComplaintDetail>> {
    try {
      return await withRetriedTransaction(this.pool, async client => {
        const earlier = await earlierRequest(client, 'pos_complaint', retry, auth, true);
        if (earlier !== null) return { value: await readDetail(client, auth.branchId, earlier), replay: true };
        let orderId = input.order_id ?? null;
        if (input.review_id) {
          const review = (await client.query<{ order_id: string | null }>(
            'SELECT order_id FROM pos_review WHERE id = $1 AND branch_id = $2', [input.review_id, auth.branchId])).rows[0];
          if (!review) throw new AppError(404, 'REVIEW_NOT_FOUND', 'Review not found');
          const made = await alreadyComplaint(client, auth.branchId, input.review_id);
          if (made) throw made;
          orderId = review.order_id;
        }
        const orderInvalid = () => new AppError(400, 'COMPLAINT_ORDER_INVALID', 'This order or item was not found; choose it again');
        const orderCustomerId = orderId === null ? null : await orderCustomer(client, auth.branchId, orderId);
        if (orderCustomerId === undefined) throw orderInvalid();
        const lineIds = input.order_line_ids ?? [];
        if (lineIds.length > 0) {
          const found = (await client.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM pos_order_line WHERE order_id = $1 AND branch_id = $2 AND id = ANY($3::uuid[])', [orderId, auth.branchId, lineIds])).rows[0]!.n;
          if (found !== lineIds.length) throw orderInvalid();
        }
        const customerId = await customerOf(client, auth.branchId, orderCustomerId, input.contact_phone);
        const id = randomUUID();
        const state: ComplaintState = { status: 'OPEN', priority: input.priority, assigned_to: input.assigned_to ?? null, due_at: input.due_at ?? null };
        const number = await drawDocNumber(client, auth.branchId, 'COMPLAINT');
        await client.query(
          `INSERT INTO pos_complaint (id, branch_id, complaint_number, order_id, customer_id, review_id, contact_name, contact_phone, category, received_via,
             subject, description, request_key, request_hash, priority, assigned_to, due_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
          [id, auth.branchId, number, orderId, customerId, input.review_id ?? null, input.contact_name ?? null, input.contact_phone ?? null, input.category,
            input.received_via, input.subject, input.description ?? null, retry.key, retry.hash, state.priority, state.assigned_to, state.due_at, auth.userId]);
        await insertEvent(client, auth, id, 1, state, null);
        if (lineIds.length > 0) {
          await client.query(
            `INSERT INTO pos_complaint_line (id, branch_id, complaint_id, order_id, order_line_id, created_by)
             SELECT gen_random_uuid(), $1, $2, $3, l.id, $4 FROM unnest($5::uuid[]) AS l(id)`, [auth.branchId, id, orderId, auth.userId, lineIds]);
        }
        return { value: await readDetail(client, auth.branchId, id), replay: false };
      });
    } catch (error) {
      // Two complaints at once from one review: the unique index lets one in.
      if (input.review_id && isUniqueViolation(error) && fieldOf(error, 'constraint') === 'pos_complaint_one_per_review') {
        throw await alreadyComplaint(readerFor(this.pool), auth.branchId, input.review_id) ?? error;
      }
      throw error;
    }
  }

  stepComplaint(id: string, input: ComplaintStepInput, auth: AuthContext): Promise<ComplaintDetail> {
    return withRetriedTransaction(this.pool, async client => {
      const now = (await client.query<ComplaintState & { version: number }>(
        `SELECT c.status, c.priority, c.assigned_to, ${ts('c.due_at')} AS due_at, c.version FROM pos_complaint c
         WHERE c.id = $1 AND c.branch_id = $2 FOR UPDATE`, [id, auth.branchId])).rows[0];
      if (!now) throw complaintNotFound();
      if (now.version !== input.expected_version) {
        throw new AppError(409, 'COMPLAINT_CHANGED', 'Someone else changed this complaint; look at it again', { current: await readDetail(client, auth.branchId, id) });
      }
      const next = nextComplaintState(now, input);
      await client.query('UPDATE pos_complaint SET status = $2, priority = $3, assigned_to = $4, due_at = $5, version = $6 WHERE id = $1',
        [id, next.status, next.priority, next.assigned_to, next.due_at, now.version + 1]);
      await insertEvent(client, auth, id, now.version + 1, next, input.note ?? null);
      return readDetail(client, auth.branchId, id);
    });
  }

  async userNames(ids: readonly string[], auth: AuthContext): Promise<{ id: string; name: string }[]> {
    return (await readerFor(this.pool).query<{ id: string; name: string }>(
      'SELECT id, display_name AS name FROM app_user WHERE branch_id = $1 AND id = ANY($2::uuid[]) ORDER BY lower(display_name), id', [auth.branchId, ids])).rows;
  }

  async listReviews(query: ReviewListQuery, auth: AuthContext): Promise<Page<ReviewRow>> {
    return toPage(await this.reviewRows(query, query.cursor, query.limit + 1, auth), query.limit, row => [row.sort_text, row.id], toReview);
  }

  async exportReviews(filters: ReviewFilters, limit: number, auth: AuthContext): Promise<ReviewRow[]> {
    return (await this.reviewRows(filters, undefined, limit, auth)).map(toReview);
  }

  private async reviewRows(filters: ReviewFilters, cursor: Cursor | undefined, limit: number, auth: AuthContext): Promise<ReviewDb[]> {
    const { values, newest } = conditions('r', auth.branchId, filters);
    const tail = newest(cursor, limit);
    return (await readerFor(this.pool).query<ReviewDb>(`${REVIEW_SELECT} ${tail}`, values)).rows;
  }

  async reviewSummary(filters: ReviewFilters, auth: AuthContext): Promise<ReviewSummary> {
    const { values, where } = conditions('r', auth.branchId, filters);
    return (await readerFor(this.pool).query<ReviewSummary>(
      `SELECT round(sum(COALESCE(r.food, 0) + COALESCE(r.delivery, 0) + COALESCE(r.staff, 0))::numeric
                / NULLIF(sum(num_nonnulls(r.food, r.delivery, r.staff)), 0), 1)::float8 AS average,
              count(*)::int AS count, count(*) FILTER (WHERE ${LOW})::int AS low,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM pos_complaint c WHERE c.review_id = r.id))::int AS complaints
       FROM pos_review r WHERE ${where.join(' AND ')}`, values)).rows[0]!;
  }

  createReview(input: ReviewCreateInput, retry: RetryKey, auth: AuthContext): Promise<Saved<ReviewRow>> {
    return withRetriedTransaction(this.pool, async client => {
      const earlier = await earlierRequest(client, 'pos_review', retry, auth, true);
      if (earlier !== null) return { value: await readReview(client, auth.branchId, earlier), replay: true };
      const orderCustomerId = input.order_id ? await orderCustomer(client, auth.branchId, input.order_id) : null;
      if (orderCustomerId === undefined) throw new AppError(400, 'REVIEW_ORDER_INVALID', 'This order was not found; choose it again');
      const id = randomUUID();
      await client.query(
        `INSERT INTO pos_review (id, branch_id, order_id, customer_id, contact_name, contact_phone, food, delivery, staff, remark, request_key,
           request_hash, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [id, auth.branchId, input.order_id ?? null, await customerOf(client, auth.branchId, orderCustomerId, input.contact_phone), input.contact_name ?? null,
          input.contact_phone ?? null, input.food ?? null, input.delivery ?? null, input.staff ?? null, input.remark ?? null, retry.key, retry.hash, auth.userId]);
      return { value: await readReview(client, auth.branchId, id), replay: false };
    });
  }
}
