import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CounterPosting, SETTLE_WAIT_MS, type PostingStore } from '../../src/accounts/application/counter-posting.js';
import type { AccountsRepository } from '../../src/accounts/application/accounts-repository.js';
import type { CounterChecks } from '../../src/accounts/domain/counter.js';
import {
  buildPurchaseChecks, checksRows, joinChecks, type ClosePreviewData, type EventAnswer, type NamedPendingEvent, type PendingEvent, type PurchaseCheckFigures,
} from '../../src/accounts/domain/stock-entries.js';
import { mapAccountsGuard } from '../../src/accounts/persistence/pg-accounts-repository.js';
import { figuresJson } from '../../src/accounts/persistence/source-sql.js';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { AppError } from '../../src/errors.js';
import { csvFile } from '../../src/platform/text/csv.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 10.4b (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 3 to 5) without a database: the worker's
 * events after the days, the comparisons S-6 and S-9 with their CSV, the guards' messages, and permissions and requests over HTTP.
 */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const event = (n: number, extra: Partial<NamedPendingEvent> = {}): NamedPendingEvent =>
  ({ kind: 'PURCHASE_BILL', source_id: uuid(n), step: 'SAVED', number: `GR-00000${n}`, event_date: `2027-01-0${n}`, entry_date: `2027-01-0${n}`, reason: 'WAITING', supplier_name: null, ...extra });

describe('the worker: events after the days (contract 3)', () => {
  function store(events: PendingEvent[], answers: Record<string, (EventAnswer | Error)[]> = {}, dayAnswer: 'POSTED' | 'BUSY' = 'POSTED') {
    let pending = [...events];
    let days = [{ day_id: uuid(90), business_date: '2027-01-01', closed_at: null, reason: 'WAITING' as const }];
    const calls: [string, number][] = [];
    const value: PostingStore = {
      postingBranches: async () => ['b'],
      pendingDays: async () => [...days],
      postDay: async (_branch, day, waitMs) => { calls.push([day, waitMs]); if (dayAnswer === 'POSTED') days = []; return dayAnswer; },
      pendingEvents: async () => [...pending],
      postEvent: async (_branch, { source_id: id }, waitMs) => {
        calls.push([id, waitMs]);
        const answer = answers[id]?.shift() ?? 'POSTED';
        if (answer instanceof Error) throw answer;
        if (answer === 'POSTED' || answer === 'NOTHING_TO_POST') pending = pending.filter(x => x.source_id !== id);
        return answer;
      },
    };
    return { value, calls };
  }
  const logger = () => ({ error: vi.fn<(details: Record<string, unknown>, message: string) => void>() });

  it('in the given order; NO_YEAR is not asked; an error is logged by id and code only and the next ones go on', async () => {
    const failure = Object.assign(new Error('secret figure 4711'), { code: '23514' });
    const s = store([event(1), event(2), event(3, { reason: 'NO_YEAR' }), event(4), event(5)], { [uuid(1)]: [failure], [uuid(4)]: ['NOTHING_TO_POST'] });
    const log = logger();
    const result = await new CounterPosting(s.value, log).runBranch('b');
    expect(s.calls.map(([id]) => id)).toEqual([uuid(90), uuid(1), uuid(2), uuid(4), uuid(5)]);
    expect(result).toMatchObject({ posted: 1, nothing: 0, posted_events: 2, nothing_events: 1, pending: [] });
    expect(result.pending_events.map(x => x.source_id)).toEqual([uuid(1), uuid(3)]);
    expect(log.error.mock.calls).toEqual([[{ branchId: 'b', kind: 'PURCHASE_BILL', sourceId: uuid(1), step: 'SAVED', errorCode: '23514' }, 'ACCOUNTS_EVENT_NOT_POSTED']]);
  });

  it('a long writer is waited for once; busy or a copy ends the run; no event after a busy day; stop begins no further one', async () => {
    const slow = store([event(1), event(2), event(3)], { [uuid(1)]: ['NOT_SETTLED'], [uuid(2)]: ['NOT_SETTLED'] });
    await new CounterPosting(slow.value, logger()).runBranch('b');
    expect(slow.calls.slice(1)).toEqual([[uuid(1), SETTLE_WAIT_MS], [uuid(2), 0], [uuid(3), 0]]);
    for (const [answer, flag] of [['BUSY', 'busy'], ['READ_ONLY_COPY', 'readOnly']] as const) {
      const s = store([event(1), event(2)], { [uuid(1)]: [answer] });
      expect(await new CounterPosting(s.value, logger()).runBranch('b')).toMatchObject({ [flag]: true, posted_events: 0 });
      expect(s.calls).toHaveLength(2);
    }
    const busyDay = store([event(1)], {}, 'BUSY');
    expect(await new CounterPosting(busyDay.value, logger()).runBranch('b')).toMatchObject({ busy: true, pending_events: [{ source_id: uuid(1) }] });
    expect(busyDay.calls).toHaveLength(1);
    const stopping = store([event(1), event(2)]);
    const posting = new CounterPosting({ ...stopping.value, postEvent: async (...args) => { posting.stop(); return stopping.value.postEvent(...args); } }, logger());
    expect(await posting.runBranch('b')).toMatchObject({ posted_events: 1 });
  });
});

