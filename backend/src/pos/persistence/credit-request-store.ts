import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { money, signedPaisa, splitBalance, type BillFigures } from '../domain/bill-math.js';
import {
  CREDIT_APPROVAL_NEEDED, CREDIT_APPROVAL_RESOLVED, creditApprovalNeededFacts, creditApprovalResolvedFacts,
} from '../domain/credit-events.js';
import type { CreditRequestsQuery } from '../domain/pay-schemas.js';
import type { Bill, CreditRequest, MethodKind, Receipt } from '../domain/pay-types.js';
import { paisa } from '../domain/schemas.js';
import {
  billOfPlan, lockCustomer, overBy, planJson, readBillContext, writeBill, type CustomerLock, type PlannedPart, type ShiftRow,
} from './bill-write.js';
import { CREDIT_REQUEST_SELECT, readCreditRequest } from './credit-request-sql.js';
import { assertCustomerMayTakeCredit } from './customer-store.js';
import { appendMoneyAudit, drawDocNumber, userName } from './money-audit.js';
import { publishOrderRow } from './order-publish.js';
import { readOrderMoney } from './pos5-sql.js';
import { billReceipt, readBill, readBillOfOrder } from './receipt-sql.js';

/**
 * Over-limit credit approval (docs/engineering/pos-3-contract.md 9.2, PKQ-32):
 * the request with its plan, the approval notification (P1a outbox, same
 * transaction), Approve / Reject / Withdraw and the cancel by another payment.
 */
type Db = Pick<PoolClient, 'query'>;

export const creditRequestNotFound = () => new AppError(404, 'CREDIT_REQUEST_NOT_FOUND', 'Credit request not found');

async function emitNeeded(client: Db, auth: AuthContext, request: CreditRequest): Promise<void> {
  const facts = creditApprovalNeededFacts.parse({
    request_id: request.id, request_number: request.request_number, customer_name: request.customer.name.slice(0, 120),
    order_number: request.order_number, token_no: request.token_no, table_name: request.table_name, counter_name: request.counter_name,
    requested_by_name: request.requested_by_name, bill_total: request.bill_total, credit_amount: request.credit_amount,
    outstanding_before: request.outstanding_before, advance_before: request.advance_before, credit_limit: request.credit_limit,
    over_by: request.over_by, note: request.note,
  });
  await appendOutboxEvent(client, {
    eventType: CREDIT_APPROVAL_NEEDED, branchId: auth.branchId, entityType: 'POS_CREDIT_REQUEST', entityId: request.id, locationId: null,
    facts, dedupeKey: `pcr:${request.id}:needed`, actorId: auth.userId,
  });
}

/** The resolve event (outcome and who only, O-10); drawn while the request row is locked (P1a resolve order). */
async function emitResolved(client: Db, auth: AuthContext, request: { id: string; request_number: number }, outcome: 'APPROVED' | 'REJECTED' | 'CANCELLED'): Promise<void> {
  const facts = creditApprovalResolvedFacts.parse({
    request_id: request.id, request_number: request.request_number, outcome, by_name: (await userName(client, auth.userId)) || null,
    at: new Date().toISOString(),
  });
  await appendOutboxEvent(client, {
    eventType: CREDIT_APPROVAL_RESOLVED, branchId: auth.branchId, entityType: 'POS_CREDIT_REQUEST', entityId: request.id, locationId: null,
    facts, dedupeKey: `pcr:${request.id}:resolved`, actorId: auth.userId,
  });
}

/**
 * 2.4 Pay & Send (6b): the request instead of the bill. The customer is
 * locked (by the caller) BEFORE the number is drawn; the request records his
 * signed balance and limit of this moment and the whole plan (review MINOR-3).
 */
