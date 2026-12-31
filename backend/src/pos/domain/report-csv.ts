import type { ReportSection } from './approval-schemas.js';
import type { PosOrderListRow } from './order-types.js';
import type { DayReport } from './report-types.js';
import { csvFile, karachiDateTime, moment, num, text, type Cell } from '../../platform/text/csv.js';

/**
 * CSV export of the day report (docs/engineering/pos-5-contract.md 6.11;
 * Security review M-2, MINOR-6): one function for every cell.
 * 1. A text cell whose first visible character (after any LRM, RLM, ZWNJ, ZWJ)
 *    is = + - @ TAB CR or the full-width ＝ ＋ － ＠ gets a leading ' (no
 *    spreadsheet runs it as a formula).
 * 2. A field with , " CR or LF is quoted, inner quotes doubled (RFC 4180);
 *    rule 1 first, then rule 2.
 * 3. Money and number cells are plain numbers, never prefixed or quoted.
 * 4. Customer names only with customer.view ("Credit customer" otherwise);
 *    never a phone number or an address.
 * 5. Each section's columns are fixed here (a test lists them); no HTML.
 * UTF-8 with BOM, comma, CRLF, a header row. Rules 1 – 3 and the file shape
 * live in platform/text/csv.ts (moved by Mahir 5.5, shared with Inventory).
 */
/** The fixed columns of every section (rule 5). */
export const CSV_COLUMNS: Readonly<Record<ReportSection, readonly string[]>> = {
  sales: ['group', 'key', 'name', 'orders', 'orders_cancelled', 'orders_open', 'gross_items', 'cancelled', 'discounts', 'delivery_charges', 'tax',
    'sales_total', 'with_rider_unpaid', 'written_off', 'due_unpaid'],
  payments: ['section', 'name', 'kind', 'received', 'refunded', 'net', 'count', 'from_riders'],
  shifts: ['counter', 'cashier', 'status', 'opening_float', 'cash_sales', 'cash_collections', 'cash_in', 'cash_out', 'rider_change_out',
    'rider_change_back', 'rider_debt_received', 'cash_refunds', 'expected_cash', 'counted_cash', 'difference', 'close_note', 'closed_by',
    'reviewed_by', 'reviewed_at', 'review_note',
    /* Mahir 1.10 (mahir-1.10-top-bar-contract.md 6.4): appended after the existing last column. */
    'cash_out_expense', 'cash_out_handover', 'cash_out_other', 'expense_corrections'],
  actions: ['action', 'number', 'order_number', 'what', 'amount', 'reason', 'requested_by', 'approved_by', 'status', 'at', 'after_unpaid_bill_printed'],
  items: ['item', 'size', 'kind', 'sold', 'cancelled', 'net_quantity', 'net_value'],
  outstanding: ['section', 'name', 'orders_out', 'orders_due', 'change_out', 'total', 'debt', 'charged', 'collected', 'reversed'],
};