const counter = (extra: Partial<CounterChecks> = {}): CounterChecks => ({
  month: '2027-01', start_date: '2027-01-01', checked_at: '2027-01-04T10:00:00.000Z', differences: 0, all_equal: true, days: [], pending: [], to_sort: [],
  both_sides: { ledger: '0.00', source: '0.00', difference: '0.00' }, ...extra,
});
const figures = (extra: Partial<PurchaseCheckFigures> = {}): PurchaseCheckFigures => ({
  dates: ['2027-01-01', '2027-01-02', '2027-01-03'], pending: [], supplier_ledger: [], supplier_list: [], names: new Map(), stock_ledger: [], stock_list: [], closing_stock: null, late: [],
  unrated_wastage: [], unbooked_opening: [], ...extra,
});

describe('the comparisons S-6 and S-9 (contract 5)', () => {
  const [one, two] = [uuid(1), uuid(2)];
  it('S-6: the balance runs on over the days; two suppliers that cancel each other out still differ, by name', () => {
    const result = buildPurchaseChecks('2027-01-01', figures({
      supplier_ledger: [{ date: null, supplier_id: one, amount: '100.00' }, { date: '2027-01-02', supplier_id: one, amount: '0.10' }, { date: '2027-01-02', supplier_id: two, amount: '0.20' }],
      supplier_list: [...['2027-01-01', '2027-01-02', '2027-01-03'].map(date => ({ date, supplier_id: one, supplier_name: 'One', balance: date === '2027-01-01' ? '100.00' : '100.30' }))],
      names: new Map([[two, 'Two']]),
    }));
    expect(result.suppliers.map(x => [x.date, x.suppliers!.equal, x.suppliers!.difference])).toEqual([['2027-01-01', true, '0.00'], ['2027-01-02', false, '0.00'], ['2027-01-03', false, '0.00']]);
    expect(result.suppliers[2]!.suppliers!.differing.map(x => [x.name, x.difference])).toEqual([['One', '-0.20'], ['Two', '0.20']]);
    expect(joinChecks(counter(), result)).toMatchObject({ differences: 2, all_equal: false });
  });

  it('after a supplier event without its entry no balance is compared; S-9 leaves out only the day; wastage holds up no supplier', () => {
    const waiting = buildPurchaseChecks('2027-01-01', figures({ pending: [event(2)] }));
    expect(waiting.suppliers.map(x => x.suppliers === null)).toEqual([false, true, true]);
    expect(waiting.stock.map(x => x.purchases === null)).toEqual([false, true, false]);
    expect(joinChecks(counter(), waiting)).toMatchObject({ differences: 0, all_equal: false });
    const wasted = buildPurchaseChecks('2027-01-01', figures({ pending: [event(2, { kind: 'WASTAGE' })] }));
    expect([wasted.suppliers.every(x => x.suppliers !== null), wasted.stock[1]!.wasted]).toEqual([true, null]);
    // Dated before the start day: it would stand on the start day.
    expect(buildPurchaseChecks('2027-01-01', figures({ pending: [event(2, { event_date: '2026-12-20' })] })).suppliers.every(x => x.suppliers === null)).toBe(true);
    const paid = buildPurchaseChecks('2027-01-01', figures({ pending: [event(2, { kind: 'SUPPLIER_PART', step: 'COUNTED' })] }));
    expect([paid.suppliers[1]!.suppliers, paid.stock[1]!.purchases?.difference]).toEqual([null, '0.00']);
  });

  it('S-9: per day by the paper\'s own date, and the closing stock of a locked month; the CSV shows a day without business only when it differs', () => {
    const result = buildPurchaseChecks('2027-01-01', figures({
      stock_ledger: [{ date: '2027-01-02', purchases: '10.00', returned: '0.00', wasted: '3.00' }], stock_list: [{ date: '2027-01-02', purchases: '12.00', returned: '0.00', wasted: '3.00' }],
      closing_stock: { ledger: '50.00', closed: '50.00', report: '49' }, pending: [event(4, { kind: 'SUPPLIER_OPENING', number: null, event_date: '2027-02-04', supplier_name: 'Supplier A' })],
      unrated_wastage: [{ number: 'WST-000001', date: '2027-01-03', items: [{ name: '=Herb', quantity: '2.500000', unit: 'KG' }, { name: 'Oil', quantity: '10.000000', unit: 'LITRE' }], partly: true }],
    }));
    expect(result.closing_stock).toEqual({ ledger: '50.00', source: '50.00', difference: '0.00', report_value: '49.00' });
    const all = joinChecks(counter(), result);
    expect(all.differences).toBe(1);
    expect(csvFile(['Date'], checksRows(all)).split('\r\n').slice(1)).toEqual([`2027-01-02${','.repeat(16)}0.00,0,-2.00,0.00,0.00`,
      'Stock at the end of the locked month,Ledger,Closing stock,Difference,Stock value report', '2027-01,50.00,50.00,0.00,49.00',
      'Not written yet,Kind,Number,Supplier,Reason', '2027-02-04,SUPPLIER_OPENING,,Supplier A,WAITING', 'Wastage without a rate,Number,Items,Written', `2027-01-03,WST-000001,"'=Herb 2.5 KG, Oil 10 LITRE",Partly`, '']);
  });
});

