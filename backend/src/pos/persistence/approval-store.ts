import type { Pool, PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import type { ApprovalRequestsQuery, CancelSpec } from '../domain/approval-schemas.js';
import { APPROVAL_KINDS, APPROVE_CODE, REQUEST_CODE } from '../domain/approval-types.js';
import type { ApprovalKind, ApprovalRequest, Cancellation, Discount, Refund, RefundReceipt } from '../domain/approval-types.js';
import type { CounterCustomer } from '../domain/pay-types.js';
import type { PosOrderFull } from '../domain/order-types.js';
import { paisa } from '../domain/schemas.js';
import { approvalBasis, decideRequest } from './approval-request-write.js';
import { lockCustomer } from './bill-write.js';
import { readCounterCustomer } from './customer-address-store.js';
import { setBlacklist } from './customer-store.js';
import { applyCancellation, lockCancelTargets, planCancellation, publishCancellation } from './cancel-write.js';
import { applyDiscount, checkDiscount } from './discount-write.js';
import { readOrder } from './order-sql.js';
import { lockOrder, lockRiderOfOutOrder, mapPos5Race, shareOpenDay, shareOpenDayIfAny, StaleRace } from './pos5-common.js';
import {
  APPROVAL_SELECT, newestUnpaidPrint, publicRequest, readApprovalRequests, readCancellationsById, readDiscount, readLinesNow, readOrderFigures,
  readRefund, type ApprovalRequestDb,
} from './pos5-sql.js';
import { applyRefund, checkRefund, lockRefunderShift, normalizeRefund, refundReceipt, type NormalizedRefund } from './refund-write.js';

/**
 * Approval requests (docs/engineering/pos-5-contract.md 2.4 "Decision", 6.7,
 * 7, 8): lists and reads with fresh figures for the approver, the decision
 * (APPROVE carries out exactly the request's action, as its requester: the
 * documents are built from `action` only, M-1; a changed order makes it
 * STALE, committed), REJECT and the requester's withdraw.
 */
export { APPROVE_CODE, REQUEST_CODE };
const KINDS = APPROVAL_KINDS;

export const requestNotFound = () => new AppError(404, 'APPROVAL_REQUEST_NOT_FOUND', 'Approval request not found');

const approveKinds = (auth: AuthContext) => KINDS.filter(kind => hasPermission(auth, APPROVE_CODE[kind]));
const requestKinds = (auth: AuthContext) => KINDS.filter(kind => hasPermission(auth, REQUEST_CODE[kind]));

/** May the caller see this request: an approver of its kind, or its requester holding a code of its kind. */
export function maySee(auth: AuthContext, request: { kind: ApprovalKind; requested_by: string }): boolean {
  return hasPermission(auth, APPROVE_CODE[request.kind]) || (request.requested_by === auth.userId && hasPermission(auth, REQUEST_CODE[request.kind]));
}

/** GET /api/pos/approval-requests (6.7): PENDING oldest first, others newest first; without `now`. */
export async function listApprovalRequests(pool: Pool, auth: AuthContext, query: ApprovalRequestsQuery): Promise<Page<ApprovalRequest>> {
  const db = readerFor(pool);
  const pending = query.status === 'PENDING';
  const cursor = query.cursor ?? null;
  const ids = (await db.query<{ id: string; created_text: string }>({
    name: `pos5-approval-list-${pending ? 'pending' : 'decided'}`,
    text: `SELECT r.id, r.created_at::text AS created_text FROM pos_approval_request r
           WHERE r.branch_id = $1 AND r.status = $2 AND ($3::text IS NULL OR r.kind = $3)
             AND (r.kind = ANY($4::text[]) OR (r.requested_by = $5 AND r.kind = ANY($6::text[])))
             AND ($7::timestamptz IS NULL OR (r.created_at, r.id) ${pending ? '>' : '<'} ($7::timestamptz, $8::uuid))
             AND ($10::uuid IS NULL OR r.customer_id = $10)
           ORDER BY r.created_at ${pending ? 'ASC' : 'DESC'}, r.id ${pending ? 'ASC' : 'DESC'} LIMIT $9`,
    values: [auth.branchId, query.status, query.kind ?? null, approveKinds(auth), auth.userId, requestKinds(auth), cursor?.[0] ?? null, cursor?.[1] ?? null,
      query.limit + 1, query.customer_id ?? null],
  })).rows;
  const page = toPage(ids, query.limit, row => [row.created_text, row.id], row => row.id);
  const requests = new Map((await readApprovalRequests(db, page.rows)).map(r => [r.id, publicRequest(r)]));
  return { rows: page.rows.map(id => requests.get(id)!), next_cursor: page.next_cursor };
}

async function readHead(db: Pick<PoolClient, 'query'>, branchId: string, id: string): Promise<ApprovalRequestDb | null> {
  return (await db.query<ApprovalRequestDb>({ name: 'pos5-approval-head', text: `${APPROVAL_SELECT} WHERE r.id = $1 AND r.branch_id = $2`, values: [id, branchId] })).rows[0] ?? null;
}

/** GET /api/pos/approval-requests/:id (6.7, 7.2): an approver of its kind gets `now` (fresh figures, the drawer, each line's stage). */
export async function getApprovalRequest(pool: Pool, auth: AuthContext, id: string): Promise<ApprovalRequest> {
  const db = readerFor(pool);
  const head = await readHead(db, auth.branchId, id);
  if (!head || !maySee(auth, head)) throw requestNotFound();
  const request = publicRequest((await readApprovalRequests(db, [id]))[0]!);
  if (!hasPermission(auth, APPROVE_CODE[head.kind])) return request;
  const stale = (await approvalBasis(db, head.kind, head.order_id, head.customer_id)) !== head.basis;
  if (head.kind === 'BLACKLIST') return { ...request, now: { stale, customer: (await readCounterCustomer(db, auth.branchId, head.customer_id!))! } };
  const orderId = head.order_id!;
  const drawer = head.shift_id ? (await db.query<{ n: string }>({
    name: 'pos3-shift-account', text: 'SELECT COALESCE(sum(amount), 0)::numeric(14,2)::text AS n FROM pos_cash_entry WHERE shift_id = $1', values: [head.shift_id],
  })).rows[0]!.n : null;
  const lines = (await readLinesNow(db, orderId)).map(line => ({ line_id: line.id, label: line.label, stage: line.stage }));
  return {
    ...request,
    now: { stale, figures: await readOrderFigures(db, orderId), drawer, lines, unpaid_bill_printed: await newestUnpaidPrint(db, orderId) },
  };
}

export type DecisionAnswer =
  | { kind: 'DONE'; approval_request: ApprovalRequest; order: PosOrderFull; discount?: Discount; cancellation?: Cancellation; refund?: Refund; receipt?: RefundReceipt }
  | { kind: 'STALE'; approval_request: ApprovalRequest; figures: Awaited<ReturnType<typeof readOrderFigures>> }
  /** Mahir 1.11 Amendment 1 (contract 13.4): a BLACKLIST request decided; STALE when the customer changed since it was asked. */
  | { kind: 'CUSTOMER'; approval_request: ApprovalRequest; customer: CounterCustomer }
  | { kind: 'CUSTOMER_STALE'; approval_request: ApprovalRequest; customer: CounterCustomer };

const alreadyDecided = async (db: Pick<PoolClient, 'query'>, id: string) =>
  new AppError(409, 'ALREADY_DECIDED', 'This request was already decided', { approval_request: publicRequest((await readApprovalRequests(db, [id]))[0]!) });

/** POST /api/pos/approval-requests/:id/decision (2.4 "Decision APPROVE" / "REJECT"). */
export async function decideApproval(pool: Pool, auth: AuthContext, id: string, decision: 'APPROVE' | 'REJECT' | 'MARK_STALE', note: string | null): Promise<DecisionAnswer> {
  let orderId: string | undefined;
  try {
    return await mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
      const head = await readHead(client, auth.branchId, id);
      if (!head || !maySee(auth, head)) throw requestNotFound();
      orderId = head.order_id ?? undefined;
      if (!hasPermission(auth, APPROVE_CODE[head.kind])) {
        throw new AppError(403, 'FORBIDDEN', `This action needs the permission "${APPROVE_CODE[head.kind]}"`);
      }
      if (head.requested_by === auth.userId) throw new AppError(403, 'OWN_APPROVAL_REQUEST', 'Nobody decides his own request');
      if (head.kind === 'BLACKLIST') return decideBlacklist(client, auth, head, decision, note);
      const headOrderId = head.order_id!;
      const action = head.action as unknown as Record<string, unknown>;
      const cancelSpec: CancelSpec | null = head.kind === 'CANCEL' ? action as unknown as CancelSpec
        : head.kind === 'REFUND' && action.cancel && typeof action.cancel === 'object' ? action.cancel as CancelSpec : null;
      // Locks of 2.4: (refund with cash) the requester's shift -> (refund, cancel) the day -> (cancel of an order OUT) the rider -> order -> tickets, hand-over -> bill -> request.
      const approving = decision === 'APPROVE';
      if (approving && head.kind === 'REFUND' && head.shift_id) await lockRefunderShift(client, auth.branchId, head.requested_by, head.shift_id);
      const day = approving && head.kind === 'REFUND' ? await shareOpenDay(client, auth.branchId)
        : approving && head.kind === 'CANCEL' ? await shareOpenDayIfAny(client, auth.branchId) : null;
      if (approving && cancelSpec) await lockRiderOfOutOrder(client, headOrderId);
      const order = await lockOrder(client, auth.branchId, headOrderId);
      if (approving && cancelSpec) await lockCancelTargets(client, order);
      if (approving && head.bill_id) await client.query({ name: 'pos5-lock-bill-id', text: 'SELECT id FROM pos_bill WHERE id = $1 FOR UPDATE', values: [head.bill_id] });
      const locked = await lockRequest(client, id);
      if (locked.status !== 'PENDING') throw await alreadyDecided(client, id);
      const request = { id, number: locked.number };
      if (decision === 'MARK_STALE') {
        // 21.8 (QA MINOR): the approver saw "The order changed" and closes the request STALE (7.3) — the locks of a
        // REJECT; the fingerprint read after the order lock. Never an approval: an order back as it was asked is refused.
        const now = await approvalBasis(client, head.kind, headOrderId, null);
        if (now === head.basis) {
          throw new AppError(409, 'APPROVAL_NOT_STALE', 'The order is as it was asked: approve or reject the request', {
            approval_request: publicRequest((await readApprovalRequests(client, [id]))[0]!),
          });
        }
        await decideRequest(client, auth, { id, number: locked.number, kind: head.kind, status: 'STALE', note: null, extra: { fingerprint_now: now, marked: true } });
        await publishCancellation(client, auth, order.id, null);
        return {
          kind: 'DONE' as const, approval_request: publicRequest((await readApprovalRequests(client, [id]))[0]!),
          order: (await readOrder(client, auth.branchId, order.id))!,
        };
      }
      if (!approving) {
        await decideRequest(client, auth, { id, number: locked.number, kind: head.kind, status: 'REJECTED', note });
        await publishCancellation(client, auth, order.id, null);
        return {
          kind: 'DONE' as const, approval_request: publicRequest((await readApprovalRequests(client, [id]))[0]!),
          order: (await readOrder(client, auth.branchId, order.id))!,
        };
      }
      const fingerprint = await approvalBasis(client, head.kind, headOrderId, null);
      if (fingerprint !== head.basis) {
        // 7.3: the request becomes STALE (decided by the approver), committed; the route answers 409 APPROVAL_STALE.
        await decideRequest(client, auth, { id, number: locked.number, kind: head.kind, status: 'STALE', note: null, extra: { fingerprint_now: fingerprint } });
        await publishCancellation(client, auth, order.id, null);
        return {
          kind: 'STALE' as const, approval_request: publicRequest((await readApprovalRequests(client, [id]))[0]!),
          figures: await readOrderFigures(client, order.id),
        };
      }
      // (11) the action re-checked exactly as the direct route, as the requester; (12) APPROVED, then the documents from `action` only.
      if (head.kind === 'DISCOUNT') {
        const target = { line_id: (action.line_id as string | null) ?? null, kind: action.kind as 'AMOUNT' | 'PERCENT', value: String(action.value) };
        const checked = await checkDiscount(client, auth, order, target, true);
        await decideRequest(client, auth, { id, number: locked.number, kind: head.kind, status: 'APPROVED', note });
        const discountId = await applyDiscount(client, auth, {
          order, target, baseAmount: checked.baseAmount, amount: checked.amount, reason: head.reason, requestedBy: head.requested_by,
          approvedBy: auth.userId, request, print: checked.print, ack: false,
        });
        await publishCancellation(client, auth, order.id, null);
        return {
          kind: 'DONE' as const, approval_request: publicRequest((await readApprovalRequests(client, [id]))[0]!),
          order: (await readOrder(client, auth.branchId, order.id))!, discount: (await readDiscount(client, order.id, discountId))!,
        };
      }
      if (head.kind === 'CANCEL') {
        const dayId = day?.id ?? null;
        const plan = await planCancellation(client, auth, order, cancelSpec!, { refund: false, deciding: true, hasOpenDay: dayId !== null });
        if (paisa(plan.amount) !== paisa(head.amount)) throw new AppError(409, 'CANCEL_CHANGED', 'The value to cancel changed', { amount: plan.amount, figures: await readOrderFigures(client, order.id) });
        await decideRequest(client, auth, { id, number: locked.number, kind: head.kind, status: 'APPROVED', note });
        const applied = await applyCancellation(client, auth, {
          order, plan, reason: head.reason, requestedBy: head.requested_by, approvedBy: auth.userId, request, refund: null,
          print: await newestUnpaidPrint(client, order.id), ack: false, openDayId: dayId,
        });
        await publishCancellation(client, auth, order.id, applied);
        return {
          kind: 'DONE' as const, approval_request: publicRequest((await readApprovalRequests(client, [id]))[0]!),
          order: (await readOrder(client, auth.branchId, order.id))!, cancellation: (await readCancellationsById(client, [applied.id]))[0]!,
        };
      }
      const refund: NormalizedRefund = {
        parts: (action.parts as NormalizedRefund['parts']), reason: head.reason, expected_refundable: String(action.expected_refundable),
        cancel: cancelSpec,
      };
      const payments = (await client.query<{ id: string }>({ name: 'pos5-bill-payment-ids', text: 'SELECT id FROM pos_payment WHERE bill_id = $1', values: [head.bill_id] })).rows;
      if (refund.parts.some(part => !payments.some(p => p.id === part.payment_id))) throw new Error('A refund request names a payment of another bill');
      void normalizeRefund;
      const ctx = await checkRefund(client, { order, billId: head.bill_id!, refund, shiftId: head.shift_id, dayDate: day!.business_date, deciding: true });
      const cancel = cancelSpec ? await planCancellation(client, auth, order, cancelSpec, { refund: true, deciding: true, hasOpenDay: true }) : null;
      await decideRequest(client, auth, { id, number: locked.number, kind: head.kind, status: 'APPROVED', note });
      const written = await applyRefund(client, auth, {
        ctx, refund, refundedBy: head.requested_by, approvedBy: auth.userId, request, shiftId: head.shift_id, dayId: day!.id, cancel,
      });
      await publishCancellation(client, auth, order.id, written.applied);
      const answer = (await readRefund(client, auth.branchId, written.refundId))!;
      return {
        kind: 'DONE' as const, approval_request: publicRequest((await readApprovalRequests(client, [id]))[0]!),
        order: (await readOrder(client, auth.branchId, order.id))!, refund: answer, receipt: await refundReceipt(client, answer, { duplicate: false }),
      };
    }), { get orderId() { return orderId; } });
  } catch (error) {
    // A concurrent change between the fingerprint read and the APPROVED update (the guard's backstop): ask again.
    if (error instanceof StaleRace) throw new AppError(409, 'APPROVAL_STALE', 'The order changed; ask the cashier to send it again', {});
    throw error;
  }
}

