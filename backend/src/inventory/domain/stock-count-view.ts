import type { StockCountLineRecord, StockCountRecord } from './stock-count.js';

/**
 * Blind count (OQ-6, design 5.6): the ONE place that decides which fields of a
 * count leave the API. A counter (no `count.finalise`) never receives any book
 * value, in any status, FINALISED included. Keys are copied one by one (an
 * allow-list), so a new repository field is never sent by accident.
 */
export const COUNTER_HEADER_KEYS = [
  'id', 'count_number', 'branch_id', 'location_id', 'location_name', 'scope', 'status', 'round', 'status_reason',
  'recount_reason', 'note', 'started_by', 'started_by_name', 'submitted_by', 'submitted_by_name', 'submitted_at',
  'finalised_by', 'finalised_by_name', 'finalised_at', 'created_at', 'updated_at', 'live_version', 'lines',
] as const;

export const COUNTER_LINE_KEYS = [
  'id', 'line_no', 'item_id', 'item_code', 'item_name', 'base_uom', 'counted_quantity', 'counted_at', 'counted_by',
  'counted_by_name', 'note', 'to_recount',
] as const;

/** Only for a caller with `count.finalise` (which requires `stock.view`). */
export const FINALISER_LINE_KEYS = [
  ...COUNTER_LINE_KEYS, 'book_at_count', 'book_now', 'moved_since_count', 'movements_since_count', 'difference_quantity',
  'balance_after_finalise', 'adjustment_blocked', 'incoming_transfers_pending', 'result',
] as const;

/** Keys that must never reach a counter (design 5.6), checked by tests. */
export const HIDDEN_FROM_COUNTER = [
  'book_at_count', 'ledger_seq_at_count', 'book_now', 'moved_since_count', 'movements_since_count', 'difference_quantity',
  'balance_after_finalise', 'adjustment_blocked', 'incoming_transfers_pending', 'result', 'book_at_finalise',
] as const;

type CounterLine = Pick<StockCountLineRecord, Exclude<typeof COUNTER_LINE_KEYS[number], 'to_recount'>> & { to_recount: boolean };
export type CounterStockCountLine = CounterLine;
export type FinaliserStockCountLine = CounterLine & Pick<StockCountLineRecord, Exclude<typeof FINALISER_LINE_KEYS[number], typeof COUNTER_LINE_KEYS[number]>>;
export type StockCountView = Omit<StockCountRecord, 'lines'> & { lines: (CounterStockCountLine | FinaliserStockCountLine)[] };

function counterLine(line: StockCountLineRecord, round: number, status: StockCountRecord['status']): CounterLine {
  return {
    id: line.id, line_no: line.line_no, item_id: line.item_id, item_code: line.item_code, item_name: line.item_name,
    base_uom: line.base_uom, counted_quantity: line.counted_quantity, counted_at: line.counted_at, counted_by: line.counted_by,
    counted_by_name: line.counted_by_name, note: line.note,
    // Chosen by the finaliser for the current round of recount (design 5.4).
    to_recount: status === 'COUNTING' && line.recount_round !== null && line.recount_round === round,
  };
}

export function serializeStockCount(record: StockCountRecord, finaliser: boolean): StockCountView {
  const lines = record.lines.map(line => {
    const base = counterLine(line, record.round, record.status);
    if (!finaliser) return base;
    return {
      ...base,
      book_at_count: line.book_at_count, book_now: line.book_now, moved_since_count: line.moved_since_count,
      movements_since_count: line.movements_since_count, difference_quantity: line.difference_quantity,
      balance_after_finalise: line.balance_after_finalise, adjustment_blocked: line.adjustment_blocked,
      incoming_transfers_pending: line.incoming_transfers_pending, result: line.result,
    } satisfies FinaliserStockCountLine;
  });
  return {
    id: record.id, count_number: record.count_number, branch_id: record.branch_id, location_id: record.location_id,
    location_name: record.location_name, scope: record.scope, status: record.status, round: record.round,
    status_reason: record.status_reason, recount_reason: record.recount_reason, note: record.note,
    started_by: record.started_by, started_by_name: record.started_by_name, submitted_by: record.submitted_by,
    submitted_by_name: record.submitted_by_name, submitted_at: record.submitted_at, finalised_by: record.finalised_by,
    finalised_by_name: record.finalised_by_name, finalised_at: record.finalised_at, created_at: record.created_at,
    updated_at: record.updated_at, live_version: record.live_version, lines,
  };
}
