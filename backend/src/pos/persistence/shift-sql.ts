import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { money, signedPaisa } from '../domain/bill-math.js';
import { withLabel } from '../domain/bill-tax.js';
import type { ShiftsQuery } from '../domain/pay-schemas.js';
import type { CashEntry, CreditRequest, ShiftDetail, ShiftFigures, ShiftSummary } from '../domain/pay-types.js';
import { paisa } from '../domain/schemas.js';
import { CREDIT_REQUEST_SELECT } from './credit-request-sql.js';
import { appendMoneyAudit } from './money-audit.js';
import { validationError } from './pos-errors.js';
import { ts } from './sql-time.js';
import { publicRequest, readApprovalRequests } from './pos5-sql.js';
import { CASH_OUT_SPLIT_COLUMNS, expenseByHeadSql } from './report-sql.js';
import type { Approver } from '../application/approver-port.js';
import type { CashEntryWrite, ExpensesQuery } from '../domain/pay-schemas.js';
import type { ExpenseRow, ExpenseTotals } from '../domain/pay-types.js';

/**
 * Cashier shifts and their cash account (docs/engineering/pos-3-contract.md
 * 6.7, 8; PKQ-06, PKQ-36; review MINOR-2). Figures are computed in SQL from
 * the shift's entries, payments and collections (indexes 2.5). Amounts of
 * CASH_OUT are stored negative; figures and cash_out_total show them positive.
 */
type Db = Pick<PoolClient, 'query'>;
const UNIQUE_VIOLATION = '23505';
export const ENTRIES_SHOWN = 300;

export const shiftNotFound = () => new AppError(404, 'POS_SHIFT_NOT_FOUND', 'Shift not found');
export const expenseHeadNotFound = () => new AppError(404, 'EXPENSE_HEAD_NOT_FOUND', 'Expense head not found');

export const SHIFT_SUMMARY_SELECT = `SELECT s.id, s.business_day_id, to_char(d.business_date, 'YYYY-MM-DD') AS business_date,
  s.pos_counter_id AS counter_id, c.name AS counter_name, s.cashier_id, cu.display_name AS cashier_name, s.status,
  ${ts('s.opened_at')} AS opened_at, ${ts('s.closed_at')} AS closed_at, clu.display_name AS closed_by_name,
  s.expected_cash::text AS expected_cash, s.counted_cash::text AS counted_cash, s.cash_difference::text AS cash_difference,
  (SELECT COALESCE(-sum(e.amount), 0)::numeric(14,2)::text FROM pos_cash_entry e WHERE e.shift_id = s.id AND e.kind = 'CASH_OUT') AS cash_out_total,
  s.closed_by AS closed_by_id, s.reviewed_at IS NOT NULL AS reviewed,
  (SELECT COALESCE(-sum(e.amount), 0)::numeric(14,2)::text FROM pos_cash_entry e WHERE e.shift_id = s.id AND e.kind = 'REFUND') AS cash_refund_total`;
export const SHIFT_FROM = `FROM pos_shift s
JOIN pos_business_day d ON d.id = s.business_day_id
JOIN pos_counter c ON c.id = s.pos_counter_id
JOIN app_user cu ON cu.id = s.cashier_id
LEFT JOIN app_user clu ON clu.id = s.closed_by`;

/** The caller's OPEN shift (start data: one index lookup, no figures). */
export async function readOwnOpenShift(db: Db, auth: AuthContext): Promise<ShiftSummary | null> {
  return (await db.query<ShiftSummary>({
    name: 'pos5-own-open-shift',
    text: `${SHIFT_SUMMARY_SELECT} ${SHIFT_FROM} WHERE s.cashier_id = $1 AND s.branch_id = $2 AND s.status = 'OPEN'`, values: [auth.userId, auth.branchId],
  })).rows[0] ?? null;
}

