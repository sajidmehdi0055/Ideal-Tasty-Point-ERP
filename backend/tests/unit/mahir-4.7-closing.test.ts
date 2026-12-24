import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../../src/auth/context.js';
import { closeUnderRequirements, GRANTABLE_CODES, KITCHEN_STARTING_CODES, STORE_KEEPER_COUNT_CODES } from '../../src/identity/domain/permissions.js';
import { StockCountService } from '../../src/inventory/application/stock-count-service.js';
import type { StockCountRepository } from '../../src/inventory/application/stock-count-repository.js';
import { demandReasonSchema, purchaseDemandInputSchema } from '../../src/inventory/domain/purchase-demand.js';
import { purchaseReturnInputSchema } from '../../src/inventory/domain/purchase-return.js';
import {
  addDays, countDateAllowed, daysInRange, karachiClock, stockCountFinaliseSchema, stockCountReasonsSchema, stockCountStartSchema,
  type ClosingDay, type StockCountRecord, type StockCountSummary,
} from '../../src/inventory/domain/stock-count.js';
import {
  COUNTER_HEADER_KEYS, COUNTER_LINE_KEYS, FINALISER_COST_LINE_KEYS, FINALISER_LINE_KEYS, HIDDEN_FROM_COUNTER, serializeCountSummary, serializeStockCount,
  SUMMARY_KEYS, SUMMARY_VALUE_KEYS,
} from '../../src/inventory/domain/stock-count-view.js';
import { mapCountGuard } from '../../src/inventory/persistence/pg-stock-count-repository.js';
import { AppError } from '../../src/errors.js';

/** Mahir 4.7 (docs/engineering/mahir-4.7-closing-contract.md): date rule with a fixed clock, serializer allow-lists, inputs, Rs stripping. */
const ID = 'a1a1a1a1-1111-4111-8111-111111111111';
const LINE = 'b2b2b2b2-2222-4222-8222-222222222222';
const REASON = 'e5e5e5e5-5555-4555-8555-555555555555';
const manager: AuthContext = { userId: 'm', role: 'MANAGER', branchId: 'b', permissions: new Set(closeUnderRequirements(GRANTABLE_CODES)) };
const managerNoCost: AuthContext = { ...manager, permissions: new Set([...manager.permissions!].filter(c => c !== 'item.cost.view')) };
const keeper: AuthContext = { userId: 'k', role: 'STORE_KEEPER', branchId: 'b', permissions: new Set(STORE_KEEPER_COUNT_CODES) };
const kitchen: AuthContext = { userId: 'c', role: 'KITCHEN', branchId: 'b', kitchenLocationId: ID, permissions: new Set(closeUnderRequirements(KITCHEN_STARTING_CODES)) };

/** 2026-12-25 at hh:mm:ss in Asia/Karachi (UTC+5, no daylight saving). */
const karachi = (time: string, date = '2026-12-25') => new Date(`${date}T${time}+05:00`);

const record: StockCountRecord = {
  id: ID, count_number: 'CNT-000001', branch_id: 'b', location_id: ID, location_name: 'Store', scope: 'LIST', status: 'SUBMITTED', round: 1,
  count_type: 'DAILY', business_date: '2026-12-25', status_reason: null, recount_reason: null, note: null, started_by: 'k', started_by_name: null,
  submitted_by: 'k', submitted_by_name: null, submitted_at: null, finalised_by: null, finalised_by_name: null, finalised_at: null,
  created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z', live_version: '1',
  skipped: [{ item_id: ID, item_name: 'Old oil' }],
  lines: [{
    id: LINE, line_no: 1, item_id: ID, item_code: 'ITM-1', item_name: 'Rice', base_uom: 'kg', counted_quantity: '8', counted_at: null, counted_by: 'k',
    counted_by_name: null, note: null, recount_round: null, book_at_count: '10', book_now: '10', moved_since_count: '0', movements_since_count: 0,
    difference_quantity: '-2', balance_after_finalise: '8', adjustment_blocked: false, incoming_transfers_pending: 0, result: null,
    reason: { id: REASON, name: 'Chori / gum', note: null }, unit_cost: '50', difference_value: '-100.00', value_estimated: true, adjusted_since_count: true,
  }],
};

function service(now: Date) {
  const repository = {
    start: vi.fn<StockCountRepository['start']>().mockResolvedValue(record),
    closingDay: vi.fn<StockCountRepository['closingDay']>(),
    list: vi.fn<StockCountRepository['list']>().mockResolvedValue([]),
  };
  return { repository, svc: new StockCountService(repository as unknown as StockCountRepository, () => now) };
}

