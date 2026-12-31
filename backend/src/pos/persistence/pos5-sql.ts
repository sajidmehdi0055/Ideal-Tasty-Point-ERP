import type { PoolClient } from 'pg';
import { computeBill, money, orderDiscountTotal } from '../domain/bill-math.js';
import { billLabel, digitalTotal, withLabel } from '../domain/bill-tax.js';
import type {
  ApprovalKind, ApprovalRequest, CancelStage, Cancellation, Discount, OrderFigures, Refund, RefundBrief, Spare, UnpaidBillPrinted,
} from '../domain/approval-types.js';
import type { TaxSetting } from '../domain/pay-types.js';
import { paisa } from '../domain/schemas.js';
import { NOT_CANCELLED_WHOLE } from './customer-figures-sql.js';
import { groupedRupees } from '../../platform/text/money.js';
import { ts } from './sql-time.js';
import { taxLinesSql, taxRatesOf, type TaxColumns } from './tax-sql.js';

/**
 * POS-5 read statements (docs/engineering/pos-5-contract.md 6.2): the order's
 * figures now, its discounts, cancellations, refunds and approval request,
 * spares. Every time is formatted by the database (ts), money as text.
 * Figures are read in statements of their own, after the order lock (2.2
 * notes: a STABLE function inside the locking statement would use the
 * snapshot taken before the wait).
 */
export type Db = Pick<PoolClient, 'query'>;

/** "2 × Pizza Large": a line's label with a quantity. */
export const lineLabel = (alias: string, quantity = `${alias}.quantity`) =>
  `(${quantity}::text || ' × ' || ${alias}.item_name || CASE WHEN ${alias}.size_name <> '' THEN ' ' || ${alias}.size_name ELSE '' END)`;

/** The value cancelled before payment, the discount now and the delivery charge now (one statement, after the order lock). */
export async function readOrderMoney(db: Db, orderId: string): Promise<{ cancelled: string; discount: string; delivery: string }> {
  return (await db.query<{ cancelled: string; discount: string; delivery: string }>({
    name: 'pos5-order-money',
    text: `SELECT pos_order_cancelled_total($1)::numeric(14,2)::text AS cancelled, pos_order_discount_total($1)::numeric(14,2)::text AS discount,
                  pos_order_delivery_charge($1)::numeric(14,2)::text AS delivery`,
    values: [orderId],
  })).rows[0]!;
}

interface FiguresDb extends TaxColumns {
  items_total: string; cancelled: string; discount: string; delivery: string;
  bill: { subtotal: string; cancelled_total: string; discount_total: string; delivery_charge: string; tax_mode: TaxSetting['mode'] | null;
    tax_rate: string | null; tax_label: string | null; tax_amount: string; total: string } | null;
  refunded: string;
  handover: { digital_due: string | null; cancelled_total: string; discount_total: string; delivery_charge: string; tax_mode: TaxSetting['mode'] | null; tax_rate: string | null;
    tax_label: string | null; tax_amount: string; amount_due: string } | null;
}

/**
 * OrderFigures (6.2): for a paid order its bill's figures and the refunds; for
 * an order OUT with a rider (not paid before) the slip's figures; otherwise the
 * bill of this moment (5.1: the current tax setting); an unpaid order cancelled whole owes nothing, its delivery charge included.
 * order-sql.ts (ORDER_MONEY_FROM / ORDER_GRAND) deliberately repeats these figures in SQL for the board row and the
 * order lists: change both together (agreement tests: mahir-2-order-lists- and orders-list-amount-postgres.test.ts).
 */
