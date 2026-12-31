import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { REFUND_CASH_PAYOUT, refundCashPayoutFacts } from '../domain/approval-events.js';
import type { CancelSpec, RefundBody } from '../domain/approval-schemas.js';
import type { ApprovalRequest, PayKind, Refund, RefundReceipt } from '../domain/approval-types.js';
import { money, refundTax, splitBalance } from '../domain/bill-math.js';
import type { PosOrderFull } from '../domain/order-types.js';
import { paisa } from '../domain/schemas.js';
import { insertApprovalRequest } from './approval-request-write.js';
import { lockCustomer, readBillContext } from './bill-write.js';
import { applyCancellation, checkLinesExist, lockCancelTargets, planCancellation, publishCancellation, type AppliedCancellation } from './cancel-write.js';
import { replayAction } from './discount-write.js';
import { billLabel, taxLines } from '../domain/bill-tax.js';
import { splitRefundTax, type TaxGroup } from '../domain/tax-split.js';
import { appendMoneyAudit, drawDocNumber, userName } from './money-audit.js';
import { readOrder } from './order-sql.js';
import {
  approvalPending, claimActionRetry, insertActionRetry, lockOrder, lockRiderOfOutOrder, mapPos5Race, shareOpenDay, type LockedOrder, type RetryKey,
} from './pos5-common.js';
import { readRefund, readRefundBriefsOfBill, readRefunds } from './pos5-sql.js';
import { ts } from './sql-time.js';

/**
 * Refunds of paid bills (docs/engineering/pos-5-contract.md 2.4 "Refund",
 * 5.4, 6.6; PKQ-27, PKQ-66, PKQ-67): a numbered document linked to the bill
 * and to each payment part it reverses; cash out of the refunding cashier's
 * own open shift (never more than the drawer), credit back into the ledger
 * (REVERSAL), card / online recorded with a reference or (with an approver)
 * paid out in cash. applyRefund is the only writer of refunds.
 */
export interface RefundPart { payment_id: string; amount: string; payout_kind: PayKind; reference: string | null }
export interface NormalizedRefund { parts: RefundPart[]; reason: string; expected_refundable: string; cancel: CancelSpec | null }

interface PaymentRow { id: string; part_no: number; method_kind: PayKind; method_name: string; amount: string; customer_id: string | null; refunded: string; tax_group: TaxGroup | null }
interface BillRow { id: string; order_id: string; bill_number: number; total: string; tax_amount: string }
/** Mahir 11.3: + the rates, the digital part of a two-rate bill (else null) and the mark. */
interface LockedBill extends BillRow {
  tax_group: TaxGroup | null; tax_rate: string | null; digital_tax_rate: string | null; digital_amount: string | null; digital_tax_amount: string | null; bill_mark: string | null;
}

const billNotFound = () => new AppError(404, 'POS_BILL_NOT_FOUND', 'Bill not found');
const issue = (path: (string | number)[], message: string) => ({ code: 'custom' as const, path, message, input: undefined });

async function readBillHead(client: PoolClient, branchId: string, billId: string): Promise<BillRow | null> {
  return (await client.query<BillRow>({
    name: 'pos5-bill-head',
    text: 'SELECT id, order_id, bill_number::int AS bill_number, total::text AS total, tax_amount::text AS tax_amount FROM pos_bill WHERE id = $1 AND branch_id = $2',
    values: [billId, branchId],
  })).rows[0] ?? null;
}

async function readPayments(client: PoolClient, billId: string): Promise<PaymentRow[]> {
  return (await client.query<PaymentRow>({
    name: 'pos5-bill-payments',
    text: `SELECT p.id, p.part_no, p.method_kind, p.method_name, p.amount::text AS amount, p.customer_id, p.tax_group,
                  (SELECT COALESCE(sum(x.amount), 0)::numeric(14,2)::text FROM pos_refund_part x WHERE x.payment_id = p.id) AS refunded
           FROM pos_payment p WHERE p.bill_id = $1 ORDER BY p.part_no`,
    values: [billId],
  })).rows;
}

