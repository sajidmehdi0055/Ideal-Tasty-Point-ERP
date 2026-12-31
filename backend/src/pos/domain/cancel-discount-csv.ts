import { moment, num, text, type Cell } from '../../platform/text/csv.js';
import {
  CANCEL_NOTE, DISCOUNT_NOTE, DRAFT_NOTE, ORDERS_NOTE, SALE_TOTAL_NOTE, SELF, type CancellationsReport, type CancelItems, type CancelSummary, type DeletedDrafts, type DiscountOrders,
  type DiscountsReport, type DiscountsSummary, type GroupRow, type Totals,
} from './cancel-discount.js';
import { file } from './item-sales-csv.js';

/**
 * Mahir 8.6: the CSV files of "Cancellations" and "Discounts", one per view; every cell through platform/text/csv.ts.
 * `line` says what a row is. A list is the whole list, not one page. No customer name, phone, address or remark (P-1).
 */
const blank = text(null);
const blanks = (count: number): Cell[] => Array.from({ length: count }, () => blank);
const KHUD = 'Khud';
const approver = (name: string | null) => text(name ?? KHUD);
const yesNo = (value: boolean) => text(value ? 'yes' : 'no');

/** The tables of a summary, one under the other, then the total. */
function groups(tables: readonly (readonly [string, readonly GroupRow[]])[], total: Totals): Cell[][] {
  const cells = (x: Totals): Cell[] => [num(x.orders), num(x.count), num(x.amount), num(x.share), num(x.per_order)];
  return [...tables.flatMap(([line, rows]) => rows.map(x => [text(line), text(x.name ?? (x.key === SELF ? KHUD : x.key)), ...cells(x)])), [text('TOTAL'), blank, ...cells(total)]];
}
const pendingRow = (report: CancelSummary | CancelItems, cells: (orders: number, amount: string) => Cell[]): Cell[][] =>
  (report.pending === null ? [] : [cells(report.pending.orders, report.pending.amount)]);

function cancelSummaryCsv(report: CancelSummary): string {
  const figure = (line: string, name: string | null, orders: number | null, amount: string | null, share: string | null = null) => [text(line), text(name), num(orders), blank, num(amount), num(share), blank];
  return file(['line', 'name', 'orders', 'items', 'amount', 'percent', 'per_order'], [
    ...groups([['PERSON', report.by_person], ['REASON', report.by_reason], ['MADE', report.by_made], ['ORDER_TYPE', report.by_type]], report.total),
    figure('WHOLE_ORDERS', null, report.whole_orders, null), figure('PART_ORDERS', null, report.part_orders, null),
    figure('ORDERS_WRITTEN', null, report.written_orders, null, report.written_share),
    figure('AFTER_DAY_CLOSED', report.late.dates.join(' ') || null, report.late.orders, report.late.amount),
    ...pendingRow(report, (orders, amount) => figure('NEXT_DAY', null, orders, amount)),
  ], [CANCEL_NOTE, ORDERS_NOTE]);
}

function cancelItemsCsv(report: CancelItems): string {
  const columns = ['line', 'cancelled_at', 'order_number', 'token', 'order_type', 'cancelled', 'item', 'size', 'quantity', 'amount', 'made', 'by', 'approved_by', 'reason', 'minutes_after_order',
    'after_day_closed', 'refunded'];
  return file(columns, [
    ...report.rows.map(x => [text('ITEM'), moment(x.cancelled_at), num(x.order_number), num(x.token_no), text(x.order_type), text(x.whole ? 'ORDER' : 'ITEM'), text(x.item), text(x.size), num(x.quantity),
      num(x.amount), yesNo(x.made), text(x.by), approver(x.approved_by), text(x.reason), num(x.minutes), yesNo(x.late), yesNo(x.refunded)]),
    [text('TOTAL'), ...blanks(7), num(report.total.items), num(report.total.amount), ...blanks(7)],
    ...pendingRow(report, (_orders, amount) => [text('NEXT_DAY'), ...blanks(8), num(amount), ...blanks(7)]),
  ], [CANCEL_NOTE]);
}

function draftsCsv(report: DeletedDrafts): string {
  const columns = ['line', 'deleted_at', 'counter', 'order_type', 'table', 'items', 'amount', 'held_by', 'deleted_by', 'other_person', 'minutes_held'];
  return file(columns, [
    ...report.rows.map(x => [text('DRAFT'), moment(x.deleted_at), text(x.counter), text(x.order_type), text(x.table),
      text(x.items.map(item => `${item.quantity} × ${item.name}${item.size ? ` · ${item.size}` : ''}`).join(', ')), num(x.amount), text(x.held_by), text(x.deleted_by), yesNo(x.other_person), num(x.minutes)]),
    [text('TOTAL'), ...blanks(5), num(report.total.amount), ...blanks(4)],
  ], [DRAFT_NOTE]);
}

export function cancellationsCsv(report: CancellationsReport): string {
  return report.view === 'summary' ? cancelSummaryCsv(report) : report.view === 'items' ? cancelItemsCsv(report) : draftsCsv(report);
}

const discountNote = (report: DiscountsReport) => (report.is_sale_total ? `${SALE_TOTAL_NOTE} ${DISCOUNT_NOTE}` : DISCOUNT_NOTE);

function discountSummaryCsv(report: DiscountsSummary): string {
  return file(['line', 'name', 'orders', 'discounts', 'amount', 'percent', 'per_order'], [
    ...groups([['GIVEN_BY', report.by_giver], ['APPROVED_BY', report.by_approver], ['REASON', report.by_reason], ['ORDER_TYPE', report.by_type], ['DAY', report.by_day]], report.total),
    [text('SALE_BEFORE_DISCOUNT'), blank, blank, blank, num(report.sale_items), num(report.sale_share), blank],
    [text('FREE_ORDERS'), blank, num(report.free.orders), blank, num(report.free.amount), blank, blank],
  ], [discountNote(report), ORDERS_NOTE]);
}

function discountOrdersCsv(report: DiscountOrders): string {
  const columns = ['line', 'given_at', 'order_number', 'token', 'order_type', 'on', 'item', 'size', 'base', 'kind', 'value', 'amount', 'free_order', 'by', 'approved_by', 'reason'];
  return file(columns, [
    ...report.rows.map(x => [text('DISCOUNT'), moment(x.given_at), num(x.order_number), num(x.token_no), text(x.order_type), text(x.item === null ? 'ORDER' : 'ITEM'), text(x.item), text(x.size),
      num(x.base), text(x.kind), num(x.value), num(x.amount), yesNo(x.free), text(x.by), approver(x.approved_by), text(x.reason)]),
    [text('TOTAL'), ...blanks(10), num(report.total.amount), ...blanks(4)],
  ], [discountNote(report)]);
}

export function discountsCsv(report: DiscountsReport): string {
  return report.view === 'summary' ? discountSummaryCsv(report) : discountOrdersCsv(report);
}