export async function readOrderFigures(db: Db, orderId: string): Promise<OrderFigures> {
  const row = (await db.query<FiguresDb>({
    name: 'mahir113-order-figures',
    text: `SELECT o.items_total::text AS items_total, pos_order_cancelled_total(o.id)::numeric(14,2)::text AS cancelled,
                  pos_order_discount_total(o.id)::numeric(14,2)::text AS discount,
                  (CASE WHEN ${NOT_CANCELLED_WHOLE} THEN pos_order_delivery_charge(o.id) ELSE 0 END)::numeric(14,2)::text AS delivery,
                  s.tax_mode, s.tax_rate::text AS tax_rate, s.tax_label, s.digital_tax_rate::text AS digital_tax_rate,
                  (SELECT jsonb_build_object('subtotal', b.subtotal::text, 'cancelled_total', b.cancelled_total::text, 'discount_total', b.discount_total::text,
                            'delivery_charge', b.delivery_charge::text, 'tax_mode', b.tax_mode, 'tax_rate', b.tax_rate::text, 'tax_label', b.tax_label,
                            'tax_amount', b.tax_amount::text, 'total', b.total::text)
                     FROM pos_bill b WHERE b.order_id = o.id) AS bill,
                  (SELECT COALESCE(sum(r.amount), 0)::numeric(14,2)::text FROM pos_refund r WHERE r.order_id = o.id) AS refunded,
                  (SELECT jsonb_build_object('cancelled_total', h.cancelled_total::text, 'discount_total', h.discount_total::text,
                            'delivery_charge', h.delivery_charge::text, 'tax_mode', h.tax_mode, 'tax_rate', h.tax_rate::text, 'tax_label', h.tax_label,
                            'tax_amount', h.tax_amount::text, 'amount_due', h.amount_due::text, 'digital_due', h.digital_due::text)
                     FROM pos_rider_handover h WHERE h.order_id = o.id AND h.status = 'OUT' AND NOT h.paid_before) AS handover
           FROM pos_order o LEFT JOIN pos_setting s ON s.branch_id = o.branch_id WHERE o.id = $1`,
    values: [orderId],
  })).rows[0]!;
  const taxOf = (mode: TaxSetting['mode'] | null, rate: string | null, label: string | null, amount: string) =>
    (mode ? { mode, rate: rate!, label: label!, amount } : null);
  if (row.bill) {
    const b = row.bill;
    const refundable = paisa(b.total) - paisa(row.refunded);
    return {
      items_total: row.items_total, cancelled_total: b.cancelled_total, discount_total: b.discount_total, delivery_charge: b.delivery_charge,
      tax: taxOf(b.tax_mode, b.tax_rate, b.tax_label, b.tax_amount), bill_total: b.total, digital_total: null, refunded_total: row.refunded,
      refundable: money(refundable > 0n ? refundable : 0n),
    };
  }
  if (row.handover) {
    const h = row.handover;
    return {
      items_total: row.items_total, cancelled_total: h.cancelled_total, discount_total: h.discount_total, delivery_charge: h.delivery_charge,
      tax: taxOf(h.tax_mode, h.tax_rate, h.tax_label, h.tax_amount), bill_total: h.amount_due, digital_total: h.digital_due, refunded_total: '0.00', refundable: '0.00',
    };
  }
  const tax = taxRatesOf(row);
  const figures = computeBill(row.items_total, tax, row.delivery, row.cancelled, row.discount);
  return {
    items_total: row.items_total, cancelled_total: figures.cancelled_total, discount_total: figures.discount_total, delivery_charge: figures.delivery_charge,
    tax: taxOf(row.tax_mode, row.tax_rate, row.tax_label, figures.tax_amount), bill_total: figures.total, digital_total: digitalTotal(figures, tax),
    refunded_total: '0.00', refundable: '0.00',
  };
}

/** The newest unpaid-bill print of an order (before a time, or now), as "Unpaid bill printed hh:mm for Rs X" needs it (M-3, N-1). */
export async function newestUnpaidPrint(db: Db, orderId: string): Promise<UnpaidBillPrinted | null> {
  return (await db.query<UnpaidBillPrinted>({
    name: 'pos5-newest-unpaid-print',
    text: `SELECT ${ts('printed_at')} AS printed_at, printed_total::text AS total FROM pos_unpaid_print WHERE order_id = $1
           ORDER BY printed_at DESC LIMIT 1`,
    values: [orderId],
  })).rows[0] ?? null;
}

/* ---------- discounts ---------- */

/** The moment a discount is counted at: the four fragments that differ (fix-closed-day-discount contract 5). */
interface DiscountMoment { moment: string; from: string; active: string; lineCancelled: string; orderCancelled: string }
const DISCOUNTS_NOW: DiscountMoment = {
  moment: '', from: '', active: `d.status = 'ACTIVE'`,
  lineCancelled: 'pos_line_cancelled_before_payment(l.id)', orderCancelled: 'pos_order_cancelled_total(o.id)',
};
/**
 * As at the day's close, else now ($2 = the day): the moment comes from the day row in SQL, never through a JavaScript
 * Date (it cuts microseconds). The two sums are those of the two database functions, with the cancellations made by then.
 */
const DISCOUNTS_AS_AT: DiscountMoment = {
  moment: 't AS (SELECT COALESCE(x.closed_at, clock_timestamp()) AS at FROM pos_business_day x WHERE x.id = $2),\n  ', from: ' CROSS JOIN t',
  active: '(d.created_at <= t.at AND (d.removed_at IS NULL OR d.removed_at > t.at))',
  lineCancelled: `(SELECT COALESCE(sum(cl.quantity), 0) FROM pos_cancellation_line cl JOIN pos_cancellation c ON c.id = cl.cancellation_id
      WHERE cl.line_id = l.id AND c.refund_id IS NULL AND c.created_at <= t.at)`,
  orderCancelled: `(SELECT COALESCE(sum(cl.amount), 0) FROM pos_cancellation c JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id
      WHERE c.order_id = o.id AND c.refund_id IS NULL AND c.created_at <= t.at)`,
};

