import { num, text, type Cell } from '../../platform/text/csv.js';
import { file } from './item-sales-csv.js';
import { WAITER_NOTE, type WaiterFigures, type WaitersReport } from './waiter-sales.js';

/** Mahir 8.5: the CSV of the Waiter report; every cell through platform/text/csv.ts. `line`: WAITER, NO_WAITER, TOTAL or NOTE. */
export function waitersCsv(report: WaitersReport): string {
  const cells = (x: WaiterFigures): Cell[] => [num(x.orders), num(x.guests), num(x.sale), num(x.share), num(x.per_order), num(x.per_guest), num(x.discounts), num(x.cancelled)];
  return file(['line', 'waiter', 'orders', 'guests', 'sale', 'sale_percent', 'per_order', 'per_guest', 'discount', 'cancelled_items'], [
    ...report.rows.map(x => [text(x.waiter_id === null ? 'NO_WAITER' : 'WAITER'), text(x.name), ...cells(x)]), [text('TOTAL'), text(null), ...cells(report.total)],
  ], [WAITER_NOTE]);
}