/** The body's parts with their payout (default: the payment's method) and the 400s of 6.6; 404 PAYMENT_PART_NOT_FOUND. */
export function normalizeRefund(body: RefundBody, payments: PaymentRow[]): NormalizedRefund {
  const byId = new Map(payments.map(p => [p.id, p]));
  const unknown = body.parts.filter(part => !byId.has(part.payment_id)).map(part => part.payment_id);
  if (unknown.length > 0) throw new AppError(404, 'PAYMENT_PART_NOT_FOUND', 'A payment part is not a part of this bill', { payment_ids: unknown });
  const issues: ReturnType<typeof issue>[] = [];
  const parts = body.parts.map((part, index) => {
    const payment = byId.get(part.payment_id)!;
    const payout = part.payout_kind ?? payment.method_kind;
    if (payout !== payment.method_kind) {
      if (payment.method_kind === 'CREDIT') issues.push(issue(['parts', index, 'payout_kind'], 'a credit (udhaar) part is never paid out in cash'));
      else if (payout !== 'CASH' || payment.method_kind === 'CASH') issues.push(issue(['parts', index, 'payout_kind'], 'paid back by its own method, or in cash'));
    }
    const reference = part.reference ?? null;
    if (reference !== null && payout !== 'CARD' && payout !== 'ONLINE' && payout !== 'BANK') {
      issues.push(issue(['parts', index, 'reference'], 'only a card, online or bank payout has a reference'));
    }
    return { payment_id: payment.id, amount: part.amount, payout_kind: payout, reference };
  });
  if (issues.length > 0) throw new z.ZodError(issues);
  return { parts, reason: body.reason, expected_refundable: body.expected_refundable, cancel: body.cancel ? { scope: body.cancel.scope, lines: body.cancel.lines, food_came_back: body.cancel.food_came_back } : null };
}

interface Refunded { amount: string; tax: string; digital: string; digital_tax: string }
export interface RefundContext { order: LockedOrder; bill: LockedBill; payments: PaymentRow[]; refundable: string; before: Refunded; amount: string }

/**
 * (6) – (9) of 2.4 under the order and bill locks: the age (PKQ-67), what is
 * left of the bill and of each part, the screen's figure, the drawer. The
 * caller has locked the refunder's shift (cash), the day, the rider and the
 * order (and tickets / hand-over with a cancel).
 */
export async function checkRefund(client: PoolClient, input: { order: LockedOrder; billId: string; refund: NormalizedRefund; shiftId: string | null;
  dayDate: string; deciding: boolean }): Promise<RefundContext> {
  const { order, refund } = input;
  if (!input.deciding && order.pending_approval_id) throw await approvalPending(client, order.pending_approval_id);
  const bill = (await client.query<LockedBill & { bill_date: string; paid_date: string; today: string }>({
    name: 'mahir113-lock-bill',
    text: `SELECT b.id, b.order_id, b.bill_number::int AS bill_number, b.total::text AS total, b.tax_amount::text AS tax_amount,
                  b.tax_group, b.tax_rate::text AS tax_rate, b.digital_tax_rate::text AS digital_tax_rate, b.digital_amount::text AS digital_amount,
                  b.digital_tax_amount::text AS digital_tax_amount, b.bill_mark,
                  to_char(d.business_date, 'YYYY-MM-DD') AS bill_date, to_char((b.paid_at AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS paid_date,
                  to_char((clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS today
           FROM pos_bill b JOIN pos_business_day d ON d.id = b.business_day_id WHERE b.id = $1 FOR UPDATE OF b`,
    values: [input.billId],
  })).rows[0]!;
  // PKQ-67 (5.4, MINOR C): bill day D -> refunds until D + 7 (business dates); paid P -> until P + 7 (Karachi calendar).
  const plus7 = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  const lastByBill = plus7(bill.bill_date);
  const lastByPayment = plus7(bill.paid_date);
  if (input.dayDate > lastByBill || bill.today > lastByPayment) {
    throw new AppError(409, 'REFUND_TOO_OLD', 'Bills older than 7 days are not refunded (PKQ-67)', {
      bill_date: bill.bill_date, paid_date: bill.paid_date, last_refund_date: lastByBill < lastByPayment ? lastByBill : lastByPayment,
    });
  }
  const before = (await client.query<Refunded>({
    name: 'mahir113-bill-refunded',
    text: `SELECT COALESCE(sum(amount), 0)::numeric(14,2)::text AS amount, COALESCE(sum(tax_amount), 0)::numeric(14,2)::text AS tax,
                  COALESCE(sum(digital_amount), 0)::numeric(14,2)::text AS digital, COALESCE(sum(digital_tax_amount), 0)::numeric(14,2)::text AS digital_tax
           FROM pos_refund WHERE bill_id = $1`,
    values: [input.billId],
  })).rows[0]!;
  const payments = await readPayments(client, input.billId);
  const refundable = money(paisa(bill.total) - paisa(before.amount));
  if (paisa(refundable) === 0n) {
    throw new AppError(409, 'BILL_FULLY_REFUNDED', 'This bill is refunded in full', { refunds: await readRefundBriefsOfBill(client, input.billId) });
  }
  const amount = money(refund.parts.reduce((sum, part) => sum + paisa(part.amount), 0n));
  if (paisa(amount) > paisa(refundable)) throw new AppError(409, 'REFUND_EXCEEDS_BILL', `At most Rs ${refundable} is left of this bill`, { refundable });
  const byId = new Map(payments.map(p => [p.id, p]));
  for (const part of refund.parts) {
    const payment = byId.get(part.payment_id)!;
    const left = money(paisa(payment.amount) - paisa(payment.refunded));
    if (paisa(part.amount) > paisa(left)) {
      throw new AppError(409, 'REFUND_PART_EXCEEDS_PAYMENT', `At most Rs ${left} is left of ${payment.method_name}`, { payment_id: payment.id, left });
    }
  }
  if (paisa(refundable) !== paisa(refund.expected_refundable)) {
    throw new AppError(409, 'REFUNDABLE_CHANGED', 'What is left of the bill changed; check it again', {
      refundable, refunds: await readRefundBriefsOfBill(client, input.billId),
    });
  }
  const cash = refund.parts.filter(part => part.payout_kind === 'CASH').reduce((sum, part) => sum + paisa(part.amount), 0n);
  if (cash > 0n && input.shiftId) {
    const drawer = (await client.query<{ n: string }>({
      name: 'pos3-shift-account', text: 'SELECT COALESCE(sum(amount), 0)::numeric(14,2)::text AS n FROM pos_cash_entry WHERE shift_id = $1', values: [input.shiftId],
    })).rows[0]!.n;
    if (cash > paisa(drawer)) {
      throw new AppError(409, 'REFUND_EXCEEDS_DRAWER', `A cash refund cannot be more than the cash in the drawer (Rs ${drawer})`, { expected_cash: drawer });
    }
  }
  return { order, bill, payments, refundable, before, amount };
}