describe('opening stock written after the books began (late-opening-stock-contract.md, T-8)', () => {
  const row = { item_name: '=Oil', location_name: 'Main Store', date: '2027-01-20', quantity: '20.000000', unit: 'KG' };
  it('a locked month without it in its close is not "all equal", counts no difference and is named in the CSV', () => {
    const none = joinChecks(counter(), buildPurchaseChecks('2027-01-01', figures()));
    expect(none).toMatchObject({ all_equal: true, differences: 0, unbooked_opening: [] });
    const some = joinChecks(counter(), buildPurchaseChecks('2027-01-01', figures({ unbooked_opening: [row] })));
    expect(some).toMatchObject({ all_equal: false, differences: 0, unbooked_opening: [row] });
    const csv = (checks: typeof none) => csvFile(['Date'], checksRows(checks)).split('\r\n').slice(1);
    expect(csv(none)).toEqual(['']);
    expect(csv(some)).toEqual(['Opening stock not in the books,Item,Place,Quantity,Unit', "2027-01-20,'=Oil,Main Store,20,KG", '']);
  });

  it('the figures carry it; what was used keeps its formulas', () => {
    const sql = figuresJson('f');
    expect(sql).toContain(`'late_opening', (f.late_opening)::numeric(18,2)::text`);
    expect(sql).toContain(`'other_used', (f.food_used - f.returned_lost - f.adjusted - f.count_difference)::numeric(18,2)::text, 'food_cost', (f.food_used + f.wasted)::numeric(18,2)::text)`);
  });
});

