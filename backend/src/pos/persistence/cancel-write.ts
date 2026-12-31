import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import type { CancelBody, CancelSpec } from '../domain/approval-schemas.js';
import type { ApprovalRequest, Cancellation, CancelStage, UnpaidBillPrinted } from '../domain/approval-types.js';
import { money } from '../domain/bill-math.js';
import { kdsSpareFields, kdsTicketFields, posOrderFields } from '../domain/order-live.js';
import type { PosOrderFull } from '../domain/order-types.js';
import { posRiderFields } from '../domain/rider-live.js';
import { RIDER_OVERDUE_RESOLVED, riderOverdueResolvedFacts } from '../domain/rider-events.js';
import { paisa } from '../domain/schemas.js';
import { insertApprovalRequest } from './approval-request-write.js';
import { replayAction, unpaidBillPrinted } from './discount-write.js';
import { appendMoneyAudit, userName } from './money-audit.js';
import { readCards, readOrder, readOrderRow } from './order-sql.js';
import { lockOrderTickets, markDoneInTransaction } from './order-write.js';
import {
  approvalPending, claimActionRetry, creditApprovalPending, insertActionRetry, lockOrder, lockRiderOfOutOrder, mapPos5Race, orderAlreadyPaid,
  orderCancelled, orderIsDue, orderOfBranch, orderWrittenOff, shareOpenDay, shareOpenDayIfAny, type LockedOrder, type RetryKey,
} from './pos5-common.js';
import { billTotalOf, cancelLineValue, newestUnpaidPrint, readBillState, readCancellationsById, readDiscounts, readOrderFigures, readSpares, type BillState } from './pos5-sql.js';
import { readRiderRow } from './rider-sql.js';
import { ts } from './sql-time.js';

/**
 * Cancellations (docs/engineering/pos-5-contract.md 2.4 "Cancellation", 5.3,
 * 6.5): of a quantity of an item line, a whole deal with its parts, or the
 * whole order; recorded with the kitchen stage of each line; food already made
 * is kept as a spare (PKQ-69). Direct (pos.cancel.approve) or asked
 * (pos.cancel.request); a paid order only with a refund (refund-write.ts).
 * applyCancellation is the only writer of cancellations.
 */
type Line = BillState['lines'][number];
export interface PlannedLine { line: Line; quantity: number; amount: string; stage: CancelStage; ticketId: string | null; spare: boolean }
export interface CancelPlan { scope: 'LINES' | 'ORDER'; lines: PlannedLine[]; amount: string; spec: CancelSpec; state: BillState }

const issue = (path: (string | number)[], message: string) => ({ code: 'custom' as const, path, message, input: undefined });

/** The lines a spec names exist in the order (404 POS_ORDER_LINE_NOT_FOUND with every unknown id), plain read before the locks. */
export async function checkLinesExist(client: PoolClient, orderId: string, spec: CancelSpec | null | undefined): Promise<void> {
  if (!spec?.lines) return;
  const ids = spec.lines.map(line => line.line_id);
  const known = new Set((await client.query<{ id: string }>({
    name: 'pos5-lines-known', text: 'SELECT id FROM pos_order_line WHERE order_id = $1 AND id = ANY($2::uuid[])', values: [orderId, ids],
  })).rows.map(row => row.id));
  const unknown = ids.filter(id => !known.has(id));
  if (unknown.length > 0) throw new AppError(404, 'POS_ORDER_LINE_NOT_FOUND', 'Order line not found', { line_ids: unknown });
}

/**
 * (4) and (7) of 2.4 under the order, ticket and hand-over locks: the
 * refusals, then the plan (stage, ticket, spare per line). `refund`: the
 * cancellation of a refund (a paid order). `deciding`: an approval re-checks
 * its own request.
 */
