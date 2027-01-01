import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AccountsRepository } from '../../src/accounts/application/accounts-repository.js';
import { CounterPosting, CounterPostingWorker, SETTLE_WAIT_MS, type PostingStore } from '../../src/accounts/application/counter-posting.js';
import {
  buildChecks, CHECKS_CSV_COLUMNS, checkCells, comparableDates, sortInputSchema, toSortCells, toSortQuerySchema, type CheckFigures, type PendingDay, type PostingAnswer, type ToSortLine,
} from '../../src/accounts/domain/counter.js';
import { mapAccountsGuard } from '../../src/accounts/persistence/pg-accounts-repository.js';
import type { AuthContext } from '../../src/auth/context.js';
import { AppError } from '../../src/errors.js';
import { csvRow } from '../../src/platform/text/csv.js';
import { encodeCursor } from '../../src/platform/validation/paging.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 10.3 (docs/engineering/mahir-10.3-counter-entries-contract.md 2, 6 to 8, 11) without a database: the
 * worker, the comparison of the checks, the requests, the guards' messages and the permissions over HTTP with a fake repository.
 */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const waiting = (n: number, reason: PendingDay['reason'] = 'WAITING'): PendingDay =>
  ({ day_id: uuid(n), business_date: `2027-01-0${n}`, closed_at: '2027-01-09T19:00:00.000Z', reason });

/** A store in memory: `answers` per day; POSTED and NOTHING_TO_POST take the day off the list. */
function store(days: PendingDay[], answers: Record<string, (PostingAnswer | Error)[]> = {}) {
  let pending = [...days];
  const calls: { day: string; waitMs: number }[] = [];
  const value: PostingStore = {
    postingBranches: async () => ['branch-1'],
    pendingDays: async () => [...pending],
    pendingEvents: async () => [],
    postEvent: async () => 'POSTED',
    postDay: async (_branch, day, waitMs) => {
      calls.push({ day, waitMs });
      const answer = answers[day]?.shift() ?? 'POSTED';
      if (answer instanceof Error) throw answer;
      if (answer === 'POSTED' || answer === 'NOTHING_TO_POST') pending = pending.filter(x => x.day_id !== day);
      return answer;
    },
  };
  return { value, calls, pending: () => pending.map(x => x.day_id) };
}
const logger = () => ({ error: vi.fn<(details: Record<string, unknown>, message: string) => void>() });