export async function readFigures(db: Db, branchId: string, shiftId: string): Promise<ShiftFigures> {
  const row = (await db.query<Omit<ShiftFigures, 'by_method'> & { by_method: ShiftFigures['by_method']; status: string; stored_expected: string | null }>({
    name: 'pos5-shift-figures',
    text: `SELECT s.opening_float::text AS opening_float, s.status, s.expected_cash::text AS stored_expected,
                  COALESCE(e.sale, 0)::numeric(14,2)::text AS cash_sales, COALESCE(e.collection, 0)::numeric(14,2)::text AS cash_collections,
                  COALESCE(e.cash_in, 0)::numeric(14,2)::text AS cash_in, COALESCE(-e.cash_out, 0)::numeric(14,2)::text AS cash_out,
                  COALESCE(e.total, 0)::numeric(14,2)::text AS expected_cash,
                  COALESCE((SELECT jsonb_agg(jsonb_build_object('method_id', m.id, 'method_name', m.name, 'kind', m.kind,
                              'sales', COALESCE(p.sales, 0)::numeric(14,2)::text, 'collections', COALESCE(k.collections, 0)::numeric(14,2)::text,
                              'count', COALESCE(p.n, 0) + COALESCE(k.n, 0)) ORDER BY m.sort_order, lower(m.name), m.id)
                            FROM pos_payment_method m
                            LEFT JOIN (SELECT method_id, sum(amount) AS sales, count(*)::int AS n FROM pos_payment WHERE shift_id = s.id GROUP BY method_id) p
                              ON p.method_id = m.id
                            LEFT JOIN (SELECT method_id, sum(amount) AS collections, count(*)::int AS n FROM pos_credit_collection WHERE shift_id = s.id
                                       GROUP BY method_id) k ON k.method_id = m.id
                            WHERE m.branch_id = s.branch_id AND (m.active OR p.method_id IS NOT NULL OR k.method_id IS NOT NULL)), '[]'::jsonb) AS by_method,
                  (SELECT COALESCE(sum(b.total), 0)::numeric(14,2)::text FROM pos_bill b WHERE b.shift_id = s.id) AS sales_total,
                  (SELECT count(*)::int FROM pos_bill b WHERE b.shift_id = s.id) AS bill_count,
                  (SELECT COALESCE(sum(p.amount), 0)::numeric(14,2)::text FROM pos_payment p WHERE p.shift_id = s.id AND p.method_kind = 'CREDIT') AS credit_total,
                  (SELECT count(*)::int FROM pos_credit_request r WHERE r.shift_id = s.id AND r.status = 'PENDING') AS pending_credit_requests,
                  (SELECT COALESCE(sum(p.amount), 0)::numeric(14,2)::text FROM pos_payment p JOIN pos_bill b ON b.id = p.bill_id
                    WHERE p.shift_id = s.id AND p.method_kind = 'CASH' AND b.rider_settlement_id IS NOT NULL) AS rider_cash,
                  COALESCE(-e.rider_change, 0)::numeric(14,2)::text AS rider_change_out,
                  COALESCE(e.rider_change_back, 0)::numeric(14,2)::text AS rider_change_back,
                  COALESCE(-e.refund, 0)::numeric(14,2)::text AS cash_refunds, COALESCE(e.rider_debt, 0)::numeric(14,2)::text AS rider_debt_received,
                  COALESCE((SELECT jsonb_agg(jsonb_build_object('method_name', x.method_name, 'kind', x.method_kind, 'payout_kind', x.payout_kind,
                              'amount', x.amount::numeric(14,2)::text, 'count', x.n) ORDER BY x.method_name, x.payout_kind)
                            FROM (SELECT p.method_name, p.method_kind, p.payout_kind, sum(p.amount) AS amount, count(*)::int AS n
                                  FROM pos_refund r JOIN pos_refund_part p ON p.refund_id = r.id WHERE r.shift_id = s.id
                                  GROUP BY p.method_name, p.method_kind, p.payout_kind) x), '[]'::jsonb) AS refunds_by_method,
                  e.cash_out_expense::numeric(14,2)::text AS cash_out_expense, e.cash_out_handover::numeric(14,2)::text AS cash_out_handover,
                  e.cash_out_other::numeric(14,2)::text AS cash_out_other, e.expense_corrections::numeric(14,2)::text AS expense_corrections,
                  ${expenseByHeadSql('pos_cash_entry', 'x.shift_id = s.id')} AS expenses_by_head
           FROM pos_shift s
           LEFT JOIN LATERAL (SELECT sum(amount) FILTER (WHERE kind = 'SALE') AS sale, sum(amount) FILTER (WHERE kind = 'COLLECTION') AS collection,
                                     sum(amount) FILTER (WHERE kind = 'CASH_IN') AS cash_in, sum(amount) FILTER (WHERE kind = 'CASH_OUT') AS cash_out,
                                     sum(amount) FILTER (WHERE kind = 'RIDER_CHANGE') AS rider_change,
                                     sum(amount) FILTER (WHERE kind = 'RIDER_CHANGE_BACK') AS rider_change_back,
                                     sum(amount) FILTER (WHERE kind = 'REFUND') AS refund, sum(amount) FILTER (WHERE kind = 'RIDER_DEBT') AS rider_debt,
                                     sum(amount) AS total, ${CASH_OUT_SPLIT_COLUMNS}
                              FROM pos_cash_entry e WHERE e.shift_id = s.id) e ON true
           WHERE s.id = $1 AND s.branch_id = $2`,
    values: [shiftId, branchId],
  })).rows[0]!;
  const { status, stored_expected: stored, ...figures } = row;
  // For a CLOSED shift the stored value (it equals the account; the account never changes after the close).
  return { ...figures, expected_cash: status === 'CLOSED' && stored !== null ? stored : figures.expected_cash };
}

