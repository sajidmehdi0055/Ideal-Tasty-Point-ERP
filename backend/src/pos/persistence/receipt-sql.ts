import type { PoolClient } from 'pg';
import { computeBill, money, splitBalance } from '../domain/bill-math.js';
import { paisa } from '../domain/schemas.js';
import { billLabel, digitalTotal, unpaidTaxLines } from '../domain/bill-tax.js';
import type { Bill, BillPayment, Receipt, ReceiptLine, TaxSetting } from '../domain/pay-types.js';
import { NOT_CANCELLED_WHOLE } from './customer-figures-sql.js';
import { readDiscounts, readOrderMoney, readRefundBriefsOfBill } from './pos5-sql.js';
import type { Discount } from '../domain/approval-types.js';
import { ts } from './sql-time.js';
import { taxLinesSql, taxRatesOf, type TaxColumns } from './tax-sql.js';

/**
 * Bills and receipts (docs/engineering/pos-3-contract.md 6.6, 10.2): the
 * stored bill, and the receipt the browser prints from it (no extra request).
 * Reading a bill is never a reprint.
 */
type Db = Pick<PoolClient, 'query'>;

interface BillDb extends Omit<Bill, 'tax' | 'discounts' | 'refunds' | 'bill_label'> {
  bill_mark: string | null;
  tax_mode: TaxSetting['mode'] | null; tax_rate: string | null; tax_label: string | null; tax_amount: string;
}

const BILL_SELECT = `SELECT b.id, b.bill_number::int AS bill_number, 'PAID' AS status, b.order_id, o.order_number::int AS order_number, o.token_no,
  o.order_type, b.business_day_id, b.shift_id, c.name AS counter_name, b.paid_by, pu.display_name AS paid_by_name,
  (SELECT au.display_name FROM pos_credit_request r JOIN app_user au ON au.id = r.decided_by WHERE r.bill_id = b.id AND r.status = 'APPROVED')
    AS approved_by_name,
  b.subtotal::text AS subtotal, b.discount_total::text AS discount_total, b.tax_mode, b.tax_rate::text AS tax_rate, b.tax_label,
  b.tax_amount::text AS tax_amount, b.total::text AS total,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'refunded',
              (SELECT COALESCE(sum(rp.amount), 0)::numeric(14,2)::text FROM pos_refund_part rp WHERE rp.payment_id = p.id),
              'part_no', p.part_no, 'method_id', p.method_id, 'method_name', p.method_name,
              'method_kind', p.method_kind, 'amount', p.amount::text, 'reference', p.reference, 'tendered', p.tendered::text,
              'change_due', p.change_due::text, 'tax_group', p.tax_group,
              'customer', CASE WHEN cu.id IS NULL THEN NULL ELSE jsonb_build_object('id', cu.id, 'name', cu.name, 'phone', cu.phone) END)
              ORDER BY p.part_no)
            FROM pos_payment p LEFT JOIN pos_customer cu ON cu.id = p.customer_id WHERE p.bill_id = b.id), '[]'::jsonb) AS payments,
  COALESCE((SELECT p.change_due FROM pos_payment p WHERE p.bill_id = b.id AND p.method_kind = 'CASH'), 0)::numeric(14,2)::text AS change_due,
  b.reprint_count, ${ts('b.paid_at')} AS paid_at,
  b.delivery_charge::text AS delivery_charge,
  EXISTS (SELECT 1 FROM pos_delivery_charge_change dc WHERE dc.order_id = b.order_id) AS delivery_charge_changed,
  (SELECT a.name FROM pos_delivery_area a WHERE a.id = o.delivery_area_id) AS delivery_area_name,
  (SELECT t.receipt_number::int FROM pos_rider_settlement t WHERE t.id = b.rider_settlement_id) AS rider_receipt_number,
  b.cancelled_total::text AS cancelled_total, b.bill_mark, ${taxLinesSql('b.id', 'IS NULL')} AS tax_lines,
  CASE WHEN b.tax_invoice_authority IS NOT NULL THEN jsonb_build_object('authority', b.tax_invoice_authority, 'registered_name', b.tax_registered_name,
    'registration_no', b.tax_registration_no) END AS tax_invoice,
  (SELECT COALESCE(sum(r.amount), 0)::numeric(14,2)::text FROM pos_refund r WHERE r.bill_id = b.id) AS refunded_total
FROM pos_bill b
JOIN pos_order o ON o.id = b.order_id
JOIN pos_counter c ON c.id = b.pos_counter_id
JOIN app_user pu ON pu.id = b.paid_by`;