/** The tax inside the refund: of a two-rate bill per group, by the money the refund gives back (Mahir 11.3, contract 3.5). */
function refundTaxOf({ bill, before, amount, payments }: RefundContext, parts: readonly RefundPart[]) {
  if (bill.digital_amount === null) {
    const tax = refundTax(amount, bill.total, bill.tax_amount, before.amount, before.tax);
    return { tax, digital: null, split: { tax_group: bill.tax_group, tax_rate: bill.tax_rate, tax_amount: tax, total: amount, digital: null } };
  }
  const minus = (a: string, b: string) => money(paisa(a) - paisa(b));
  const group = new Map(payments.map(p => [p.id, p.tax_group]));
  const digital = money(parts.filter(part => group.get(part.payment_id) === 'DIGITAL').reduce((sum, part) => sum + paisa(part.amount), 0n));
  const { tax_amount: tax, digital_tax_amount: digitalTax } = splitRefundTax({
    cash: minus(amount, digital), digital,
    bill: { cash: minus(bill.total, bill.digital_amount), cash_tax: minus(bill.tax_amount, bill.digital_tax_amount!), digital: bill.digital_amount, digital_tax: bill.digital_tax_amount! },
    before: { cash: minus(before.amount, before.digital), cash_tax: minus(before.tax, before.digital_tax), digital: before.digital, digital_tax: before.digital_tax },
  });
  const both = { rate: bill.digital_tax_rate!, amount: digital, tax: digitalTax };
  return { tax, digital: both, split: { tax_group: bill.tax_group, tax_rate: bill.tax_rate, tax_amount: tax, total: amount, digital: both } };
}

/**
 * The write order of 2.2 notes: refund -> parts -> REFUND cash entries ->
 * REVERSAL ledger rows -> (its cancellation) -> audit -> outbox. The refunder
 * (requested_by of the documents) is the requester for an approval.
 */