async function readEntries(db: Db, shiftId: string): Promise<CashEntry[]> {
  return (await db.query<Omit<CashEntry, 'bill_label'> & { bill_mark: string | null }>({
    name: 'pos5-shift-entries',
    text: `SELECT e.id, e.kind, e.amount::text AS amount, e.reason, b.bill_number::int AS bill_number, b.bill_mark, k.collection_number::int AS collection_number,
                  ${ts('e.created_at')} AS created_at, rs.slip_number::int AS rider_slip_number, rt.receipt_number::int AS rider_receipt_number,
                  rf.refund_number::int AS refund_number, dp.payment_number::int AS debt_payment_number, dr.name AS rider_name,
                  e.expense_head_name, hu.display_name AS handover_to_name, e.corrects_entry_id,
                  EXISTS (SELECT 1 FROM pos_cash_entry x WHERE x.corrects_entry_id = e.id) AS corrected
           FROM pos_cash_entry e
           LEFT JOIN app_user hu ON hu.id = e.handover_to
           LEFT JOIN pos_refund_part rfp ON rfp.id = e.refund_part_id
           LEFT JOIN pos_refund rf ON rf.id = rfp.refund_id
           LEFT JOIN pos_rider_debt_payment dp ON dp.id = e.rider_debt_payment_id
           LEFT JOIN pos_rider dr ON dr.id = dp.rider_id
           LEFT JOIN pos_payment p ON p.id = e.payment_id
           LEFT JOIN pos_bill b ON b.id = p.bill_id
           LEFT JOIN pos_credit_collection k ON k.id = e.collection_id
           LEFT JOIN pos_rider_slip rs ON rs.id = e.rider_slip_id
           LEFT JOIN pos_rider_settlement rt ON rt.id = e.rider_settlement_id
           WHERE e.shift_id = $1 ORDER BY e.created_at DESC, e.id DESC LIMIT ${ENTRIES_SHOWN + 1}`,
    values: [shiftId],
  })).rows.map(withLabel);
}

export async function readShiftDetail(db: Db, branchId: string, id: string): Promise<ShiftDetail | null> {
  const head = (await db.query<ShiftSummary & { close_note: string | null; reviewed_by_name: string | null; reviewed_at: string | null;
    review_note: string | null; server_time: string }>({
    name: 'pos5-shift-detail',
    text: `${SHIFT_SUMMARY_SELECT}, s.close_note, ru.display_name AS reviewed_by_name, ${ts('s.reviewed_at')} AS reviewed_at, s.review_note,
                  ${ts('clock_timestamp()')} AS server_time
           ${SHIFT_FROM} LEFT JOIN app_user ru ON ru.id = s.reviewed_by WHERE s.id = $1 AND s.branch_id = $2`,
    values: [id, branchId],
  })).rows[0];
  if (!head) return null;
  const figures = await readFigures(db, branchId, id);
  const entries = await readEntries(db, id);
  return { ...head, figures, entries: entries.slice(0, ENTRIES_SHOWN), entries_truncated: entries.length > ENTRIES_SHOWN };
}

/** A shift the caller may see: his own (pos.shift.own) or any with pos.shift.manage; otherwise "not found" (6.7). */
function maySee(auth: AuthContext, cashierId: string): boolean {
  return cashierId === auth.userId ? hasPermission(auth, 'pos.shift.own') : hasPermission(auth, 'pos.shift.manage');
}

export async function getShift(pool: Pool, auth: AuthContext, id: string): Promise<ShiftDetail> {
  const detail = await readShiftDetail(readerFor(pool), auth.branchId, id);
  if (!detail || !maySee(auth, detail.cashier_id)) throw shiftNotFound();
  return detail;
}

export async function currentShift(pool: Pool, auth: AuthContext): Promise<ShiftDetail | null> {
  const db = readerFor(pool);
  const own = await readOwnOpenShift(db, auth);
  return own ? readShiftDetail(db, auth.branchId, own.id) : null;
}