describe('the worker (contract 2)', () => {
  it('oldest first; only WAITING days; an error on day 2 posts 1 and 3, the next run posts 2; the log holds no database text', async () => {
    const failure = Object.assign(new Error('duplicate key: secret figure 4711'), { code: '23505' });
    const s = store([waiting(1), waiting(2), waiting(3), waiting(4, 'MONTH_LOCKED'), waiting(5, 'DAY_OPEN')], { [uuid(2)]: [failure], [uuid(3)]: ['NOTHING_TO_POST'] });
    const log = logger();
    const posting = new CounterPosting(s.value, log);
    expect(await posting.runBranch('branch-1')).toEqual({ posted: 1, nothing: 1, busy: false, readOnly: false, posted_events: 0, nothing_events: 0, pending_events: [], pending: [
      { day_id: uuid(2), business_date: '2027-01-02', reason: 'WAITING' }, { day_id: uuid(4), business_date: '2027-01-04', reason: 'MONTH_LOCKED' }, { day_id: uuid(5), business_date: '2027-01-05', reason: 'DAY_OPEN' }] });
    expect(s.calls.map(x => x.day)).toEqual([uuid(1), uuid(2), uuid(3)]);
    expect(log.error.mock.calls).toEqual([[{ branchId: 'branch-1', dayId: uuid(2), errorCode: '23505' }, 'ACCOUNTS_DAY_NOT_POSTED']]);
    expect(await posting.runBranch('branch-1')).toMatchObject({ posted: 1 });
    expect(s.pending()).toEqual([uuid(4), uuid(5)]);
  });

  it('BUSY and a read-only copy end the branch; a day that is not settled is waited for once, the following ones without waiting', async () => {
    const busy = store([waiting(1), waiting(2)], { [uuid(1)]: ['BUSY'] });
    expect(await new CounterPosting(busy.value, logger()).runBranch('b')).toMatchObject({ busy: true, posted: 0 });
    expect(busy.calls).toHaveLength(1);
    const copy = store([waiting(1), waiting(2)], { [uuid(1)]: ['READ_ONLY_COPY'] });
    expect(await new CounterPosting(copy.value, logger()).runBranch('b')).toMatchObject({ readOnly: true, posted: 0 });
    expect(copy.calls).toHaveLength(1);
    const open = store([waiting(1), waiting(2), waiting(3)], { [uuid(1)]: ['NOT_SETTLED'] });
    expect(await new CounterPosting(open.value, logger()).runBranch('b')).toMatchObject({ posted: 2 });
    expect(open.calls.map(x => x.waitMs)).toEqual([SETTLE_WAIT_MS, 0, SETTLE_WAIT_MS]);
  });

  it('runs at start and again after each run; stop() begins no further day and resolves after the one in progress', async () => {
    const s = store([waiting(1), waiting(2)], { [uuid(1)]: ['NOT_SETTLED', 'POSTED'] });
    const worker = new CounterPostingWorker(new CounterPosting(s.value, logger()), 5);
    worker.start();
    await vi.waitFor(() => expect(s.pending()).toEqual([]));
    await worker.stop();

    let finish = () => {};
    const slow = store([waiting(1), waiting(2)]);
    const post = slow.value.postDay;
    slow.value.postDay = async (...args) => { await new Promise<void>(done => { finish = done; }); return post(...args); };
    const stopping = new CounterPostingWorker(new CounterPosting(slow.value, logger()), 5);
    stopping.start();
    await new Promise(done => setTimeout(done, 10));
    let stopped = false;
    const ended = stopping.stop().then(() => { stopped = true; });
    await new Promise(done => setTimeout(done, 10));
    expect(stopped).toBe(false);
    finish();
    await ended;
    expect(slow.pending()).toEqual([uuid(2)]);
  });

  it('a fault outside a day is logged by its code and the worker goes on', async () => {
    const s = store([waiting(1)]);
    const branches = vi.fn().mockRejectedValueOnce(Object.assign(new Error('password=x'), { code: 'ECONNREFUSED' })).mockResolvedValue(['branch-1']);
    s.value.postingBranches = branches;
    const log = logger();
    const worker = new CounterPostingWorker(new CounterPosting(s.value, log), 5);
    worker.start();
    await vi.waitFor(() => expect(s.pending()).toEqual([]));
    await worker.stop();
    expect(log.error.mock.calls).toEqual([[{ errorCode: 'ECONNREFUSED' }, 'ACCOUNTS_POSTING_FAILED']]);
  });
});