/**
 * What each discount counts (5.2), now or as at a day's close. A line's discount counts while its line is not fully
 * cancelled BEFORE payment: a cancellation written with a refund belongs to the refund, never to the bill (5.1, 5.4;
 * fix-day-report-refund-discount contract 3, 4), so for a paid order the sum is its bill's discount_total, before and
 * after any refund. The same question as the database function pos_order_discount_total (migration 202612310700): change
 * both together.
 */
const discountBase = ({ moment, from, active, lineCancelled, orderCancelled }: DiscountMoment, order: string) => `WITH ${moment}lines AS (
    SELECT COALESCE(sum(d.amount), 0) AS amount FROM pos_discount d JOIN pos_order_line l ON l.id = d.line_id${from}
    WHERE d.order_id = ${order} AND ${active} AND l.quantity > ${lineCancelled}),
  base AS (SELECT GREATEST(o.items_total - ${orderCancelled} - lines.amount, 0) AS amount FROM pos_order o CROSS JOIN lines${from} WHERE o.id = ${order})`;
const discountCounted = ({ active, lineCancelled }: DiscountMoment) => `(CASE WHEN NOT ${active} THEN 0
        WHEN d.line_id IS NOT NULL THEN CASE WHEN l.quantity > ${lineCancelled} THEN d.amount ELSE 0 END
        ELSE LEAST(d.amount, pos_discount_amount(base.amount, d.discount_kind, d.value)) END)`;
const discountSelect = (at: DiscountMoment) => `${discountBase(at, '$1')}
SELECT d.id, d.line_id, CASE WHEN l.id IS NULL THEN NULL ELSE ${lineLabel('l')} END AS line_label, d.discount_kind AS kind, d.value::text AS value,
  d.base_amount::text AS base_amount, d.amount::text AS amount,
  ${discountCounted(at)}::numeric(14,2)::text AS counted_amount,
  d.reason, ru.display_name AS requested_by_name, au.display_name AS approved_by_name, ar.request_number::int AS approval_request_number,
  d.status, xu.display_name AS removed_by_name, ${ts('d.removed_at')} AS removed_at, d.remove_reason, ${ts('d.created_at')} AS created_at
FROM pos_discount d CROSS JOIN base${at.from}
LEFT JOIN pos_order_line l ON l.id = d.line_id
JOIN app_user ru ON ru.id = d.requested_by
LEFT JOIN app_user au ON au.id = d.approved_by
LEFT JOIN pos_approval_request ar ON ar.id = d.approval_request_id
LEFT JOIN app_user xu ON xu.id = d.removed_by
WHERE d.order_id = $1`;
const DISCOUNT_SELECT = discountSelect(DISCOUNTS_NOW);

/** What the discounts of an order count now. */
export async function readDiscounts(db: Db, orderId: string): Promise<Discount[]> {
  return (await db.query<Discount>({ name: 'pos5-discounts', text: `${DISCOUNT_SELECT} ORDER BY d.created_at, d.id`, values: [orderId] })).rows;
}

/** The day report's read: `counted_amount` as at the close of the day (now while it is open); every other column as now. */
export async function readDiscountsAsAt(db: Db, orderId: string, dayId: string): Promise<Discount[]> {
  return (await db.query<Discount>({
    name: 'pos5-discounts-as-at', text: `${discountSelect(DISCOUNTS_AS_AT)} ORDER BY d.created_at, d.id`, values: [orderId, dayId],
  })).rows;
}

/**
 * Mahir 8.6 (D-1): what each discount of one order of a larger statement counts as at the close of the day `day`, for a
 * LATERAL join: `order` and `day` are columns of that statement, under an alias this text does not use itself (d, l, o, t,
 * x, c, cl). `base` = what it is counted on: the line's items, or the order's items less the cancellations and the line
 * discounts.
 */
export const countedDiscountsSql = (order: string, day: string) => `${discountBase(DISCOUNTS_AS_AT, order).replace('$2', () => day)}
SELECT d.id, d.line_id, d.discount_kind AS kind, d.value, d.reason, d.requested_by, d.approved_by, d.created_at, l.item_name, l.size_name,
       CASE WHEN d.line_id IS NULL THEN base.amount ELSE d.base_amount END AS base, ${discountCounted(DISCOUNTS_AS_AT)}::numeric(14,2) AS counted
FROM pos_discount d CROSS JOIN base CROSS JOIN t LEFT JOIN pos_order_line l ON l.id = d.line_id WHERE d.order_id = ${order}`;

export async function readDiscount(db: Db, orderId: string, id: string): Promise<Discount | null> {
  return (await db.query<Discount>({ name: 'pos5-discount', text: `${DISCOUNT_SELECT} AND d.id = $2`, values: [orderId, id] })).rows[0] ?? null;
}

