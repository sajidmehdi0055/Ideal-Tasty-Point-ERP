import { MAIN } from '../../__tests__/fixtures';
import { CHICKEN, GHEE, RICE } from '../../receiving/__tests__/fixtures';
import type { ClosingDay, CountReason, StockCount, StockCountLine, StockCountSummary } from '../types';

/* Mahir 4.7 count fixtures, the API mocked from docs/engineering/mahir-4.7-closing-contract.md 5. */

export const T = '2026-12-10T05:00:00Z';
export const COUNTER = ['item.view', 'location.view', 'count.view', 'count.enter'];
export const FINALISER = [...COUNTER, 'count.finalise', 'stock.view'];
export const FINALISER_RS = [...FINALISER, 'item.cost.view'];
/** A counter must never read a book figure, a difference or Rs. */
export const HIDDEN_TEXT = /system|book|farq|difference|balance after|Rs\b/i;

export function summary(id: string, number: string, status: StockCountSummary['status'], extra: Partial<StockCountSummary> = {}): StockCountSummary {
  return {
    id, count_number: number, location_id: MAIN.id, location_name: MAIN.name, scope: 'LIST', status, round: 1,
    line_count: 2, counted_line_count: 1, started_by: 'u-1', started_by_name: 'Asad Ali', created_at: T, updated_at: T,
    submitted_at: null, finalised_at: null, count_type: 'DAILY', business_date: '2026-12-10', ...extra,
  };
}

export function line(id: string, no: number, item: { id: string; item_name: string; item_code: string }, counted: string | null, extra: Partial<StockCountLine> = {}): StockCountLine {
  return {
    id, line_no: no, item_id: item.id, item_code: item.item_code, item_name: item.item_name, base_uom: 'KG',
    counted_quantity: counted, counted_at: counted ? '2026-12-10T05:12:40Z' : null, counted_by: counted ? 'u-1' : null,
    counted_by_name: counted ? 'Asad Ali' : null, note: null, to_recount: false, ...extra,
  };
}

export function count(status: StockCount['status'], lines: StockCountLine[], extra: Partial<StockCount> = {}): StockCount {
  return {
    id: 'cnt-1', count_number: 'CNT-000007', branch_id: 'branch-main', location_id: MAIN.id, location_name: MAIN.name, scope: 'LIST',
    status, round: 1, status_reason: null, recount_reason: null, note: null, started_by: 'u-1', started_by_name: 'Asad Ali',
    submitted_by: null, submitted_by_name: null, submitted_at: null, finalised_by: null, finalised_by_name: null, finalised_at: null,
    created_at: T, updated_at: T, count_type: 'DAILY', business_date: '2026-12-10', lines, ...extra,
  };
}

/** A counter's view: no book figures at all (as the API sends it). */
export const COUNTING = count('COUNTING', [line('l-rice', 1, RICE, '48.000000'), line('l-chicken', 2, CHICKEN, null)]);

function reason(id: string, name: string, direction: CountReason['direction'], extra: Partial<CountReason> = {}): CountReason {
  return { id, name, direction, note_required: false, active: true, sort_order: 0, seeded: true, used_count: 0, ...extra };
}
export const R_COUNT_ERROR = reason('r-count', 'Ginti ki ghalti', 'BOTH', { used_count: 14 });
export const R_WASTAGE = reason('r-wastage', 'Wastage likhna reh gaya', 'DOWN', { used_count: 9 });
export const R_LESS = reason('r-less', 'Recipe se kam laga', 'UP', { used_count: 3 });
export const R_OTHER = reason('r-other', 'Doosri wajah', 'BOTH', { note_required: true, used_count: 2, can_close: false });
export const R_CLOSED = reason('r-closed', 'Chori / gum', 'DOWN', { active: false });
export const REASONS = [R_COUNT_ERROR, R_WASTAGE, R_LESS, R_OTHER, R_CLOSED];