/** POST /api/pos/approval-requests/:id/withdraw (2.4 "REJECT / withdraw"): only the requester (404 for anyone else). */
export async function withdrawApproval(pool: Pool, auth: AuthContext, id: string):
  Promise<{ approval_request: ApprovalRequest; order: PosOrderFull } | { approval_request: ApprovalRequest; customer: CounterCustomer }> {
  return withRetriedTransaction(pool, async client => {
    const head = await readHead(client, auth.branchId, id);
    if (!head || head.requested_by !== auth.userId) throw requestNotFound();
    if (head.kind === 'BLACKLIST') {
      // Mahir 1.11 Amendment 1: the customer's lock instead of the order's; nothing else changes for him.
      await lockCustomer(client, auth.branchId, head.customer_id!);
      const locked = await lockRequest(client, id);
      if (locked.status !== 'PENDING') throw await alreadyDecided(client, id);
      await decideRequest(client, auth, { id, number: locked.number, kind: head.kind, status: 'WITHDRAWN', note: null });
      return { approval_request: publicRequest((await readApprovalRequests(client, [id]))[0]!), customer: (await readCounterCustomer(client, auth.branchId, head.customer_id!))! };
    }
    const order = await lockOrder(client, auth.branchId, head.order_id!);
    const locked = await lockRequest(client, id);
    if (locked.status !== 'PENDING') throw await alreadyDecided(client, id);
    await decideRequest(client, auth, { id, number: locked.number, kind: head.kind, status: 'WITHDRAWN', note: null });
    await publishCancellation(client, auth, order.id, null);
    return { approval_request: publicRequest((await readApprovalRequests(client, [id]))[0]!), order: (await readOrder(client, auth.branchId, order.id))! };
  });
}

