import { moment, num, text, type Cell } from '../../platform/text/csv.js';
import { file } from './item-sales-csv.js';
import { BAND_EDGES, LATE_NOTE, LIMITS_NOTE, MINUTES_NOTE, type DeliveryRow, type DepartmentRow, type TimingGroups, type TimingOrders, type TimingReport, type TimingSummary } from './order-times.js';

/**
 * Mahir 8.5: the CSV files of "Kitchen aur delivery ka waqt", one per view; every cell through platform/text/csv.ts.
 * Times are whole minutes. The last rows are the notes of the page. No customer name, phone or address (T-6).
 */
const blank = text(null);
const BAND_NAMES = [...BAND_EDGES.map((edge, index) => `${index === 0 ? 0 : BAND_EDGES[index - 1]! + 1}-${edge} min`), `over ${BAND_EDGES.at(-1)} min`];
/** The limits and the two lines of T-2, as rows `line, name, orders, of`. */
function headRows(report: TimingReport, width: number): Cell[][] {
  const row = (line: string, name: string, value: number | null, of: number | null = null) => [text(line), text(name), num(value), num(of), ...Array.from({ length: width - 4 }, () => blank)];
  return [
    row('LIMIT', 'kitchen_minutes', report.limits.kitchen_minutes), row('LIMIT', 'delivery_minutes', report.limits.delivery_minutes),
    row('NOT_READY', 'Tayyar nahi dabaya', report.not_ready.orders, report.not_ready.of), row('NOT_DELIVERED', 'Delivered nahi dabaya', report.not_delivered.orders, report.not_delivered.of),
  ];
}
const NOTES = [MINUTES_NOTE, LIMITS_NOTE, LATE_NOTE];

function summaryCsv(report: TimingSummary): string {
  const columns = ['line', 'name', 'orders', 'of', 'kitchen', 'wait', 'road', 'total', 'longest'];
  const rest = (count: number) => Array.from({ length: count }, () => blank);
  return file(columns, [
    ...report.by_type.map(x => [text('ORDER_TYPE'), text(x.order_type), num(x.orders), blank, num(x.kitchen), num(x.wait), num(x.road), num(x.total), num(x.longest)]),
    [text('TOTAL'), blank, num(report.total.orders), blank, num(report.total.kitchen), num(report.total.wait), num(report.total.road), blank, num(report.total.longest)],
    ...(['kitchen', 'door'] as const).flatMap(key => report.bands[key].map((orders, index) =>
      [text(key === 'kitchen' ? 'BAND_KITCHEN' : 'BAND_DELIVERY'), text(BAND_NAMES[index]), num(orders), num(key === 'kitchen' ? report.kitchen.orders : report.door.orders), ...rest(5)])),
    [text('KITCHEN_AVERAGE'), blank, num(report.kitchen.orders), blank, num(report.kitchen.average), ...rest(4)],
    [text('DELIVERY_AVERAGE'), blank, num(report.door.orders), blank, ...rest(3), num(report.door.average), num(report.door.longest)],
    [text('WITHIN_LIMIT'), blank, num(report.door.within), num(report.door.orders), ...rest(5)], [text('OVER_LIMIT'), blank, num(report.door.over), num(report.door.orders), ...rest(5)],
    ...headRows(report, columns.length),
  ], NOTES);
}

function groupsCsv(report: TimingGroups): string {
  const columns = ['line', 'name', 'orders', 'of', 'delivered', 'kitchen', 'wait', 'road', 'door', 'within_limit', 'within_percent', 'timed_tickets', 'average', 'longest', 'over_limit', 'over_percent'];
  const department = (line: string, x: DepartmentRow) =>
    [text(line), text(x.name), num(x.tickets), blank, blank, blank, blank, blank, blank, blank, blank, num(x.timed), num(x.average), num(x.longest), num(x.over), num(x.share)];
  const delivery = (line: string, x: DeliveryRow, rider: boolean) =>
    [text(line), text(x.name), num(x.orders), blank, num(x.delivered), rider ? blank : num(x.kitchen), rider ? blank : num(x.wait), num(x.road), num(x.door), num(x.within), num(x.share), blank, blank, blank, blank, blank];
  return file(columns, [
    ...report.departments.map(x => department('DEPARTMENT', x)), department('DEPARTMENT_TOTAL', report.departments_total),
    ...report.areas.map(x => delivery('AREA', x, false)), ...report.riders.map(x => delivery('RIDER', x, true)), delivery('DELIVERY_TOTAL', report.delivery_total, false),
    ...headRows(report, columns.length),
  ], NOTES);
}

function ordersCsv(report: TimingOrders): string {
  const columns = ['line', 'order_number', 'token', 'order_type', 'written_at', 'kitchen', 'wait', 'road', 'total', 'area', 'rider', 'late_department'];
  return file(columns, [
    ...report.rows.map(x => [text('ORDER'), num(x.order_number), num(x.token_no), text(x.order_type), moment(x.written_at), num(x.kitchen), num(x.wait), num(x.road), num(x.total),
      text(x.area), text(x.rider), text(x.late_department)]),
    [text('LISTED'), text(`${report.stage}: minutes reached (blank = this stage has no limit: nothing listed)`), num(report.over), num(report.listed), ...Array.from({ length: columns.length - 4 }, () => blank)],
    ...headRows(report, columns.length),
  ], NOTES);
}

export function timingCsv(report: TimingReport): string {
  return report.view === 'summary' ? summaryCsv(report) : report.view === 'groups' ? groupsCsv(report) : ordersCsv(report);
}
