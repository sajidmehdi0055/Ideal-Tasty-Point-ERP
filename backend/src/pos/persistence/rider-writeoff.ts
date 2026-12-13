import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { RIDER_WRITTEN_OFF, riderWrittenOffFacts } from '../domain/approval-events.js';
import type { DebtPaymentBody, WriteoffBody, WriteoffsQuery } from '../domain/approval-schemas.js';
import type { RiderDebtPayment, RiderDebtReceipt, RiderWriteoff } from '../domain/approval-types.js';
import { money } from '../domain/bill-math.js';
import { posOrderFields } from '../domain/order-live.js';
import { posRiderFields } from '../domain/rider-live.js';
import { RIDER_OVERDUE_RESOLVED, riderOverdueResolvedFacts } from '../domain/rider-events.js';
import type { RiderRow } from '../domain/rider-types.js';
import { paisa } from '../domain/schemas.js';
import { lockOwnOpenShift } from './bill-write.js';
import { appendMoneyAudit, drawDocNumber, userName } from './money-audit.js';
import { readOrderRow } from './order-sql.js';
import { claimActionRetry, insertActionRetry, mapPos5Race, noOpenDay, type RetryKey } from './pos5-common.js';
import { brief, readHandovers, readOutstanding, readRiderRow } from './rider-sql.js';
import { ts } from './sql-time.js';

/**
 * The rider write-off (docs/engineering/pos-5-contract.md 2.4 "Rider
 * write-off", 5.5, 6.9; POS-4 O-21, MINOR-5) and the rider's debt payments
 * (6.14, PKQ-70): what he never brought back becomes his debt (Σ write-offs −
 * Σ debt payments, never stored), paid back in cash at any POS.
 */
type Db = Pick<PoolClient, 'query'>;
const riderNotFound = () => new AppError(404, 'POS_RIDER_NOT_FOUND', 'Rider not found');

interface WriteoffDb extends Omit<RiderWriteoff, 'handovers'> { handover_ids: string[] }

const WRITEOFF_SELECT = `SELECT w.id, w.writeoff_number::int AS writeoff_number, jsonb_build_object('id', r.id, 'name', r.name) AS rider,
  to_char(d.business_date, 'YYYY-MM-DD') AS business_date,
  COALESCE((SELECT array_agg(l.handover_id ORDER BY l.handover_id) FROM pos_rider_writeoff_line l WHERE l.writeoff_id = w.id AND l.handover_id IS NOT NULL),
    '{}'::uuid[]) AS handover_ids,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('slip_id', s.id, 'slip_number', s.slip_number::int, 'amount', l.amount::text) ORDER BY s.slip_number)
            FROM pos_rider_writeoff_line l JOIN pos_rider_slip s ON s.id = l.slip_id WHERE l.writeoff_id = w.id), '[]'::jsonb) AS change,
  w.orders_total::text AS orders_total, w.change_total::text AS change_total, (w.orders_total + w.change_total)::numeric(14,2)::text AS total,
  w.reason, u.display_name AS written_by_name, ${ts('w.created_at')} AS created_at, w.before_due_confirmed
FROM pos_rider_writeoff w
JOIN pos_rider r ON r.id = w.rider_id
JOIN pos_business_day d ON d.id = w.business_day_id
JOIN app_user u ON u.id = w.written_by`;

async function toWriteoffs(db: Db, rows: WriteoffDb[]): Promise<RiderWriteoff[]> {
  const handovers = new Map((await readHandovers(db, rows.flatMap(r => r.handover_ids))).map(h => [h.id, brief(h)]));
  return rows.map(({ handover_ids: ids, ...rest }) => ({ ...rest, handovers: ids.map(id => handovers.get(id)!).filter(Boolean) }));
}

export async function readWriteoffs(db: Db, ids: string[]): Promise<RiderWriteoff[]> {
  if (ids.length === 0) return [];
  return toWriteoffs(db, (await db.query<WriteoffDb>({
    name: 'pos5-writeoffs-by-id', text: `${WRITEOFF_SELECT} WHERE w.id = ANY($1::uuid[]) ORDER BY w.created_at, w.id`, values: [ids],
  })).rows);
}