/* ---------- cancellations ---------- */

const CANCELLATION_SELECT = `SELECT c.id, c.scope, c.reason, c.amount::text AS amount,
  (SELECT COALESCE(sum(x.quantity), 0)::int FROM pos_cancellation_line x JOIN pos_spare sp ON sp.cancellation_line_id = x.id
    WHERE x.cancellation_id = c.id) AS kept_as_spare,
  ru.display_name AS requested_by_name, au.display_name AS approved_by_name, ar.request_number::int AS approval_request_number,
  rf.refund_number::int AS refund_number, ${ts('c.created_at')} AS created_at,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('line_id', cl.line_id, 'line_no', l.line_no, 'kind', l.line_kind, 'label', ${lineLabel('l', 'cl.quantity')},
              'quantity', cl.quantity, 'amount', cl.amount::text, 'stage', cl.stage, 'needs_seen', cl.ticket_id IS NOT NULL,
              'seen_by_name', su.display_name, 'seen_at', ${ts('cl.seen_at')}, 'spare_id', sp.id) ORDER BY l.line_no)
            FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id LEFT JOIN app_user su ON su.id = cl.seen_by
            LEFT JOIN pos_spare sp ON sp.cancellation_line_id = cl.id
            WHERE cl.cancellation_id = c.id), '[]'::jsonb) AS lines
FROM pos_cancellation c
JOIN app_user ru ON ru.id = c.requested_by
LEFT JOIN app_user au ON au.id = c.approved_by
LEFT JOIN pos_approval_request ar ON ar.id = c.approval_request_id
LEFT JOIN pos_refund rf ON rf.id = c.refund_id`;

export async function readCancellations(db: Db, orderId: string): Promise<Cancellation[]> {
  return (await db.query<Cancellation>({
    name: 'pos5-cancellations', text: `${CANCELLATION_SELECT} WHERE c.order_id = $1 ORDER BY c.created_at, c.id`, values: [orderId],
  })).rows;
}

export async function readCancellationsById(db: Db, ids: string[]): Promise<Cancellation[]> {
  if (ids.length === 0) return [];
  return (await db.query<Cancellation>({
    name: 'pos5-cancellations-by-id', text: `${CANCELLATION_SELECT} WHERE c.id = ANY($1::uuid[]) ORDER BY c.created_at, c.id`, values: [ids],
  })).rows;
}

/* ---------- refunds ---------- */

const REFUND_BRIEF_SELECT = `SELECT r.id, r.refund_number::int AS refund_number, r.amount::text AS amount, r.tax_amount::text AS tax_amount,
  r.digital_tax_amount::text AS digital_tax_amount, r.reason,
  ru.display_name AS refunded_by_name, au.display_name AS approved_by_name, ${ts('r.created_at')} AS created_at,
  to_char(d.business_date, 'YYYY-MM-DD') AS business_date`;
const REFUND_FROM = `FROM pos_refund r
JOIN app_user ru ON ru.id = r.refunded_by
LEFT JOIN app_user au ON au.id = r.approved_by
JOIN pos_business_day d ON d.id = r.business_day_id`;

export async function readRefundBriefsOfOrder(db: Db, orderId: string): Promise<RefundBrief[]> {
  return (await db.query<RefundBrief>({
    name: 'pos5-refunds-of-order', text: `${REFUND_BRIEF_SELECT} ${REFUND_FROM} WHERE r.order_id = $1 ORDER BY r.created_at, r.id`, values: [orderId],
  })).rows;
}

export async function readRefundBriefsOfBill(db: Db, billId: string): Promise<RefundBrief[]> {
  return (await db.query<RefundBrief>({
    name: 'pos5-refunds-of-bill', text: `${REFUND_BRIEF_SELECT} ${REFUND_FROM} WHERE r.bill_id = $1 ORDER BY r.created_at, r.id`, values: [billId],
  })).rows;
}

interface RefundDb extends Omit<Refund, 'cancellation' | 'bill_label'> { cancellation_id: string | null; bill_mark: string | null }

