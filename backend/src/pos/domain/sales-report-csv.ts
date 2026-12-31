import { csvFile, moment, num, text, type Cell } from '../../platform/text/csv.js';
import { CASH_IN_PARTS, CASH_OUT_PARTS, CASH_PARTS, PACK_ROWS, type PackFigures, type PackReport, type RegistersReport, type ZReport, type ZSales } from './sales-report.js';

/** Mahir 8.1: the CSV files of the three sales reports; every cell through platform/text/csv.ts. */
export const Z_COLUMNS = ['section', 'name', 'count', 'items', 'discounts', 'delivery_charges', 'tax', 'amount', 'percent', 'average'] as const;

export function zReportCsv(report: ZReport): string {
  const rows: Cell[][] = [];
  const row = (section: string, name: string, count: number | null, amount: string | null, percent: string | null = null) =>
    rows.push([text(section), text(name), num(count), num(null), num(null), num(null), num(null), num(amount), num(percent), num(null)]);
  const sales = (name: string, x: ZSales) => rows.push([text('ORDER_TYPE'), text(name), num(x.orders), num(x.items), num(x.discounts),
    num(x.delivery_charges), num(x.tax), num(x.sale), num(x.share), num(x.average)]);
  for (const x of report.by_order_type) sales(x.order_type, x);
  sales('TOTAL', report.total);
  row('SALE', 'ITEMS_SENT', null, report.total.items_sent);
  row('SALE', 'CANCELLED', null, report.total.cancelled);
  row('SALE', 'REFUNDS', null, report.refunds);
  for (const x of report.payments) row('PAYMENT', x.name ?? x.kind, x.count, x.amount);
  row('PAYMENT', 'TOTAL_SALE', report.total.orders, report.total.sale);
  if (report.not_paid) row('NOT_PAID_YET', 'NOT_IN_SALE', report.not_paid.orders, report.not_paid.amount);
  for (const key of CASH_IN_PARTS) row('CASH_IN', key.toUpperCase(), null, report.cash[key]);
  for (const key of CASH_OUT_PARTS) row('CASH_OUT', key.toUpperCase(), null, report.cash[key]);
  for (const x of report.cash.expenses_by_head) row('EXPENSE', x.head_name, null, x.net);
  row('CASH', 'EXPECTED', null, report.cash.expected);
  row('CASH', 'COUNTED', null, report.cash.counted);
  row('CASH', 'DIFFERENCE', null, report.cash.difference);
  for (const key of ['whole', 'part', 'total'] as const) {
    const x = report.cancelled[key];
    row('CANCELLED', `${key.toUpperCase()}_MADE`, null, x.made);
    row('CANCELLED', `${key.toUpperCase()}_NOT_MADE`, null, x.not_made);
    row('CANCELLED', key.toUpperCase(), x.orders, x.total);
  }
  for (const x of report.departments) row('DEPARTMENT', x.name ?? 'DEALS', x.quantity, x.amount, x.share);
  row('DEPARTMENT', 'TOTAL', report.departments_total.quantity, report.departments_total.amount);
  return csvFile(Z_COLUMNS, rows);
}

export const REGISTER_COLUMNS = ['business_date', 'counter', 'cashier', 'status', 'opened_at', 'closed_at', 'closed_by', 'sale_cash', 'sale_card', 'sale_credit',
  'sale', ...CASH_PARTS, 'counted', 'difference', 'close_note', 'reviewed_by', 'review_note'] as const;

export function registersCsv(report: RegistersReport): string {
  const t = report.totals;
  return csvFile(REGISTER_COLUMNS, [
    ...report.rows.map(x => [text(x.business_date), text(x.counter_name), text(x.cashier_name), text(x.status), moment(x.opened_at), moment(x.closed_at),
      text(x.closed_by_name), num(x.sale_cash), num(x.sale_card), num(x.sale_credit), num(x.sale), ...CASH_PARTS.map(key => num(x[key])),
      num(x.counted), num(x.difference), text(x.close_note), text(x.reviewed_by_name), text(x.review_note)]),
    [text('TOTAL'), text(null), text(null), text(null), text(null), text(null), text(null), num(t.sale_cash), num(t.sale_card), num(t.sale_credit), num(t.sale),
      ...CASH_PARTS.map(key => num(t[key])), num(t.counted), num(t.difference), text(null), text(null), text(null)],
  ]);
}

export const PACK_COLUMNS = ['section', 'figure', 'day', 'week_before', 'week_change_percent', 'month_before', 'month_change_percent', 'month_to_date',
  'per_day', 'last_year', 'last_year_change_percent'] as const;

export function packCsv(report: PackReport): string {
  const of = (x: PackFigures | null, key: PackReport['changes'][number]['key']) =>
    (x === null ? null : key === 'sale' ? x.sale : key === 'average' ? x.average : key === 'orders' ? x.orders : x.by_type[key]);
  const label = (key: string) => (key === 'sale' ? 'SALE' : key === 'average' ? 'AVERAGE_BILL' : key === 'orders' ? 'ORDERS' : key);
  const blank = num(null);
  const rows: Cell[][] = [[text('DATE'), text(null), text(report.date), text(report.week_date), blank, text(report.month_date), blank,
    text(`${report.month_to_date.from} ${report.month_to_date.to}`), blank, text(report.last_year?.date), blank]];
  for (const key of PACK_ROWS) {
    const c = report.changes.find(x => x.key === key)!;
    rows.push([text('DAY'), text(label(key)), num(of(report.day, key)), num(of(report.week, key)), num(c.week), num(of(report.month, key)), num(c.month),
      blank, blank, blank, blank]);
  }
  const m = report.month_to_date;
  const month = (name: string, total: string | number | null, perDay: string | null) =>
    rows.push([text('MONTH_TO_DATE'), text(name), blank, blank, blank, blank, blank, num(total), num(perDay), blank, blank]);
  for (const x of m.by_type) month(x.order_type, x.orders, x.per_day);
  month('ORDERS', m.orders, m.orders_per_day);
  month('SALE', m.sale, m.sale_per_day);
  month('AVERAGE_BILL', m.average, null);
  month('BUSINESS_DAYS', m.days, null);
  if (report.last_year) {
    for (const [section, x] of [['LAST_YEAR_DAY', report.last_year.day], ['LAST_YEAR_MONTH_TO_DATE', report.last_year.month_to_date]] as const) {
      const old = (name: string, value: string | number, percent: string | null) =>
        rows.push([text(section), text(name), blank, blank, blank, blank, blank, blank, blank, num(value), num(percent)]);
      old('SALE', x.sale, x.sale_change);
      old('ORDERS', x.orders, x.orders_change);
    }
  }
  return csvFile(PACK_COLUMNS, rows);
}