/** POS-5 (6.2, 13): the discount lines a bill or receipt prints ("Discount 10 %", "Discount · Pizza Large"); no reason. */
export function discountLines(discounts: Discount[]): { label: string; amount: string }[] {
  return discounts.filter(d => d.status === 'ACTIVE' && d.counted_amount !== '0.00').map(d => ({
    label: d.line_label ? `Discount · ${d.line_label.replace(/^[0-9]+ × /, '')}` : d.kind === 'PERCENT' ? `Discount ${d.value.replace(/\.00$/, '')} %` : 'Discount',
    amount: d.counted_amount,
  }));
}

async function toBill(db: Db, row: BillDb): Promise<Bill> {
  const { tax_mode: mode, tax_rate: rate, tax_label: label, tax_amount: amount, bill_mark: mark, ...rest } = row;
  const discounts = row.discount_total === '0.00' ? [] : discountLines(await readDiscounts(db, row.order_id));
  return { ...rest, bill_label: billLabel(mark, row.bill_number), tax: mode ? { mode, rate: rate!, label: label!, amount } : null, discounts, refunds: await readRefundBriefsOfBill(db, row.id) };
}

export async function readBill(db: Db, branchId: string, id: string): Promise<Bill | null> {
  const row = (await db.query<BillDb>({ name: 'mahir113-bill', text: `${BILL_SELECT} WHERE b.id = $1 AND b.branch_id = $2`, values: [id, branchId] })).rows[0];
  return row ? toBill(db, row) : null;
}

export async function readBillOfOrder(db: Db, orderId: string): Promise<Bill | null> {
  const row = (await db.query<BillDb>({ name: 'mahir113-bill-of-order', text: `${BILL_SELECT} WHERE b.order_id = $1`, values: [orderId] })).rows[0];
  return row ? toBill(db, row) : null;
}

interface OrderPrintDb extends TaxColumns {
  order_number: number; token_no: number | null; order_type: Receipt['order_type']; order_reference: string | null; table_name: string | null;
  /** Mahir 1.4 (5.4, D-8): a dine-in order's waiter name and covers. */
  waiter_name: string | null; covers: number | null;
  /** Mahir 1.5 (5.3, D-7): the order's bill remark. */
  bill_remark: string | null;
  customer_name: string | null; customer_phone: string | null; delivery_address: string | null; counter_name: string; taken_by_name: string; items_total: string;
  lines: ReceiptLine[]; printed_at: string;
  receipt_header: string | null; receipt_footer: string | null;
  /** POS-4 (6.2, 13.3): the delivery line and the order's hand-over (its rider and, when unpaid, the slip's figures). */
  delivery_area_name: string | null; delivery_area_name_ur: string | null; delivery_charge: string; delivery_charge_changed: boolean;
  handover: {
    rider_name: string; status: 'OUT' | 'SETTLED'; paid_before: boolean; subtotal: string | null; delivery_charge: string | null;
    tax_mode: TaxSetting['mode'] | null; tax_rate: string | null; tax_label: string | null; tax_amount: string | null; amount_due: string; digital_due: string | null; digital_tax_rate: string | null;
    cancelled_total: string; discount_total: string;
  } | null;
}

/** POS-5 (6.2): a receipt prints what was left of each line (at payment, or now); fully cancelled lines are left out. */
const leftLines = (lines: (ReceiptLine & { left: number })[]): ReceiptLine[] => lines.filter(line => line.left > 0).map(({ left, ...line }) => ({
  ...line, quantity: left,
  line_total: line.kind === 'ITEM' && left !== line.quantity
    ? money((paisa(line.unit_price) + line.addons.reduce((n, a) => n + paisa(a.unit_price), 0n)) * BigInt(left))
    : line.line_total,
}));