/** 6.9 POST /api/pos/riders/:id/writeoffs (2.4 "Rider write-off"). */
export async function writeOffRider(pool: Pool, auth: AuthContext, riderId: string, body: WriteoffBody, retry: RetryKey): Promise<{ writeoff: RiderWriteoff; rider: RiderRow; replay: boolean }> {
  return mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
    const stored = await claimActionRetry(client, auth, retry);
    if (stored) {
      return { writeoff: (await readWriteoffs(client, [stored.writeoff_id!]))[0]!, rider: (await readRiderRow(client, auth.branchId, riderId))!, replay: true };
    }
    // (2) plain reads (404).
    if (!(await readRiderRow(client, auth.branchId, riderId))) throw riderNotFound();
    const known = (table: string, ids: string[]) => client.query<{ id: string }>({
      name: `pos5-known-${table}`, text: `SELECT id FROM ${table} WHERE id = ANY($1::uuid[]) AND branch_id = $2`, values: [ids, auth.branchId],
    });
    const knownHandovers = new Set((await known('pos_rider_handover', body.handover_ids)).rows.map(r => r.id));
    const missingHandovers = body.handover_ids.filter(id => !knownHandovers.has(id));
    if (missingHandovers.length > 0) throw new AppError(404, 'RIDER_HANDOVER_NOT_FOUND', 'Hand-over not found', { handover_ids: missingHandovers });
    const knownSlips = new Set((await known('pos_rider_slip', body.change_slip_ids)).rows.map(r => r.id));
    const missingSlips = body.change_slip_ids.filter(id => !knownSlips.has(id));
    if (missingSlips.length > 0) throw new AppError(404, 'RIDER_SLIP_NOT_FOUND', 'Rider slip not found', { slip_ids: missingSlips });
    // (3) the OPEN day FOR SHARE; (4) the rider; (5) the hand-overs' orders; (6) the hand-overs; (7) the slips.
    const day = (await client.query<{ id: string }>({
      name: 'pos5-open-day-share-id', text: `SELECT id FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN' FOR SHARE`, values: [auth.branchId],
    })).rows[0];
    if (!day) throw noOpenDay();
    const rider = (await client.query<{ name: string }>({ name: 'pos5-lock-rider-name', text: 'SELECT name FROM pos_rider WHERE id = $1 FOR UPDATE', values: [riderId] })).rows[0]!;
    markRecordLocked(client, 'POS_RIDER', riderId);
    const orderIds = (await client.query<{ order_id: string }>({
      name: 'pos5-handover-orders', text: 'SELECT DISTINCT order_id FROM pos_rider_handover WHERE id = ANY($1::uuid[]) ORDER BY order_id', values: [body.handover_ids],
    })).rows.map(r => r.order_id);
    await client.query({ name: 'pos5-lock-orders', text: 'SELECT id FROM pos_order WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', values: [orderIds] });
    for (const orderId of orderIds) markRecordLocked(client, 'POS_ORDER', orderId);
    const handovers = (await client.query<{ id: string; rider_id: string; status: string; paid_before: boolean; amount_due: string; due_at: string; not_due: boolean;
      order_id: string; order_number: number }>({
      name: 'pos5-lock-writeoff-handovers',
      text: `SELECT h.id, h.rider_id, h.status, h.paid_before, h.amount_due::text AS amount_due, ${ts('h.due_at')} AS due_at, h.due_at >= clock_timestamp() AS not_due,
                    h.order_id, o.order_number::int AS order_number
             FROM pos_rider_handover h JOIN pos_order o ON o.id = h.order_id WHERE h.id = ANY($1::uuid[]) ORDER BY h.id FOR UPDATE OF h`,
      values: [body.handover_ids],
    })).rows;
    const other = handovers.filter(h => h.rider_id !== riderId).map(h => h.id);
    if (other.length > 0) throw new AppError(409, 'HANDOVER_OTHER_RIDER', 'An order is out with another rider', { handover_ids: other });
    const notOut = handovers.filter(h => h.status !== 'OUT').map(h => h.id);
    if (notOut.length > 0) throw new AppError(409, 'HANDOVER_NOT_OUT', 'An order is no longer out with this rider', { handovers: (await readHandovers(client, notOut)).map(brief) });
    const paidBefore = handovers.filter(h => h.paid_before).map(h => h.id);
    if (paidBefore.length > 0) throw new AppError(409, 'HANDOVER_PAID_BEFORE', 'Nothing is owed on an order paid before it went out', { handover_ids: paidBefore });
    const notDue = handovers.filter(h => h.not_due);
    if (notDue.length > 0 && body.before_due_confirmed !== true) {
      throw new AppError(409, 'HANDOVER_NOT_DUE', "Not due yet — tick 'Write off before due time' to go on", {
        handovers: notDue.map(h => ({ handover_id: h.id, order_number: h.order_number, due_at: h.due_at })),
      });
    }
    const slips = (await client.query<{ id: string; slip_number: number; rider_id: string; change_amount: string; back: boolean; written_off: boolean }>({
      name: 'pos5-lock-writeoff-slips',
      text: `SELECT s.id, s.slip_number::int AS slip_number, s.rider_id, s.change_amount::text AS change_amount, s.change_settlement_id IS NOT NULL AS back,
                    EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl WHERE wl.slip_id = s.id) AS written_off
             FROM pos_rider_slip s WHERE s.id = ANY($1::uuid[]) ORDER BY s.id FOR UPDATE OF s`,
      values: [body.change_slip_ids],
    })).rows;
    const slipsNotOut = slips.filter(s => s.rider_id !== riderId || paisa(s.change_amount) === 0n || s.back || s.written_off);
    if (slipsNotOut.length > 0) {
      throw new AppError(409, 'CHANGE_NOT_OUT', 'This change is not out with this rider (returned, written off, none given, or another rider)', {
        slips: slipsNotOut.map(s => ({ slip_id: s.id, slip_number: s.slip_number, change_amount: s.change_amount, returned: s.back })),
      });
    }
    const ordersTotal = handovers.reduce((sum, h) => sum + paisa(h.amount_due), 0n);
    const changeTotal = slips.reduce((sum, s) => sum + paisa(s.change_amount), 0n);
    if (ordersTotal + changeTotal !== paisa(body.expected_total)) {
      throw new AppError(409, 'RIDER_TOTAL_CHANGED', 'What the rider owes changed; check the list again', { outstanding: await readOutstanding(client, auth.branchId, riderId) });
    }
    // (8) the write-off, its lines, the hand-overs WRITTEN_OFF, the resolves and the Owners' notification, the audit.
    const number = await drawDocNumber(client, auth.branchId, 'RIDER_WRITEOFF');
    const id = randomUUID();
    await client.query({
      name: 'pos5-insert-writeoff',
      text: `INSERT INTO pos_rider_writeoff (id, branch_id, writeoff_number, rider_id, business_day_id, written_by, reason, orders_total, change_total,
               before_due_confirmed) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      values: [id, auth.branchId, number, riderId, day.id, auth.userId, body.reason, money(ordersTotal), money(changeTotal), body.before_due_confirmed === true],
    });
    for (const h of handovers) {
      await client.query({
        name: 'pos5-insert-writeoff-line', text: 'INSERT INTO pos_rider_writeoff_line (id, branch_id, writeoff_id, handover_id, slip_id, amount) VALUES ($1, $2, $3, $4, $5, $6)',
        values: [randomUUID(), auth.branchId, id, h.id, null, h.amount_due],
      });
    }
    for (const s of slips) {
      await client.query({
        name: 'pos5-insert-writeoff-line', text: 'INSERT INTO pos_rider_writeoff_line (id, branch_id, writeoff_id, handover_id, slip_id, amount) VALUES ($1, $2, $3, $4, $5, $6)',
        values: [randomUUID(), auth.branchId, id, null, s.id, s.change_amount],
      });
    }
    const byName = (await userName(client, auth.userId)) || null;
    for (const h of handovers) {
      const closedAt = (await client.query<{ closed_at: string }>({
        name: 'pos5-handover-written-off',
        text: `UPDATE pos_rider_handover SET status = 'WRITTEN_OFF', writeoff_id = $2 WHERE id = $1 RETURNING ${ts('closed_at')} AS closed_at`,
        values: [h.id, id],
      })).rows[0]!.closed_at;
      await appendOutboxEvent(client, {
        eventType: RIDER_OVERDUE_RESOLVED, branchId: auth.branchId, entityType: 'POS_RIDER_HANDOVER', entityId: h.id, locationId: null,
        facts: riderOverdueResolvedFacts.parse({ handover_id: h.id, outcome: 'WRITTEN_OFF', by_name: byName, at: closedAt, counter_name: null }),
        dedupeKey: `${RIDER_OVERDUE_RESOLVED}:${h.id}`, actorId: auth.userId,
      });
    }
    await appendOutboxEvent(client, {
      eventType: RIDER_WRITTEN_OFF, branchId: auth.branchId, entityType: 'POS_RIDER_WRITEOFF', entityId: id, locationId: null,
      facts: riderWrittenOffFacts.parse({
        writeoff_id: id, writeoff_number: number, rider_name: rider.name, written_by_name: byName ?? 'Manager', orders_count: handovers.length,
        total: money(ordersTotal + changeTotal), before_due_confirmed: body.before_due_confirmed === true, reason: body.reason,
      }),
      dedupeKey: `${RIDER_WRITTEN_OFF}:${id}`, actorId: auth.userId,
    });
    await appendMoneyAudit(client, auth, {
      entityType: 'RIDER_WRITEOFF', entityId: id, action: 'WRITE_OFF', before: null,
      after: {
        writeoff_number: number, rider: { id: riderId, name: rider.name }, reason: body.reason, before_due_confirmed: body.before_due_confirmed === true,
        handovers: handovers.map(h => ({ handover_id: h.id, order_id: h.order_id, order_number: h.order_number, amount: h.amount_due })),
        change: slips.map(s => ({ slip_id: s.id, slip_number: s.slip_number, amount: s.change_amount })),
        orders_total: money(ordersTotal), change_total: money(changeTotal),
      },
    });
    await insertActionRetry(client, auth, retry, 'RIDER_WRITEOFF', { writeoff_id: id });
    // (9) LAST: the orders' POS_ORDER rows and the rider's POS_RIDER row.
    const rows = [];
    for (const orderId of orderIds) rows.push(await readOrderRow(client, orderId));
    const riderRow = (await readRiderRow(client, auth.branchId, riderId))!;
    const versions = await appendPosChanges(client, auth.branchId, {
      orders: rows.map(row => ({ id: row.id, fields: posOrderFields(row) })), tickets: [], riders: [{ id: riderId, fields: posRiderFields(riderRow) }],
    });
    return {
      writeoff: (await readWriteoffs(client, [id]))[0]!, rider: { ...riderRow, live_version: versions.get(riderId) ?? riderRow.live_version }, replay: false,
    };
  }));
}

export async function listWriteoffs(pool: Pool, auth: AuthContext, query: WriteoffsQuery): Promise<Page<RiderWriteoff>> {
  const db = readerFor(pool);
  const cursor = query.cursor ?? null;
  const rows = (await db.query<WriteoffDb & { sort_text: string }>({
    name: 'pos5-writeoffs',
    text: `${WRITEOFF_SELECT.replace('SELECT w.id,', 'SELECT w.created_at::text AS sort_text, w.id,')}
           WHERE w.branch_id = $1 AND ($2::uuid IS NULL OR w.business_day_id = $2) AND ($3::uuid IS NULL OR w.rider_id = $3)
             AND ($4::timestamptz IS NULL OR (w.created_at, w.id) < ($4::timestamptz, $5::uuid))
           ORDER BY w.created_at DESC, w.id DESC LIMIT $6`,
    values: [auth.branchId, query.day_id ?? null, query.rider_id ?? null, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
  })).rows;
  const page = toPage(rows, query.limit, row => [row.sort_text, row.id], row => row);
  const writeoffs = await toWriteoffs(db, page.rows.map(({ sort_text: _s, ...row }) => { void _s; return row; }));
  return { rows: writeoffs, next_cursor: page.next_cursor };
}

export async function getWriteoff(pool: Pool, auth: AuthContext, id: string): Promise<RiderWriteoff> {
  const db = readerFor(pool);
  const found = (await db.query({ name: 'pos5-writeoff-branch', text: 'SELECT 1 FROM pos_rider_writeoff WHERE id = $1 AND branch_id = $2', values: [id, auth.branchId] })).rowCount;
  if (!found) throw new AppError(404, 'RIDER_WRITEOFF_NOT_FOUND', 'Rider write-off not found');
  return (await readWriteoffs(db, [id]))[0]!;
}

/* ---------- the rider's debt (PKQ-70, 6.14) ---------- */

const DEBT_PAYMENT_SELECT = `SELECT p.id, p.payment_number::int AS payment_number, jsonb_build_object('id', r.id, 'name', r.name) AS rider,
  p.amount::text AS amount, p.note, u.display_name AS received_by_name, c.name AS counter_name, ${ts('p.created_at')} AS created_at,
  ((SELECT COALESCE(sum(w.orders_total + w.change_total), 0) FROM pos_rider_writeoff w WHERE w.rider_id = p.rider_id AND w.created_at <= p.created_at)
   - (SELECT COALESCE(sum(x.amount), 0) FROM pos_rider_debt_payment x WHERE x.rider_id = p.rider_id AND x.payment_number <= p.payment_number))::numeric(14,2)::text
    AS debt_after
FROM pos_rider_debt_payment p
JOIN pos_rider r ON r.id = p.rider_id
JOIN app_user u ON u.id = p.received_by
JOIN pos_shift s ON s.id = p.shift_id
JOIN pos_counter c ON c.id = s.pos_counter_id`;

export async function readDebtPayments(db: Db, where: { ids?: string[]; riderId?: string }): Promise<RiderDebtPayment[]> {
  if (where.ids) {
    if (where.ids.length === 0) return [];
    return (await db.query<RiderDebtPayment>({
      name: 'pos5-debt-payments-by-id', text: `${DEBT_PAYMENT_SELECT} WHERE p.id = ANY($1::uuid[]) ORDER BY p.created_at, p.id`, values: [where.ids],
    })).rows;
  }
  return (await db.query<RiderDebtPayment>({
    name: 'pos5-debt-payments-of-rider', text: `${DEBT_PAYMENT_SELECT} WHERE p.rider_id = $1 ORDER BY p.created_at DESC, p.id DESC LIMIT 200`, values: [where.riderId],
  })).rows;
}

export async function debtReceipt(db: Db, payment: RiderDebtPayment, duplicate: boolean): Promise<RiderDebtReceipt> {
  const head = (await db.query<{ printed_at: string; receipt_header: string | null; receipt_footer: string | null }>({
    name: 'pos5-debt-print-head',
    text: `SELECT ${ts('clock_timestamp()')} AS printed_at, s.receipt_header, s.receipt_footer FROM (SELECT 1) one
           LEFT JOIN pos_setting s ON s.branch_id = (SELECT branch_id FROM pos_rider_debt_payment WHERE id = $1)`,
    values: [payment.id],
  })).rows[0]!;
  return {
    kind: 'RIDER_DEBT', duplicate, printed_at: head.printed_at, header: head.receipt_header, footer: head.receipt_footer,
    payment_number: payment.payment_number, rider_name: payment.rider.name, amount: payment.amount, debt_after: payment.debt_after,
    received_by_name: payment.received_by_name, counter_name: payment.counter_name,
  };
}

/** 6.14 POST /api/pos/riders/:id/debt-payments (2.4 "Rider debt payment"); the retry row is the payment's own request_key. */
export async function payRiderDebt(pool: Pool, auth: AuthContext, riderId: string, body: DebtPaymentBody, retry: RetryKey):
  Promise<{ payment: RiderDebtPayment; receipt: RiderDebtReceipt; rider: RiderRow; replay: boolean }> {
  return mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
    await client.query({
      name: 'pos5-debt-lock-key', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', values: [`pos-debt:${auth.branchId}:${auth.userId}:${retry.key}`],
    });
    const stored = (await client.query<{ id: string; request_hash: string }>({
      name: 'pos5-debt-read-key', text: 'SELECT id, request_hash FROM pos_rider_debt_payment WHERE branch_id = $1 AND received_by = $2 AND request_key = $3',
      values: [auth.branchId, auth.userId, retry.key],
    })).rows[0];
    if (stored) {
      if (stored.request_hash !== retry.hash) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used for another request');
      const payment = (await readDebtPayments(client, { ids: [stored.id] }))[0]!;
      return { payment, receipt: await debtReceipt(client, payment, false), rider: (await readRiderRow(client, auth.branchId, riderId))!, replay: true };
    }
    if (!(await readRiderRow(client, auth.branchId, riderId))) throw riderNotFound();
    const shift = await lockOwnOpenShift(client, auth);
    await client.query({ name: 'pos5-lock-rider', text: 'SELECT id FROM pos_rider WHERE id = $1 FOR UPDATE', values: [riderId] });
    markRecordLocked(client, 'POS_RIDER', riderId);
    const debt = (await client.query<{ debt: string }>({ name: 'pos5-rider-debt', text: 'SELECT pos_rider_debt($1)::text AS debt', values: [riderId] })).rows[0]!.debt;
    if (paisa(body.amount) > paisa(debt)) throw new AppError(409, 'DEBT_EXCEEDED', `The rider owes Rs ${debt} from write-offs`, { debt });
    if (paisa(body.expected_debt) !== paisa(debt)) {
      throw new AppError(409, 'DEBT_CHANGED', "The rider's debt changed; check it again", {
        debt, writeoffs: await readWriteoffs(client, (await client.query<{ id: string }>({
          name: 'pos5-rider-writeoff-ids', text: 'SELECT id FROM pos_rider_writeoff WHERE rider_id = $1 ORDER BY created_at DESC LIMIT 50', values: [riderId],
        })).rows.map(r => r.id)),
        payments: await readDebtPayments(client, { riderId }),
      });
    }
    const number = await drawDocNumber(client, auth.branchId, 'RIDER_DEBT');
    const id = randomUUID();
    await client.query({
      name: 'pos5-insert-debt-payment',
      text: `INSERT INTO pos_rider_debt_payment (id, branch_id, payment_number, rider_id, shift_id, received_by, amount, note, request_key, request_hash)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      values: [id, auth.branchId, number, riderId, shift.id, auth.userId, body.amount, body.note ?? null, retry.key, retry.hash],
    });
    await client.query({
      name: 'pos5-insert-debt-entry',
      text: `INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, rider_debt_payment_id, created_by) VALUES ($1, $2, $3, 'RIDER_DEBT', $4, $5, $6)`,
      values: [randomUUID(), auth.branchId, shift.id, body.amount, id, auth.userId],
    });
    await appendMoneyAudit(client, auth, {
      entityType: 'RIDER_DEBT_PAYMENT', entityId: id, action: 'RECEIVE', before: { debt },
      after: { payment_number: number, rider_id: riderId, amount: body.amount, shift_id: shift.id, debt_after: money(paisa(debt) - paisa(body.amount)), note: body.note ?? null },
    });
    const riderRow = (await readRiderRow(client, auth.branchId, riderId))!;
    const versions = await appendPosChanges(client, auth.branchId, { orders: [], tickets: [], riders: [{ id: riderId, fields: posRiderFields(riderRow) }] });
    const payment = (await readDebtPayments(client, { ids: [id] }))[0]!;
    return {
      payment, receipt: await debtReceipt(client, payment, false), rider: { ...riderRow, live_version: versions.get(riderId) ?? riderRow.live_version }, replay: false,
    };
  }));
}