describe('the checks (contract 7)', () => {
  const figures = (extra: Partial<CheckFigures> = {}): CheckFigures => ({
    days: [
      { day_id: uuid(1), business_date: '2027-01-01', closed_at: '2027-01-01T19:00:00.000Z', entry: { id: uuid(101), series: 'AE', number: '1' } },
      { day_id: uuid(2), business_date: '2027-01-01', closed_at: '2027-01-01T20:00:00.000Z', entry: { id: uuid(102), series: 'AE', number: '2' } },
    ],
    pending: [],
    rules: [
      { day_id: uuid(1), rule: 'C1', side: 'SALE', amount: '-300.00' }, { day_id: uuid(1), rule: 'C2', side: 'SALE', amount: '-100.00' }, { day_id: uuid(1), rule: 'C4', side: 'SALE', amount: '50.00' },
      { day_id: uuid(1), rule: 'C13', side: 'SALE', amount: '5.00' }, { day_id: uuid(1), rule: 'C1', side: 'CASH', amount: '200.00' }, { day_id: uuid(1), rule: 'C1', side: 'BANK', amount: '60.00' },
      { day_id: uuid(1), rule: 'C1', side: 'CREDIT', amount: '40.00' }, { day_id: uuid(1), rule: 'C11', side: 'CASH', amount: '10.00' }, { day_id: uuid(1), rule: 'C11', side: 'CREDIT', amount: '-10.00' },
      { day_id: uuid(1), rule: 'C13', side: 'CASH', amount: '-25.00' }, { day_id: uuid(1), rule: 'C9', side: 'CASH', amount: '-70.00' },
    ],
    movements: [
      { key: 'COUNTER_CASH', date: null, party_id: null, amount: '100.00' }, { key: 'COUNTER_CASH', date: '2027-01-01', party_id: null, amount: '115.00' },
      { key: 'CUSTOMERS', date: '2027-01-01', party_id: uuid(7), amount: '30.00' }, { key: 'RIDER_CASH', date: '2027-01-01', party_id: uuid(8), amount: '20.00' },
    ],
    reports: new Map([
      [uuid(1), { sales_total: '400.00', methods: [{ kind: 'CASH', amount: '200.00' }, { kind: 'ONLINE', amount: '50.00' }, { kind: 'BANK', amount: '10.00' }, { kind: 'CREDIT', amount: '40.00' }, { kind: 'CASH', amount: '10.00' }, { kind: 'CASH', amount: '-25.00' }] }],
      [uuid(2), { sales_total: '0.00', methods: [] }],
    ]),
    balances: [
      { date: '2027-01-01', part: 'COUNTER_CASH', party_id: uuid(9), party_name: 'Counter 1', amount: '215.00' }, { date: '2027-01-01', part: 'CUSTOMER', party_id: uuid(7), party_name: 'Naam A', amount: '30.00' },
      { date: '2027-01-01', part: 'RIDER_CASH', party_id: uuid(8), party_name: 'Rider A', amount: '20.00' },
    ],
    names: new Map(), to_sort: [{ account: 'CASH', ledger: '5.00', listed: '5.00' }, { account: 'BANK', ledger: '0.00', listed: '0.00' }], totals: { debit: '900.00', credit: '900.00' }, ...extra,
  });
  const build = (f: CheckFigures, may = { customers: true, riders: true }) => buildChecks('2027-01', '2027-01-01', '2027-01-10T00:00:00.000Z', f, may);

  it('all equal: S-1 without refund and later cancellation, S-3 without other cash; balances once per date, on its last day', () => {
    const checks = build(figures());
    expect(checks).toMatchObject({ differences: 0, all_equal: true, both_sides: { difference: '0.00' } });
    expect(checks.days[0]).toMatchObject({ state: 'POSTED', entry: { number: 'AE-000001' }, sales: { ledger: '400.00', source: '400.00', cancelled_later: '50.00' }, counter_cash: null, customers: null });
    expect(checks.days[0]!.methods!.map(x => [x.kind, x.ledger, x.difference])).toEqual([['CASH', '185.00', '0.00'], ['CARD', '0.00', '0.00'], ['BANK', '60.00', '0.00'], ['CREDIT', '40.00', '0.00']]);
    expect(checks.days[1]).toMatchObject({ counter_cash: { ledger: '215.00', counters: [{ name: 'Counter 1', counted: '215.00' }] }, customers: { ledger: '30.00', equal: true, differing: [] } });
  });

  it('two people whose differences cancel out are still a difference; names only for whoever may see them', () => {
    const f = figures({ names: new Map([[uuid(6), 'Naam B']]) });
    f.movements.push({ key: 'CUSTOMERS', date: '2027-01-01', party_id: uuid(7), amount: '5.00' }, { key: 'CUSTOMERS', date: '2027-01-01', party_id: uuid(6), amount: '-5.00' });
    const seen = build(f).days[1]!.customers!;
    expect(seen).toMatchObject({ difference: '0.00', equal: false });
    expect(seen.differing.map(x => [x.name, x.ledger, x.source, x.difference])).toEqual([['Naam A', '35.00', '30.00', '5.00'], ['Naam B', '-5.00', '0.00', '-5.00']]);
    expect(build(f)).toMatchObject({ differences: 1, all_equal: false });
    expect(build(f, { customers: false, riders: true }).days[1]!.customers!.differing.map(x => x.name)).toEqual([null, null]);
  });

  it('Due orders (PKQ-266): one total at the end of the date, on its last day; a difference counts; null while a day waits; its own CSV cell', () => {
    const due = (ledger: string, source: string | null) => {
      const f = figures();
      f.movements.push({ key: 'DUE_ORDERS', date: null, party_id: null, amount: '330.00' }, { key: 'DUE_ORDERS', date: '2027-01-01', party_id: null, amount: ledger }, { key: 'DUE_ORDERS', date: '2027-01-02', party_id: null, amount: '77.00' });
      if (source !== null) f.balances.push({ date: '2027-01-01', part: 'DUE_ORDERS', party_id: null, party_name: null, amount: source });
      return f;
    };
    expect(build(figures()).days.map(day => day.due_orders)).toEqual([null, { ledger: '0.00', source: '0.00', difference: '0.00' }]);
    const equal = build(due('660.00', '990.00'));
    expect(equal).toMatchObject({ differences: 0, all_equal: true, days: [{ due_orders: null }, { due_orders: { ledger: '990.00', source: '990.00', difference: '0.00' } }] });
    const lost = build(due('330.00', '990.00'));
    expect(lost).toMatchObject({ differences: 1, all_equal: false, days: [{ due_orders: null }, { due_orders: { ledger: '660.00', source: '990.00', difference: '-330.00' } }] });
    // No Due order left and the account still holds money.
    expect(build(due('0.00', null)).days[1]!.due_orders).toEqual({ ledger: '330.00', source: '0.00', difference: '330.00' });
    const waits = build({ ...due('330.00', '990.00'), pending: [{ ...waiting(1), day_id: uuid(2), business_date: '2027-01-01' }] });
    expect(waits).toMatchObject({ differences: 0, days: [{ due_orders: null }, { due_orders: null }] });
    const column = CHECKS_CSV_COLUMNS.indexOf('Due orders');
    expect(CHECKS_CSV_COLUMNS[column - 1]).toBe('Customers');
    expect(lost.days.map(day => csvRow(checkCells(day)).split(',')[column])).toEqual(['', '-330.00']);
  });

  it('a day without its entry: not compared, its reason shown, no balance from its date on; an open day alone is no fault', () => {
    const late = { ...waiting(1), day_id: uuid(2), business_date: '2027-01-01' };
    const checks = build(figures({ pending: [late] }));
    expect(checks).toMatchObject({ differences: 0, all_equal: false });
    expect(checks.days.map(day => [day.state, day.sales === null, day.counter_cash])).toEqual([['POSTED', false, null], ['WAITING', true, null]]);
    expect(build(figures({ pending: [waiting(5, 'DAY_OPEN')] })).all_equal).toBe(true);
    expect(comparableDates([{ business_date: '2027-01-03' }, { business_date: '2027-01-01' }, { business_date: '2027-01-01' }, { business_date: '2027-01-02' }], [waiting(3)])).toEqual(['2027-01-01', '2027-01-02']);
  });

  it('CSV: one row per day with the differences, the later cancellations and the reason of an unposted day; no names', () => {
    const f = figures({ pending: [{ ...waiting(3, 'MONTH_LOCKED'), business_date: '2027-01-03' }] });
    f.days.push({ day_id: uuid(3), business_date: '2027-01-03', closed_at: '2027-01-03T20:00:00.000Z', entry: null });
    f.movements.push({ key: 'CUSTOMERS', date: '2027-01-01', party_id: uuid(7), amount: '5.00' }, { key: 'CUSTOMERS', date: '2027-01-01', party_id: uuid(6), amount: '-5.00' });
    const rows = build(f).days.map(day => csvRow(checkCells(day)));
    expect(rows).toEqual(['2027-01-01,2027-01-02 00:00:00,AE-000001,POSTED,0.00,,0.00,0.00,0.00,0.00,,,,,,50.00',
      '2027-01-01,2027-01-02 01:00:00,AE-000002,POSTED,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,2,0.00', '2027-01-03,2027-01-04 01:00:00,,MONTH_LOCKED,,,,,,,,,,,,']);
    expect(rows.every(row => row.split(',').length === CHECKS_CSV_COLUMNS.length)).toBe(true);
  });

  it('S-7 and S-8 count too', () => {
    expect(build(figures({ to_sort: [{ account: 'CASH', ledger: '5.00', listed: '4.00' }], totals: { debit: '9.00', credit: '8.00' } }))).toMatchObject({ differences: 2, to_sort: [{ difference: '1.00' }], both_sides: { difference: '1.00' } });
  });
});