export async function writeCreditRequest(client: Db, auth: AuthContext, input: {
  shift: ShiftRow; orderId: string; customer: CustomerLock; plan: PlannedPart[]; figures: BillFigures; note: string | null;
}): Promise<CreditRequest> {
  const credit = input.plan.find(part => part.method.kind === 'CREDIT')!;
  const number = await drawDocNumber(client, auth.branchId, 'CREDIT_REQUEST');
  const id = randomUUID();
  await client.query({
    name: 'pos3-insert-credit-request',
    text: `INSERT INTO pos_credit_request (id, branch_id, request_number, order_id, customer_id, shift_id, requested_by, bill_total, credit_amount,
             outstanding_before, credit_limit, parts, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)`,
    values: [id, auth.branchId, number, input.orderId, input.customer.id, input.shift.id, auth.userId, input.figures.total, credit.amount,
      input.customer.balance, input.customer.credit_limit, JSON.stringify(planJson(input.plan)), input.note],
  });
  const request = (await readCreditRequest(client, auth.branchId, id))!;
  await appendMoneyAudit(client, auth, {
    entityType: 'CREDIT_REQUEST', entityId: id, action: 'REQUEST', before: null,
    after: {
      request_number: number, order_id: input.orderId, customer_id: input.customer.id, shift_id: input.shift.id, bill_total: input.figures.total,
      credit_amount: credit.amount, balance_before: input.customer.balance, credit_limit: input.customer.credit_limit,
      over_by: money(overBy(input.customer, credit.amount)), parts: planJson(input.plan), note: input.note,
    },
  });
  await emitNeeded(client, auth, request);
  return request;
}

/** The order's PENDING request, locked FOR UPDATE (2.4 step (4)), or null. */
export async function lockPendingRequest(client: Db, orderId: string): Promise<{ id: string; request_number: number } | null> {
  return (await client.query<{ id: string; request_number: number }>({
    name: 'pos3-lock-pending-request',
    text: `SELECT id, request_number::int AS request_number FROM pos_credit_request WHERE order_id = $1 AND status = 'PENDING' FOR UPDATE`,
    values: [orderId],
  })).rows[0] ?? null;
}

/** Paid otherwise (9.2 point 5): the pending request is CANCELLED (PAID_OTHERWISE) in the payment's transaction. */
export async function cancelPaidOtherwise(client: Db, auth: AuthContext, request: { id: string; request_number: number }): Promise<void> {
  await client.query({
    name: 'pos3-cancel-request',
    text: `UPDATE pos_credit_request SET status = 'CANCELLED', cancel_reason = 'PAID_OTHERWISE', decided_by = $2 WHERE id = $1`,
    values: [request.id, auth.userId],
  });
  await appendMoneyAudit(client, auth, {
    entityType: 'CREDIT_REQUEST', entityId: request.id, action: 'CANCEL', before: { status: 'PENDING' },
    after: { status: 'CANCELLED', cancel_reason: 'PAID_OTHERWISE' },
  });
  await emitResolved(client, auth, request, 'CANCELLED');
}

const STALE_MESSAGE = /The credit approval is stale/;
/** Mahir 11.3: the setting changed between the approval's read and its bill; read again, the request fits or is stale. */
const SETTING_CHANGED = /takes the tax setting of the moment/;

/** The ledger guard's "stale" message reaching here is a race the service's own check did not see (7.1) -> 409. */
async function mapStaleRace<T>(work: () => Promise<T>, stale: () => AppError): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      const message = typeof error === 'object' && error !== null && 'code' in error && error.code === 'P0001' && 'message' in error ? String(error.message) : '';
      if (STALE_MESSAGE.test(message)) throw stale();
      if (!SETTING_CHANGED.test(message) || attempt === 2) throw error;
    }
  }
}

interface RequestHead {
  id: string; request_number: number; order_id: string; customer_id: string; shift_id: string; requested_by: string; status: string;
  bill_total: string; credit_amount: string; outstanding_before: string; credit_limit: string;
  parts: { part_no: number; method_id: string; method_kind: MethodKind; amount: string; tendered: string | null; reference: string | null; customer_id?: string }[];
}