/** The order part of a receipt and the current bill settings (one statement); lines with what was left at `at` (null: now). */
async function readOrderPrint(db: Db, orderId: string, at: string | null = null): Promise<OrderPrintDb> {
  return (await db.query<OrderPrintDb>({
    name: 'mahir113-order-print',
    text: `SELECT o.order_number::int AS order_number, o.token_no, o.order_type, tb.name AS table_name, o.customer_name,
                  CASE WHEN pos_order_delivery_like(o.order_type) THEN o.customer_phone END AS customer_phone,
                  CASE WHEN pos_order_delivery_like(o.order_type) THEN o.delivery_address END AS delivery_address, o.order_reference,
                  w.name AS waiter_name, o.covers::int AS covers, o.bill_remark,
                  c.name AS counter_name, tu.display_name AS taken_by_name, o.items_total::text AS items_total,
                  COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.line_kind, 'quantity', l.quantity, 'name', l.item_name, 'name_ur', l.item_name_ur,
                              'size_name', l.size_name, 'size_name_ur', l.size_name_ur, 'part_label', l.part_label,
                              'addons', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', a.name, 'name_ur', a.name_ur, 'unit_price', a.unit_price::text)
                                                   ORDER BY a.sort_order, a.name) FROM pos_order_line_addon a WHERE a.line_id = l.id), '[]'::jsonb),
                              'unit_price', l.unit_price::text, 'line_total', l.line_total::text,
                              'left', l.quantity - (SELECT COALESCE(sum(cl.quantity), 0) FROM pos_cancellation_line cl
                                JOIN pos_cancellation c ON c.id = cl.cancellation_id
                                WHERE cl.line_id = l.id AND c.refund_id IS NULL AND ($2::timestamptz IS NULL OR c.created_at <= $2))) ORDER BY l.line_no)
                            FROM pos_order_line l WHERE l.order_id = o.id), '[]'::jsonb) AS lines,
                  ${ts('clock_timestamp()')} AS printed_at,
                  s.tax_mode, s.tax_rate::text AS tax_rate, s.tax_label, s.digital_tax_rate::text AS digital_tax_rate, s.receipt_header, s.receipt_footer,
                  a.name AS delivery_area_name, a.name_ur AS delivery_area_name_ur,
                  (CASE WHEN ${NOT_CANCELLED_WHOLE} THEN pos_order_delivery_charge(o.id) ELSE 0 END)::numeric(14,2)::text AS delivery_charge,
                  EXISTS (SELECT 1 FROM pos_delivery_charge_change dc WHERE dc.order_id = o.id) AS delivery_charge_changed,
                  (SELECT jsonb_build_object('rider_name', r.name, 'status', h.status, 'paid_before', h.paid_before, 'subtotal', h.subtotal::text,
                            'delivery_charge', h.delivery_charge::text, 'tax_mode', h.tax_mode, 'tax_rate', h.tax_rate::text, 'tax_label', h.tax_label,
                            'tax_amount', h.tax_amount::text, 'amount_due', h.amount_due::text, 'digital_due', h.digital_due::text, 'digital_tax_rate', h.digital_tax_rate::text, 'cancelled_total', h.cancelled_total::text,
                            'discount_total', h.discount_total::text)
                     FROM pos_rider_handover h JOIN pos_rider r ON r.id = h.rider_id WHERE h.order_id = o.id) AS handover
           FROM pos_order o
           JOIN pos_counter c ON c.id = o.pos_counter_id
           JOIN app_user tu ON tu.id = o.taken_by
           LEFT JOIN pos_table tb ON tb.id = o.pos_table_id
           LEFT JOIN pos_waiter w ON w.id = o.waiter_id
           LEFT JOIN pos_setting s ON s.branch_id = o.branch_id
           LEFT JOIN pos_delivery_area a ON a.id = o.delivery_area_id
           WHERE o.id = $1`,
    values: [orderId, at],
  })).rows[0]!;
}

/**
 * The receipt of a paid bill (10.2). A credit part shows the customer's
 * outstanding / advance AFTER this bill: the balance_after of the bill's own
 * CHARGE row, so a reprint or a replay shows the figures of that time
 * (re-review N-1), never today's balance.
 */
