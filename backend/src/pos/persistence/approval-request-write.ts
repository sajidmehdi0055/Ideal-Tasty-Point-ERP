import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { approvalNeededFacts, approvalResolvedFacts, blacklistApprovalNeededFacts, NEED_EVENT_OF, RESOLVED_EVENT_OF } from '../domain/approval-events.js';
import { actionField, actionTooBig, TOO_MANY_ITEMS } from '../domain/approval-schemas.js';
import type { ApprovalKind, ApprovalStatus, OrderApprovalKind } from '../domain/approval-types.js';
import { appendMoneyAudit, drawDocNumber, userName } from './money-audit.js';
import { validationError } from './pos-errors.js';
import type { LockedOrder } from './pos5-common.js';
import { karachiClock, newestUnpaidPrint, readApprovalRequests, publicRequest } from './pos5-sql.js';
import { ts } from './sql-time.js';

/** Mahir 1.11 Amendment 1 (contract 13.3 4): the basis of a request of any kind, read now (after the lock). */
export async function approvalBasis(db: Pick<PoolClient, 'query'>, kind: ApprovalKind, orderId: string | null, customerId: string | null): Promise<string> {
  return (await db.query<{ basis: string }>({
    name: 'mahir111-approval-basis', text: 'SELECT pos_approval_basis($1, $2, $3) AS basis', values: [kind, orderId, customerId],
  })).rows[0]!.basis;
}

/** An order kind's request (POS-5). */
export interface OrderRequestInput {
  kind: OrderApprovalKind; order: LockedOrder; billId: string | null; billNumber: number | null; shiftId: string | null;
  action: Record<string, unknown>; amount: string; before: string; after: string; reason: string;
}
/** Mahir 1.11 Amendment 1 (contract 13.3 3): a Cashier's blacklist of a customer (no order, no money; action = { reason }). */
export interface BlacklistRequestInput { kind: 'BLACKLIST'; customer: { id: string; name: string }; reason: string }

/**
 * Writing an approval request (docs/engineering/pos-5-contract.md 2.4 "(5b)",
 * 7, 11): the APPROVAL number, the row with its basis (read now, after the
 * lock), the audit APPROVAL_REQUEST / REQUEST and the NEED event to the
 * approvers (not the requester). For an order kind the caller holds the day FOR
 * SHARE, (refund with cash) the requester's shift and the order lock; for
 * BLACKLIST (Mahir 1.11 Amendment 1) the day FOR SHARE and the customer lock.
 */