const REFUND_SELECT = `${REFUND_BRIEF_SELECT}, r.bill_id, b.bill_number::int AS bill_number, b.bill_mark, ${taxLinesSql('r.bill_id', '= r.id')} AS tax_lines, r.order_id, o.order_number::int AS order_number, o.token_no,
  sc.name AS counter_name, ar.request_number::int AS approval_request_number,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('part_no', p.part_no, 'method_name', p.method_name, 'method_kind', p.method_kind,
              'payout_kind', p.payout_kind, 'amount', p.amount::text, 'reference', p.reference,
              'customer', CASE WHEN cu.id IS NULL THEN NULL ELSE jsonb_build_object('id', cu.id, 'name', cu.name, 'phone', cu.phone) END)
              ORDER BY p.part_no)
            FROM pos_refund_part p LEFT JOIN pos_customer cu ON cu.id = p.customer_id WHERE p.refund_id = r.id), '[]'::jsonb) AS parts,
  (SELECT c.id FROM pos_cancellation c WHERE c.refund_id = r.id) AS cancellation_id,
  b.total::text AS bill_total,
  (SELECT COALESCE(sum(x.amount), 0)::numeric(14,2)::text FROM pos_refund x WHERE x.bill_id = r.bill_id AND x.refund_number <= r.refund_number) AS refunded_total,
  (b.total - (SELECT COALESCE(sum(x.amount), 0) FROM pos_refund x WHERE x.bill_id = r.bill_id AND x.refund_number <= r.refund_number))::numeric(14,2)::text
    AS refundable
${REFUND_FROM}
JOIN pos_bill b ON b.id = r.bill_id
JOIN pos_order o ON o.id = r.order_id
LEFT JOIN pos_shift sh ON sh.id = r.shift_id
LEFT JOIN pos_counter sc ON sc.id = sh.pos_counter_id
LEFT JOIN pos_approval_request ar ON ar.id = r.approval_request_id`;

export async function readRefunds(db: Db, ids: string[]): Promise<Refund[]> {
  if (ids.length === 0) return [];
  const rows = (await db.query<RefundDb>({
    name: 'mahir113-refunds-by-id', text: `${REFUND_SELECT} WHERE r.id = ANY($1::uuid[]) ORDER BY r.created_at, r.id`, values: [ids],
  })).rows;
  const cancellations = new Map((await readCancellationsById(db, rows.flatMap(r => (r.cancellation_id ? [r.cancellation_id] : [])))).map(c => [c.id, c]));
  return rows.map(({ cancellation_id: cancellationId, bill_mark: mark, ...rest }) => ({ ...rest, bill_label: billLabel(mark, rest.bill_number), cancellation: cancellationId ? cancellations.get(cancellationId) ?? null : null }));
}

export async function readRefund(db: Db, branchId: string, id: string): Promise<Refund | null> {
  const found = (await db.query<{ id: string }>({
    name: 'pos5-refund-branch', text: 'SELECT id FROM pos_refund WHERE id = $1 AND branch_id = $2', values: [id, branchId],
  })).rows[0];
  return found ? (await readRefunds(db, [id]))[0] ?? null : null;
}

/* ---------- approval requests ---------- */

export interface ApprovalRequestDb extends Omit<ApprovalRequest, 'bill_label' | 'summary' | 'now'> {
  bill_mark: string | null;
  /** order_id null and customer_id set for a BLACKLIST request (Mahir 1.11 Amendment 1); the reverse for the order kinds. */
  requested_by: string; order_id: string | null; customer_id: string | null; shift_id: string | null; bill_id: string | null; basis: string;
}

export const APPROVAL_SELECT = `SELECT r.id, r.request_number::int AS request_number, r.kind, r.status,
  CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('id', o.id, 'order_number', o.order_number::int, 'token_no', o.token_no,
    'order_type', o.order_type, 'table_name', tb.name, 'counter_name', c.name) END AS "order",
  CASE WHEN cu.id IS NULL THEN NULL ELSE jsonb_build_object('id', cu.id, 'name', cu.name, 'phone', cu.phone) END AS customer,
  b.bill_number::int AS bill_number, b.bill_mark, sc.name AS shift_counter_name, ru.display_name AS requested_by_name, r.reason, ${ts('r.created_at')} AS created_at,
  r.action, r.amount::text AS amount, r.bill_total_before::text AS bill_total_before, r.bill_total_after::text AS bill_total_after,
  du.display_name AS decided_by_name, ${ts('r.decided_at')} AS decided_at, r.decision_note,
  (SELECT jsonb_build_object('printed_at', ${ts('u.printed_at')}, 'total', u.printed_total::text) FROM pos_unpaid_print u
    WHERE r.kind <> 'REFUND' AND u.order_id = r.order_id AND u.printed_at < r.created_at ORDER BY u.printed_at DESC LIMIT 1) AS unpaid_bill_printed,
  r.requested_by, r.order_id, r.customer_id, r.shift_id, r.bill_id, r.basis
FROM pos_approval_request r
LEFT JOIN pos_order o ON o.id = r.order_id
LEFT JOIN pos_counter c ON c.id = o.pos_counter_id
LEFT JOIN pos_table tb ON tb.id = o.pos_table_id
LEFT JOIN pos_customer cu ON cu.id = r.customer_id
LEFT JOIN pos_bill b ON b.id = r.bill_id
LEFT JOIN pos_shift sh ON sh.id = r.shift_id
LEFT JOIN pos_counter sc ON sc.id = sh.pos_counter_id
JOIN app_user ru ON ru.id = r.requested_by
LEFT JOIN app_user du ON du.id = r.decided_by`;