async function readHead(db: Db, branchId: string, id: string, lock: boolean): Promise<RequestHead | null> {
  return (await db.query<RequestHead>({
    name: lock ? 'pos3-lock-request' : 'pos3-read-request-head',
    text: `SELECT id, request_number::int AS request_number, order_id, customer_id, shift_id, requested_by, status, bill_total::text AS bill_total,
                  credit_amount::text AS credit_amount, outstanding_before::text AS outstanding_before, credit_limit::text AS credit_limit, parts
           FROM pos_credit_request WHERE id = $1 AND branch_id = $2${lock ? ' FOR UPDATE' : ''}`,
    values: [id, branchId],
  })).rows[0] ?? null;
}

async function lockOrder(client: Db, orderId: string): Promise<{ items_total: string; paid_at: string | null }> {
  const order = (await client.query<{ items_total: string; paid_at: string | null }>({
    name: 'pos3-lock-order-of-request', text: 'SELECT items_total::text AS items_total, paid_at::text AS paid_at FROM pos_order WHERE id = $1 FOR UPDATE',
    values: [orderId],
  })).rows[0]!;
  markRecordLocked(client, 'POS_ORDER', orderId);
  return order;
}

const alreadyDecided = async (db: Db, branchId: string, id: string) =>
  new AppError(409, 'ALREADY_DECIDED', 'This credit request was already decided', { credit_request: await readCreditRequest(db, branchId, id) });

export interface DecisionAnswer { credit_request: CreditRequest; bill?: Bill; receipt?: Receipt }

