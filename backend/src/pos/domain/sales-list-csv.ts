import { csvFile, moment, num, text, type Cell } from '../../platform/text/csv.js';
import { ORDER_TYPES } from './order-types.js';
import { BILL_AMOUNTS, SALE_FIGURES, SALE_MONEY, type BillsReport, type SaleLine, type SaleReport } from './sales-list.js';

/** Mahir 8.2: the CSV files of the Sale report and Bill wise; every cell through platform/text/csv.ts. */
/** `tax_difference` and `bill_label` (Mahir 11.3) stand after the columns that were there before them. */
const CSV_MONEY = SALE_MONEY.filter(key => key !== 'tax_difference');
export const SALE_COLUMNS = ['line', 'counter', 'cashier', 'business_days', 'shifts', 'orders', ...SALE_FIGURES, 'average', 'sale_per_day', ...CSV_MONEY, 'not_paid_yet',
  ...ORDER_TYPES.map(type => `sale_${type.toLowerCase()}`), 'tax_difference'] as const;

export function saleReportCsv(report: SaleReport): string {
  const row = (x: SaleLine): Cell[] => [
    text(x.shift?.business_date ?? x.name ?? x.key), text(x.shift?.counter_name), text(x.shift?.cashier_name ?? x.name), num(x.days), num(x.shifts), num(x.orders),
    ...SALE_FIGURES.map(key => num(x[key])), num(x.average), num(x.sale_per_day), ...CSV_MONEY.map(key => num(x[key])), num(x.not_paid),
    ...ORDER_TYPES.map(type => num(x.by_type[type])), num(x.tax_difference),
  ];
  return csvFile(SALE_COLUMNS, [...report.lines, report.total].map(row));
}

export const BILL_COLUMNS = ['bill_number', 'business_date', 'paid_at', 'order_number', 'token', 'order_type', 'cashier', 'payment', ...BILL_AMOUNTS, 'bill_label'] as const;

export function billsCsv(report: BillsReport): string {
  const blank = text(null);
  return csvFile(BILL_COLUMNS, [
    ...report.rows.map(x => [num(x.bill_number), text(x.business_date), moment(x.paid_at), num(x.order_number), num(x.token_no), text(x.order_type), text(x.cashier_name),
      text(x.payments.length === 1 ? x.payments[0]!.name : x.payments.map(part => `${part.name} ${part.amount}`).join(' + ')), ...BILL_AMOUNTS.map(key => num(x[key])), text(x.bill_label)]),
    [text('TOTAL'), blank, blank, blank, blank, blank, blank, text(`${report.total.bills} bills`), ...BILL_AMOUNTS.map(key => num(report.total[key])), blank],
  ]);
}
