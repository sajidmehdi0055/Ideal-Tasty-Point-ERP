import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AppError } from '../../errors.js';
import { isRetryableTransactionError, runInSharedTransaction, TRANSACTION_RETRIES } from '../../inventory/persistence/transaction.js';
import { fieldOf, isUniqueViolation, mapRaisedPrefix } from '../../platform/pg-errors.js';
import type { StaffPosition } from '../domain/staff.js';

/** SQL of the module Staff: its own three tables only (contract 1). The audit is written by the database with the row. */
type Db = Pick<PoolClient, 'query'>;

export interface MemberRow {
  id: string; name: string; phone: string | null; position_id: string; position_name: string; department: string | null;
  joined_on: string | null; left_on: string | null; note: string | null;
  user_id: string | null; rider_id: string | null; waiter_id: string | null; version: number;
}
export type MemberValues = Pick<MemberRow, 'name' | 'phone' | 'position_id' | 'department' | 'joined_on' | 'note' | 'user_id' | 'rider_id' | 'waiter_id'>;
const MEMBER = `SELECT m.id, m.name, m.phone, m.position_id, p.name AS position_name, m.department, m.joined_on::text AS joined_on, m.left_on::text AS left_on,
  m.note, m.user_id, m.rider_id, m.waiter_id, m.version FROM staff_member m JOIN staff_position p ON p.id = m.position_id`;

export async function readMembers(db: Db, branchId: string): Promise<MemberRow[]> {
  return (await db.query<MemberRow>(`${MEMBER} WHERE m.branch_id = $1 ORDER BY lower(m.name), m.id`, [branchId])).rows;
}
export async function lockMember(client: Db, branchId: string, id: string): Promise<MemberRow | null> {
  return (await client.query<MemberRow>(`${MEMBER} WHERE m.id = $1 AND m.branch_id = $2 FOR UPDATE OF m`, [id, branchId])).rows[0] ?? null;
}

/** One writer of new records per branch, so that two people adding the same person at once see each other. */
export async function lockNewStaff(client: Db, branchId: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('staff-new:' || $1::text, 0))", [branchId]);
}
export async function findRequest(db: Db, branchId: string, userId: string, key: string): Promise<{ id: string; request_hash: string } | null> {
  return (await db.query<{ id: string; request_hash: string }>(
    'SELECT id, request_hash FROM staff_member WHERE branch_id = $1 AND created_by = $2 AND request_key = $3', [branchId, userId, key])).rows[0] ?? null;
}
export async function insertMember(client: Db, branchId: string, userId: string, values: MemberValues, request: { key: string; hash: string }): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO staff_member (id, branch_id, name, phone, position_id, department, joined_on, note, user_id, rider_id, waiter_id, request_key, request_hash, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [id, branchId, values.name, values.phone, values.position_id, values.department, values.joined_on, values.note, values.user_id, values.rider_id,
      values.waiter_id, request.key, request.hash, userId]);
  return id;
}
/** Writes the whole row (the caller holds its lock and has merged the changes). Returns the new version. */
export async function updateMember(client: Db, id: string, userId: string, values: MemberValues & { left_on: string | null }): Promise<number> {
  return (await client.query<{ version: number }>(
    `UPDATE staff_member SET name = $3, phone = $4, position_id = $5, department = $6, joined_on = $7, note = $8, user_id = $9, rider_id = $10, waiter_id = $11,
       left_on = $12, updated_by = $2 WHERE id = $1 RETURNING version`,
    [id, userId, values.name, values.phone, values.position_id, values.department, values.joined_on, values.note, values.user_id, values.rider_id,
      values.waiter_id, values.left_on])).rows[0]!.version;
}