/** One section of the report as CSV text (BOM, header, CRLF). */
export function reportCsv(report: DayReport, section: ReportSection, seesCustomers: boolean): string {
  const rows: Cell[][] = [];
  if (section === 'sales') {
    const sales = (group: string, key: string, name: string, x: DayReport['sales']['total']) => rows.push([
      text(group), text(key), text(name), num(x.orders), num(x.orders_cancelled), num(x.orders_open), num(x.gross_items), num(x.cancelled), num(x.discounts),
      num(x.delivery_charges), num(x.tax), num(x.sales_total), num(x.with_rider_unpaid), num(x.written_off), num(x.due_unpaid)]);
    sales('TOTAL', '', 'All', report.sales.total);
    for (const x of report.sales.by_counter) sales('POS', x.counter_id, x.counter_name, x);
    for (const x of report.sales.by_cashier) sales('CASHIER', x.user_id, x.name, x);
    for (const x of report.sales.by_order_type) sales('ORDER_TYPE', x.order_type, x.order_type, x);
    rows.push([text('REFUNDS_TODAY'), text(''), text('Refunds made today'), num(null), num(null), num(null), num(null), num(null), num(null), num(null), num(null),
      num(report.sales.refunds_today), num(null), num(null)]);
    rows.push([text('SALES_LESS_REFUNDS'), text(''), text('Sales less refunds'), num(null), num(null), num(null), num(null), num(null), num(null), num(null),
      num(null), num(report.sales.sales_less_refunds), num(null), num(null)]);
  } else if (section === 'payments') {
    for (const x of report.money.by_method) rows.push([text('METHOD'), text(x.method_name), text(x.kind), num(x.received), num(x.refunded), num(x.net), num(x.parts), num(x.from_riders)]);
    for (const x of report.money.refunded_as_cash) rows.push([text('REFUNDED_AS_CASH'), text(x.method_name), text(x.kind), num(null), num(x.amount), num(null), num(x.count), num(null)]);
    for (const x of report.money.collections) rows.push([text('COLLECTION'), text(x.method_name), text(x.kind), num(x.amount), num(null), num(x.amount), num(x.count), num(null)]);
    for (const x of report.money.rider_debt_received) rows.push([text('RIDER_DEBT'), text(x.name), text('CASH'), num(x.amount), num(null), num(x.amount), num(x.count), num(null)]);
    rows.push([text('TAX_COLLECTED'), text(''), text(''), num(report.money.tax_collected), num(null), num(null), num(null), num(null)]);
    // Mahir 11.3: per rate; no row without tax.
    for (const x of report.money.tax_by_rate) {
      const [rate, group] = [text(`${x.rate} %`), text(x.tax_group === null ? '' : `${x.tax_group}_RATE`)];
      rows.push([text('SALE_BEFORE_TAX'), rate, group, num(x.sale_before_tax), num(null), num(null), num(null), num(null)]);
      rows.push([text('TAX'), rate, group, num(x.tax), num(null), num(null), num(null), num(null)]);
    }
  } else if (section === 'shifts') {
    for (const x of report.money.shifts) {
      rows.push([text(x.counter_name), text(x.cashier_name), text(x.status), num(x.opening_float), num(x.cash_sales), num(x.cash_collections), num(x.cash_in),
        num(x.cash_out), num(x.rider_change_out), num(x.rider_change_back), num(x.rider_debt_received), num(x.cash_refunds), num(x.expected_cash),
        num(x.counted_cash), num(x.difference), text(x.close_note), text(x.closed_by_name), text(x.reviewed_by_name), moment(x.reviewed_at), text(x.review_note),
        num(x.cash_out_expense), num(x.cash_out_handover), num(x.cash_out_other), num(x.expense_corrections)]);
    }
  } else if (section === 'actions') {
    const a = report.actions;
    const flag = (p: { printed_at: string; total: string } | null) => text(p ? `${karachiDateTime(p.printed_at)} ${p.total}` : null);
    for (const d of a.discounts) {
      rows.push([text('DISCOUNT'), num(null), num(d.order_number), text(`${d.line_label ?? 'Order'} ${d.kind === 'PERCENT' ? `${d.value} %` : d.value}`), num(d.counted_amount),
        text(d.reason), text(d.requested_by_name), text(d.approved_by_name), text(d.status), moment(d.created_at), flag(d.unpaid_bill_printed)]);
    }
    for (const c of a.cancellations) {
      rows.push([text('CANCELLATION'), num(c.refund_number), num(c.order_number), text(c.lines.filter(l => l.kind !== 'DEAL_PART').map(l => `${l.label} (${l.stage})`).join('; ')),
        num(c.amount), text(c.reason), text(c.requested_by_name), text(c.approved_by_name), text(c.scope), moment(c.created_at), flag(c.unpaid_bill_printed)]);
    }
    for (const c of a.delivery_charge_changes) {
      rows.push([text('DELIVERY_CHARGE'), num(null), num(c.order_number), text(`${c.area_name} ${c.old_charge} -> ${c.new_charge}`), num(c.new_charge),
        text(c.reason), text(c.changed_by_name), text(null), text(null), moment(c.changed_at), flag(c.unpaid_bill_printed)]);
    }
    for (const r of a.refunds) {
      rows.push([text('REFUND'), num(r.refund_number), num(r.order_number), text(r.parts.map(p => `${p.method_name}${p.payout_kind !== p.method_kind ? ' -> cash' : ''} ${p.amount}`).join('; ')),
        num(r.amount), text(r.reason), text(r.refunded_by_name), text(r.approved_by_name), text(null), moment(r.created_at), text(null)]);
    }
    for (const s of a.spares) {
      rows.push([text('SPARE'), num(null), num(s.order_number), text(`${s.quantity} × ${s.item_name} ${s.size_name}`), num(null), text(s.close_reason),
        text(null), text(s.closed_by_name), text(s.status), moment(s.created_at), text(null)]);
    }
    for (const w of a.rider_writeoffs) {
      rows.push([text('RIDER_WRITEOFF'), num(w.writeoff_number), num(null), text(w.rider.name), num(w.total), text(w.reason), text(w.written_by_name), text(null),
        text(w.before_due_confirmed ? 'BEFORE_DUE' : null), moment(w.created_at), text(null)]);
    }
    // POS-6 (7.4) "Department links and moves": in the actions section, its fixed columns (what = the change, requested_by = who).
    const links = report.stock_links;
    for (const x of links.first_links) {
      rows.push([text('DEPARTMENT_FIRST_LINK'), num(null), num(null), text(`${x.department_name}: ${x.location_name}`), num(null), text(null), text(x.by_name),
        text(null), text(null), moment(x.at), text(null)]);
    }
    for (const x of links.link_changes) {
      rows.push([text('DEPARTMENT_LINK_CHANGE'), num(null), num(null), text(`${x.department_name}: ${x.from_location_name ?? 'none'} -> ${x.to_location_name ?? 'none'}`),
        num(null), text(null), text(x.by_name), text(null), text(null), moment(x.at), text(null)]);
    }
    for (const x of links.item_moves) {
      rows.push([text('ITEM_DEPARTMENT_MOVE'), num(null), num(null), text(`${x.item_name}: ${x.from_department_name} -> ${x.to_department_name}`), num(null),
        text(null), text(x.by_name), text(null), text(null), moment(x.at), text(null)]);
    }
    for (const r of a.approvals) {
      rows.push([text(`APPROVAL_${r.kind}`), num(r.request_number), num(r.order_number), text(r.decision_note), num(r.amount), text(r.reason), text(r.requested_by_name),
        text(r.decided_by_name), text(r.status), moment(r.created_at), text(null)]);
    }
  } else if (section === 'items') {
    for (const x of report.items.lines) {
      rows.push([text(x.item_name), text(x.size_name), text(x.kind), num(x.sold), num(x.cancelled), num(x.net_quantity), num(x.kind === 'DEAL_PART' ? null : x.net_value)]);
    }
  } else {
    for (const x of report.outstanding.riders) {
      rows.push([text('RIDER'), text(x.name), num(x.orders_out), num(x.orders_due), num(x.change_out), num(x.total), num(x.debt), num(null), num(null), num(null)]);
    }
    const c = report.outstanding.credit;
    rows.push([text('CREDIT_OUTSTANDING'), text(`${c.customers_owing} customers`), num(null), num(null), num(null), num(c.outstanding), num(null), num(null), num(null), num(null)]);
    rows.push([text('CREDIT_ADVANCE'), text(`${c.customers_advance} customers`), num(null), num(null), num(null), num(c.advance), num(null), num(null), num(null), num(null)]);
    for (const x of seesCustomers ? c.today : []) {
      rows.push([text('CREDIT_TODAY'), text(x.name), num(null), num(null), num(null), num(null), num(null), num(x.charged), num(x.collected), num(x.reversed)]);
    }
  }
  return csvFile(CSV_COLUMNS[section], rows);
}

