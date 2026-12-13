import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { approvalNeededFacts, approvalResolvedFacts, NEED_EVENT_OF, RESOLVED_EVENT_OF } from '../domain/approval-events.js';
import { actionField, actionTooBig, TOO_MANY_ITEMS } from '../domain/approval-schemas.js';
import type { ApprovalKind, ApprovalStatus } from '../domain/approval-types.js';
import { appendMoneyAudit, drawDocNumber, userName } from './money-audit.js';
import { validationError } from './pos-errors.js';
import type { LockedOrder } from './pos5-common.js';
import { karachiClock, newestUnpaidPrint, readApprovalRequests, publicRequest } from './pos5-sql.js';
import { ts } from './sql-time.js';

/**
 * Writing an approval request (docs/engineering/pos-5-contract.md 2.4 "(5b)",
 * 7, 11): the APPROVAL number, the row with its basis (the order's fingerprint
 * read now, after the lock), the audit APPROVAL_REQUEST / REQUEST and the NEED
 * event to the approvers (not the requester). The caller holds the day FOR
 * SHARE, (refund with cash) the requester's shift and the order lock.
 */
export async function insertApprovalRequest(client: PoolClient, auth: AuthContext, input: {
  kind: ApprovalKind; order: LockedOrder; billId: string | null; billNumber: number | null; shiftId: string | null;
  action: Record<string, unknown>; amount: string; before: string; after: string; reason: string;
}) {
  // 21.4 (QA F3): the service refuses a body too big for a request; this backstop measures the action itself.
  if (actionTooBig(input.action)) throw validationError(actionField(input.kind, input.action as { cancel?: { lines?: unknown } | null }), TOO_MANY_ITEMS);
  const basis = (await client.query<{ basis: string }>({
    name: 'pos5-fingerprint', text: 'SELECT pos_order_fingerprint($1, $2) AS basis', values: [input.order.id, input.kind !== 'DISCOUNT'],
  })).rows[0]!.basis;
  const number = await drawDocNumber(client, auth.branchId, 'APPROVAL');
  const id = randomUUID();
  await client.query({
    name: 'pos5-insert-approval-request',
    text: `INSERT INTO pos_approval_request (id, branch_id, request_number, kind, order_id, bill_id, shift_id, requested_by, action, amount,
             bill_total_before, bill_total_after, basis, reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14)`,
    values: [id, auth.branchId, number, input.kind, input.order.id, input.billId, input.shiftId, auth.userId, JSON.stringify(input.action), input.amount,
      input.before, input.after, basis, input.reason],
  });
  const request = (await readApprovalRequests(client, [id]))[0]!;
  await appendMoneyAudit(client, auth, {
    entityType: 'APPROVAL_REQUEST', entityId: id, action: 'REQUEST', before: null,
    after: {
      request_number: number, kind: input.kind, order_id: input.order.id, order_number: input.order.order_number, bill_id: input.billId,
      shift_id: input.shiftId, action: input.action, amount: input.amount, bill_total_before: input.before, bill_total_after: input.after, basis,
      reason: input.reason, unpaid_bill_printed: request.unpaid_bill_printed,
    },
  });
  const print = input.kind === 'REFUND' ? null : await newestUnpaidPrint(client, input.order.id);
  const eventType = NEED_EVENT_OF[input.kind];
  await appendOutboxEvent(client, {
    eventType, branchId: auth.branchId, entityType: 'POS_APPROVAL_REQUEST', entityId: id, locationId: null,
    facts: approvalNeededFacts.parse({
      request_id: id, request_number: number, kind: input.kind, order_number: input.order.order_number, token_no: input.order.token_no,
      table_name: input.order.table_name, counter_name: input.order.counter_name, requested_by_name: request.requested_by_name || 'Cashier',
      bill_number: input.billNumber, summary: request.summary.slice(0, 600), amount: input.amount, bill_total_before: input.before,
      bill_total_after: input.after, reason: input.reason, unpaid_bill_printed: print,
    }),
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