export interface LineNow { id: string; line_no: number; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; label: string; name: string; stage: CancelStage }

/** Every line of an order with its label and its kitchen stage now (MINOR-4). */
export async function readLinesNow(db: Db, orderId: string): Promise<LineNow[]> {
  return (await db.query<LineNow>({
    name: 'pos5-lines-now',
    text: `SELECT l.id, l.line_no, l.line_kind AS kind, ${lineLabel('l')} AS label,
                  (l.item_name || CASE WHEN l.size_name <> '' THEN ' ' || l.size_name ELSE '' END) AS name,
                  CASE WHEN o.kitchen_status = 'DONE' THEN 'AFTER_DONE'
                       WHEN l.line_kind = 'DEAL' THEN CASE WHEN EXISTS (SELECT 1 FROM pos_order_line p WHERE p.parent_line_id = l.id AND p.status = 'READY')
                                                          THEN 'AFTER_READY' ELSE 'BEFORE_READY' END
                       WHEN l.status = 'READY' THEN 'AFTER_READY' ELSE 'BEFORE_READY' END AS stage
           FROM pos_order_line l JOIN pos_order o ON o.id = l.order_id WHERE l.order_id = $1 ORDER BY l.line_no`,
    values: [orderId],
  })).rows;
}

/** "2,550" / "2,550.50": money as the screens and notifications write it. */
export const rupees = groupedRupees;

const STAGE_TEXT: Record<CancelStage, string> = { BEFORE_READY: 'in kitchen', AFTER_READY: 'Ready', AFTER_DONE: 'served' };

/** The server-made summary of a request (6.2): the action, each cancelled line with its stage, the payouts; the unpaid-bill print. */
export function approvalSummary(kind: ApprovalKind, action: Record<string, unknown>, lines: LineNow[], print: UnpaidBillPrinted | null,
  clock: (iso: string) => string, payments: { id: string; method_name: string; method_kind: string }[] = [], customerName: string | null = null): string {
  const byId = new Map(lines.map(line => [line.id, line]));
  const printed = print && kind !== 'REFUND' ? ` · Unpaid bill printed ${clock(print.printed_at)} for Rs ${rupees(print.total)}` : '';
  const cancelText = (spec: { scope?: unknown; lines?: unknown; food_came_back?: unknown } | null | undefined) => {
    if (!spec) return '';
    // Master addition (20 c): where the handed-over food is.
    const back = spec.food_came_back === true ? ' · food came back' : spec.food_came_back === false ? ' · food did not come back' : '';
    if (spec.scope === 'ORDER') return `Whole order${back}`;
    return (Array.isArray(spec.lines) ? spec.lines as { line_id: string; quantity: number }[] : []).map(entry => {
      const line = byId.get(entry.line_id);
      return line ? `${entry.quantity} × ${line.name} (${STAGE_TEXT[line.stage]})` : `${entry.quantity} × ?`;
    }).join(', ') + back;
  };
  if (kind === 'DISCOUNT') {
    const target = action.line_id ? byId.get(String(action.line_id))?.label ?? 'a line' : 'the order';
    const value = String(action.value);
    return `${action.kind === 'PERCENT' ? `${rupees(value)} %` : `Rs ${rupees(value)}`} on ${target}${printed}`;
  }
  if (kind === 'CANCEL') return `${cancelText(action as { scope?: unknown; lines?: unknown })}${printed}`;
  if (kind === 'BLACKLIST') return `Blacklist: ${customerName ?? '?'}`;
  const methods = new Map(payments.map(p => [p.id, p]));
  const parts = (Array.isArray(action.parts) ? action.parts as { payment_id: string; amount: string; payout_kind: string }[] : []).map(part => {
    const payment = methods.get(part.payment_id);
    const name = payment?.method_name ?? 'Payment';
    return `${name} ${rupees(part.amount)}${payment && part.payout_kind === 'CASH' && payment.method_kind !== 'CASH' ? ' → cash' : ''}`;
  }).join(' · ');
  const cancel = action.cancel && typeof action.cancel === 'object' ? ` · returned: ${cancelText(action.cancel as { scope?: unknown })}` : '';
  return `${parts}${cancel}`;
}

/* ---------- spares ---------- */

export const SPARE_SELECT = `SELECT sp.id, sp.department_id, sp.menu_item_id, sp.menu_item_size_id, l.item_name, l.size_name, sp.quantity,
  (SELECT COALESCE(sum(u.quantity), 0)::int FROM pos_spare_use u WHERE u.spare_id = sp.id) AS used,
  sp.status, o.order_number::int AS order_number, o.token_no, ${ts('sp.created_at')} AS created_at, cu.display_name AS closed_by_name,
  ${ts('sp.closed_at')} AS closed_at, sp.close_reason
FROM pos_spare sp
JOIN pos_cancellation_line cl ON cl.id = sp.cancellation_line_id
JOIN pos_order_line l ON l.id = cl.line_id
JOIN pos_order o ON o.id = l.order_id
LEFT JOIN app_user cu ON cu.id = sp.closed_by`;