/** 2.4 "Credit request decision": Approve writes the bill in the CASHIER's shift exactly as planned; Reject leaves the order unpaid. */
export async function decideCreditRequest(pool: Pool, auth: AuthContext, id: string, decision: 'APPROVE' | 'REJECT', note: string | null): Promise<DecisionAnswer> {
  let staleAnswer: AppError | null = null;
  return mapStaleRace(() => withRetriedTransaction(pool, async client => {
    const head = await readHead(client, auth.branchId, id, false);
    if (!head) throw creditRequestNotFound();
    if (head.requested_by === auth.userId) throw new AppError(403, 'OWN_CREDIT_REQUEST', 'Nobody decides his own credit request');
    if (decision === 'APPROVE') {
      await client.query({ name: 'pos3-lock-request-shift', text: 'SELECT id FROM pos_shift WHERE id = $1 FOR UPDATE', values: [head.shift_id] });
    }
    const order = await lockOrder(client, head.order_id);
    const request = (await readHead(client, auth.branchId, id, true))!;
    if (request.status !== 'PENDING') throw await alreadyDecided(client, auth.branchId, id);
    if (decision === 'REJECT') {
      await client.query({
        name: 'pos3-reject-request', text: `UPDATE pos_credit_request SET status = 'REJECTED', decided_by = $2, decision_note = $3 WHERE id = $1`,
        values: [id, auth.userId, note],
      });
      await appendMoneyAudit(client, auth, {
        entityType: 'CREDIT_REQUEST', entityId: id, action: 'REJECT', before: { status: 'PENDING' }, after: { status: 'REJECTED', decision_note: note },
      });
      await emitResolved(client, auth, request, 'REJECTED');
      await publishOrderRow(client, auth.branchId, request.order_id);
      return { credit_request: (await readCreditRequest(client, auth.branchId, id))! };
    }
    // (5) re-checks under lock.
    if (order.paid_at !== null) {
      throw new AppError(409, 'ORDER_ALREADY_PAID', 'This order is already paid', { bill: await readBillOfOrder(client, request.order_id) });
    }
    const context = await readBillContext(client, auth.branchId);
    // POS-4 (5.1): with the order's delivery charge now (it cannot change while the request waits, 5.6).
    // POS-5 (5.1): with the value cancelled and the discount now (neither can change while the request waits).
    const now = await readOrderMoney(client, request.order_id);
    // Mahir 11.3: and with the group each method has now: a plan that is no longer a payment of this bill is stale.
    const { paid, ...planned } = billOfPlan(order.items_total, request.parts.flatMap(part => {
      const method = context.methods.get(part.method_id);
      return method ? [{ amount: part.amount, method }] : [];
    }), context.settings.tax, now);
    if (!paid || paisa(planned.figures.total) !== paisa(request.bill_total)) {
      throw new AppError(409, 'CREDIT_REQUEST_STALE', 'The bill total changed since the request; ask the cashier to send it again', {
        reason: 'BILL_TOTAL_CHANGED', bill_total_now: planned.figures.total, credit_request: await readCreditRequest(client, auth.branchId, id),
      });
    }
    const plan: PlannedPart[] = [];
    const inactive: string[] = [];
    for (const part of request.parts) {
      const method = context.methods.get(part.method_id);
      if (!method || !method.active) {
        inactive.push(part.method_id);
        continue;
      }
      const tendered = part.tendered ?? null;
      plan.push({
        part_no: part.part_no, method, amount: part.amount, tendered,
        change_due: tendered === null ? null : money(paisa(tendered) - paisa(part.amount)), reference: part.reference ?? null,
        customer_id: part.customer_id ?? null,
      });
    }
    if (inactive.length > 0) throw new AppError(409, 'PAYMENT_METHOD_INACTIVE', 'A payment method of this request is switched off', { method_ids: inactive });
    // (6) the customer, and the staleness check (review M-1).
    const customer = (await lockCustomer(client, auth.branchId, request.customer_id))!;
    // Mahir 1.11 (D-2): a customer blacklisted while the request waited -> 409 CUSTOMER_BLACKLISTED (the approver rejects it).
    await assertCustomerMayTakeCredit(client, auth.branchId, customer, `${customer.name} is not allowed credit now`);
    const staleFigures = async () => {
      const now = splitBalance(customer.balance);
      return new AppError(409, 'CREDIT_REQUEST_STALE', "The customer's balance or limit changed since the request; ask the cashier to send it again", {
        reason: 'BALANCE_OR_LIMIT_CHANGED', outstanding_now: now.outstanding, advance_now: now.advance, credit_limit_now: customer.credit_limit,
        over_by_now: money(overBy(customer, request.credit_amount)), credit_request: await readCreditRequest(client, auth.branchId, id),
      });
    };
    if (signedPaisa(customer.balance) > signedPaisa(request.outstanding_before) || paisa(customer.credit_limit) < paisa(request.credit_limit)) {
      throw await staleFigures();
    }
    staleAnswer = await staleFigures();
    // (7) the bill in the request's shift, paid by the requesting cashier.
    const shift = (await client.query<ShiftRow>({
      name: 'pos3-request-shift',
      text: `SELECT s.id, s.business_day_id, s.pos_counter_id, s.cashier_id, c.name AS counter_name FROM pos_shift s
             JOIN pos_counter c ON c.id = s.pos_counter_id WHERE s.id = $1`,
      values: [request.shift_id],
    })).rows[0]!;
    const written = await writeBill(client, auth, {
      cashierId: request.requested_by, shift, orderId: request.order_id, bill: planned, tax: context.settings.tax, settings: context.settings, plan,
      creditRequest: {
        id, number: request.request_number, approvedBy: auth.userId,
        afterPayments: async billId => {
          await client.query({
            name: 'pos3-approve-request',
            text: `UPDATE pos_credit_request SET status = 'APPROVED', decided_by = $2, decision_note = $3, bill_id = $4 WHERE id = $1`,
            values: [id, auth.userId, note, billId],
          });
        },
      },
    });
    await appendMoneyAudit(client, auth, {
      entityType: 'CREDIT_REQUEST', entityId: id, action: 'APPROVE', before: { status: 'PENDING' },
      after: {
        status: 'APPROVED', bill_id: written.id, bill_number: written.bill_number, decision_note: note,
        balance_at_request: request.outstanding_before, credit_limit_at_request: request.credit_limit,
        balance_at_approval: customer.balance, credit_limit_at_approval: customer.credit_limit,
      },
    });
    await emitResolved(client, auth, request, 'APPROVED');
    await publishOrderRow(client, auth.branchId, request.order_id);
    const bill = (await readBill(client, auth.branchId, written.id))!;
    return { credit_request: (await readCreditRequest(client, auth.branchId, id))!, bill, receipt: await billReceipt(client, bill, { duplicate: false }) };
  }), () => staleAnswer ?? new AppError(409, 'CREDIT_REQUEST_STALE', "The customer's balance or limit changed since the request", { reason: 'BALANCE_OR_LIMIT_CHANGED' }));
}