describe('D-3: the 12:00 Asia/Karachi rule, with an injected clock', () => {
  it('karachiClock: the day and time in Karachi, whatever the server zone', () => {
    expect(karachiClock(new Date('2026-12-24T19:30:00Z'))).toEqual({ today: '2026-12-25', seconds: 30 * 60 });
    expect(karachiClock(karachi('11:59:59')).seconds).toBe(12 * 3600 - 1);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysInRange('2026-12-01', '2026-12-31')).toBe(31);
  });

  it("at 11:59:59 yesterday's DAILY count may start; at 12:00:00 it may not", async () => {
    const early = service(karachi('11:59:59'));
    await early.svc.start({ location_id: ID, count_type: 'DAILY', business_date: '2026-12-24' }, keeper);
    expect(early.repository.start).toHaveBeenCalledWith({ location_id: ID, count_type: 'DAILY', business_date: '2026-12-24' }, keeper);
    const noon = service(karachi('12:00:00'));
    await expect(noon.svc.start({ location_id: ID, count_type: 'DAILY', business_date: '2026-12-24' }, keeper))
      .rejects.toMatchObject({ status: 400, code: 'COUNT_DATE_NOT_ALLOWED' });
    expect(noon.repository.start).not.toHaveBeenCalled();
  });

  it('a SURPRISE count is for today only; never a future day; never the day before yesterday; no type = SURPRISE, no date = the database today', async () => {
    const now = karachi('09:00:00');
    expect(countDateAllowed('SURPRISE', '2026-12-25', now)).toBe(true);
    expect(countDateAllowed('SURPRISE', '2026-12-24', now)).toBe(false);
    expect(countDateAllowed('DAILY', '2026-12-26', now)).toBe(false);
    expect(countDateAllowed('DAILY', '2026-12-23', now)).toBe(false);
    expect(countDateAllowed('DAILY', '2026-12-25', karachi('23:59:59'))).toBe(true);
    // Just after midnight in Karachi (still the 24th in UTC): yesterday is the 24th.
    expect(countDateAllowed('DAILY', '2026-12-24', new Date('2026-12-24T19:05:00Z'))).toBe(true);
    const { svc, repository } = service(now);
    await svc.start({ location_id: ID }, keeper);
    expect(repository.start).toHaveBeenCalledWith({ location_id: ID, count_type: 'SURPRISE' }, keeper);
    await expect(svc.start({ location_id: ID, business_date: '2026-12-24' }, keeper)).rejects.toMatchObject({ code: 'COUNT_DATE_NOT_ALLOWED' });
  });

  it('Din ka hisaab: default today by the clock; one date fills the other; at most 31 days (400 RANGE_TOO_LONG)', async () => {
    const empty: ClosingDay = { from: '', to: '', rows: [], by_reason: [], totals: { difference_lines: 0, not_counted_locations: 0 } };
    const { svc, repository } = service(karachi('00:10:00'));
    repository.closingDay.mockResolvedValue(empty);
    await svc.day({}, manager);
    expect(repository.closingDay).toHaveBeenLastCalledWith({ from: '2026-12-25', to: '2026-12-25', location_id: undefined, count_type: undefined }, manager);
    await svc.day({ date_from: '2026-12-01' }, manager);
    expect(repository.closingDay).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-12-01', to: '2026-12-01' }), manager);
    await svc.day({ date_from: '2026-12-01', date_to: '2026-12-31' }, manager);
    await expect(svc.day({ date_from: '2026-11-30', date_to: '2026-12-31' }, manager)).rejects.toMatchObject({ status: 400, code: 'RANGE_TOO_LONG' });
    await expect(svc.day({ date_from: '2026-12-31', date_to: '2026-12-01' }, manager)).rejects.toThrow();
    await expect(svc.day({}, keeper)).rejects.toMatchObject({ status: 403 });
    await expect(svc.day({}, kitchen)).rejects.toMatchObject({ status: 403 });
  });

  it('Din ka hisaab without item.cost.view: every Rs figure left out, rows and counts kept', async () => {
    const full: ClosingDay = {
      from: '2026-12-25', to: '2026-12-25',
      rows: [{ business_date: '2026-12-25', location_id: ID, location_name: 'Store', status: 'FINALISED', count_id: ID, count_number: 'CNT-1', count_type: 'DAILY',
        difference_lines: 1, short_value: '-1.00', over_value: '0.00', net_value: '-1.00', value_estimated: false,
        top_item: { item_id: ID, item_name: 'Rice', base_uom: 'kg', difference_quantity: '-1', difference_value: '-1.00' } }],
      by_reason: [{ reason_id: REASON, name: 'Chori / gum', lines: 1, short_value: '-1.00', over_value: '0.00', last_7_days_value: '-1.00' }],
      totals: { short_value: '-1.00', over_value: '0.00', net_value: '-1.00', difference_lines: 1, not_counted_locations: 0, estimated_included: false },
    };
    const { svc, repository } = service(karachi('10:00:00'));
    repository.closingDay.mockResolvedValue(full);
    expect(await svc.day({}, manager)).toEqual(full);
    const blind = JSON.stringify(await svc.day({}, managerNoCost));
    for (const key of ['short_value', 'over_value', 'net_value', 'value_estimated', 'difference_value', 'last_7_days_value', 'estimated_included']) {
      expect(blind).not.toContain(`"${key}"`);
    }
    expect(blind).toContain('"difference_quantity":"-1"');
  });
});