export async function readSpares(db: Db, ids: string[]): Promise<Spare[]> {
  if (ids.length === 0) return [];
  return (await db.query<Spare>({
    name: 'pos5-spares-by-id', text: `${SPARE_SELECT} WHERE sp.id = ANY($1::uuid[]) ORDER BY sp.created_at, sp.id`, values: [ids],
  })).rows;
}

/** OPEN spares of a branch (optionally one department), oldest first. */
export async function readOpenSpares(db: Db, branchId: string, departmentId: string | null): Promise<Spare[]> {
  return (await db.query<Spare>({
    name: 'pos5-open-spares',
    text: `${SPARE_SELECT} WHERE sp.branch_id = $1 AND sp.status = 'OPEN' AND ($2::uuid IS NULL OR sp.department_id = $2) ORDER BY sp.created_at, sp.id LIMIT 200`,
    values: [branchId, departmentId],
  })).rows;
}

/** "21:05" in the restaurant's time zone (Asia/Karachi). */
export function karachiClock(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}

/** Approval requests by id with their server-made summary (6.2), in the order asked (ids' order is not kept: oldest first). */
export async function readApprovalRequests(db: Db, ids: string[]): Promise<(ApprovalRequest & { _db: ApprovalRequestDb })[]> {
  if (ids.length === 0) return [];
  const rows = (await db.query<ApprovalRequestDb>({
    name: 'pos5-approval-requests-by-id', text: `${APPROVAL_SELECT} WHERE r.id = ANY($1::uuid[]) ORDER BY r.created_at, r.id`, values: [ids],
  })).rows;
  const lines = new Map<string, LineNow[]>();
  const payments = new Map<string, { id: string; method_name: string; method_kind: string }[]>();
  const result: (ApprovalRequest & { _db: ApprovalRequestDb })[] = [];
  for (const row of rows) {
    if (row.order_id && !lines.has(row.order_id)) lines.set(row.order_id, await readLinesNow(db, row.order_id));
    if (row.bill_id && !payments.has(row.bill_id)) {
      payments.set(row.bill_id, (await db.query<{ id: string; method_name: string; method_kind: string }>({
        name: 'pos5-bill-payment-names', text: 'SELECT id, method_name, method_kind FROM pos_payment WHERE bill_id = $1', values: [row.bill_id],
      })).rows);
    }
    const summary = approvalSummary(row.kind, row.action as unknown as Record<string, unknown>, row.order_id ? lines.get(row.order_id)! : [],
      row.unpaid_bill_printed, karachiClock, row.bill_id ? payments.get(row.bill_id) : [], row.customer?.name ?? null);
    const { requested_by: _r, order_id: _o, customer_id: _c, shift_id: _s, bill_id: _b, basis: _x, ...shape } = row;
    void _r; void _o; void _c; void _s; void _b; void _x;
    result.push({ ...withLabel(shape), summary, _db: row });
  }
  return result;
}

/**
 * Who asked each public request object (pos-5-contract.md 21.6, Security MINOR-3): kept beside the object, never
 * in it, so the caller's view can tell the requester from others without the user id going out in an answer.
 */
const requesters = new WeakMap<object, string>();
export const requesterOf = (request: object): string | undefined => requesters.get(request);

/** The public shape (the internal columns dropped). */
export const publicRequest = (request: ApprovalRequest & { _db?: ApprovalRequestDb }): ApprovalRequest => {
  const { _db: internal, ...shape } = request;
  const requester = internal?.requested_by ?? requesters.get(request);
  if (requester) requesters.set(shape, requester);
  return shape;
};

/** The order's PENDING request, else its newest one, or null. */
export async function readOrderApprovalRequest(db: Db, orderId: string): Promise<ApprovalRequest | null> {
  const id = (await db.query<{ id: string }>({
    name: 'pos5-order-approval-request',
    text: `SELECT id FROM pos_approval_request WHERE order_id = $1 ORDER BY (status = 'PENDING') DESC, created_at DESC, id DESC LIMIT 1`, values: [orderId],
  })).rows[0]?.id;
  if (!id) return null;
  const request = (await readApprovalRequests(db, [id]))[0];
  return request ? publicRequest(request) : null;
}