/** Withdraw (9.2 point 5): the requester only; CANCELLED (WITHDRAWN). */
export async function withdrawCreditRequest(pool: Pool, auth: AuthContext, id: string): Promise<CreditRequest> {
  return withRetriedTransaction(pool, async client => {
    const head = await readHead(client, auth.branchId, id, false);
    if (!head || head.requested_by !== auth.userId) throw creditRequestNotFound();
    await lockOrder(client, head.order_id);
    const request = (await readHead(client, auth.branchId, id, true))!;
    if (request.status !== 'PENDING') throw await alreadyDecided(client, auth.branchId, id);
    await client.query({
      name: 'pos3-withdraw-request',
      text: `UPDATE pos_credit_request SET status = 'CANCELLED', cancel_reason = 'WITHDRAWN', decided_by = $2 WHERE id = $1`, values: [id, auth.userId],
    });
    await appendMoneyAudit(client, auth, {
      entityType: 'CREDIT_REQUEST', entityId: id, action: 'CANCEL', before: { status: 'PENDING' }, after: { status: 'CANCELLED', cancel_reason: 'WITHDRAWN' },
    });
    await emitResolved(client, auth, request, 'CANCELLED');
    await publishOrderRow(client, auth.branchId, request.order_id);
    return (await readCreditRequest(client, auth.branchId, id))!;
  });
}

/** A caller without pos.credit.approve sees only his own requests (6.10). */
const seesAll = (auth: AuthContext) => hasPermission(auth, 'pos.credit.approve');

export async function getCreditRequest(pool: Pool, auth: AuthContext, id: string): Promise<CreditRequest> {
  const request = await readCreditRequest(readerFor(pool), auth.branchId, id);
  if (!request) throw creditRequestNotFound();
  if (!seesAll(auth)) {
    const own = (await readerFor(pool).query<{ requested_by: string }>({
      name: 'pos3-request-owner', text: 'SELECT requested_by FROM pos_credit_request WHERE id = $1', values: [id],
    })).rows[0]!.requested_by === auth.userId;
    if (!own) throw creditRequestNotFound();
  }
  return request;
}

export async function listCreditRequests(pool: Pool, auth: AuthContext, query: CreditRequestsQuery): Promise<Page<CreditRequest>> {
  const pending = query.status === 'PENDING';
  const cursor = query.cursor ?? null;
  const rows = (await readerFor(pool).query<CreditRequest & { sort_text: string }>({
    name: `pos3-credit-requests-${pending ? 'pending' : 'decided'}`,
    text: `${CREDIT_REQUEST_SELECT.replace('SELECT r.id,', 'SELECT r.created_at::text AS sort_text, r.id,')}
           WHERE r.branch_id = $1 AND r.status = $2 AND ($3::uuid IS NULL OR r.requested_by = $3)
             AND ($4::timestamptz IS NULL OR (r.created_at, r.id) ${pending ? '>' : '<'} ($4::timestamptz, $5::uuid))
           ORDER BY r.created_at ${pending ? 'ASC' : 'DESC'}, r.id ${pending ? 'ASC' : 'DESC'} LIMIT $6`,
    values: [auth.branchId, query.status, seesAll(auth) ? null : auth.userId, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
  })).rows;
  return toPage(rows, query.limit, row => [row.sort_text, row.id], ({ sort_text: _s, ...row }) => { void _s; return row; });
}
