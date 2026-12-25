import { csvFile, num, text, type Cell } from '../../platform/text/csv.js';
import { ADDON_NOTE, CATEGORY_NOTE, type CategoriesReport, type Departments, type Figures, type ItemsReport, type ReportColumn } from './item-sales.js';

/** Mahir 8.3: the CSV files of Item sale and Category and department; every cell through platform/text/csv.ts. */
const DEALS_NAME = 'Deals';
export const names = (list: Departments) => text(list.map(name => name ?? DEALS_NAME).join(', '));
const columnNames = (columns: readonly ReportColumn[]) =>
  [...columns.map(x => `quantity_${x.key.toLowerCase()}`), ...columns.map(x => `amount_${x.key.toLowerCase()}`)];
const columnCells = (x: Figures): Cell[] => [...x.quantities.map(num), ...x.amounts.map(num)];
const blank = text(null);
/** The rows, then the notes the screen has too, as wide as the header. */
export const file = (columns: readonly string[], rows: Cell[][], notes: readonly string[] = [CATEGORY_NOTE, ADDON_NOTE]) => csvFile(columns, [...rows,
  ...notes.map(note => [text('NOTE'), text(note), ...columns.slice(2).map(() => blank)])]);

/** `line` says what a row is: CATEGORY (a subtotal), ITEM, DEAL, ADDON, TOTAL or NOTE. */
export function itemsCsv(report: ItemsReport): string {
  const figures = (x: Figures, price: string | null): Cell[] => [num(x.quantity), num(x.quantity_share), num(price), num(x.amount), num(x.amount_share), ...columnCells(x)];
  return file(['line', 'category', 'item', 'size', 'department', 'quantity', 'quantity_percent', 'price', 'amount', 'amount_percent', ...columnNames(report.columns)], [
    ...report.groups.flatMap(group => [
      [text('CATEGORY'), text(group.name), blank, blank, names(group.departments), ...figures(group, null)],
      ...group.rows.map(row => [text(row.kind), text(group.name), text(row.name), text(row.size), names(row.departments), ...figures(row, row.price)]),
    ]),
    [text('TOTAL'), blank, blank, blank, blank, ...figures(report.total, null)],
  ]);
}

export function categoriesCsv(report: CategoriesReport): string {
  const figures = (x: Figures & { orders: number | null; per_order: string | null }): Cell[] =>
    [num(x.quantity), num(x.quantity_share), num(x.orders), num(x.per_order), num(x.amount), num(x.amount_share), ...columnCells(x)];
  return file(['line', 'name', 'department', 'quantity', 'quantity_percent', 'orders', 'per_order', 'amount', 'amount_percent', ...columnNames(report.columns)], [
    ...report.categories.map(row => [text('CATEGORY'), text(row.name), names(row.departments), ...figures(row)]),
    ...report.departments.map(row => [text('DEPARTMENT'), text(row.name ?? DEALS_NAME), blank, ...figures(row)]),
    [text('TOTAL'), blank, blank, ...figures(report.total)],
  ]);
}