it('the guards of 202612310830: each message prefix becomes its API error without the raw text; three can only be a fault', () => {
  const raised = (message: string) => Object.assign(new Error(message), { code: 'P0001' });
  const up = readFileSync(resolve('migrations', '202612310830_accounts_purchase_stock_entries.sql'), 'utf8').split('-- Down Migration')[0]!;
  const prefixes = [...new Set([...up.matchAll(/RAISE EXCEPTION '([A-Z_]+):/g)].map(m => m[1]!))];
  expect(prefixes.filter(prefix => !(mapAccountsGuard(raised(`${prefix}: raw 4711`)) instanceof AppError)).sort()).toEqual(['MONTH_CLOSE_REQUIRED', 'PAPER_IS_SAVED', 'PURCHASE_TAX_UNCHANGED']);
  for (const [prefix, status] of [['MONTH_COUNT_MISSING', 409], ['EARLIER_MONTH_OPEN', 409], ['MONTH_NOT_FOUND', 404], ['MONTH_HAS_UNPOSTED', 409]] as const) {
    const error = mapAccountsGuard(raised(`${prefix}: raw 4711`)) as AppError;
    expect([error.status, error.code, error.message.includes('4711')]).toEqual([status, prefix, false]);
  }
});

describe('over HTTP without a database', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  const as = (role: string, grant: string[] = []): AuthContext => {
    const base: AuthContext = withRoleDefaults({ userId: uuid(50), role, branchId: 'branch-1' });
    return { ...base, permissions: new Set([...(base.permissions ?? []), ...grant]) };
  };
  const place = { location_id: uuid(7), name: 'Store', items: 2, open_counts: 0 };
  const preview = (extra: Partial<ClosePreviewData> = {}): ClosePreviewData => ({ id: uuid(1), start_date: '2027-01-01', end_date: '2027-01-31', status: 'OPEN', blocked_by: [], waiting_entries: 0,
    unposted_days: [], unposted_events: [], earlier_month: null, figures: null, uncounted: [], unvalued: [],
    due_orders: { count: 0, total: '0.00', rows: [] }, ...extra });
  function setup(auth: AuthContext, options: { worker?: boolean } = {}) {
    const tax = { claimed_back: true, changed_by: null, changed_at: null, claim_balance: '0.00' };
    const repository = {
      closePreview: vi.fn().mockResolvedValue(preview()), purchaseTax: vi.fn().mockResolvedValue(tax), setPurchaseTax: vi.fn().mockResolvedValue(tax), sortPairs: vi.fn().mockResolvedValue([]),
      setMonthState: vi.fn().mockResolvedValue({ id: uuid(2), name: '2026-27', start_date: '2027-01-01', end_date: '2027-06-30', status: 'OPEN', months: [] }),
    };
    const unused = {} as never;
    const app = buildApp({
      repository: unused, uomRepository: unused, brandRepository: unused, packVariantRepository: unused, supplierRepository: unused, purchaseRecordRepository: unused, stockLocationRepository: unused,
      stockRepository: unused, goodsReceiptRepository: unused, purchaseOrderRepository: unused, stockTransferRepository: unused,
      accountsRepository: repository as unknown as AccountsRepository, authProvider: async () => auth, ...(options.worker === undefined ? {} : { accountsWorker: options.worker }),
    });
    apps.push(app);
    const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
      const response = await app.inject({ method, url: `/api/accounts${url}`, headers: method === 'POST' ? { 'idempotency-key': 'k1' } : {}, ...(payload ? { payload } : {}) });
      return { status: response.statusCode, body: response.json() };
    };
    return { repository, call };
  }
  const lock = `/months/${uuid(1)}/lock`;

  it('who may do what (contract 5)', async () => {
    const ROUTES = [['GET', '/purchase-tax'], ['PUT', '/purchase-tax', { claimed_back: false }], ['GET', '/to-sort/pairs'], ['GET', `/months/${uuid(1)}/close-preview`], ['POST', lock, {}],
      ['POST', lock, { accept_uncounted: [uuid(7)] }]] as const;
    const allowed = async (auth: AuthContext) => {
      const { call } = setup(auth);
      const result: number[] = [];
      for (const [index, [method, url, body]] of ROUTES.entries()) if ((await call(method, url, body)).status === 200) result.push(index);
      return result;
    };
    expect(await allowed(as('OWNER'))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(await allowed(as('ACCOUNTANT'))).toEqual([0, 2]);
    expect(await allowed(as('MANAGER'))).toEqual([2]);
    expect(await allowed(as('MANAGER', ['accounts.period.lock']))).toEqual([2, 3, 4]);
    for (const role of ['CASHIER', 'STORE_KEEPER', 'KITCHEN']) expect(await allowed(as(role))).toEqual([]);
  });

  it('the places reach the repository only from the Owner; bad bodies; on a copy no month is locked', async () => {
    const owner = setup(as('OWNER'));
    await owner.call('POST', lock, { accept_uncounted: [uuid(7).toUpperCase()] });
    expect(owner.repository.setMonthState).toHaveBeenCalledWith(uuid(1), 'LOCK', null, expect.objectContaining({ branchId: 'branch-1' }), [uuid(7)]);
    for (const body of [{ accept_uncounted: 'x' }, { accept_uncounted: ['x'] }, { force: true }]) expect((await owner.call('POST', lock, body)).status).toBe(400);
    for (const body of [{}, { claimed_back: 'no' }, { claimed_back: true, x: 1 }]) expect((await owner.call('PUT', '/purchase-tax', body)).status).toBe(400);
    expect((await owner.call('GET', '/months/x/close-preview')).body).toMatchObject({ error: 'MONTH_NOT_FOUND' });
    const copy = setup(as('OWNER'), { worker: false });
    expect(await copy.call('POST', lock, {})).toMatchObject({ status: 409, body: { error: 'POSTING_OFF_HERE' } });
    expect(copy.repository.setMonthState).not.toHaveBeenCalled();
    expect((await copy.call('GET', `/months/${uuid(1)}/close-preview`)).body.can_lock).toBe(false);
  });

  it('the preview says whether this caller may lock: a blocker for nobody, a place without a count only for the Owner', async () => {
    const seen = async (auth: AuthContext, data: ClosePreviewData) => {
      const { repository, call } = setup(auth);
      repository.closePreview.mockResolvedValue(data);
      const { can_lock, needs_owner } = (await call('GET', `/months/${uuid(1)}/close-preview`)).body;
      return [can_lock, needs_owner];
    };
    const closer = as('MANAGER', ['accounts.period.lock']);
    expect([await seen(closer, preview()), await seen(closer, preview({ uncounted: [place] })), await seen(as('OWNER'), preview({ uncounted: [place] })), await seen(as('OWNER'), preview({ blocked_by: ['MONTH_HAS_UNPOSTED'] }))])
      .toEqual([[true, false], [false, true], [true, true], [false, false]]);
  });

  it('Due orders (PKQ-265) keep nothing closed; name and phone only with customer.view and pos.order.view together, the rest for everyone', async () => {
    const order = { order_id: uuid(9), order_number: 1042, business_date: '2027-01-12', customer_name: 'Customer A', customer_phone: '0300-0000001', due_by_name: 'Cashier 1', due: '1850.00' };
    const due_orders = { count: 1, total: '1850.00', rows: [order] };
    const seen = async (without: string[]) => {
      const auth = as('MANAGER', ['accounts.period.lock']);
      const { repository, call } = setup({ ...auth, permissions: new Set([...auth.permissions!].filter(code => !without.includes(code))) });
      repository.closePreview.mockResolvedValue(preview({ due_orders }));
      return (await call('GET', `/months/${uuid(1)}/close-preview`)).body;
    };
    expect(await seen([])).toMatchObject({ can_lock: true, needs_owner: false, blocked_by: [], due_orders });
    for (const without of ['customer.view', 'pos.order.view']) {
      const body = await seen([without]);
      expect(body.can_lock).toBe(true);
      expect(body.due_orders).toEqual({ ...due_orders, rows: [{ ...order, customer_name: null, customer_phone: null }] });
    }
  });
});