/** `seed` false on the read-only copy, which gets the starting names with the copied rows. */
export async function readPositions(db: Db, branchId: string, seed: boolean): Promise<StaffPosition[]> {
  const read = async () => (await db.query<StaffPosition>(
    `SELECT p.id, p.name, p.active, (SELECT count(*)::int FROM staff_member m WHERE m.position_id = p.id AND m.left_on IS NULL) AS staff_count
     FROM staff_position p WHERE p.branch_id = $1 ORDER BY p.sort_order, lower(p.name), p.id`, [branchId])).rows;
  const rows = await read();
  if (rows.length > 0 || !seed) return rows;
  await db.query('SELECT staff_seed_positions($1)', [branchId]);
  return read();
}
export async function insertPosition(db: Db, branchId: string, userId: string, name: string): Promise<string> {
  const id = randomUUID();
  await db.query('INSERT INTO staff_position (id, branch_id, name, created_by) VALUES ($1, $2, $3, $4)', [id, branchId, name, userId]);
  return id;
}
/** False when the branch has no such position. */
export async function updatePosition(db: Db, branchId: string, userId: string, id: string, patch: { name?: string | undefined; active?: boolean | undefined }): Promise<boolean> {
  return ((await db.query(
    'UPDATE staff_position SET name = COALESCE($4, name), active = COALESCE($5, active), updated_by = $3 WHERE id = $1 AND branch_id = $2',
    [id, branchId, userId, patch.name ?? null, patch.active ?? null])).rowCount ?? 0) > 0;
}

/* ---------- errors ---------- */

/** Each code once: thrown by the service, and by the guards of migration 202612310900 when a race passed the service's check. */
export const STAFF_ERRORS = {
  STAFF_ACTOR: () => new AppError(403, 'FORBIDDEN', 'Only an active Owner or Manager of the branch writes staff records'),
  STAFF_DATE_FUTURE: () => new AppError(400, 'STAFF_DATE_FUTURE', 'A joining or leaving date is today or earlier'),
  STAFF_DATE_ORDER: () => new AppError(400, 'STAFF_DATE_ORDER', 'The leaving date is not before the joining date'),
  STAFF_POSITION_CLOSED: () => new AppError(409, 'STAFF_POSITION_CLOSED', 'Choose an open position'),
  STAFF_LEFT_LINKS: () => new AppError(409, 'STAFF_LEFT_LINKS', 'The login, rider and waiter of someone who left stay as they are'),
  STAFF_LOGIN_OWNER_ONLY: () => new AppError(403, 'STAFF_LOGIN_OWNER_ONLY', 'Only the Owner links a login'),
  STAFF_LOGIN_INVALID: () => new AppError(400, 'STAFF_LOGIN_INVALID', 'Choose the login of a person of this branch, not a department screen'),
  STAFF_SELF: () => new AppError(409, 'STAFF_SELF', 'Nobody marks himself as left or back'),
  STAFF_OWNER_RECORD: () => new AppError(409, 'STAFF_OWNER_RECORD', 'Only an Owner marks an Owner as left or back'),
  STAFF_LEFT_STILL_ON: () => new AppError(409, 'STAFF_LEFT_STILL_ON', 'The rider or waiter was switched on at the same moment; try again'),
} as const;

export function mapStaffError(error: unknown): unknown {
  switch (fieldOf(error, 'constraint')) {
    case 'staff_member_dates': return STAFF_ERRORS.STAFF_DATE_ORDER();
    case 'staff_position_name_unique': return new AppError(409, 'DUPLICATE_POSITION_NAME', 'A position with this name already exists');
    default: return mapRaisedPrefix(error, STAFF_ERRORS);
  }
}

/** Thrown by `work` to have the whole transaction run again (Identity: decided from a read that was overtaken). */
export class RunAgain extends Error {}
/** in_failed_sql_transaction: a POS store looked for the clashing name inside the transaction its unique index had just ended. */
const FAILED_TRANSACTION = '25P02';
const LOST_RACE = ['staff_member_user_unique', 'staff_member_rider_unique', 'staff_member_waiter_unique', 'staff_member_request'];

/**
 * One transaction over Staff, Identity and POS (contract 3): every POS call on the same pool joins it. All of it is run
 * again after a deadlock, or after a lost race on a unique index: the second run sees the other's row and answers cleanly.
 */
export async function runStaffWrite<T>(pool: Pool, work: (client: PoolClient, attempt: number) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await runInSharedTransaction(pool, client => work(client, attempt), { liveDataBulk: false });
    } catch (error) {
      const again = error instanceof RunAgain || isRetryableTransactionError(error) || fieldOf(error, 'code') === FAILED_TRANSACTION
        || (isUniqueViolation(error) && LOST_RACE.includes(fieldOf(error, 'constraint') ?? ''));
      if (!again || attempt >= TRANSACTION_RETRIES) throw mapStaffError(error);
      await new Promise(resolve => setTimeout(resolve, 5 + Math.floor(Math.random() * 20) * (attempt + 1)));
    }
  }
}