describe('requests, CSV and guard messages', () => {
  it('requests are strict', () => {
    const base = { entry_date: '2027-01-04', narration: 'Gas', settles: [{ line_id: uuid(1), amount: '10' }], lines: [{ account_id: uuid(2), debit: '10' }] };
    const ok = (extra: object) => sortInputSchema.safeParse({ ...base, ...extra }).success;
    expect(ok({}) && ok({ lines: [] })).toBe(true);
    for (const bad of [{ settles: [] }, { settles: [base.settles[0], base.settles[0]] }, { settles: [{ line_id: uuid(1), amount: '-1' }] }, { settles: [{ line_id: uuid(1) }] }, { kind: 'SORT' }, { branch_id: 'b' },
      { lines: [{ ...base.lines[0], settles_line_id: uuid(1) }] }, { lines: [{ ...base.lines[0], customer_id: uuid(1) }] }, { narration: '' }, { entry_date: '2027-02-30' }]) expect({ bad, ok: ok(bad) }).toEqual({ bad, ok: false });
    const list = (query: object) => toSortQuerySchema.safeParse(query).success;
    expect(toSortQuerySchema.parse({})).toEqual({ state: 'OPEN' });
    expect(list({ account: 'BANK', state: 'ALL', from: '2027-01-01', to: '2027-01-31', limit: '50', cursor: encodeCursor(['2027-01-01', 'AE', '12', 3]) })).toBe(true);
    for (const bad of [{ account: 'x' }, { from: '2027-02-01', to: '2027-01-01' }, { page: '2' }, { cursor: encodeCursor(['2027-01-01', 'XX', '12', 3]) }, { cursor: 'x' }]) expect({ bad, ok: list(bad) }).toEqual({ bad, ok: false });
  });

  it('a CSV row: a reason that looks like a formula is text', () => {
    const line: ToSortLine = { line_id: uuid(1), account: 'CASH', entry_id: uuid(2), entry_number: 'AE-000001', kind: 'AUTO', rule: 'C10', date: '2027-01-02', days_old: 3, remark: '=1+1', narration: 'n', debit: '50.00',
      credit: '0.00', sorted_amount: '10.00', waiting_amount: '5.00', left_amount: '35.00', reversal_waiting: false };
    expect(csvRow(toSortCells(line))).toBe(`2027-01-02,AE-000001,CASH,C10,'=1+1,50.00,0.00,10.00,5.00,35.00,3`);
  });

  it('every guard prefix of the migration has its answer; the three that no request can cause stay an error (500)', () => {
    const raised = (message: string) => Object.assign(new Error(message), { code: 'P0001' });
    for (const [prefix, status] of [['LINK_ACCOUNT_NOT_ALLOWED', 409], ['MONTH_HAS_UNPOSTED', 409], ['LINE_IS_SORTED', 409], ['LINE_NOT_FOUND', 404], ['ALREADY_SORTED', 409], ['SORT_BEFORE_LINE', 409]] as const) {
      expect(mapAccountsGuard(raised(`${prefix}: raw 4711`))).toMatchObject({ status, code: prefix });
    }
    const up = readFileSync(resolve('migrations', '202612310750_accounts_counter_entries.sql'), 'utf8').split('-- Down Migration')[0]!;
    const prefixes = [...new Set([...up.matchAll(/RAISE EXCEPTION '([A-Z_]+):/g)].map(m => m[1]!))];
    expect(prefixes.filter(prefix => !(mapAccountsGuard(raised(`${prefix}: x`)) instanceof AppError)).sort()).toEqual(['AUTO_BY_SOFTWARE_ONLY', 'ENTRY_KIND_NOT_BUILT', 'SORT_LINE_MISMATCH', 'SORT_LINE_REQUIRED']);
  });
});

describe('over HTTP without a database', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  const as = (role: string, grant: string[] = []): AuthContext => {
    const base: AuthContext = withRoleDefaults({ userId: uuid(50), role, branchId: 'branch-1' });
    return { ...base, permissions: new Set([...(base.permissions ?? []), ...grant]) };
  };
  function setup(auth: AuthContext, options: { worker?: boolean } = {}) {
    const empty = { heads: [], methods: [] };
    const repository = {
      links: vi.fn().mockResolvedValue(empty), setLink: vi.fn().mockResolvedValue(empty), toSort: vi.fn().mockResolvedValue({ totals: [], lines: [], next_cursor: null }),
      exportToSort: vi.fn().mockResolvedValue([]), sortEntry: vi.fn().mockResolvedValue({ id: uuid(9), state: 'WAITING', kind: 'SORT', file_count: 0 }), checks: vi.fn().mockResolvedValue({ month: '2027-01', days: [], suppliers: [], stock: [], closing_stock: null, late: [], unrated_wastage: [], unbooked_opening: [], pending_events: [] }),
      booksBegun: vi.fn().mockResolvedValue(true), postingBranches: vi.fn().mockResolvedValue([]), pendingDays: vi.fn().mockResolvedValue([]), postDay: vi.fn(), pendingEvents: vi.fn().mockResolvedValue([]), postEvent: vi.fn(),
    };
    const unused = {} as never;
    const app = buildApp({
      repository: unused, uomRepository: unused, brandRepository: unused, packVariantRepository: unused, supplierRepository: unused, purchaseRecordRepository: unused, stockLocationRepository: unused,
      stockRepository: unused, goodsReceiptRepository: unused, purchaseOrderRepository: unused, stockTransferRepository: unused,
      accountsRepository: repository as unknown as AccountsRepository, authProvider: async () => auth, ...(options.worker === undefined ? {} : { accountsWorker: options.worker }),
    });
    apps.push(app);
    const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, headers: Record<string, string> = { 'idempotency-key': 'k1' }) => {
      const response = await app.inject({ method, url: `/api/accounts${url}`, headers: method === 'POST' ? headers : {}, ...(payload ? { payload } : {}) });
      return { status: response.statusCode, error: response.headers['content-type']?.includes('json') ? response.json().error as string | undefined : undefined };
    };
    return { app, repository, call };
  }
  const SORT = { entry_date: '2027-01-04', narration: 'Gas', settles: [{ line_id: uuid(1), amount: '10' }], lines: [{ account_id: uuid(2), debit: '10' }] };
  const ROUTES = [
    ['GET', '/links'], ['PUT', `/links/heads/${uuid(1)}`, { account_id: null }], ['PUT', `/links/methods/${uuid(1)}`, { account_id: null }], ['GET', '/to-sort'], ['GET', '/to-sort/export.csv'],
    ['POST', '/to-sort/entries', SORT], ['GET', '/checks?month=2027-01'], ['GET', '/checks/export.csv?month=2027-01'], ['POST', '/posting/run', {}],
  ] as const;

  it('who may do what (contract 8): Owner all; Accountant reads and sorts; the Manager only the list and its sorting (PKQ-260); chart.manage links and runs', async () => {
    const allowed = async (auth: AuthContext) => {
      const { call } = setup(auth);
      const result: string[] = [];
      for (const [method, url, body] of ROUTES) if ((await call(method, url, body)).status < 300) result.push(url.split('?')[0]!.replace(`/${uuid(1)}`, ''));
      return result;
    };
    expect(await allowed(as('OWNER'))).toHaveLength(ROUTES.length);
    expect(await allowed(as('ACCOUNTANT'))).toEqual(['/links', '/to-sort', '/to-sort/export.csv', '/to-sort/entries', '/checks', '/checks/export.csv']);
    const sorting = ['/to-sort', '/to-sort/export.csv', '/to-sort/entries'];
    expect(await allowed(as('MANAGER'))).toEqual(sorting);
    expect(await allowed({ ...as('MANAGER'), permissions: new Set(['accounts.chart.manage']) })).toEqual(['/links', '/links/heads', '/links/methods', '/posting/run']);
    for (const role of ['CASHIER', 'STORE_KEEPER', 'KITCHEN']) expect(await allowed(as(role))).toEqual([]);
    const reader = setup({ ...as('ACCOUNTANT'), permissions: new Set(['accounts.ledger.view']) });
    expect((await reader.call('GET', '/to-sort')).status).toBe(200);
    expect(await reader.call('POST', '/to-sort/entries', SORT)).toEqual({ status: 403, error: 'FORBIDDEN' });
    expect(reader.repository.sortEntry).not.toHaveBeenCalled();
  });

  it('bad requests, missing key, unknown ids; names in the checks follow the caller\'s other rights', async () => {
    const owner = setup(as('OWNER'));
    expect(await owner.call('POST', '/to-sort/entries', SORT, {})).toEqual({ status: 400, error: 'IDEMPOTENCY_KEY_REQUIRED' });
    expect(await owner.call('POST', '/posting/run', {}, {})).toEqual({ status: 400, error: 'IDEMPOTENCY_KEY_REQUIRED' });
    for (const month of ['', '?month=2027-13', '?month=0000-01', '?month=2027-1', '?month=2027-01&x=1']) expect((await owner.call('GET', `/checks${month}`)).status).toBe(400);
    expect(await owner.call('PUT', '/links/heads/x', { account_id: null })).toEqual({ status: 404, error: 'EXPENSE_HEAD_NOT_FOUND' });
    expect(await owner.call('PUT', '/links/methods/x', { account_id: null })).toEqual({ status: 404, error: 'PAYMENT_METHOD_NOT_FOUND' });
    expect((await owner.call('PUT', `/links/heads/${uuid(1)}`, {})).status).toBe(400);
    owner.repository.setLink.mockResolvedValue(null);
    expect(await owner.call('PUT', `/links/heads/${uuid(1)}`, { account_id: null })).toEqual({ status: 404, error: 'EXPENSE_HEAD_NOT_FOUND' });
    await owner.call('GET', '/checks?month=2027-01');
    expect(owner.repository.checks.mock.calls[0]!.slice(0, 2)).toEqual(['2027-01', { customers: true, riders: true }]);
    const accountant = setup(as('ACCOUNTANT'));
    await accountant.call('GET', '/checks?month=2027-01');
    expect(accountant.repository.checks.mock.calls[0]![1]).toEqual({ customers: false, riders: false });
  });

  it('Run now: refused on a copy and before the opening; the worker starts only when it is on', async () => {
    const off = setup(as('OWNER'), { worker: false });
    expect(await off.call('POST', '/posting/run', {})).toEqual({ status: 409, error: 'POSTING_OFF_HERE' });
    const quiet = setup(as('OWNER'));
    await quiet.app.ready();
    expect(quiet.repository.postingBranches).not.toHaveBeenCalled();
    quiet.repository.booksBegun.mockResolvedValue(false);
    expect(await quiet.call('POST', '/posting/run', {})).toEqual({ status: 409, error: 'NO_OPENING' });
    quiet.repository.booksBegun.mockResolvedValue(true);
    quiet.repository.pendingDays.mockResolvedValue([waiting(1)]);
    quiet.repository.postDay.mockResolvedValue('READ_ONLY_COPY');
    expect(await quiet.call('POST', '/posting/run', {})).toEqual({ status: 409, error: 'POSTING_OFF_HERE' });
    const on = setup(as('OWNER'), { worker: true });
    await on.app.ready();
    await vi.waitFor(() => expect(on.repository.postingBranches).toHaveBeenCalledTimes(1));
  });
});