describe('serializer allow-lists (D-8, D-10)', () => {
  it('counter: the header has type and date, the lines nothing of book, reason or Rs; skipped names are kept', () => {
    const view = serializeStockCount(record, false, true);
    expect(Object.keys(view).sort()).toEqual([...COUNTER_HEADER_KEYS, 'skipped'].sort());
    expect(Object.keys(view.lines[0]!).sort()).toEqual([...COUNTER_LINE_KEYS].sort());
    expect(JSON.stringify(view)).not.toMatch(new RegExp(`"(${HIDDEN_FROM_COUNTER.join('|')})"`));
    expect(view.skipped).toEqual([{ item_id: ID, item_name: 'Old oil' }]);
  });

  it('finaliser: reason and adjusted_since_count; Rs only with item.cost.view', () => {
    expect(Object.keys(serializeStockCount(record, true, false).lines[0]!).sort()).toEqual([...FINALISER_LINE_KEYS].sort());
    const withCost = serializeStockCount(record, true, true).lines[0]!;
    expect(Object.keys(withCost).sort()).toEqual([...FINALISER_COST_LINE_KEYS].sort());
    expect(withCost).toMatchObject({ reason: { id: REASON, name: 'Chori / gum', note: null }, difference_value: '-100.00', value_estimated: true, adjusted_since_count: true });
  });

  it('list rows: the four difference figures only for a finaliser with item.cost.view', () => {
    const row: StockCountSummary = {
      id: ID, count_number: 'CNT-1', location_id: ID, location_name: 'S', scope: 'ALL', status: 'SUBMITTED', round: 1, count_type: null, business_date: null,
      line_count: 1, counted_line_count: 1, started_by: 'k', started_by_name: null, created_at: 'x', updated_at: 'x', submitted_at: null, finalised_at: null,
      live_version: '1', difference_line_count: 1, short_value: '-1.00', over_value: '0.00', value_estimated: true,
    };
    expect(Object.keys(serializeCountSummary(row, true, true)).sort()).toEqual([...SUMMARY_KEYS, ...SUMMARY_VALUE_KEYS].sort());
    expect(Object.keys(serializeCountSummary(row, true, false)).sort()).toEqual([...SUMMARY_KEYS].sort());
    expect(Object.keys(serializeCountSummary(row, false, true)).sort()).toEqual([...SUMMARY_KEYS].sort());
    expect(Object.keys(serializeCountSummary({ ...row, secret: 1 } as unknown as StockCountSummary, true, true))).not.toContain('secret');
  });
});