export async function applyRefund(client: PoolClient, auth: AuthContext, input: {
  ctx: RefundContext; refund: NormalizedRefund; refundedBy: string; approvedBy: string | null; request: { id: string; number: number } | null;
  shiftId: string | null; dayId: string; cancel: Awaited<ReturnType<typeof planCancellation>> | null;
}): Promise<{ refundId: string; applied: AppliedCancellation | null }> {
  const { ctx, refund } = input;
  const byId = new Map(ctx.payments.map(p => [p.id, p]));
  // Credit customers, in id order (lock order 2.4: ... customer -> document counter).
  for (const customerId of [...new Set(refund.parts.map(part => byId.get(part.payment_id)!.customer_id).filter((id): id is string => id !== null))].sort()) {
    await lockCustomer(client, auth.branchId, customerId);
  }
  const number = await drawDocNumber(client, auth.branchId, 'REFUND');
  const id = randomUUID();
  const { tax, digital, split } = refundTaxOf(ctx, refund.parts);
  await client.query({
    name: 'mahir113-insert-refund',
    text: `INSERT INTO pos_refund (id, branch_id, refund_number, bill_id, order_id, business_day_id, shift_id, refunded_by, approved_by, approval_request_id,
             amount, tax_amount, reason, digital_amount, digital_tax_amount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    values: [id, auth.branchId, number, ctx.bill.id, ctx.order.id, input.dayId, input.shiftId, input.refundedBy, input.approvedBy, input.request?.id ?? null,
      ctx.amount, tax, refund.reason, digital?.amount ?? null, digital?.tax ?? null],
  });
  const written: { partId: string; part: RefundPart; payment: PaymentRow }[] = [];
  for (const [index, part] of refund.parts.entries()) {
    const payment = byId.get(part.payment_id)!;
    const partId = randomUUID();
    await client.query({
      name: 'pos5-insert-refund-part',
      text: `INSERT INTO pos_refund_part (id, branch_id, refund_id, part_no, payment_id, method_kind, method_name, amount, payout_kind, reference, customer_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      values: [partId, auth.branchId, id, index + 1, payment.id, payment.method_kind, payment.method_name, part.amount, part.payout_kind, part.reference,
        payment.customer_id],
    });
    written.push({ partId, part, payment });
  }
  for (const w of written.filter(x => x.part.payout_kind === 'CASH')) {
    await client.query({
      name: 'pos5-insert-refund-entry',
      text: `INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, refund_part_id, created_by) VALUES ($1, $2, $3, 'REFUND', $4, $5, $6)`,
      values: [randomUUID(), auth.branchId, input.shiftId, `-${w.part.amount}`, w.partId, input.refundedBy],
    });
  }
  for (const w of written.filter(x => x.payment.method_kind === 'CREDIT')) {
    await client.query({
      name: 'pos5-insert-reversal',
      text: `INSERT INTO pos_customer_ledger (id, branch_id, customer_id, kind, amount, refund_part_id, created_by) VALUES ($1, $2, $3, 'REVERSAL', $4, $5, $6)`,
      values: [randomUUID(), auth.branchId, w.payment.customer_id, `-${w.part.amount}`, w.partId, input.refundedBy],
    });
  }
  let applied: AppliedCancellation | null = null;
  if (input.cancel) {
    applied = await applyCancellation(client, auth, {
      order: ctx.order, plan: input.cancel, reason: refund.reason, requestedBy: input.refundedBy, approvedBy: input.approvedBy, request: input.request,
      refund: { id, number }, print: null, ack: false, openDayId: input.dayId,
    });
  }
  await appendMoneyAudit(client, auth, {
    entityType: 'REFUND', entityId: id, action: 'REFUND', before: null,
    after: {
      refund_number: number, bill_id: ctx.bill.id, bill_number: ctx.bill.bill_number, bill_label: billLabel(ctx.bill.bill_mark, ctx.bill.bill_number), order_id: ctx.order.id,
      order_number: ctx.order.order_number, amount: ctx.amount, tax_amount: tax, tax_lines: taxLines(split).filter(x => x.base !== '0.00' || x.amount !== '0.00'), shift_id: input.shiftId, refunded_by: input.refundedBy, approved_by: input.approvedBy,
      approval_request_number: input.request?.number ?? null, reason: refund.reason,
      parts: written.map((w, i) => ({ part_no: i + 1, payment_id: w.payment.id, method_kind: w.payment.method_kind, method_name: w.payment.method_name,
        payout_kind: w.part.payout_kind, amount: w.part.amount, reference: w.part.reference, customer_id: w.payment.customer_id })),
      cancellation_id: applied?.id ?? null,
    },
  });
  // Revision 3 (11): a card / JazzCash (Mahir 1.9 D-8: or bank) part paid out in cash tells the Owners (not the actor).
  const cashOut = written.filter(w => w.part.payout_kind === 'CASH'
    && (w.payment.method_kind === 'CARD' || w.payment.method_kind === 'ONLINE' || w.payment.method_kind === 'BANK'));
  if (cashOut.length > 0) {
    const counter = input.shiftId ? (await client.query<{ name: string }>({
      name: 'pos5-shift-counter', text: 'SELECT c.name FROM pos_shift s JOIN pos_counter c ON c.id = s.pos_counter_id WHERE s.id = $1', values: [input.shiftId],
    })).rows[0]?.name ?? null : null;
    await appendOutboxEvent(client, {
      eventType: REFUND_CASH_PAYOUT, branchId: auth.branchId, entityType: 'POS_REFUND', entityId: id, locationId: null,
      facts: refundCashPayoutFacts.parse({
        refund_id: id, day_id: input.dayId, refund_number: number, bill_number: ctx.bill.bill_number, order_number: ctx.order.order_number,
        counter_name: counter, refunded_by_name: (await userName(client, input.refundedBy)) || 'Cashier',
        approved_by_name: input.approvedBy ? (await userName(client, input.approvedBy)) || null : null, approval_request_number: input.request?.number ?? null,
        parts: cashOut.map(w => ({ method_name: w.payment.method_name, amount: w.part.amount })),
        cash_paid_out: money(cashOut.reduce((sum, w) => sum + paisa(w.part.amount), 0n)), reason: refund.reason,
      }),
      dedupeKey: `${REFUND_CASH_PAYOUT}:${id}`, actorId: auth.userId,
    });
  }
  return { refundId: id, applied };
}

