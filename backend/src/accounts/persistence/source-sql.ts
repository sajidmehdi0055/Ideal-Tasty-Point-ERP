import type { PoolClient } from 'pg';
import { readSourcePapers } from '../../inventory/application/accounts-read-contract.js';
import { formatEntryNumber } from '../domain/ledger.js';
import type { MonthClose, SourceRef, UnvaluedItem } from '../domain/stock-entries.js';
import { money } from './sql-text.js';

/**
 * Mahir parity slice 10.4b, what the years and the entries list show of it (docs/engineering/
 * mahir-10.4-purchase-stock-entries-contract.md 4, 5): the food cost of a locked month, the paper of an automatic entry.
 */
type Db = Pick<PoolClient, 'query'>;

const FIGURES = ['opening_stock', 'purchases', 'returned', 'returned_lost', 'wasted', 'adjusted', 'count_difference', 'late_opening', 'closing_stock', 'food_used'] as const;
/** The figures of `row` (acc_month_close, or acc_month_figures with its food_used) as one JSON object of decimal strings. */
export const figuresJson = (row: string) => `json_build_object(${FIGURES.map(name => `'${name}', ${money(`${row}.${name}`)}`).join(', ')},
  'other_used', ${money(`${row}.food_used - ${row}.returned_lost - ${row}.adjusted - ${row}.count_difference`)}, 'food_cost', ${money(`${row}.food_used + ${row}.wasted`)})`;

/** The last lock of the month `month` as JSON; NULL while it is open. */
export const closeJson = (month: string) => `CASE WHEN ${month}.status = 'LOCKED' THEN (SELECT json_build_object('close_no', c.close_no, 'entry_id', c.entry_id, 'series', e.series,
    'entry_number', e.entry_number::text, 'figures', ${figuresJson('c')}, 'uncounted', c.uncounted, 'unvalued', c.unvalued, 'closed_by', cu.display_name, 'closed_at', c.created_at)
  FROM acc_month_close c LEFT JOIN acc_entry e ON e.id = c.entry_id LEFT JOIN app_user cu ON cu.id = c.closed_by WHERE c.month_id = ${month}.id ORDER BY c.close_no DESC LIMIT 1) END`;
/** As acc_month_figures and acc_month_close hold it: without the unit, which is read from the item. */
export type StoredUnvalued = Omit<UnvaluedItem, 'unit'>;
export const withUnits = (items: readonly StoredUnvalued[], units: ReadonlyMap<string, string>): UnvaluedItem[] => items.map(item => ({ ...item, unit: units.get(item.item_id) ?? null }));
export type CloseJson = Omit<MonthClose, 'entry' | 'unvalued'> & { unvalued: StoredUnvalued[]; entry_id: string | null; series: string | null; entry_number: string | null };
export function closeOf(json: CloseJson | null, units: ReadonlyMap<string, string>): MonthClose | null {
  if (json === null) return null;
  const { entry_id: id, series, entry_number: number, ...close } = json;
  return { ...close, unvalued: withUnits(close.unvalued, units), entry: id === null ? null : { id, number: formatEntryNumber(series!, number!) }, closed_at: new Date(close.closed_at).toISOString() };
}

/* ---------- the paper of an automatic entry ---------- */

export async function sourceRefs(db: Db, branchId: string, entries: readonly { id: string; source_kind: string | null; source_id: string | null }[]): Promise<Map<string, SourceRef>> {
  const sources = entries.flatMap(entry => (entry.source_kind === null ? [] : [{ entry: entry.id, kind: entry.source_kind, id: entry.source_id! }]));
  const papers = await readSourcePapers(db, branchId, sources);
  return new Map(sources.flatMap(({ entry, kind, id }): [string, SourceRef][] => {
    const own = kind === 'POS_DAY' ? { kind, id } as const : kind === 'STOCK_MONTH' ? { kind: 'MONTH', id } as const : papers.get(`${kind}:${id}`);
    return own ? [[entry, own]] : [];
  }));
}