describe('inputs', () => {
  it('start: count_type, business_date, use_daily_list (not with item_ids)', () => {
    expect(stockCountStartSchema.parse({ location_id: ID, count_type: 'DAILY', business_date: '2026-12-25', use_daily_list: true }))
      .toEqual({ location_id: ID, count_type: 'DAILY', business_date: '2026-12-25', use_daily_list: true });
    for (const body of [{ location_id: ID, use_daily_list: true, item_ids: [ID] }, { location_id: ID, count_type: 'WEEKLY' },
      { location_id: ID, business_date: '2026-02-30' }, { location_id: ID, use_daily_list: false }]) {
      expect(stockCountStartSchema.safeParse(body).success).toBe(false);
    }
  });

  it('reasons: each line once, at most 100; note: blank = none, hidden characters refused, Urdu with ZWNJ kept', () => {
    expect(stockCountReasonsSchema.parse({ lines: [{ line_id: LINE, reason_id: REASON, note: '  \u200c ' }] }).lines[0]!.note).toBeNull();
    expect(stockCountReasonsSchema.parse({ lines: [{ line_id: LINE, reason_id: REASON, note: 'چوہے\u200cنے کھایا' }] }).lines[0]!.note).toBe('چوہے\u200cنے کھایا');
    for (const note of ['a\u200bb', 'a\u202eb', 'a\u0007b']) {
      expect(stockCountReasonsSchema.safeParse({ lines: [{ line_id: LINE, reason_id: REASON, note }] }).success).toBe(false);
    }
    expect(stockCountReasonsSchema.safeParse({ lines: [{ line_id: LINE, reason_id: REASON }, { line_id: LINE, reason_id: REASON }] }).success).toBe(false);
    expect(stockCountReasonsSchema.safeParse({ lines: [] }).success).toBe(false);
    expect(stockCountReasonsSchema.safeParse({ lines: Array.from({ length: 101 }, (_, i) => ({
      line_id: `b2b2b2b2-2222-4222-8222-${String(i).padStart(12, '0')}`, reason_id: REASON })) }).success).toBe(false);
    expect(stockCountFinaliseSchema.parse({ round: 1, reasons: [{ line_id: LINE, reason_id: REASON }] }).reasons).toEqual([{ line_id: LINE, reason_id: REASON, note: null }]);
  });

  it('database refusals are answered as stable codes, never the raw text', () => {
    const raised = (message: string) => Object.assign(new Error(message), { code: 'P0001' });
    expect(mapCountGuard(raised('COUNT_REASON_REQUIRED: every line ...'))).toMatchObject({ status: 409, code: 'COUNT_REASON_REQUIRED' });
    expect(mapCountGuard(raised('COUNT_DATE_NOT_ALLOWED: x'))).toMatchObject({ status: 400, code: 'COUNT_DATE_NOT_ALLOWED' });
    expect(mapCountGuard(raised('COUNT_NOT_YOUR_KITCHEN: x'))).toMatchObject({ status: 404, code: 'COUNT_NOT_FOUND' });
    expect(mapCountGuard(raised('COUNT_REASON_OWNER_ONLY: x'))).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(mapCountGuard(Object.assign(new Error('dup'), { code: '23505', constraint: 'stock_count_reason_name_unique' })))
      .toMatchObject({ status: 409, code: 'COUNT_REASON_NAME_TAKEN' });
    expect(mapCountGuard(Object.assign(new Error('chk'), { code: '23514', constraint: 'stock_count_reason_other_fixed' })))
      .toMatchObject({ status: 409, code: 'COUNT_REASON_OTHER_FIXED' });
    const other = raised('Something else');
    expect(mapCountGuard(other)).toBe(other);
    const app = new AppError(409, 'X', 'y');
    expect(mapCountGuard(app)).toBe(app);
  });
});

describe('PKQ-208 (contract 8): purchase demand and return text use the shared plain-text rule', () => {
  const item = { item_id: ID, quantity: '1' };
  const fields: [string, (text: string) => { success: boolean }][] = [
    ['demand note', text => purchaseDemandInputSchema.safeParse({ location_id: ID, note: text, lines: [item] })],
    ['demand line note', text => purchaseDemandInputSchema.safeParse({ location_id: ID, lines: [{ ...item, note: text }] })],
    ['demand reject reason', text => demandReasonSchema.safeParse({ reason: text })],
    ['return line reason', text => purchaseReturnInputSchema.safeParse({ receipt_id: ID, lines: [{ goods_receipt_line_id: LINE, pack_quantity: '1', reason: text }] })],
  ];
  it.each(fields)('%s: U+200B, U+202E and controls refused; blank refused; Urdu with ZWNJ accepted', (_name, parse) => {
    for (const text of ['Jaldi\u200b chahiye', 'abc\u202edef', 'a\u0000b', ' \u200c ']) expect(parse(text).success, JSON.stringify(text)).toBe(false);
    expect(parse('چاول\u200cچاہیے').success).toBe(true);
    expect(parse('Plain text').success).toBe(true);
  });
  it('an optional note stays optional', () => {
    expect(purchaseDemandInputSchema.safeParse({ location_id: ID, lines: [item] }).success).toBe(true);
  });
});