/** The refund slip (13): the refund, its parts and returned lines, the credit block after it (customer.view decides in the service). */
export async function refundReceipt(client: Pick<PoolClient, 'query'>, refund: Refund, options: { duplicate: boolean }): Promise<RefundReceipt> {
  const head = (await client.query<{ printed_at: string; receipt_header: string | null; receipt_footer: string | null }>({
    name: 'pos5-refund-print-head',
    text: `SELECT ${ts('clock_timestamp()')} AS printed_at, s.receipt_header, s.receipt_footer FROM (SELECT 1) one
           LEFT JOIN pos_setting s ON s.branch_id = (SELECT branch_id FROM pos_refund WHERE id = $1)`,
    values: [refund.id],
  })).rows[0]!;
  const reversal = (await client.query<{ name: string; balance_after: string }>({
    name: 'pos5-refund-reversal',
    text: `SELECT c.name, l.balance_after::text AS balance_after FROM pos_customer_ledger l JOIN pos_refund_part p ON p.id = l.refund_part_id
           JOIN pos_customer c ON c.id = l.customer_id WHERE p.refund_id = $1 ORDER BY p.part_no LIMIT 1`,
    values: [refund.id],
  })).rows[0];
  const split = reversal ? splitBalance(reversal.balance_after) : null;
  return {
    kind: 'REFUND', duplicate: options.duplicate, printed_at: head.printed_at, header: head.receipt_header, footer: head.receipt_footer,
    refund_number: refund.refund_number, bill_number: refund.bill_number, bill_label: refund.bill_label, order_number: refund.order_number, token_no: refund.token_no,
    lines: refund.cancellation?.lines.filter(l => l.kind !== 'DEAL_PART').map(l => ({ label: l.label, quantity: l.quantity })) ?? [],
    parts: refund.parts.map(part => ({
      method_name: part.payout_kind === 'CASH' && part.method_kind !== 'CASH' ? `${part.method_name} — paid in cash` : part.method_name,
      amount: part.amount, reference: part.reference, customer_name: part.customer?.name ?? null,
    })),
    amount: refund.amount, tax_amount: refund.tax_amount, tax_lines: refund.tax_lines, reason: refund.reason, refunded_by_name: refund.refunded_by_name,
    approved_by_name: refund.approved_by_name, counter_name: refund.counter_name,
    credit: reversal && split ? { customer_name: reversal.name, outstanding_after: split.outstanding, advance_after: split.advance } : null,
  };
}