/**
 * Mahir parity 2.3 (docs/engineering/mahir-2-order-lists-contract.md 4): the Done-orders export, the same cell rules
 * (1 – 3) and file shape; rule 4: the customer name only with customer.view, never a phone or an address; the rider
 * name only with pos.rider.view (as the list row).
 */
export const ORDER_CSV_COLUMNS: readonly string[] = ['order_number', 'bill_number', 'token', 'order_type', 'reference', 'kitchen_status', 'payment_state',
  'order_time', 'paid_time', 'counter', 'table', 'waiter', 'covers', 'customer', 'placed_by', 'received_by', 'payment_methods', 'rider', 'area',
  'subtotal', 'cancelled', 'discount', 'tax', 'delivery_charge', 'grand_total', 'paid', 'due', 'bill_label'];

export function ordersCsv(rows: readonly PosOrderListRow[], seesCustomers: boolean): string {
  return csvFile(ORDER_CSV_COLUMNS, rows.map(x => [
    num(x.order_number), num(x.bill_number), num(x.token_no), text(x.order_type), text(x.order_reference), text(x.kitchen_status), text(x.payment_state),
    moment(x.created_at), moment(x.paid_at), text(x.counter_name), text(x.table_name), text(x.waiter_name), num(x.covers),
    text(seesCustomers ? x.customer_name : null), text(x.placed_by_name), text(x.received_by_name), text(x.payment_methods.join('; ')), text(x.rider_name),
    text(x.area_name), num(x.subtotal), num(x.cancelled_total), num(x.discount_total), num(x.tax_amount), num(x.delivery_charge), num(x.grand_total),
    num(x.paid), num(x.due), text(x.bill_label)]));
}