const lockRequest = async (client: Pick<PoolClient, 'query'>, id: string) => (await client.query<{ status: string; number: number }>({
  name: 'pos5-lock-request', text: 'SELECT status, request_number::int AS number FROM pos_approval_request WHERE id = $1 FOR UPDATE', values: [id],
})).rows[0]!;

/**
 * Mahir 1.11 Amendment 1 (contract 13.4 "decision"): a BLACKLIST request. Locks the customer, then the request; the
 * basis read now (changed -> STALE, committed; the route answers 409 APPROVAL_STALE). APPROVE marks the request
 * APPROVED and sets the blacklist as the requester asked it (by = requester, approved by = the decider, the request
 * linked) through the one blacklist write; REJECT and MARK_STALE as for the order kinds. Nothing is published live
 * (contract 7: a customer set publishes nothing).
 */
async function decideBlacklist(client: PoolClient, auth: AuthContext, head: ApprovalRequestDb, decision: 'APPROVE' | 'REJECT' | 'MARK_STALE',
  note: string | null): Promise<DecisionAnswer> {
  const customerId = head.customer_id!;
  await lockCustomer(client, auth.branchId, customerId);
  const locked = await lockRequest(client, head.id);
  if (locked.status !== 'PENDING') throw await alreadyDecided(client, head.id);
  const answer = async (kind: 'CUSTOMER' | 'CUSTOMER_STALE') => ({
    kind, approval_request: publicRequest((await readApprovalRequests(client, [head.id]))[0]!),
    customer: (await readCounterCustomer(client, auth.branchId, customerId))!,
  });
  const decide = (status: 'APPROVED' | 'REJECTED' | 'STALE', extra?: Record<string, unknown>) =>
    decideRequest(client, auth, { id: head.id, number: locked.number, kind: head.kind, status, note: status === 'STALE' ? null : note, ...(extra ? { extra } : {}) });
  if (decision === 'REJECT') {
    await decide('REJECTED');
    return answer('CUSTOMER');
  }
  const now = await approvalBasis(client, head.kind, null, customerId);
  if (decision === 'MARK_STALE') {
    if (now === head.basis) {
      throw new AppError(409, 'APPROVAL_NOT_STALE', 'The customer is as he was when asked: approve or reject the request', {
        approval_request: publicRequest((await readApprovalRequests(client, [head.id]))[0]!),
      });
    }
    await decide('STALE', { fingerprint_now: now, marked: true });
    return answer('CUSTOMER');
  }
  if (now !== head.basis) {
    await decide('STALE', { fingerprint_now: now });
    return answer('CUSTOMER_STALE');
  }
  await decide('APPROVED');
  await setBlacklist(client, auth, customerId, { blacklisted: true, reason: head.reason }, readCounterCustomer, {
    by: head.requested_by, approvedBy: auth.userId, request: { id: head.id, number: locked.number },
  });
  return answer('CUSTOMER');
}
