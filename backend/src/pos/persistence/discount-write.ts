import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import type { DiscountBody } from '../domain/approval-schemas.js';
import type { ApprovalRequest, Discount, UnpaidBillPrinted } from '../domain/approval-types.js';
import { discountAmount, money } from '../domain/bill-math.js';
import type { PosOrderFull } from '../domain/order-types.js';
import { paisa } from '../domain/schemas.js';
import { insertApprovalRequest } from './approval-request-write.js';
import { appendMoneyAudit } from './money-audit.js';
import { publishOrderRow } from './order-publish.js';
import { readOrder } from './order-sql.js';
import {
  activeDiscountOf, alreadyHandedOver, approvalPending, claimActionRetry, creditApprovalPending, findActionRetry, insertActionRetry, lockOrder, mapPos5Race, orderIsDue,
  orderAlreadyPaid, orderCancelled, orderOfBranch, shareOpenDay, type LockedOrder, type RetryKey, type StoredAction,
} from './pos5-common.js';
import {
  billTotalOf, dealValue, karachiClock, newestUnpaidPrint, publicRequest, readApprovalRequests, readBillState, readDiscount, readOrderFigures, rupees,
} from './pos5-sql.js';

/**
 * Discounts (docs/engineering/pos-5-contract.md 2.4 "Discount", 5.2, 6.4):
 * given directly by a holder of pos.discount.approve, or asked (an approval
 * request) by a holder of pos.discount.request only (PKQ-10). The document is
 * written by applyDiscount only, from the body (direct) or the request's
 * action (approval): the database refuses any difference (M-1).
 */
export type DiscountTarget = { line_id: string | null; kind: 'AMOUNT' | 'PERCENT'; value: string };

export const unpaidBillPrinted = (print: UnpaidBillPrinted) => new AppError(409, 'UNPAID_BILL_PRINTED',
  `Unpaid bill printed ${karachiClock(print.printed_at)} for Rs ${rupees(print.total)} — the customer may have this bill; confirm to go on`,
  { printed_at: print.printed_at, total: print.total });

/**
 * (3) – (4) of 2.4 under the order lock: the refusals in the contract's order
 * and the base and money of this moment. `deciding`: an approval re-checks
 * its own request (no "a request is waiting" refusal).
 */
export async function checkDiscount(client: PoolClient, auth: AuthContext, order: LockedOrder, target: DiscountTarget, deciding: boolean) {
  if (order.paid) throw await orderAlreadyPaid(client, order.id, 'This order is paid: after payment use a refund');
  if (order.cancelled_whole) throw orderCancelled();
  if (order.is_due) throw orderIsDue();
  if (order.handover) throw await alreadyHandedOver(client, order.id);
  if (order.pending_credit_id) throw await creditApprovalPending(client, auth.branchId, order.pending_credit_id);
  if (!deciding && order.pending_approval_id) throw await approvalPending(client, order.pending_approval_id);
  const state = await readBillState(client, order.id);
  const line = target.line_id ? state.lines.find(l => l.id === target.line_id) : null;
  if (target.line_id && !line) throw new AppError(404, 'POS_ORDER_LINE_NOT_FOUND', 'Order line not found', { line_id: target.line_id });
  if (line && line.kind === 'DEAL_PART') {
    throw new AppError(409, 'LINE_NOT_DISCOUNTABLE', 'A part of a deal is not discounted (discount the deal)', { line_id: line.id, why: 'DEAL_PART' });
  }
  if (line && line.cancelled >= line.quantity) {
    throw new AppError(409, 'LINE_NOT_DISCOUNTABLE', 'This line is cancelled', { line_id: line.id, why: 'CANCELLED' });
  }
  const existing = await activeDiscountOf(client, order.id, target.line_id);
  if (existing) throw new AppError(409, 'DISCOUNT_EXISTS', 'This already has a discount; remove it first to give another', { discount: existing });
  let base: bigint;
  if (line) {
    base = line.kind === 'DEAL' ? (line.cancelled === 0 ? dealValue(state, line) : 0n) : paisa(line.unit) * BigInt(line.quantity - line.cancelled);
  } else {
    const live = new Set(state.lines.filter(l => l.quantity > l.cancelled).map(l => l.id));
    const lineDiscounts = state.discounts.filter(d => d.line_id !== null && live.has(d.line_id)).reduce((sum, d) => sum + paisa(d.amount), 0n);
    base = paisa(state.itemsTotal) - paisa(state.cancelled) - lineDiscounts;
  }
  if (base <= 0n) throw new AppError(409, 'NOTHING_TO_DISCOUNT', 'Nothing is left to discount');
  const baseAmount = money(base);
  if (target.kind === 'AMOUNT' && paisa(target.value) > base) {
    throw new AppError(409, 'DISCOUNT_TOO_LARGE', `A discount cannot be more than Rs ${rupees(baseAmount)}`, { base_amount: baseAmount });
  }
  const amount = discountAmount(baseAmount, target.kind, target.value);
  if (paisa(amount) === 0n) throw new AppError(409, 'NOTHING_TO_DISCOUNT', 'This discount comes to Rs 0.00');
  const print = await newestUnpaidPrint(client, order.id);
  return { state, baseAmount, amount, print };
}