/** 6.7 open: one OPEN shift per cashier and per counter (unique indexes), in the OPEN day (guard), with its FLOAT entry. */
export async function openShift(pool: Pool, auth: AuthContext, input: { pos_counter_id: string; opening_float: string }): Promise<ShiftDetail> {
  const conflict = async (db: Db) => {
    const own = await readOwnOpenShift(db, auth);
    if (own) return new AppError(409, 'SHIFT_ALREADY_OPEN', `Your shift is already open at ${own.counter_name}`, { shift: own });
    const other = (await db.query<{ cashier_name: string; opened_at: string }>({
      name: 'pos3-counter-open-shift',
      text: `SELECT u.display_name AS cashier_name, ${ts('s.opened_at')} AS opened_at FROM pos_shift s JOIN app_user u ON u.id = s.cashier_id
             WHERE s.pos_counter_id = $1 AND s.status = 'OPEN'`,
      values: [input.pos_counter_id],
    })).rows[0];
    if (other) return new AppError(409, 'COUNTER_HAS_OPEN_SHIFT', `${other.cashier_name} has a shift open at this counter`, other);
    return null;
  };
  try {
    return await withRetriedTransaction(pool, async client => {
      const refs = (await client.query<{ day_id: string | null; counter: { name: string; active: boolean } | null }>({
        name: 'pos3-shift-refs',
        text: `SELECT (SELECT id FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN') AS day_id,
                      (SELECT jsonb_build_object('name', name, 'active', active) FROM pos_counter WHERE id = $2 AND branch_id = $1) AS counter`,
        values: [auth.branchId, input.pos_counter_id],
      })).rows[0]!;
      if (!refs.counter) throw new AppError(404, 'POS_COUNTER_NOT_FOUND', 'POS counter not found');
      if (!refs.day_id) throw new AppError(409, 'NO_OPEN_DAY', 'The business day is not started; start the day first');
      if (!refs.counter.active) throw new AppError(409, 'COUNTER_INACTIVE', `${refs.counter.name} is switched off`);
      if (auth.role === 'STATION') throw new AppError(403, 'STATION_NOT_ALLOWED', 'A department screen cannot do this');
      const known = await conflict(client);
      if (known) throw known;
      const id = randomUUID();
      await client.query({
        name: 'pos3-insert-shift',
        text: `INSERT INTO pos_shift (id, branch_id, business_day_id, pos_counter_id, cashier_id, opening_float) VALUES ($1, $2, $3, $4, $5, $6)`,
        values: [id, auth.branchId, refs.day_id, input.pos_counter_id, auth.userId, input.opening_float],
      });
      await client.query({
        name: 'pos3-insert-float',
        text: `INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, created_by) VALUES ($1, $2, $3, 'FLOAT', $4, $5)`,
        values: [randomUUID(), auth.branchId, id, input.opening_float, auth.userId],
      });
      await appendMoneyAudit(client, auth, {
        entityType: 'SHIFT', entityId: id, action: 'OPEN', before: null,
        after: { business_day_id: refs.day_id, pos_counter_id: input.pos_counter_id, opening_float: input.opening_float },
      });
      return (await readShiftDetail(client, auth.branchId, id))!;
    });
  } catch (error) {
    // A lost race on the one-open-shift indexes (2.2 notes), or the day closed meanwhile (guard).
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION && 'constraint' in error
      && (error.constraint === 'pos_shift_one_open_per_cashier' || error.constraint === 'pos_shift_one_open_per_counter')) {
      const known = await conflict(pool);
      if (known) throw known;
      if (error.constraint === 'pos_shift_one_open_per_cashier') throw new AppError(409, 'SHIFT_ALREADY_OPEN', 'Your shift is already open');
      throw new AppError(409, 'COUNTER_HAS_OPEN_SHIFT', 'A shift is already open at this counter');
    }
    if (typeof error === 'object' && error !== null && 'message' in error && /opens only in the OPEN business day/.test(String(error.message))) {
      throw new AppError(409, 'NO_OPEN_DAY', 'The business day is not started; start the day first');
    }
    throw error;
  }
}

interface LockedShift { id: string; cashier_id: string; status: string; reviewed_by: string | null; closed_by: string | null }

async function lockShift(client: Db, branchId: string, id: string): Promise<LockedShift | null> {
  return (await client.query<LockedShift>({
    name: 'pos3-lock-shift', text: 'SELECT id, cashier_id, status, reviewed_by, closed_by FROM pos_shift WHERE id = $1 AND branch_id = $2 FOR UPDATE',
    values: [id, branchId],
  })).rows[0] ?? null;
}

async function accountOf(client: Db, shiftId: string): Promise<string> {
  return (await client.query<{ n: string }>({
    name: 'pos3-shift-account', text: 'SELECT COALESCE(sum(amount), 0)::numeric(14,2)::text AS n FROM pos_cash_entry WHERE shift_id = $1', values: [shiftId],
  })).rows[0]!.n;
}