/** What a "bill after" needs (one order, after its lock): items, cancelled, delivery, the tax setting, the lines and the active discounts. */
export interface BillState {
  itemsTotal: string; cancelled: string; delivery: string; tax: { mode: TaxSetting['mode']; rate: string; label: string } | null;
  /** unit = unit_price + add-ons; unit_price alone is a deal part's extra amount (Mahir 3.2, D-4 / D-6). */
  lines: { id: string; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; parent_line_id: string | null; quantity: number; cancelled: number; unit: string; unit_price: string;
    line_total: string; status: string | null; ready_seq: number; ticket_id: string | null; department_id: string | null; menu_item_id: string;
    menu_item_size_id: string; line_no: number }[];
  discounts: { id: string; line_id: string | null; kind: 'AMOUNT' | 'PERCENT'; value: string; amount: string }[];
}

export async function readBillState(db: Db, orderId: string): Promise<BillState> {
  const row = (await db.query<{ items_total: string; cancelled: string; delivery: string; tax_mode: TaxSetting['mode'] | null; tax_rate: string | null;
    tax_label: string | null; lines: BillState['lines']; discounts: BillState['discounts'] }>({
    name: 'pos5-bill-state',
    text: `SELECT o.items_total::text AS items_total, pos_order_cancelled_total(o.id)::numeric(14,2)::text AS cancelled,
                  pos_order_delivery_charge(o.id)::numeric(14,2)::text AS delivery, s.tax_mode, s.tax_rate::text AS tax_rate, s.tax_label,
                  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'kind', l.line_kind, 'parent_line_id', l.parent_line_id, 'quantity', l.quantity,
                              'cancelled', pos_line_cancelled_quantity(l.id), 'unit', (l.unit_price + l.addons_unit_total)::numeric(14,2)::text,
                              'unit_price', l.unit_price::text,
                              'line_total', l.line_total::text, 'status', l.status, 'ready_seq', l.ready_seq, 'ticket_id', l.ticket_id,
                              'department_id', l.department_id, 'menu_item_id', l.menu_item_id, 'menu_item_size_id', l.menu_item_size_id,
                              'line_no', l.line_no) ORDER BY l.line_no)
                            FROM pos_order_line l WHERE l.order_id = o.id), '[]'::jsonb) AS lines,
                  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'line_id', d.line_id, 'kind', d.discount_kind, 'value', d.value::text,
                              'amount', d.amount::text) ORDER BY d.created_at)
                            FROM pos_discount d WHERE d.order_id = o.id AND d.status = 'ACTIVE'), '[]'::jsonb) AS discounts
           FROM pos_order o LEFT JOIN pos_setting s ON s.branch_id = o.branch_id WHERE o.id = $1`,
    values: [orderId],
  })).rows[0]!;
  return {
    itemsTotal: row.items_total, cancelled: row.cancelled, delivery: row.delivery,
    tax: row.tax_mode ? { mode: row.tax_mode, rate: row.tax_rate!, label: row.tax_label! } : null, lines: row.lines, discounts: row.discounts,
  };
}

/**
 * The value of one cancelled line (Mahir 3.3a, PKQ-115): a DEAL line its line total (deal price × quantity); an ITEM or
 * DEAL_PART line (unit price + add-ons) × the quantity, so a deal part brings its extra amount (Mahir 3.2 D-4 / D-6)
 * and its add-ons (e.g. extra cheese on the deal's pizza). The database's pos_guard_cancellation_line() computes the same.
 */
export function cancelLineValue(line: BillState['lines'][number], quantity: number): bigint {
  return line.kind === 'DEAL' ? paisa(line.line_total) : paisa(line.unit) * BigInt(quantity);
}

/**
 * The value of a DEAL line (the base of a discount on it; the amount a cancellation of it takes off the bill): its line
 * total and each part's cancelLineValue (extra + add-ons) × the part's quantity (Mahir 3.3a, PKQ-115: "sab kuch he
 * wapis ho ga"). The database's pos_guard_discount() computes the same. Cancellations recorded before migration
 * 202612310060 keep their amounts (no backfill).
 */
export function dealValue(state: BillState, deal: BillState['lines'][number]): bigint {
  return state.lines.filter(part => part.parent_line_id === deal.id)
    .reduce((sum, part) => sum + cancelLineValue(part, part.quantity), paisa(deal.line_total));
}

/** The bill total of a state, with extra cancelled quantities per line and an extra discount (a request's "bill after", 5.1 / 5.2). */
export function billTotalOf(state: BillState, change: { cancel?: Map<string, number>; cancelAmount?: string; discount?: BillState['discounts'][number] } = {}): string {
  const cancelled = money(paisa(state.cancelled) + paisa(change.cancelAmount ?? '0.00'));
  const lines = state.lines.map(line => ({ id: line.id, quantity: line.quantity, cancelled: line.cancelled + (change.cancel?.get(line.id) ?? 0) }));
  const discounts = change.discount ? [...state.discounts, change.discount] : state.discounts;
  const discount = orderDiscountTotal(state.itemsTotal, cancelled, lines, discounts);
  return computeBill(state.itemsTotal, state.tax, state.delivery, cancelled, discount).total;
}
