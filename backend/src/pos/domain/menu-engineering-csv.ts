import { num, text, type Cell } from '../../platform/text/csv.js';
import { file } from './item-sales-csv.js';
import { CATEGORY_NOTE } from './item-sales.js';
import { COST_NOTE, GROUP_NAMES, RULE_NOTE, taxNote, type MenuEngineeringReport, type MenuRow } from './menu-engineering.js';

/**
 * Mahir 8.7: the CSV file of "Menu engineering": the whole list of the filters, its total, then the add-ons and the notes.
 * `line` says what a row is: ITEM, DEAL, TOTAL (the rows with a known cost), APART (the listed rows without one),
 * ADDON or NOTE; TOTAL + APART + ADDON = Item sale's total (M-4), less the bills' tax, which the first note then says (T-6). Every cell through platform/text/csv.ts.
 */
const blank = text(null);
const COLUMNS = ['line', 'category', 'item', 'size', 'quantity', 'price', 'cost', 'cost_percent', 'profit_each', 'amount', 'profit', 'profit_percent', 'group', 'group_before'];
const STATE_NAMES = { KNOWN: null, NO_RECIPE: 'Recipe nahi', NO_RATE: 'Rate nahi', NOTHING_LEFT: 'Sab cancel' } as const;
const before = (group: MenuRow['previous_group']) => text(group === null ? null : group === 'NEW' ? 'Naya item' : group === 'NOT_SOLD' ? 'Nahi bika' : GROUP_NAMES[group]);

export function menuEngineeringCsv(report: MenuEngineeringReport): string {
  const { totals, apart, addons, rows } = report;
  const tax = taxNote(report);
  /** The add-ons are of the whole report: only in the file of the whole report. */
  const everything = report.category_id === null && report.group === null;
  return file(COLUMNS, [
    ...rows.map((x): Cell[] => [text(x.kind), text(x.category), text(x.name), text(x.size), num(x.quantity), num(x.price), num(x.cost), num(x.cost_pct), num(x.profit_each), num(x.sale), num(x.profit),
      num(x.share), text(x.group === null ? STATE_NAMES[x.state] : GROUP_NAMES[x.group]), before(x.previous_group)]),
    [text('TOTAL'), blank, blank, blank, num(totals.quantity), blank, blank, num(totals.cost_pct), num(totals.profit_each), num(totals.sale), num(totals.profit), num(totals.share), blank, blank],
    ...(apart.items === 0 ? [] : [[text('APART'), blank, text(`${apart.items} ${apart.items === 1 ? 'item' : 'items'}, lagat maloom nahi`), blank,
      num(rows.reduce((sum, x) => sum + (x.group === null ? x.quantity : 0), 0)), blank, blank, blank, blank, num(apart.sale), blank, blank, blank, blank] satisfies Cell[]]),
    ...(everything ? addons.rows : []).map((x): Cell[] => [text('ADDON'), blank, text(x.name), blank, num(x.quantity), num(x.price), num(x.cost), blank, num(x.profit_each), num(x.sale), num(x.profit),
      blank, text(STATE_NAMES[x.state]), blank]),
  ], [...(tax === null ? [] : [tax]), RULE_NOTE, COST_NOTE, CATEGORY_NOTE]);
}