/**
 * Mahir 1.10 (contract 6.2 step 3): the stored answer of this key, read-only, before the receiver's password is
 * asked: the same hash -> the answer; another -> 409 IDEMPOTENCY_CONFLICT; none -> null.
 */
export async function findCashReplay(pool: Pool, auth: AuthContext, retry: { key: string; hash: string }): Promise<{ shift: ShiftDetail; replay: boolean } | null> {
  const db = readerFor(pool);
  const stored = (await db.query<{ shift_id: string; request_hash: string }>({
    name: 'pos3-cash-stored',
    text: 'SELECT shift_id, request_hash FROM pos_cash_entry WHERE branch_id = $1 AND created_by = $2 AND request_key = $3',
    values: [auth.branchId, auth.userId, retry.key],
  })).rows[0];
  if (!stored) return null;
  assertSameRequest(stored.request_hash, retry.hash);
  return { shift: (await readShiftDetail(db, auth.branchId, stored.shift_id))!, replay: true };
}

const alreadyCorrected = () => new AppError(409, 'EXPENSE_ALREADY_CORRECTED', 'This expense was already corrected');

/**
 * 2.4 "Cash in / out": retry identity, own OPEN shift, the drawer never below zero. Mahir 1.10: an expense, a
 * cash handover to `receiver` (checked by Identity before the call) or the correction of an expense.
 */
export async function cashEntry(pool: Pool, auth: AuthContext, shiftId: string, input: CashEntryWrite,
  retry: { key: string; hash: string }, receiver: Approver | null = null): Promise<{ shift: ShiftDetail; replay: boolean }> {
  try {
    return await cashEntryUnit(pool, auth, shiftId, input, retry, receiver);
  } catch (error) {
    // A lost race on the one-correction index (the shift lock serialises its own entries; kept as a last line).
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION && 'constraint' in error
      && error.constraint === 'pos_cash_entry_one_correction') throw alreadyCorrected();
    throw error;
  }
}

async function cashEntryUnit(pool: Pool, auth: AuthContext, shiftId: string, input: CashEntryWrite,
  retry: { key: string; hash: string }, receiver: Approver | null): Promise<{ shift: ShiftDetail; replay: boolean }> {
  return withRetriedTransaction(pool, async client => {
    await client.query({
      name: 'pos3-cash-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', values: [`pos-cash:${auth.branchId}:${auth.userId}:${retry.key}`],
    });
    const stored = (await client.query<{ shift_id: string; request_hash: string }>({
      name: 'pos3-cash-stored',
      text: 'SELECT shift_id, request_hash FROM pos_cash_entry WHERE branch_id = $1 AND created_by = $2 AND request_key = $3',
      values: [auth.branchId, auth.userId, retry.key],
    })).rows[0];
    if (stored) {
      assertSameRequest(stored.request_hash, retry.hash);
      return { shift: (await readShiftDetail(client, auth.branchId, stored.shift_id))!, replay: true };
    }
    await cashOutInShift(client, auth, shiftId, input, retry, receiver);
    return { shift: (await readShiftDetail(client, auth.branchId, shiftId))!, replay: false };
  });
}

