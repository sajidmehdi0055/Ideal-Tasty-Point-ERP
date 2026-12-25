import type { StockCountLineRecord, StockCountRecord, StockCountSummary } from './stock-count.js';

/**
 * Blind count (OQ-6, design 5.6): the ONE place that decides which fields of a
 * count leave the API. A counter (no `count.finalise`) never receives any book
 * value, in any status, FINALISED included. Keys are copied one by one (an
 * allow-list), so a new repository field is never sent by accident.
 * Mahir 4.7 (contract D-8, D-10): the reason per line and `adjusted_since_count`
 * are finaliser fields; the Rs fields further need `item.cost.view`.
 */
export const COUNTER_HEADER_KEYS = [
  'id', 'count_number', 'branch_id', 'location_id', 'location_name', 'scope', 'status', 'round', 'count_type', 'business_date',
  'status_reason', 'recount_reason', 'note', 'started_by', 'started_by_name', 'submitted_by', 'submitted_by_name', 'submitted_at',
  'finalised_by', 'finalised_by_name', 'finalised_at', 'created_at', 'updated_at', 'live_version', 'lines',
] as const;

export const COUNTER_LINE_KEYS = [
  'id', 'line_no', 'item_id', 'item_code', 'item_name', 'base_uom', 'counted_quantity', 'counted_at', 'counted_by',
  'counted_by_name', 'note', 'to_recount',
] as const;

/** Only for a caller with `count.finalise` (which requires `stock.view`). */
export const FINALISER_LINE_KEYS = [
  ...COUNTER_LINE_KEYS, 'book_at_count', 'book_now', 'moved_since_count', 'movements_since_count', 'difference_quantity',
  'balance_after_finalise', 'adjustment_blocked', 'incoming_transfers_pending', 'result', 'reason', 'adjusted_since_count',
] as const;

/** Only for a finaliser who also holds `item.cost.view` (Mahir 4.7 D-8). */
export const FINALISER_COST_LINE_KEYS = [...FINALISER_LINE_KEYS, 'unit_cost', 'difference_value', 'value_estimated'] as const;

/** Count list rows (GET /counts): everybody with count.view. */
export const SUMMARY_KEYS = [
  'id', 'count_number', 'location_id', 'location_name', 'scope', 'status', 'round', 'count_type', 'business_date', 'line_count',
  'counted_line_count', 'started_by', 'started_by_name', 'created_at', 'updated_at', 'submitted_at', 'finalised_at', 'live_version',
] as const;
/** Mahir 4.7 5.1: only with count.finalise + item.cost.view. */
export const SUMMARY_VALUE_KEYS = ['difference_line_count', 'short_value', 'over_value', 'value_estimated'] as const;

/** Keys that must never reach a counter (design 5.6; Mahir 4.7 D-10), checked by tests. */
export const HIDDEN_FROM_COUNTER = [
  'book_at_count', 'ledger_seq_at_count', 'book_now', 'moved_since_count', 'movements_since_count', 'difference_quantity',
  'balance_after_finalise', 'adjustment_blocked', 'incoming_transfers_pending', 'result', 'book_at_finalise',
  'reason', 'reason_id', 'reason_note', 'unit_cost', 'cost_source', 'difference_value', 'value_estimated', 'adjusted_since_count',
  'difference_line_count', 'short_value', 'over_value',
] as const;

/** Rs keys that never reach a caller without item.cost.view. */
export const COST_KEYS = ['unit_cost', 'difference_value', 'value_estimated', 'short_value', 'over_value', 'net_value', 'estimated_included',
  'last_7_days_value'] as const;

type CounterLine = Pick<StockCountLineRecord, Exclude<typeof COUNTER_LINE_KEYS[number], 'to_recount'>> & { to_recount: boolean };
export type CounterStockCountLine = CounterLine;
export type FinaliserStockCountLine = CounterLine & Pick<StockCountLineRecord, Exclude<typeof FINALISER_LINE_KEYS[number], typeof COUNTER_LINE_KEYS[number]>>
  & Partial<Pick<StockCountLineRecord, 'unit_cost' | 'difference_value' | 'value_estimated'>>;
export type StockCountView = Omit<StockCountRecord, 'lines'> & { lines: (CounterStockCountLine | FinaliserStockCountLine)[] };
export type StockCountSummaryView = Pick<StockCountSummary, typeof SUMMARY_KEYS[number]> & Partial<Pick<StockCountSummary, typeof SUMMARY_VALUE_KEYS[number]>>;

function counterLine(line: StockCountLineRecord, round: number, status: StockCountRecord['status']): CounterLine {
  return {
    id: line.id, line_no: line.line_no, item_id: line.item_id, item_code: line.item_code, item_name: line.item_name,
    base_uom: line.base_uom, counted_quantity: line.counted_quantity, counted_at: line.counted_at, counted_by: line.counted_by,
    counted_by_name: line.counted_by_name, note: line.note,
    // Chosen by the finaliser for the current round of recount (design 5.4).
    to_recount: status === 'COUNTING' && line.recount_round !== null && line.recount_round === round,
  };
}

export function serializeStockCount(record: StockCountRecord, finaliser: boolean, canSeeCost = false): StockCountView {
  const lines = record.lines.map(line => {
    const base = counterLine(line, record.round, record.status);
    if (!finaliser) return base;
    const full: FinaliserStockCountLine = {
      ...base,
      book_at_count: line.book_at_count, book_now: line.book_now, moved_since_count: line.moved_since_count,
      movements_since_count: line.movements_since_count, difference_quantity: line.difference_quantity,
      balance_after_finalise: line.balance_after_finalise, adjustment_blocked: line.adjustment_blocked,
      incoming_transfers_pending: line.incoming_transfers_pending, result: line.result,
      reason: line.reason === null ? null : { id: line.reason.id, name: line.reason.name, note: line.reason.note },
      adjusted_since_count: line.adjusted_since_count,
    };
    if (canSeeCost) {
      full.unit_cost = line.unit_cost;
      full.difference_value = line.difference_value;
      full.value_estimated = line.value_estimated;
    }
    return full;
  });
  const view: StockCountView = {
    id: record.id, count_number: record.count_number, branch_id: record.branch_id, location_id: record.location_id,
    location_name: record.location_name, scope: record.scope, status: record.status, round: record.round,
    count_type: record.count_type, business_date: record.business_date,
    status_reason: record.status_reason, recount_reason: record.recount_reason, note: record.note,
    started_by: record.started_by, started_by_name: record.started_by_name, submitted_by: record.submitted_by,
    submitted_by_name: record.submitted_by_name, submitted_at: record.submitted_at, finalised_by: record.finalised_by,
    finalised_by_name: record.finalised_by_name, finalised_at: record.finalised_at, created_at: record.created_at,
    updated_at: record.updated_at, live_version: record.live_version, lines,
  };
  // Start of a LIST count (D-4): names only, the same for counter and finaliser.
  if (record.skipped !== undefined) view.skipped = record.skipped.map(s => ({ item_id: s.item_id, item_name: s.item_name }));
  return view;
}

/** A list row: the four difference figures only for a finaliser who holds item.cost.view (contract 5.1). */
export function serializeCountSummary(row: StockCountSummary, finaliser: boolean, canSeeCost: boolean): StockCountSummaryView {
  const view = Object.fromEntries(SUMMARY_KEYS.map(key => [key, row[key]])) as StockCountSummaryView;
  if (finaliser && canSeeCost) {
    view.difference_line_count = row.difference_line_count;
    view.short_value = row.short_value;
    view.over_value = row.over_value;
    view.value_estimated = row.value_estimated;
  }
  return view;
}