export async function billReceipt(db: Db, bill: Bill, options: { duplicate: boolean }): Promise<Receipt> {
  const print = await readOrderPrint(db, bill.order_id, bill.paid_at);
  const credit = bill.payments.find(p => p.method_kind === 'CREDIT');
  let creditBlock: Receipt['credit'] = null;
  if (credit) {
    const balanceAfter = (await db.query<{ balance_after: string }>({
      name: 'pos3-receipt-charge',
      text: `SELECT l.balance_after::text AS balance_after FROM pos_customer_ledger l JOIN pos_payment p ON p.id = l.payment_id
             WHERE p.bill_id = $1 AND p.method_kind = 'CREDIT'`,
      values: [bill.id],
    })).rows[0]!.balance_after;
    const split = splitBalance(balanceAfter);
    creditBlock = {
      customer_name: credit.customer!.name, customer_phone: credit.customer!.phone, outstanding_after: split.outstanding,
      advance_after: split.advance, approved_by_name: bill.approved_by_name,
    };
  }
  return {
    kind: 'RECEIPT', duplicate: options.duplicate, reprint_no: options.duplicate ? bill.reprint_count : null, printed_at: print.printed_at,
    header: print.receipt_header ?? null, footer: print.receipt_footer ?? null, bill_number: bill.bill_number,
    order_number: print.order_number, token_no: print.token_no, order_type: print.order_type, order_reference: print.order_reference,
    table_name: print.table_name, waiter_name: print.waiter_name, covers: print.covers, bill_remark: print.bill_remark,
    customer_name: print.customer_name, customer_phone: print.customer_phone, delivery_address: print.delivery_address,
    counter_name: bill.counter_name, cashier_name: bill.paid_by_name, taken_by_name: print.taken_by_name,
    lines: leftLines(print.lines as (ReceiptLine & { left: number })[]), cancelled_total: bill.cancelled_total, discounts: bill.discounts,
    subtotal: bill.subtotal, discount_total: bill.discount_total, tax: bill.tax, total: bill.total,
    payments: bill.payments.map((p: BillPayment) => ({
      method_name: p.method_name, method_kind: p.method_kind, amount: p.amount, reference: p.reference, tendered: p.tendered,
      change_due: p.change_due, customer_name: p.customer?.name ?? null, tax_group: p.tax_group,
    })),
    change_due: bill.change_due, paid_at: bill.paid_at, credit: creditBlock,
    delivery_charge: bill.delivery_charge, delivery_charge_changed: bill.delivery_charge_changed,
    delivery_area_name: print.delivery_area_name, delivery_area_name_ur: print.delivery_area_name_ur,
    rider_name: bill.rider_receipt_number !== null ? print.handover?.rider_name ?? null : null,
    rider_receipt_number: bill.rider_receipt_number,
    tax_lines: bill.tax_lines, bill_label: bill.bill_label, tax_invoice: bill.tax_invoice, digital_total: null, digital_rate: null,
  };
}

/**
 * The unpaid bill (6.6): computed with the CURRENT tax setting and the order's
 * delivery charge now, not recorded, "UNPAID BILL — NOT A RECEIPT". POS-4
 * (6.4, 13.2): an order OUT with a rider shows the slip's figures and the rider. One cancelled whole owes 0, delivery charge included.
 */
export async function unpaidReceipt(db: Db, orderId: string): Promise<Receipt> {
  const print = await readOrderPrint(db, orderId);
  const rates = taxRatesOf(print);
  const out = print.handover && print.handover.status === 'OUT' && !print.handover.paid_before ? print.handover : null;
  const now = await readOrderMoney(db, orderId);
  const figures = out
    ? { subtotal: out.subtotal!, delivery_charge: out.delivery_charge!, discount_total: out.discount_total, cancelled_total: out.cancelled_total,
      tax_amount: out.tax_amount!, total: out.amount_due }
    : computeBill(print.items_total, rates, print.delivery_charge, now.cancelled, now.discount);
  const tax = out
    ? (out.tax_mode ? { mode: out.tax_mode, rate: out.tax_rate!, label: out.tax_label!, amount: out.tax_amount! } : null)
    : (rates ? { mode: rates.mode, rate: rates.rate, label: rates.label, amount: figures.tax_amount } : null);
  const digital = out ? out.digital_due : digitalTotal(figures, rates);
  return {
    kind: 'UNPAID_BILL', duplicate: false, reprint_no: null, printed_at: print.printed_at, header: print.receipt_header ?? null,
    footer: print.receipt_footer ?? null, bill_number: null, order_number: print.order_number, token_no: print.token_no, order_type: print.order_type,
    order_reference: print.order_reference, table_name: print.table_name, waiter_name: print.waiter_name, covers: print.covers,
    bill_remark: print.bill_remark, customer_name: print.customer_name, customer_phone: print.customer_phone,
    delivery_address: print.delivery_address, counter_name: print.counter_name, cashier_name: null, taken_by_name: print.taken_by_name,
    lines: leftLines(print.lines as (ReceiptLine & { left: number })[]), cancelled_total: figures.cancelled_total,
    discounts: figures.discount_total === '0.00' ? [] : discountLines(await readDiscounts(db, orderId)),
    subtotal: figures.subtotal, discount_total: figures.discount_total,
    tax, total: figures.total, payments: [], change_due: '0.00',
    paid_at: null, credit: null,
    delivery_charge: figures.delivery_charge, delivery_charge_changed: print.delivery_charge_changed,
    delivery_area_name: print.delivery_area_name, delivery_area_name_ur: print.delivery_area_name_ur, rider_name: out?.rider_name ?? null,
    rider_receipt_number: null, tax_lines: unpaidTaxLines(tax, figures.total, digital !== null), bill_label: null, tax_invoice: null, digital_total: digital,
    digital_rate: digital === null ? null : out ? out.digital_tax_rate : rates!.digital_rate,
  };
}