/** 8.4 close: by its cashier, or by a pos.shift.manage holder for a shift left open. */
export async function closeShift(pool: Pool, auth: AuthContext, shiftId: string, input: { counted_cash: string; expected_cash: string; note?: string | null | undefined }): Promise<ShiftDetail> {
  return withRetriedTransaction(pool, async client => {
    const shift = await lockShift(client, auth.branchId, shiftId);
    if (!shift || !maySee(auth, shift.cashier_id)) throw shiftNotFound();
    if (shift.status !== 'OPEN') throw new AppError(409, 'SHIFT_NOT_OPEN', 'This shift is already closed', { shift: await readShiftDetail(client, auth.branchId, shiftId) });
    const pending = (await client.query<CreditRequest>({
      name: 'pos3-shift-pending-requests', text: `${CREDIT_REQUEST_SELECT} WHERE r.shift_id = $1 AND r.status = 'PENDING' ORDER BY r.created_at, r.id`,
      values: [shiftId],
    })).rows;
    if (pending.length > 0) {
      throw new AppError(409, 'SHIFT_HAS_PENDING_CREDIT', 'A credit approval of this shift is still waiting; withdraw it or wait for the decision', {
        credit_requests: pending,
      });
    }
    // POS-5 (6.12, 3.5): a refund request naming this shift waits (the cash leaves this drawer on approval).
    const refunds = (await client.query<{ id: string }>({
      name: 'pos5-shift-pending-refunds', text: `SELECT id FROM pos_approval_request WHERE shift_id = $1 AND status = 'PENDING' ORDER BY created_at, id`,
      values: [shiftId],
    })).rows.map(row => row.id);
    if (refunds.length > 0) {
      throw new AppError(409, 'SHIFT_HAS_PENDING_REFUND', 'A refund request paid from this shift is waiting; it must be decided or withdrawn first', {
        approval_requests: (await readApprovalRequests(client, refunds)).map(publicRequest),
      });
    }
    const expected = await accountOf(client, shiftId);
    if (paisa(expected) !== paisa(input.expected_cash)) {
      throw new AppError(409, 'SHIFT_CHANGED', 'The shift figures changed since you opened the dialog', { figures: await readFigures(client, auth.branchId, shiftId) });
    }
    const difference = paisa(input.counted_cash) - paisa(expected);
    const note = input.note ?? null;
    if (difference !== 0n && note === null) {
      throw new AppError(400, 'CLOSE_NOTE_REQUIRED', 'The counted cash differs from the expected cash; write the reason');
    }
    await client.query({
      name: 'pos3-close-shift',
      text: `UPDATE pos_shift SET status = 'CLOSED', expected_cash = $2, counted_cash = $3, cash_difference = $4, close_note = $5, closed_by = $6 WHERE id = $1`,
      values: [shiftId, expected, input.counted_cash, money(difference), note, auth.userId],
    });
    await appendMoneyAudit(client, auth, {
      entityType: 'SHIFT', entityId: shiftId, action: 'CLOSE', before: { status: 'OPEN' },
      after: {
        status: 'CLOSED', expected_cash: expected, counted_cash: input.counted_cash, cash_difference: money(difference), close_note: note,
        closed_by: auth.userId, own_shift: shift.cashier_id === auth.userId,
      },
    });
    return (await readShiftDetail(client, auth.branchId, shiftId))!;
  });
}

/** 8.4 review: once, by a pos.shift.manage holder who is neither its cashier nor its closer (ADR-0005, review MINOR-2). */
export async function reviewShift(pool: Pool, auth: AuthContext, shiftId: string, note: string | null): Promise<ShiftDetail> {
  return withRetriedTransaction(pool, async client => {
    const shift = await lockShift(client, auth.branchId, shiftId);
    if (!shift) throw shiftNotFound();
    if (shift.status !== 'CLOSED') throw new AppError(409, 'SHIFT_NOT_CLOSED', 'A shift is reviewed after it is closed');
    if (shift.reviewed_by !== null) {
      const detail = (await readShiftDetail(client, auth.branchId, shiftId))!;
      throw new AppError(409, 'SHIFT_ALREADY_REVIEWED', 'This shift was already reviewed', { reviewed_by_name: detail.reviewed_by_name, reviewed_at: detail.reviewed_at });
    }
    if (shift.cashier_id === auth.userId || shift.closed_by === auth.userId) {
      throw new AppError(403, 'OWN_SHIFT_REVIEW', 'Nobody reviews his own shift or a shift he closed');
    }
    await client.query({
      name: 'pos3-review-shift', text: 'UPDATE pos_shift SET reviewed_by = $2, review_note = $3 WHERE id = $1', values: [shiftId, auth.userId, note],
    });
    await appendMoneyAudit(client, auth, { entityType: 'SHIFT', entityId: shiftId, action: 'REVIEW', before: null, after: { review_note: note } });
    return (await readShiftDetail(client, auth.branchId, shiftId))!;
  });
}