/** A finaliser's view of a submitted count with Rs (`item.cost.view`): rice −2 kg (≈ − 640), ghee +1 kg (≈ + 450), chicken equal. */
export const SUBMITTED = count('SUBMITTED', [
  line('l-rice', 1, RICE, '48.000000', {
    book_at_count: '50.000000', book_now: '40.000000', moved_since_count: '-10.000000', movements_since_count: 1, difference_quantity: '-2.000000',
    balance_after_finalise: '38.000000', adjustment_blocked: false, incoming_transfers_pending: 0, result: null, reason: null,
    unit_cost: '320.00', difference_value: '-640.00', value_estimated: true, adjusted_since_count: false,
  }),
  line('l-chicken', 2, CHICKEN, '12.000000', {
    book_at_count: '12.000000', book_now: '12.000000', moved_since_count: '0.000000', movements_since_count: 0, difference_quantity: '0.000000',
    balance_after_finalise: '12.000000', adjustment_blocked: false, incoming_transfers_pending: 1, result: null, reason: null,
    unit_cost: '900.00', difference_value: '0.00', value_estimated: true, adjusted_since_count: false,
  }),
  line('l-ghee', 3, GHEE, '6.000000', {
    book_at_count: '5.000000', book_now: '5.000000', moved_since_count: '0.000000', movements_since_count: 0, difference_quantity: '1.000000',
    balance_after_finalise: '6.000000', adjustment_blocked: false, incoming_transfers_pending: 0, result: null, reason: null,
    unit_cost: '450.00', difference_value: '450.00', value_estimated: true, adjusted_since_count: true,
  }),
], { submitted_by: 'u-1', submitted_by_name: 'Asad Ali', submitted_at: T });

/** The same count with the reasons chosen. */
export const SUBMITTED_REASONED: StockCount = {
  ...SUBMITTED,
  lines: SUBMITTED.lines.map(entry =>
    entry.id === 'l-rice' ? { ...entry, reason: { id: R_WASTAGE.id, name: R_WASTAGE.name, note: null } } : entry.id === 'l-ghee' ? { ...entry, reason: { id: R_COUNT_ERROR.id, name: R_COUNT_ERROR.name, note: null } } : entry,
  ),
};

/** Without `item.cost.view` the server sends no Rs. */
export function withoutRs(value: StockCount): StockCount {
  return {
    ...value,
    lines: value.lines.map(entry => {
      const copy = { ...entry };
      delete copy.unit_cost;
      delete copy.difference_value;
      delete copy.value_estimated;
      return copy;
    }),
  };
}

export const DAY: ClosingDay = {
  from: '2026-12-10',
  to: '2026-12-10',
  rows: [
    {
      business_date: '2026-12-10', location_id: MAIN.id, location_name: MAIN.name, status: 'SUBMITTED', count_type: 'DAILY', count_id: 'cnt-58', count_number: 'CNT-000058',
      difference_lines: 6, short_value: '-2340.00', over_value: '180.00', net_value: '-2160.00', value_estimated: true,
      top_item: { item_id: 'item-chicken', item_name: 'Chicken', base_uom: 'KG', difference_quantity: '-1.500000', difference_value: '-1275.00' },
    },
    {
      business_date: '2026-12-10', location_id: 'loc-lower', location_name: 'Lower Kitchen', status: 'FINALISED', count_type: 'DAILY', count_id: 'cnt-57', count_number: 'CNT-000057',
      difference_lines: 2, short_value: '-860.00', over_value: '0.00', net_value: '-860.00', value_estimated: false,
      top_item: { item_id: 'item-ghee', item_name: 'Ghee', base_uom: 'KG', difference_quantity: '-1.000000', difference_value: '-600.00' },
    },
    {
      business_date: '2026-12-10', location_id: 'loc-f1', location_name: 'Freezer 1', status: 'STARTED', count_type: 'DAILY', count_id: 'cnt-55', count_number: 'CNT-000055',
      difference_lines: null, top_item: null,
    },
    { business_date: '2026-12-10', location_id: 'loc-f2', location_name: 'Freezer 2', status: 'NOT_COUNTED', count_type: null, count_id: null, count_number: null, difference_lines: null, top_item: null },
  ],
  by_reason: [
    { reason_id: R_WASTAGE.id, name: R_WASTAGE.name, lines: 2, short_value: '-630.00', over_value: '0.00', last_7_days_value: '2050.00' },
    { reason_id: null, name: 'Wajah baqi', lines: 1, short_value: '-190.00', over_value: '0.00', last_7_days_value: null },
  ],
  totals: { short_value: '-3200.00', over_value: '180.00', net_value: '-3020.00', difference_lines: 8, not_counted_locations: 2, estimated_included: true },
};