export async function planCancellation(client: PoolClient, auth: AuthContext, order: LockedOrder, spec: CancelSpec,
  ctx: { refund: boolean; deciding: boolean; hasOpenDay: boolean }): Promise<CancelPlan> {
  if (!ctx.refund && order.paid) throw await orderAlreadyPaid(client, order.id, 'This order is paid: refund the bill to cancel a paid order');
  if (order.cancelled_whole) throw orderCancelled();
  if (order.pending_credit_id) throw await creditApprovalPending(client, auth.branchId, order.pending_credit_id);
  if (!ctx.deciding && !ctx.refund && order.pending_approval_id) throw await approvalPending(client, order.pending_approval_id);
  if (order.handover?.status === 'OUT' && spec.scope === 'LINES') {
    throw new AppError(409, 'ORDER_WITH_RIDER', `This order is out with ${order.handover.rider_name}: only the whole order is cancelled`, {
      rider_name: order.handover.rider_name, handover_id: order.handover.id,
    });
  }
  if (order.handover?.status === 'WRITTEN_OFF') throw orderWrittenOff();
  if (order.is_due && spec.scope === 'LINES') throw orderIsDue();
  const state = await readBillState(client, order.id);
  const byId = new Map(state.lines.map(line => [line.id, line]));
  const left = (line: Line) => line.quantity - line.cancelled;
  let chosen: { line: Line; quantity: number }[];
  if (spec.scope === 'ORDER') {
    chosen = state.lines.filter(line => line.kind !== 'DEAL_PART' && left(line) > 0).map(line => ({ line, quantity: left(line) }));
    if (chosen.length === 0) throw orderCancelled();
  } else {
    const issues: ReturnType<typeof issue>[] = [];
    chosen = [];
    (spec.lines ?? []).forEach((entry, index) => {
      const line = byId.get(entry.line_id)!;
      if (line.kind === 'DEAL_PART') issues.push(issue(['lines', index, 'line_id'], 'a part of a deal is cancelled with its deal'));
      else if (line.kind === 'DEAL' && entry.quantity !== line.quantity) issues.push(issue(['lines', index, 'quantity'], 'a deal is cancelled whole'));
      else chosen.push({ line, quantity: entry.quantity });
    });
    if (issues.length > 0) throw new z.ZodError(issues);
    const over = chosen.filter(c => c.quantity > left(c.line));
    if (over.length > 0) {
      throw new AppError(409, 'QUANTITY_EXCEEDS_LEFT', 'More than is left of a line', { lines: over.map(c => ({ line_id: c.line.id, left: left(c.line) })) });
    }
    const discounted = new Map(state.discounts.filter(d => d.line_id !== null).map(d => [d.line_id!, d]));
    const partial = chosen.find(c => c.line.kind === 'ITEM' && c.quantity < left(c.line) && discounted.has(c.line.id));
    if (partial) {
      const discount = (await readDiscounts(client, order.id)).find(d => d.id === discounted.get(partial.line.id)!.id) ?? null;
      throw new AppError(409, 'LINE_HAS_DISCOUNT', 'A discounted line is cancelled whole (or remove its discount first)', { line_id: partial.line.id, discount });
    }
  }
  // Lines that cover everything left become a whole cancellation [technical].
  const cancelling = new Map(chosen.map(c => [c.line.id, c.quantity]));
  const everything = state.lines.filter(line => line.kind !== 'DEAL_PART' && left(line) > 0).every(line => cancelling.get(line.id) === left(line));
  const scope: 'LINES' | 'ORDER' = everything ? 'ORDER' : 'LINES';
  // A deal takes all its parts.
  const withParts: { line: Line; quantity: number }[] = [];
  for (const c of [...chosen].sort((a, b) => a.line.line_no - b.line.line_no)) {
    withParts.push(c);
    if (c.line.kind === 'DEAL') for (const part of state.lines.filter(p => p.parent_line_id === c.line.id)) withParts.push({ line: part, quantity: part.quantity });
  }
  const done = order.kitchen_status === 'DONE';
  const staged = withParts.sort((a, b) => a.line.line_no - b.line.line_no).map(({ line, quantity }) => {
    const stage: CancelStage = done ? 'AFTER_DONE'
      : line.kind === 'DEAL' ? (state.lines.some(p => p.parent_line_id === line.id && p.status === 'READY') ? 'AFTER_READY' : 'BEFORE_READY')
        : line.status === 'READY' ? 'AFTER_READY' : 'BEFORE_READY';
    return { line, quantity, stage };
  });
  // Master addition (20 c): after Done, or with the food out with a rider, the canceller says whether the food came back
  // to the counter (true: a spare, false: none — it stayed with the customer or the rider); for other stages it is refused.
  const askBack = order.handover?.status === 'OUT' || staged.some(s => s.stage === 'AFTER_DONE');
  if (askBack && spec.food_came_back === undefined && !ctx.deciding) {
    throw new z.ZodError([issue(['food_came_back'], 'Say whether the food came back to the counter (food_came_back)')]);
  }
  if (!askBack && spec.food_came_back !== undefined && !ctx.deciding) {
    throw new z.ZodError([issue(['food_came_back'], 'food_came_back is only for food already handed over (after Done or out with a rider)')]);
  }
  const cameBack = askBack ? spec.food_came_back === true : true;
  const lines: PlannedLine[] = staged.map(({ line, quantity, stage }) => {
    // A deal part: (its extra amount + its add-ons) × quantity (Mahir 3.2 D-6; 3.3a PKQ-115), so a cancelled deal takes
    // off the bill all of dealValue(). Cancellations recorded before migration 202612310060 keep their amounts.
    const amount = money(cancelLineValue(line, quantity));
    // PKQ-69: made food is a spare (AFTER_READY); after hand-over only when it came back (20 c), and only in an OPEN day.
    const spare = line.kind !== 'DEAL' && cameBack && (stage === 'AFTER_READY' || (stage === 'AFTER_DONE' && ctx.hasOpenDay));
    return { line, quantity, amount, stage, ticketId: done ? null : line.ticket_id, spare };
  });
  const amount = money(lines.reduce((sum, l) => sum + paisa(l.amount), 0n));
  if (askBack && spec.food_came_back === undefined) {
    // An approval of a request asked before the order was Done (Done alone does not make a request stale, 7.3): the
    // approver cannot know where the food is, so the request stays PENDING; he rejects it and the cashier asks again.
    throw new AppError(409, 'CANCEL_CHANGED', 'The order was handed over since this was asked: reject it and ask again (did the food come back?)', {
      amount, figures: await readOrderFigures(client, order.id),
    });
  }
  const back = askBack ? { food_came_back: cameBack } : {};
  const normalized: CancelSpec = scope === 'ORDER' ? { scope: 'ORDER', ...back }
    : { scope: 'LINES', lines: chosen.sort((a, b) => a.line.line_no - b.line.line_no).map(c => ({ line_id: c.line.id, quantity: c.quantity })), ...back };
  return { scope, lines, amount, spec: normalized, state };
}