export async function listShifts(pool: Pool, auth: AuthContext, query: ShiftsQuery): Promise<{ page: Page<ShiftSummary>; notReviewed: number }> {
  const db = readerFor(pool);
  const cursor = query.cursor ?? null;
  const rows = (await db.query<ShiftSummary & { sort_text: string }>({
    name: 'pos3-shifts',
    text: `${SHIFT_SUMMARY_SELECT}, s.opened_at::text AS sort_text ${SHIFT_FROM}
           WHERE s.branch_id = $1 AND ($2::uuid IS NULL OR s.business_day_id = $2) AND ($3::text IS NULL OR s.status = $3)
             AND ($4::boolean IS NULL OR (s.reviewed_at IS NOT NULL) = $4) AND ($5::uuid IS NULL OR s.cashier_id = $5)
             AND ($6::timestamptz IS NULL OR (s.opened_at, s.id) < ($6::timestamptz, $7::uuid))
           ORDER BY s.opened_at DESC, s.id DESC LIMIT $8`,
    values: [auth.branchId, query.day_id ?? null, query.status ?? null, query.reviewed ?? null, query.cashier_id ?? null,
      cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
  })).rows;
  const notReviewed = (await db.query<{ n: number }>({
    name: 'pos3-shifts-not-reviewed',
    text: `SELECT count(*)::int AS n FROM pos_shift WHERE branch_id = $1 AND status = 'CLOSED' AND reviewed_at IS NULL`, values: [auth.branchId],
  })).rows[0]!.n;
  return { page: toPage(rows, query.limit, row => [row.sort_text, row.id], ({ sort_text: _s, ...row }) => { void _s; return row; }), notReviewed };
}

/** Open shifts of a day (day close blockers, 6.11). */
export async function openShiftsOfDay(db: Db, dayId: string): Promise<ShiftSummary[]> {
  return (await db.query<ShiftSummary>({
    name: 'pos5-day-open-shifts', text: `${SHIFT_SUMMARY_SELECT} ${SHIFT_FROM} WHERE s.business_day_id = $1 AND s.status = 'OPEN' ORDER BY s.opened_at, s.id`,
    values: [dayId],
  })).rows;
}

/**
 * 2.4 "Cash in / out" after its replay check: the caller's own shift locked
 * FOR UPDATE, OPEN (409 SHIFT_NOT_OPEN), the drawer never below zero (409
 * CASH_OUT_EXCEEDS_DRAWER), the entry with its retry columns, and
 * pos_money_audit SHIFT / CASH_IN or CASH_OUT. Runs in the caller's transaction.
 */
async function cashOutInShift(client: PoolClient, auth: AuthContext, shiftId: string,
  input: CashEntryWrite, retry: { key: string; hash: string }, receiver: Approver | null): Promise<{ entryId: string; drawerAfter: string }> {
  const shift = await lockShift(client, auth.branchId, shiftId);
  if (!shift || shift.cashier_id !== auth.userId) throw shiftNotFound();
  if (shift.status !== 'OPEN') throw new AppError(409, 'SHIFT_NOT_OPEN', 'This shift is closed', { shift: await readShiftDetail(client, auth.branchId, shiftId) });
  // Mahir 1.10 (contract 6.2 step 4): the head of the branch (locked against a rename until commit), its name copied.
  let headName: string | null = null;
  if (input.expense_head_id !== undefined) {
    const head = (await client.query<{ name: string; active: boolean }>({
      name: 'mahir110-cash-head', text: 'SELECT name, active FROM pos_expense_head WHERE id = $1 AND branch_id = $2 FOR SHARE',
      values: [input.expense_head_id, auth.branchId],
    })).rows[0];
    if (!head) throw expenseHeadNotFound();
    if (!head.active) throw new AppError(409, 'EXPENSE_HEAD_INACTIVE', `The expense head ${head.name} is switched off`);
    headName = head.name;
  }
  // D-9: a correction undoes, in full and once, an expense of this same shift.
  if (input.corrects_entry_id !== undefined) {
    const target = (await client.query<{ shift_id: string; kind: string; amount: string; expense_head_id: string | null; corrected: boolean }>({
      name: 'mahir110-cash-corrects',
      text: `SELECT e.shift_id, e.kind, (-e.amount)::numeric(14,2)::text AS amount, e.expense_head_id,
                    EXISTS (SELECT 1 FROM pos_cash_entry x WHERE x.corrects_entry_id = e.id) AS corrected
             FROM pos_cash_entry e WHERE e.id = $1 AND e.branch_id = $2`,
      values: [input.corrects_entry_id, auth.branchId],
    })).rows[0];
    if (!target || target.shift_id !== shiftId || target.kind !== 'CASH_OUT' || target.expense_head_id === null) {
      throw new AppError(409, 'NOT_A_CORRECTABLE_EXPENSE', 'Only an expense of this open shift can be corrected here');
    }
    if (target.corrected) throw alreadyCorrected();
    if (paisa(target.amount) !== paisa(input.amount)) throw validationError(['amount'], `A correction is the full amount of the expense (Rs ${target.amount})`);
  }
  const drawer = paisa(await accountOf(client, shiftId));
  if (input.kind === 'CASH_OUT' && paisa(input.amount) > drawer) {
    throw new AppError(409, 'CASH_OUT_EXCEEDS_DRAWER', `Cash out cannot be more than the cash in the drawer (Rs ${money(drawer)})`, {
      expected_cash: money(drawer),
    });
  }
  const id = randomUUID();
  const amount = input.kind === 'CASH_OUT' ? `-${input.amount}` : input.amount;
  const reason = input.reason ?? null;
  await client.query({
    name: 'mahir110-insert-cash-entry',
    text: `INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, reason, request_key, request_hash, created_by,
                                      expense_head_id, expense_head_name, handover_to, corrects_entry_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    values: [id, auth.branchId, shiftId, input.kind, amount, reason, retry.key, retry.hash, auth.userId,
      input.expense_head_id ?? null, headName, receiver?.id ?? null, input.corrects_entry_id ?? null],
  });
  const after = money(drawer + signedPaisa(amount));
  await appendMoneyAudit(client, auth, {
    entityType: 'SHIFT', entityId: shiftId, action: input.kind, before: { expected_cash: money(drawer) },
    after: {
      entry_id: id, amount: input.amount, reason, expected_cash: after,
      ...(headName !== null ? { expense_head_id: input.expense_head_id, expense_head_name: headName } : {}),
      ...(receiver ? { handover_to: receiver.id, handover_to_name: receiver.display_name, received_confirmed: true } : {}),
      ...(input.corrects_entry_id !== undefined ? { corrects_entry_id: input.corrects_entry_id } : {}),
    },
  });
  return { entryId: id, drawerAfter: after };
}

/**
 * Mahir 1.10 (contract 6.3, D-10): the expenses of the branch's shifts matching the filter, newest first, and the
 * totals over the whole filter (not the page). `cashierId` set = only that cashier's shifts (the service sets it
 * to the caller without pos.shift.manage).
 */
export async function listExpenses(pool: Pool, auth: AuthContext, query: ExpensesQuery & { cashierId: string | null }):
  Promise<{ page: Page<ExpenseRow>; totals: ExpenseTotals }> {
  const db = readerFor(pool);
  const cursor = query.cursor ?? null;
  const filter = `x.branch_id = $1 AND ($3::uuid IS NULL OR x.expense_head_id = $3) AND ($5::uuid IS NULL OR x.shift_id = $5)
    AND EXISTS (SELECT 1 FROM pos_shift fs WHERE fs.id = x.shift_id AND ($2::uuid IS NULL OR fs.business_day_id = $2)
                AND ($4::uuid IS NULL OR fs.cashier_id = $4))`;
  const values = [auth.branchId, query.day_id ?? null, query.head_id ?? null, query.cashierId, query.shift_id ?? null];
  const rows = (await db.query<ExpenseRow & { sort_text: string }>({
    name: 'mahir110-expenses',
    text: `SELECT x.id AS entry_id, x.shift_id, to_char(d.business_date, 'YYYY-MM-DD') AS business_date, c.name AS counter_name,
                  s.cashier_id, u.display_name AS cashier_name, ${ts('x.created_at')} AS created_at, x.expense_head_id AS head_id,
                  x.expense_head_name AS head_name, (-x.amount)::numeric(14,2)::text AS amount, x.reason,
                  (SELECT jsonb_build_object('entry_id', k.id, 'reason', k.reason, 'created_at', ${ts('k.created_at')})
                     FROM pos_cash_entry k WHERE k.corrects_entry_id = x.id) AS corrected,
                  x.created_at::text AS sort_text
           FROM pos_cash_entry x JOIN pos_shift s ON s.id = x.shift_id JOIN pos_business_day d ON d.id = s.business_day_id
           JOIN pos_counter c ON c.id = s.pos_counter_id JOIN app_user u ON u.id = s.cashier_id
           WHERE x.kind = 'CASH_OUT' AND x.expense_head_id IS NOT NULL AND ${filter}
             AND ($6::timestamptz IS NULL OR (x.created_at, x.id) < ($6::timestamptz, $7::uuid))
           ORDER BY x.created_at DESC, x.id DESC LIMIT $8`,
    values: [...values, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
  })).rows;
  const totals = (await db.query<ExpenseTotals>({
    name: 'mahir110-expense-totals',
    text: `SELECT (SELECT count(*)::int FROM pos_cash_entry x WHERE x.kind = 'CASH_OUT' AND x.expense_head_id IS NOT NULL AND ${filter}) AS count,
                  g.gross::numeric(14,2)::text AS gross, g.corrected::numeric(14,2)::text AS corrected,
                  (g.gross - g.corrected)::numeric(14,2)::text AS net, ${expenseByHeadSql('pos_cash_entry', filter)} AS by_head
           FROM (SELECT COALESCE(-sum(x.amount), 0) AS gross, COALESCE(sum(c.amount), 0) AS corrected
                 FROM pos_cash_entry x LEFT JOIN pos_cash_entry c ON c.corrects_entry_id = x.id
                 WHERE x.kind = 'CASH_OUT' AND x.expense_head_id IS NOT NULL AND ${filter}) g`,
    values,
  })).rows[0]!;
  return { page: toPage(rows, query.limit, row => [row.sort_text, row.entry_id], ({ sort_text: _s, ...row }) => { void _s; return row; }), totals };
}