export async function insertApprovalRequest(client: PoolClient, auth: AuthContext, input: OrderRequestInput | BlacklistRequestInput) {
  const order = input.kind === 'BLACKLIST' ? null : input;
  const customer = input.kind === 'BLACKLIST' ? input.customer : null;
  // 21.4 (QA F3): the service refuses a body too big for a request; this backstop measures the action itself.
  if (order && actionTooBig(order.action)) throw validationError(actionField(order.kind, order.action as { cancel?: { lines?: unknown } | null }), TOO_MANY_ITEMS);
  const action = order ? order.action : { reason: input.reason };
  const [amount, before, after] = order ? [order.amount, order.before, order.after] : ['0.00', '0.00', '0.00'];
  const basis = await approvalBasis(client, input.kind, order?.order.id ?? null, customer?.id ?? null);
  const number = await drawDocNumber(client, auth.branchId, 'APPROVAL');
  const id = randomUUID();
  await client.query({
    name: 'pos5-insert-approval-request',
    text: `INSERT INTO pos_approval_request (id, branch_id, request_number, kind, order_id, bill_id, shift_id, requested_by, action, amount,
             bill_total_before, bill_total_after, basis, reason, customer_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15)`,
    values: [id, auth.branchId, number, input.kind, order?.order.id ?? null, order?.billId ?? null, order?.shiftId ?? null, auth.userId,
      JSON.stringify(action), amount, before, after, basis, input.reason, customer?.id ?? null],
  });
  const request = (await readApprovalRequests(client, [id]))[0]!;
  await appendMoneyAudit(client, auth, {
    entityType: 'APPROVAL_REQUEST', entityId: id, action: 'REQUEST', before: null,
    after: order ? {
      request_number: number, kind: order.kind, order_id: order.order.id, order_number: order.order.order_number, bill_id: order.billId,
      shift_id: order.shiftId, action: order.action, amount: order.amount, bill_total_before: order.before, bill_total_after: order.after, basis,
      reason: order.reason, unpaid_bill_printed: request.unpaid_bill_printed,
    } : { request_number: number, kind: input.kind, customer_id: customer!.id, action, basis, reason: input.reason },
  });
  const eventType = NEED_EVENT_OF[input.kind];
  const requestedByName = request.requested_by_name || 'Cashier';
  const facts = order ? approvalNeededFacts.parse({
    request_id: id, request_number: number, kind: order.kind, order_number: order.order.order_number, token_no: order.order.token_no,
    table_name: order.order.table_name, counter_name: order.order.counter_name, requested_by_name: requestedByName,
    bill_number: order.billNumber, summary: request.summary.slice(0, 600), amount: order.amount, bill_total_before: order.before,
    bill_total_after: order.after, reason: order.reason,
    unpaid_bill_printed: order.kind === 'REFUND' ? null : await newestUnpaidPrint(client, order.order.id),
  }) : blacklistApprovalNeededFacts.parse({
    request_id: id, request_number: number, kind: 'BLACKLIST', customer_name: customer!.name, requested_by_name: requestedByName, reason: input.reason,
  });
  await appendOutboxEvent(client, {
    eventType, branchId: auth.branchId, entityType: 'POS_APPROVAL_REQUEST', entityId: id, locationId: null, facts,
    dedupeKey: `${eventType}:${id}`, actorId: auth.userId,
  });
  return publicRequest(request);
}

/**
 * A decision other than APPROVE (REJECTED, WITHDRAWN, STALE) or the APPROVED
 * mark itself: the update (its guard compares the fingerprint both ways), the
 * audit and the resolve event. The caller holds the order and request locks.
 */
export async function decideRequest(client: PoolClient, auth: AuthContext, input: {
  id: string; number: number; kind: ApprovalKind; status: Exclude<ApprovalStatus, 'PENDING'>; note: string | null; extra?: Record<string, unknown>;
}): Promise<{ decided_at: string }> {
  const decided = (await client.query<{ decided_at: string }>({
    name: 'pos5-decide-request',
    text: `UPDATE pos_approval_request SET status = $2, decided_by = $3, decision_note = $4 WHERE id = $1 RETURNING ${ts('decided_at')} AS decided_at`,
    values: [input.id, input.status, auth.userId, input.note],
  })).rows[0]!;
  const action = { APPROVED: 'APPROVE', REJECTED: 'REJECT', WITHDRAWN: 'WITHDRAW', STALE: 'STALE' }[input.status];
  await appendMoneyAudit(client, auth, {
    entityType: 'APPROVAL_REQUEST', entityId: input.id, action, before: { status: 'PENDING' },
    after: { status: input.status, decision_note: input.note, ...(input.extra ?? {}) },
  });
  const eventType = RESOLVED_EVENT_OF[input.kind];
  await appendOutboxEvent(client, {
    eventType, branchId: auth.branchId, entityType: 'POS_APPROVAL_REQUEST', entityId: input.id, locationId: null,
    facts: approvalResolvedFacts.parse({
      request_id: input.id, request_number: input.number, outcome: input.status, by_name: (await userName(client, auth.userId)) || null,
      at: decided.decided_at,
    }),
    dedupeKey: `${eventType}:${input.id}`, actorId: auth.userId,
  });
  return decided;
}

export { karachiClock };