/** The "bill after" of a cancellation of an unpaid order (5.1): a whole cancellation leaves nothing to pay. */
export function billAfterCancel(plan: CancelPlan): string {
  if (plan.scope === 'ORDER') return '0.00';
  return billTotalOf(plan.state, { cancel: new Map(plan.lines.map(l => [l.line.id, l.quantity])), cancelAmount: plan.amount });
}

export interface AppliedCancellation { id: string; ticketIds: string[]; spareIds: string[]; riderId: string | null; orderClosed: boolean }

/**
 * The write order of 2.2 notes: header -> lines (line_no order) -> line
 * statuses -> tickets -> the order -> discounts of fully cancelled lines
 * REMOVED -> spares -> the hand-over CANCELLED -> audits -> outbox. The
 * caller holds the OPEN day (FOR SHARE, when there is one), the order, ticket
 * and hand-over (rider) locks and publishes the live rows LAST.
 */
export async function applyCancellation(client: PoolClient, auth: AuthContext, input: {
  order: LockedOrder; plan: CancelPlan; reason: string; requestedBy: string; approvedBy: string | null; request: { id: string; number: number } | null;
  refund: { id: string; number: number } | null; print: UnpaidBillPrinted | null; ack: boolean; openDayId: string | null;
}): Promise<AppliedCancellation> {
  const { order, plan } = input;
  const id = randomUUID();
  await client.query({
    name: 'pos5-insert-cancellation',
    text: `INSERT INTO pos_cancellation (id, branch_id, order_id, scope, reason, requested_by, approved_by, approval_request_id, refund_id, amount)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    values: [id, auth.branchId, order.id, plan.scope, input.reason, input.requestedBy, input.approvedBy, input.request?.id ?? null,
      input.refund?.id ?? null, plan.amount],
  });
  const lineIds = new Map<string, string>();
  for (const planned of plan.lines) {
    const lineId = randomUUID();
    lineIds.set(planned.line.id, lineId);
    await client.query({
      name: 'pos5-insert-cancellation-line',
      text: `INSERT INTO pos_cancellation_line (id, branch_id, cancellation_id, line_id, quantity, amount, stage, ready_seq, ticket_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      values: [lineId, auth.branchId, id, planned.line.id, planned.quantity, planned.amount, planned.stage, planned.line.ready_seq, planned.ticketId],
    });
  }
  const done = order.kitchen_status === 'DONE';
  const ticketIds = [...new Set(plan.lines.flatMap(l => (l.ticketId ? [l.ticketId] : [])))].sort();
  let orderClosed = false;
  if (!done) {
    const fully = plan.lines.filter(l => l.ticketId !== null && l.line.cancelled + l.quantity === l.line.quantity).map(l => l.line.id);
    if (fully.length > 0) {
      await client.query({
        name: 'pos5-lines-cancelled', text: `UPDATE pos_order_line SET status = 'CANCELLED' WHERE id = ANY($1::uuid[]) AND status IN ('NEW', 'READY')`,
        values: [fully],
      });
    }
    for (const ticketId of ticketIds) {
      const t = (await client.query<{ status: string; any_new: boolean; all_cancelled: boolean }>({
        name: 'pos5-ticket-after-cancel',
        text: `SELECT t.status, EXISTS (SELECT 1 FROM pos_order_line l WHERE l.ticket_id = t.id AND l.status = 'NEW') AS any_new,
                      NOT EXISTS (SELECT 1 FROM pos_order_line l WHERE l.ticket_id = t.id AND l.status <> 'CANCELLED') AS all_cancelled
               FROM kds_ticket t WHERE t.id = $1`,
        values: [ticketId],
      })).rows[0]!;
      if (t.all_cancelled && t.status !== 'CANCELLED') {
        await client.query({ name: 'pos5-ticket-cancelled', text: `UPDATE kds_ticket SET status = 'CANCELLED' WHERE id = $1`, values: [ticketId] });
      } else if (!t.all_cancelled && !t.any_new && t.status === 'NEW') {
        await client.query({
          name: 'pos5-ticket-ready-after-cancel', text: `UPDATE kds_ticket SET status = 'READY', ready_at = clock_timestamp(), ready_by = $2 WHERE id = $1`,
          values: [ticketId, auth.userId],
        });
      }
    }
    if (plan.scope === 'ORDER') {
      await markDoneInTransaction(client, auth, { orderId: order.id, kitchenStatusBefore: order.kitchen_status, tickets: [], via: 'CANCEL' });
      orderClosed = true;
    } else if (order.kitchen_status === 'IN_KITCHEN') {
      const anyNew = (await client.query<{ any_new: boolean }>({
        name: 'pos2-order-any-new', text: `SELECT EXISTS (SELECT 1 FROM kds_ticket WHERE order_id = $1 AND status = 'NEW') AS any_new`, values: [order.id],
      })).rows[0]!.any_new;
      if (!anyNew) {
        await client.query({ name: 'pos2-order-ready', text: `UPDATE pos_order SET kitchen_status = 'READY', ready_at = clock_timestamp() WHERE id = $1`, values: [order.id] });
      }
    }
  }
  // The discounts of lines now fully cancelled (unpaid order, never handed over): REMOVED with the cancellation (nit).
  if (!order.paid && !order.handover) {
    const fullyCancelled = new Set(plan.lines.filter(l => l.line.cancelled + l.quantity === l.line.quantity).map(l => l.line.id));
    for (const discount of plan.state.discounts.filter(d => d.line_id !== null && fullyCancelled.has(d.line_id))) {
      const reason = `Cancelled with its line (cancellation of order #${order.order_number})`;
      await client.query({
        name: 'pos5-remove-discount', text: `UPDATE pos_discount SET status = 'REMOVED', removed_by = $2, remove_reason = $3 WHERE id = $1`,
        values: [discount.id, input.requestedBy, reason],
      });
      await appendMoneyAudit(client, auth, {
        entityType: 'DISCOUNT', entityId: discount.id, action: 'REMOVE', before: { status: 'ACTIVE', amount: discount.amount },
        after: { status: 'REMOVED', order_id: order.id, order_number: order.order_number, remove_reason: reason, via: 'CANCEL', cancellation_id: id },
      });
    }
  }
  // PKQ-69: the spares (made food kept for another customer).
  const spareIds: string[] = [];
  for (const planned of plan.lines.filter(l => l.spare)) {
    const spareId = randomUUID();
    await client.query({
      name: 'pos5-insert-spare',
      text: `INSERT INTO pos_spare (id, branch_id, cancellation_line_id, business_day_id, department_id, menu_item_id, menu_item_size_id, quantity)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      values: [spareId, auth.branchId, lineIds.get(planned.line.id), input.openDayId, planned.line.department_id, planned.line.menu_item_id,
        planned.line.menu_item_size_id, planned.quantity],
    });
    markRecordLocked(client, 'KDS_SPARE', spareId);
    spareIds.push(spareId);
  }
  // The hand-over of an order OUT, cancelled with it; its "rider late" alert resolved (CANCELLED).
  let riderId: string | null = null;
  if (order.handover?.status === 'OUT' && plan.scope === 'ORDER') {
    riderId = order.handover.rider_id;
    const closedAt = (await client.query<{ closed_at: string }>({
      name: 'pos5-handover-cancelled',
      text: `UPDATE pos_rider_handover SET status = 'CANCELLED', cancellation_id = $2 WHERE id = $1 RETURNING ${ts('closed_at')} AS closed_at`,
      values: [order.handover.id, id],
    })).rows[0]!.closed_at;
    await resolveRiderLate(client, auth, order.handover.id, 'CANCELLED', closedAt);
  }
  await appendMoneyAudit(client, auth, {
    entityType: 'CANCELLATION', entityId: id, action: 'CANCEL', before: null,
    after: {
      order_id: order.id, order_number: order.order_number, scope: plan.scope, amount: plan.amount, reason: input.reason,
      lines: plan.lines.map(l => ({ line_id: l.line.id, line_no: l.line.line_no, kind: l.line.kind, quantity: l.quantity, amount: l.amount, stage: l.stage,
        ticket_id: l.ticketId, spare_id: spareIds[plan.lines.filter(x => x.spare).indexOf(l)] ?? null })),
      requested_by: input.requestedBy, approved_by: input.approvedBy, approval_request_number: input.request?.number ?? null,
      refund_number: input.refund?.number ?? null,
      ...(input.print ? { unpaid_bill_printed: input.print, printed_bill_ack: input.ack } : {}),
    },
  });
  return { id, ticketIds: done ? [] : ticketIds, spareIds, riderId, orderClosed };
}

/** The "rider late" alert of a hand-over that ended without a rider receipt: its order cancelled, or put in Due orders. */
export async function resolveRiderLate(client: PoolClient, auth: AuthContext, handoverId: string, outcome: 'CANCELLED' | 'DUE', at: string): Promise<void> {
  await appendOutboxEvent(client, {
    eventType: RIDER_OVERDUE_RESOLVED, branchId: auth.branchId, entityType: 'POS_RIDER_HANDOVER', entityId: handoverId, locationId: null,
    facts: riderOverdueResolvedFacts.parse({
      handover_id: handoverId, outcome, by_name: (await userName(client, auth.userId)) || null, at, counter_name: null,
    }),
    dedupeKey: `${RIDER_OVERDUE_RESOLVED}:${handoverId}`, actorId: auth.userId,
  });
}

/** LAST: the POS_ORDER row, the KDS_TICKET cards touched, the KDS_SPARE rows, the rider's POS_RIDER row. */
export async function publishCancellation(client: PoolClient, auth: AuthContext, orderId: string,
  applied: Pick<AppliedCancellation, 'ticketIds' | 'spareIds' | 'riderId'> | null): Promise<void> {
  const row = await readOrderRow(client, orderId);
  const cards = applied ? await readCards(client, applied.ticketIds) : [];
  const spares = applied ? await readSpares(client, applied.spareIds) : [];
  const rider = applied?.riderId ? await readRiderRow(client, auth.branchId, applied.riderId) : null;
  await appendPosChanges(client, auth.branchId, {
    orders: [{ id: row.id, fields: posOrderFields(row) }],
    tickets: cards.map(card => ({ id: card.id, fields: kdsTicketFields(card) })),
    spares: spares.map(spare => ({ id: spare.id, fields: kdsSpareFields({ ...spare }) })),
    riders: rider ? [{ id: rider.id, fields: posRiderFields(rider) }] : [],
  });
}

/** The ticket and hand-over locks of a cancellation (2.4 (5), (6)); the caller has locked the rider and the order. */
export async function lockCancelTargets(client: PoolClient, order: LockedOrder): Promise<void> {
  await lockOrderTickets(client, [order.id]);
  if (order.handover?.status === 'OUT') {
    await client.query({ name: 'pos5-lock-handover', text: 'SELECT id FROM pos_rider_handover WHERE id = $1 FOR UPDATE', values: [order.handover.id] });
  }
}

export type CancelAnswer =
  | { status: 201; cancellation: Cancellation; order: PosOrderFull; replay: boolean }
  | { status: 202; approval_request: ApprovalRequest; order: PosOrderFull; replay: boolean };

/** 6.5 POST /api/pos/orders/:id/cancellations (2.4 "Cancellation"). */
export async function cancelOrder(pool: Pool, auth: AuthContext, orderId: string, body: CancelBody, retry: RetryKey, mode: 'DIRECT' | 'REQUEST'): Promise<CancelAnswer> {
  return mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
    const stored = await claimActionRetry(client, auth, retry);
    if (stored) {
      const replay = await replayAction(client, auth, orderId, stored);
      if (replay.status === 202) return replay;
      return { status: 201, cancellation: (await readCancellationsById(client, [stored.cancellation_id!]))[0]!, order: replay.order, replay: true };
    }
    await orderOfBranch(client, auth.branchId, orderId);
    const spec: CancelSpec = { scope: body.scope, lines: body.lines, food_came_back: body.food_came_back };
    await checkLinesExist(client, orderId, spec);
    const day = await (mode === 'REQUEST' ? shareOpenDay : shareOpenDayIfAny)(client, auth.branchId);
    await lockRiderOfOutOrder(client, orderId);
    const order = await lockOrder(client, auth.branchId, orderId);
    await lockCancelTargets(client, order);
    const dayId = day?.id ?? null;
    const plan = await planCancellation(client, auth, order, spec, { refund: false, deciding: false, hasOpenDay: dayId !== null });
    if (paisa(plan.amount) !== paisa(body.expected_amount)) {
      throw new AppError(409, 'CANCEL_CHANGED', 'The value to cancel changed; check the new figures', {
        amount: plan.amount, figures: await readOrderFigures(client, orderId),
      });
    }
    const print = await newestUnpaidPrint(client, orderId);
    if (mode === 'DIRECT') {
      if (print && body.printed_bill_ack !== true) throw unpaidBillPrinted(print);
      const applied = await applyCancellation(client, auth, {
        order, plan, reason: body.reason, requestedBy: auth.userId, approvedBy: null, request: null, refund: null, print,
        ack: body.printed_bill_ack === true, openDayId: dayId,
      });
      await insertActionRetry(client, auth, retry, 'CANCEL', { cancellation_id: applied.id });
      await publishCancellation(client, auth, orderId, applied);
      return {
        status: 201, cancellation: (await readCancellationsById(client, [applied.id]))[0]!, order: (await readOrder(client, auth.branchId, orderId))!,
        replay: false,
      };
    }
    const request = await insertApprovalRequest(client, auth, {
      kind: 'CANCEL', order, billId: null, billNumber: null, shiftId: null,
      action: { ...plan.spec, reason: body.reason, expected_amount: plan.amount }, amount: plan.amount,
      before: billTotalOf(plan.state), after: billAfterCancel(plan), reason: body.reason,
    });
    await insertActionRetry(client, auth, retry, 'CANCEL', { approval_request_id: request.id });
    await publishCancellation(client, auth, orderId, null);
    return { status: 202, approval_request: request, order: (await readOrder(client, auth.branchId, orderId))!, replay: false };
  }), { orderId });
}
