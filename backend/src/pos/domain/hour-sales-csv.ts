import { num, text, type Cell } from '../../platform/text/csv.js';
import { HOUR_NOTE, hourText, type Compared, type HourFigures, type HourItems, type HourSale, type HoursReport, type HourUsual, type UsualRow } from './hour-sales.js';
import { ADDON_NOTE, CATEGORY_NOTE, type Figures } from './item-sales.js';
import { file, names } from './item-sales-csv.js';

/** Mahir 8.4: the CSV files of the sale by hour, one per view; every cell through platform/text/csv.ts. The last rows are the notes of the page. */
const blank = text(null);

function saleCsv(report: HourSale): string {
  const byDay = report.view === 'day';
  const cells = (x: HourFigures): Cell[] => [...x.amounts.map(num), num(x.sale), num(x.share), num(x.orders), num(x.average), ...(byDay ? [num(x.per_day)] : [])];
  return file(['hour', ...report.columns.map(x => `sale_${x.key.toLowerCase()}`), 'sale', 'sale_percent', 'orders', 'average', ...(byDay ? ['per_day'] : [])], [
    ...report.rows.map(row => [text(hourText(row.hour)), ...cells(row)]), [text('TOTAL'), ...cells(report.total)],
  ], [HOUR_NOTE]);
}

function usualCsv(report: HourUsual): string {
  const cells = (x: Compared): Cell[] => [num(x.orders), num(x.usual_orders), num(x.sale), num(x.usual_sale), num(x.difference), num(x.change)];
  const soFar = (x: UsualRow): Cell[] => [num(x.so_far), num(x.usual_so_far), num(x.so_far_change)];
  const dates = report.usual_dates;
  return file(['hour', 'orders', 'usual_orders', 'sale', 'usual_sale', 'difference', 'difference_percent', 'so_far', 'usual_so_far', 'so_far_percent'], [
    ...report.rows.map(row => [text(hourText(row.hour)), ...cells(row), ...soFar(row)]), [text('TOTAL'), ...cells(report.total), blank, blank, blank],
  ], [
    dates.length > 0 ? `Aam din = pichle 4 hafton ke isi din ka ausat, ${dates.length} din: ${dates.join(', ')}` : 'Pichle 4 hafton mein yeh din khula nahi tha: aam din ka hisaab nahi',
    ...(report.open ? ['Din abhi chal raha hai: so_far_percent dekhein, poore din ka total nahi. Chalta ghanta aam din mein poora gina gaya hai. Jo orders abhi paid nahi, woh shamil nahi'] : []), HOUR_NOTE,
  ]);
}

function itemsCsv(report: HourItems): string {
  const byQuantity = report.measure === 'quantity';
  const cells = (x: Figures): Cell[] => [...(byQuantity ? x.quantities : x.amounts).map(num), num(x.quantity), num(x.amount)];
  return file(['line', 'name', 'category', 'department', ...report.hours.map(hour => `${report.measure} ${hourText(hour)}`), 'quantity', 'amount'], [
    ...report.rows.map(row => [text(row.kind), text(row.name), text(row.category_name), names(row.departments), ...cells(row)]),
    [text('TOTAL'), blank, blank, blank, ...cells(report.total)],
  ], [HOUR_NOTE, CATEGORY_NOTE, ADDON_NOTE]);
}

export function hoursCsv(report: HoursReport): string {
  if (report.view === 'usual') return usualCsv(report);
  return 'hours' in report ? itemsCsv(report) : saleCsv(report);
}