/** GET /api/pos/riders/:id/debt (6.14). */
export async function riderDebt(pool: Pool, auth: AuthContext, riderId: string): Promise<{ debt: string; writeoffs: RiderWriteoff[]; payments: RiderDebtPayment[] }> {
  const db = readerFor(pool);
  const rider = await readRiderRow(db, auth.branchId, riderId);
  if (!rider) throw riderNotFound();
  const ids = (await db.query<{ id: string }>({
    name: 'pos5-rider-writeoff-ids', text: 'SELECT id FROM pos_rider_writeoff WHERE rider_id = $1 ORDER BY created_at DESC LIMIT 50', values: [riderId],
  })).rows.map(r => r.id);
  return { debt: rider.debt, writeoffs: (await readWriteoffs(db, ids)).reverse(), payments: await readDebtPayments(db, { riderId }) };
}

/** GET /api/pos/rider-debt-payments/:id (reprint "DUPLICATE"). */
export async function getDebtPayment(pool: Pool, auth: AuthContext, id: string): Promise<{ payment: RiderDebtPayment; receipt: RiderDebtReceipt }> {
  const db = readerFor(pool);
  const found = (await db.query({ name: 'pos5-debt-payment-branch', text: 'SELECT 1 FROM pos_rider_debt_payment WHERE id = $1 AND branch_id = $2', values: [id, auth.branchId] })).rowCount;
  if (!found) throw new AppError(404, 'RIDER_DEBT_PAYMENT_NOT_FOUND', 'Rider debt payment not found');
  const payment = (await readDebtPayments(db, { ids: [id] }))[0]!;
  return { payment, receipt: await debtReceipt(db, payment, true) };
}