/** The discount row and its audit (2.2 notes: (request APPROVED ->) discount -> audit); the caller publishes the order row last. */
export async function applyDiscount(client: PoolClient, auth: AuthContext, input: {
  order: Pick<LockedOrder, 'id' | 'order_number'>; target: DiscountTarget; baseAmount: string; amount: string; reason: string;
  requestedBy: string; approvedBy: string | null; request: { id: string; number: number } | null; print: UnpaidBillPrinted | null; ack: boolean;
  /** Mahir 1.8 (B-7): approved at the counter with the approver's password (no request). */
  counter?: boolean;
}): Promise<string> {
  const id = randomUUID();
  await client.query({
    name: 'pos5-insert-discount',
    text: `INSERT INTO pos_discount (id, branch_id, order_id, line_id, discount_kind, value, base_amount, amount, reason, requested_by, approved_by,
             approval_request_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    values: [id, auth.branchId, input.order.id, input.target.line_id, input.target.kind, input.target.value, input.baseAmount, input.amount, input.reason,
      input.requestedBy, input.approvedBy, input.request?.id ?? null],
  });
  await appendMoneyAudit(client, auth, {
    entityType: 'DISCOUNT', entityId: id, action: 'APPLY', before: null,
    after: {
      order_id: input.order.id, order_number: input.order.order_number, line_id: input.target.line_id, kind: input.target.kind, value: input.target.value,
      base_amount: input.baseAmount, amount: input.amount, reason: input.reason, requested_by: input.requestedBy, approved_by: input.approvedBy,
      approval_request_number: input.request?.number ?? null,
      ...(input.counter ? { approved_at_counter: true } : {}),
      ...(input.print ? { unpaid_bill_printed: input.print, printed_bill_ack: input.ack } : {}),
    },
  });
  return id;
}

export type DiscountAnswer =
  | { status: 201; discount: Discount; order: PosOrderFull; replay: boolean }
  | { status: 202; approval_request: ApprovalRequest; order: PosOrderFull; replay: boolean };

/**
 * Mahir 1.8 (B-6, contract 6 step 3): the stored answer of this key and hash,
 * read-only (no advisory lock, nothing written), or null when the key is new;
 * another hash -> 409 IDEMPOTENCY_CONFLICT. A counter discount replays without
 * the approver's password.
 */
export async function findDiscountReplay(pool: Pool, auth: AuthContext, orderId: string, retry: RetryKey): Promise<DiscountAnswer | null> {
  return withRetriedTransaction(pool, async client => {
    const stored = await findActionRetry(client, auth, retry);
    if (!stored) return null;
    return discountReplay(client, auth, orderId, stored);
  });
}

async function discountReplay(client: PoolClient, auth: AuthContext, orderId: string, stored: StoredAction): Promise<DiscountAnswer> {
  const replay = await replayAction(client, auth, orderId, stored);
  if (replay.status === 202) return replay;
  return { status: 201, discount: (await readDiscount(client, orderId, stored.discount_id!))!, order: replay.order, replay: true };
}

/** Replay (6.1): the stored result in its current state. */
export async function replayAction(client: PoolClient, auth: AuthContext, orderId: string, stored: { discount_id?: string | null; approval_request_id: string | null }) {
  const order = (await readOrder(client, auth.branchId, orderId))!;
  if (stored.approval_request_id) {
    const request = publicRequest((await readApprovalRequests(client, [stored.approval_request_id]))[0]!);
    return { status: 202 as const, approval_request: request, order, replay: true };
  }
  return { status: 201 as const, order, replay: true, discountId: stored.discount_id ?? null };
}

/**
 * How a discount is given: DIRECT (a holder of pos.discount.approve), REQUEST
 * (an approval request), or COUNTER (Mahir 1.8: a Cashier's discount approved
 * at the counter by `approvedBy`, whose password Identity has just checked).
 */
export type DiscountMode = 'DIRECT' | 'REQUEST' | { counter: string };

/** 6.4.0 POST /api/pos/orders/:id/discounts (2.4 "Discount"). */
export async function giveDiscount(pool: Pool, auth: AuthContext, orderId: string, body: Omit<DiscountBody, 'approver'>, retry: RetryKey, mode: DiscountMode): Promise<DiscountAnswer> {
  return mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
    const stored = await claimActionRetry(client, auth, retry);
    if (stored) return discountReplay(client, auth, orderId, stored);
    await orderOfBranch(client, auth.branchId, orderId);
    if (mode === 'REQUEST') await shareOpenDay(client, auth.branchId);
    const order = await lockOrder(client, auth.branchId, orderId);
    const target: DiscountTarget = { line_id: body.line_id, kind: body.kind, value: body.value };
    const checked = await checkDiscount(client, auth, order, target, false);
    if (paisa(checked.amount) !== paisa(body.expected_amount)) {
      throw new AppError(409, 'DISCOUNT_CHANGED', 'The discount changed; check the new figures', {
        base_amount: checked.baseAmount, amount: checked.amount, figures: await readOrderFigures(client, orderId),
      });
    }
    if (mode !== 'REQUEST') {
      // Mahir 1.8 (D-6): a counter approval is a direct act, so the same unpaid-bill acknowledgement.
      if (checked.print && body.printed_bill_ack !== true) throw unpaidBillPrinted(checked.print);
      const approvedBy = mode === 'DIRECT' ? null : mode.counter;
      const id = await applyDiscount(client, auth, {
        order, target, baseAmount: checked.baseAmount, amount: checked.amount, reason: body.reason, requestedBy: auth.userId, approvedBy,
        request: null, print: checked.print, ack: body.printed_bill_ack === true, counter: approvedBy !== null,
      });
      await insertActionRetry(client, auth, retry, 'DISCOUNT', { discount_id: id });
      await publishOrderRow(client, auth.branchId, orderId);
      return { status: 201, discount: (await readDiscount(client, orderId, id))!, order: (await readOrder(client, auth.branchId, orderId))!, replay: false };
    }
    const before = billTotalOf(checked.state);
    const after = billTotalOf(checked.state, { discount: { id: 'new', line_id: target.line_id, kind: target.kind, value: target.value, amount: checked.amount } });
    const request = await insertApprovalRequest(client, auth, {
      kind: 'DISCOUNT', order, billId: null, billNumber: null, shiftId: null,
      action: { line_id: target.line_id, kind: target.kind, value: target.value, reason: body.reason, expected_amount: checked.amount },
      amount: checked.amount, before, after, reason: body.reason,
    });
    await insertActionRetry(client, auth, retry, 'DISCOUNT', { approval_request_id: request.id });
    await publishOrderRow(client, auth.branchId, orderId);
    return { status: 202, approval_request: request, order: (await readOrder(client, auth.branchId, orderId))!, replay: false };
  }), { orderId });
}

/** 6.4.1 POST /api/pos/discounts/:id/remove (2.4 "Remove a discount"). */
export async function removeDiscount(pool: Pool, auth: AuthContext, discountId: string, reason: string): Promise<{ order: PosOrderFull }> {
  return mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
    const found = (await client.query<{ order_id: string }>({
      name: 'pos5-discount-order', text: 'SELECT order_id FROM pos_discount WHERE id = $1 AND branch_id = $2', values: [discountId, auth.branchId],
    })).rows[0];
    if (!found) throw new AppError(404, 'DISCOUNT_NOT_FOUND', 'Discount not found');
    const order = await lockOrder(client, auth.branchId, found.order_id);
    if (order.paid) throw await orderAlreadyPaid(client, order.id, 'This order is paid: after payment use a refund');
    // Build review fix (pos-5-contract.md 21.5, Security MINOR-2): the same order of refusals as giving a discount.
    if (order.cancelled_whole) throw orderCancelled();
    if (order.is_due) throw orderIsDue();
    if (order.handover) throw await alreadyHandedOver(client, order.id);
    if (order.pending_credit_id) throw await creditApprovalPending(client, auth.branchId, order.pending_credit_id);
    if (order.pending_approval_id) throw await approvalPending(client, order.pending_approval_id);
    const locked = (await client.query<{ status: string }>({
      name: 'pos5-lock-discount', text: 'SELECT status FROM pos_discount WHERE id = $1 FOR UPDATE', values: [discountId],
    })).rows[0]!;
    if (locked.status !== 'ACTIVE') {
      throw new AppError(409, 'DISCOUNT_NOT_ACTIVE', 'This discount was already removed', { discount: await readDiscount(client, order.id, discountId) });
    }
    const before = await readDiscount(client, order.id, discountId);
    await client.query({
      name: 'pos5-remove-discount', text: `UPDATE pos_discount SET status = 'REMOVED', removed_by = $2, remove_reason = $3 WHERE id = $1`,
      values: [discountId, auth.userId, reason],
    });
    await appendMoneyAudit(client, auth, {
      entityType: 'DISCOUNT', entityId: discountId, action: 'REMOVE', before: { status: 'ACTIVE', amount: before?.amount ?? null },
      after: { status: 'REMOVED', order_id: order.id, order_number: order.order_number, remove_reason: reason },
    });
    await publishOrderRow(client, auth.branchId, order.id);
    return { order: (await readOrder(client, auth.branchId, order.id))! };
  }));
}

/**
 * POS-5 (5.2, O-17): an order discount given with the order (Send / Pay &
 * Send) by a holder of pos.discount.approve, right after the order insert in
 * the same transaction (the order is new: nothing cancelled, no print).
 * Mahir 1.8 (D-3): or by a Cashier, approved at the counter by `approvedBy`.
 */
export async function applyCreateDiscount(client: PoolClient, auth: AuthContext, input: {
  orderId: string; itemsTotal: string; orderNumber: number; discount: { kind: 'AMOUNT' | 'PERCENT'; value: string; reason: string; expected_amount: string };
  approvedBy: string | null;
}): Promise<Discount> {
  markRecordLocked(client, 'POS_ORDER', input.orderId);
  const base = input.itemsTotal;
  if (paisa(base) === 0n) throw new AppError(409, 'NOTHING_TO_DISCOUNT', 'Nothing is left to discount');
  if (input.discount.kind === 'AMOUNT' && paisa(input.discount.value) > paisa(base)) {
    throw new AppError(409, 'DISCOUNT_TOO_LARGE', `A discount cannot be more than Rs ${rupees(base)}`, { base_amount: base });
  }
  const amount = discountAmount(base, input.discount.kind, input.discount.value);
  if (paisa(amount) !== paisa(input.discount.expected_amount) || paisa(amount) === 0n) {
    throw new AppError(409, 'DISCOUNT_CHANGED', 'The discount changed; check the new figures', {
      base_amount: base, amount, figures: await readOrderFigures(client, input.orderId),
    });
  }
  const id = await applyDiscount(client, auth, {
    order: { id: input.orderId, order_number: input.orderNumber }, target: { line_id: null, kind: input.discount.kind, value: input.discount.value },
    baseAmount: base, amount, reason: input.discount.reason, requestedBy: auth.userId, approvedBy: input.approvedBy, request: null, print: null, ack: false,
    counter: input.approvedBy !== null,
  });
  return (await readDiscount(client, input.orderId, id))!;
}