export type RefundAnswer =
  | { status: 201; refund: Refund; receipt: RefundReceipt; order: PosOrderFull; replay: boolean }
  | { status: 202; approval_request: ApprovalRequest; order: PosOrderFull; replay: boolean };

/** The refunder's OPEN shift FOR UPDATE (a cash payout), or 409 NO_OPEN_SHIFT. */
export async function lockRefunderShift(client: PoolClient, branchId: string, cashierId: string, shiftId?: string | null): Promise<string> {
  const shift = (await client.query<{ id: string }>({
    name: 'pos5-lock-refunder-shift',
    text: `SELECT id FROM pos_shift WHERE cashier_id = $1 AND branch_id = $2 AND status = 'OPEN' AND ($3::uuid IS NULL OR id = $3) FOR UPDATE`,
    values: [cashierId, branchId, shiftId ?? null],
  })).rows[0];
  if (!shift) throw new AppError(409, 'NO_OPEN_SHIFT', 'Cash is refunded only from an open shift: open your shift to refund cash');
  return shift.id;
}

/** 6.6 POST /api/pos/bills/:id/refunds (2.4 "Refund"). */
export async function refundBill(pool: Pool, auth: AuthContext, billId: string, body: RefundBody, retry: RetryKey, mode: 'DIRECT' | 'REQUEST'): Promise<RefundAnswer> {
  let orderId: string | undefined;
  return mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
    const stored = await claimActionRetry(client, auth, retry);
    const head = await readBillHead(client, auth.branchId, billId);
    if (!head) throw billNotFound();
    orderId = head.order_id;
    if (stored) {
      const replay = await replayAction(client, auth, head.order_id, stored);
      if (replay.status === 202) return replay;
      const refund = (await readRefunds(client, [stored.refund_id!]))[0]!;
      return { status: 201, refund, receipt: await refundReceipt(client, refund, { duplicate: false }), order: replay.order, replay: true };
    }
    const refund = normalizeRefund(body, await readPayments(client, billId));
    await checkLinesExist(client, head.order_id, refund.cancel);
    const cash = refund.parts.some(part => part.payout_kind === 'CASH');
    const shiftId = cash ? await lockRefunderShift(client, auth.branchId, auth.userId) : null;
    const day = await shareOpenDay(client, auth.branchId);
    if (refund.cancel) await lockRiderOfOutOrder(client, head.order_id);
    const order = await lockOrder(client, auth.branchId, head.order_id);
    if (refund.cancel) await lockCancelTargets(client, order);
    const ctx = await checkRefund(client, { order, billId, refund, shiftId, dayDate: day.business_date, deciding: false });
    const cancel = refund.cancel ? await planCancellation(client, auth, order, refund.cancel, { refund: true, deciding: false, hasOpenDay: true }) : null;
    const normalized: NormalizedRefund = { ...refund, cancel: cancel ? cancel.spec : null };
    if (mode === 'DIRECT') {
      const written = await applyRefund(client, auth, {
        ctx, refund: normalized, refundedBy: auth.userId, approvedBy: null, request: null, shiftId, dayId: day.id, cancel,
      });
      await insertActionRetry(client, auth, retry, 'REFUND', { refund_id: written.refundId });
      await publishCancellation(client, auth, order.id, written.applied);
      const answer = (await readRefund(client, auth.branchId, written.refundId))!;
      return {
        status: 201, refund: answer, receipt: await refundReceipt(client, answer, { duplicate: false }),
        order: (await readOrder(client, auth.branchId, order.id))!, replay: false,
      };
    }
    const request = await insertApprovalRequest(client, auth, {
      kind: 'REFUND', order, billId, billNumber: ctx.bill.bill_number, shiftId,
      action: { parts: normalized.parts, reason: normalized.reason, expected_refundable: normalized.expected_refundable, cancel: normalized.cancel },
      amount: ctx.amount, before: ctx.refundable, after: money(paisa(ctx.refundable) - paisa(ctx.amount)), reason: normalized.reason,
    });
    await insertActionRetry(client, auth, retry, 'REFUND', { approval_request_id: request.id });
    await publishCancellation(client, auth, order.id, null);
    return { status: 202, approval_request: request, order: (await readOrder(client, auth.branchId, order.id))!, replay: false };
  }), { get orderId() { return orderId; } });
}

export { readBillContext, readPayments, readBillHead };
