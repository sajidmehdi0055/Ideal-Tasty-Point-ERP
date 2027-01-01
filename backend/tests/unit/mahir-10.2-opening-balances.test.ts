import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AccountsRepository } from '../../src/accounts/application/accounts-repository.js';
import { CHART_SEED } from '../../src/accounts/domain/chart.js';
import { accountInputSchema, accountPatchSchema, type Account, type EntryDetailData, type YearData } from '../../src/accounts/domain/ledger.js';
import {
  checkTypedLines, figuresHash, openingFigures, openingInputSchema, openingLines, openingNarration, typedAccounts, type OpeningBalances, type OpeningPreview,
  type RawFigures,
} from '../../src/accounts/domain/opening.js';
import { mapAccountsGuard } from '../../src/accounts/persistence/pg-accounts-repository.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { AppError } from '../../src/errors.js';
import { paisa } from '../../src/platform/text/money.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 10.2 (docs/engineering/mahir-10.2-opening-balances-contract.md 2, 3, 7, 9, 11) without a database:
 * from the read figures to the lines of the entry, which accounts are typed, the request, the guards' messages and the
 * permissions of the routes over HTTP with a fake repository.
 */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const chart: Account[] = CHART_SEED.map((seed, index) => ({
  id: uuid(index + 1), code: seed.code, name: seed.name, account_group: seed.group, system_key: seed.system_key, hand_allowed: seed.hand_allowed,
  party_kind: seed.party_kind, money_kind: seed.system_key === 'COUNTER_CASH' || seed.system_key === 'OFFICE_CASH' ? 'CASH' : seed.money_kind, active: true,
}));
const id = (code: string) => chart.find(a => a.code === code)!.id;
const codeOf = (accountId: string) => chart.find(a => a.id === accountId)!.code;
const START = '2027-01-01';
const CUT = '2027-01-01T04:00:00.000Z';
const none: RawFigures = { pos: [], suppliers: [], stock: [] };
const stock = (extra: Partial<RawFigures['stock'][number]> = {}): RawFigures['stock'][number] => ({
  item_id: uuid(900), item_code: 'I-1', item_name: 'Aata', location_id: uuid(950), location_name: 'Store', quantity: '10.000000', unit_cost: '5.000000', cost_source: 'AVERAGE',
  value: '50.00', ...extra });
const person = (part: 'CUSTOMER' | 'RIDER_CASH' | 'RIDER_DEBT', n: number, amount: string) => ({ part, party_id: uuid(n), party_name: `Naam ${n}`, amount, counted_at: null });
const zeroMoney = ['1020', '1110', '1120'].map(code => ({ account_id: id(code), debit: '0' }));
const figures = (raw: Partial<RawFigures>) => openingFigures(START, CUT, { ...none, ...raw }, chart);
const linesOf = (raw: Partial<RawFigures>, typed: { account_id: string; debit?: string; credit?: string }[] = zeroMoney) =>
  openingLines(figures(raw), typed, chart).map(l => [codeOf(l.account_id), l.debit, l.credit, l.customer_id ?? l.supplier_id ?? l.rider_id]);
const thrown = (work: () => unknown) => { try { work(); } catch (error) { return error as AppError; } throw new Error('nothing was thrown'); };

describe('the opening entry (2, 11 point 1)', () => {
  it('the example of the design: 3,370,000 on both sides, capital 2,900,000 as the last line', () => {
    const lines = openingLines(figures({
      pos: [...[['Counter 2', '5000.00'], ['Counter 1', '40000.00']].map(([name, amount], n) => ({ part: 'COUNTER_CASH' as const, party_id: uuid(700 + n), party_name: name!, amount: amount!, counted_at: new Date(CUT) })), person('CUSTOMER', 801, '130000.00')],
      suppliers: [{ supplier_id: uuid(802), supplier_name: 'Supplier A', amount: '470000.00' }], stock: [stock({ value: '540000.00' })],
    }), [{ account_id: id('1020'), debit: '150000' }, { account_id: id('1110'), debit: '620000' }, { account_id: id('1120'), debit: '85000' }, { account_id: id('1510'), debit: '1800000' }], chart);
    expect(lines.map(l => [codeOf(l.account_id), l.debit, l.credit])).toEqual([
      ['1010', '45000.00', '0.00'], ['1020', '150000', '0'], ['1110', '620000', '0'], ['1120', '85000', '0'], ['1210', '130000.00', '0.00'], ['1310', '540000.00', '0.00'],
      ['1510', '1800000', '0'], ['2010', '0.00', '470000.00'], ['3010', '0.00', '2900000.00']]);
    const total = (side: 'debit' | 'credit') => lines.reduce((sum, l) => sum + paisa(l[side]), 0n);
    expect([total('debit'), total('credit')]).toEqual([337000000n, 337000000n]);
    expect(lines.find(l => l.customer_id)).toMatchObject({ account_id: id('1210'), customer_id: uuid(801), supplier_id: null, rider_id: null });
    expect(lines.find(l => l.supplier_id)).toMatchObject({ account_id: id('2010'), supplier_id: uuid(802) });
  });

  it('a customer advance and a supplier who owes us stand on the other side of their account; capital turns to the debit side; no line of 0', () => {
    const raw = { pos: [person('CUSTOMER', 1001, '100.00'), person('CUSTOMER', 1002, '-40.50'), person('RIDER_CASH', 1003, '20.00'), person('RIDER_DEBT', 1003, '7.00')],
      suppliers: [{ supplier_id: uuid(1004), supplier_name: 'S1', amount: '500.00' }, { supplier_id: uuid(1005), supplier_name: 'S2', amount: '-30.00' }] };
    expect(linesOf(raw)).toEqual([['1140', '20.00', '0.00', uuid(1003)], ['1210', '100.00', '0.00', uuid(1001)], ['1210', '0.00', '40.50', uuid(1002)],
      ['1220', '7.00', '0.00', uuid(1003)], ['2010', '0.00', '500.00', uuid(1004)], ['2010', '30.00', '0.00', uuid(1005)], ['3010', '383.50', '0.00', null]]);
    expect(figures(raw).software_rows.map(r => [r.account.code, r.debit, r.credit, r.parts.length])).toEqual([['1010', '0.00', '0.00', 0], ['1140', '20.00', '0.00', 1],
      ['1210', '100.00', '40.50', 2], ['1220', '7.00', '0.00', 1], ['1310', '0.00', '0.00', 0], ['2010', '30.00', '500.00', 2]]);
    // Rider rows only when not 0.
    expect(figures({}).software_rows.map(r => r.account.code)).toEqual(['1010', '1210', '1310', '2010']);
  });

  it('counter cash: one part per counter with the time of its count, one line in the entry', () => {
    const raw = { pos: [{ part: 'COUNTER_CASH' as const, party_id: uuid(701), party_name: 'Counter 1', amount: '40.00', counted_at: new Date(CUT) }, person('CUSTOMER', 801, '1.00')] };
    expect(figures(raw).software_rows.slice(0, 2).map(r => r.parts)).toEqual([[{ id: uuid(701), name: 'Counter 1', debit: '40.00', credit: '0.00', counted_at: CUT }],
      [{ id: uuid(801), name: 'Naam 801', debit: '1.00', credit: '0.00', counted_at: null }]]);
    expect(linesOf(raw)[0]).toEqual(['1010', '40.00', '0.00', null]);
  });

  it('equal sides need no capital line; nothing at all is OPENING_EMPTY; more than 5,000 lines is refused', () => {
    expect(linesOf({}, [...zeroMoney, { account_id: id('1510'), debit: '5' }, { account_id: id('2120'), credit: '5' }])).toEqual([['1510', '5', '0', null], ['2120', '0', '5', null]]);
    expect(thrown(() => linesOf({}))).toMatchObject({ status: 400, code: 'OPENING_EMPTY' });
    const people = (n: number) => ({ pos: Array.from({ length: n }, (_, i) => person('CUSTOMER', 10_000 + i, '1.00')) });
    expect(linesOf(people(4999))).toHaveLength(5000);
    expect(thrown(() => linesOf(people(5000)))).toMatchObject({ status: 400, code: 'OPENING_TOO_MANY_LINES', details: { lines: 5001, max_lines: 5000 } });
  });

  it('stock without a rate or below zero is listed and left out; the entry says how many items', () => {
    const raw = { stock: [stock(), stock({ item_id: uuid(901), item_name: 'Zeera', unit_cost: null, cost_source: null, value: null }),
      stock({ item_id: uuid(902), item_name: 'Ghee', quantity: '-2.000000', value: null }), stock({ item_id: uuid(902), item_name: 'Ghee', location_id: null, location_name: null, quantity: '-1.000000', value: null })] };
    const result = figures(raw);
    expect(result.software_rows.find(r => r.account.code === '1310')).toMatchObject({ debit: '50.00', credit: '0.00', parts: [] });
    expect(result.unvalued_stock.map(x => [x.item_name, x.location_name, x.quantity, x.reason])).toEqual([['Ghee', null, '-1.000000', 'MINUS'], ['Ghee', 'Store', '-2.000000', 'MINUS'],
      ['Zeera', 'Store', '10.000000', 'NO_RATE']]);
    expect(openingLines(result, zeroMoney, chart)[0]!.remark).toMatch(/^2 items/);
    expect(openingNarration(result)).toMatch(/2 items/);
    expect(openingNarration(figures({ stock: [stock()] }))).toBe('Purane baqaye');
    expect(openingLines(figures({ stock: [stock()] }), zeroMoney, chart)[0]!.remark).toBeNull();
  });

  it('the hash: the same in any order and after a rename, another one for any figure, rate, item or start day', () => {
    const raw: RawFigures = { pos: [person('CUSTOMER', 1, '1.00'), person('CUSTOMER', 2, '2.00')], suppliers: [{ supplier_id: uuid(3), supplier_name: 'S', amount: '3.00' }], stock: [stock(), stock({ item_id: uuid(901) })] };
    const hash = figuresHash(START, raw);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(figuresHash(START, { pos: [{ ...raw.pos[1]!, party_name: 'New' }, raw.pos[0]!], suppliers: raw.suppliers, stock: [...raw.stock].reverse() })).toBe(hash);
    expect(figuresHash('2027-02-01', raw)).not.toBe(hash);
    for (const change of [{ pos: [raw.pos[0]!] }, { suppliers: [] }, { stock: [stock()] }, { stock: [stock({ unit_cost: '5.000001' }), raw.stock[1]!] },
      { pos: [{ ...raw.pos[0]!, party_id: uuid(2) }, { ...raw.pos[1]!, party_id: uuid(1) }] }]) expect(figuresHash(START, { ...raw, ...change })).not.toBe(hash);
  });
});

describe('typed accounts and money accounts (3, 7)', () => {
  it('what is typed, what needs an answer; the set-up marks the bank and the wallet', () => {
    expect(CHART_SEED.filter(a => a.money_kind).map(a => [a.code, a.money_kind])).toEqual([['1110', 'BANK'], ['1120', 'WALLET']]);
    expect(typedAccounts(chart).map(a => a.code)).toEqual(['1020', '1110', '1120', '1130', '1230', '1320', '1510', '2110', '2120']);
    expect(typedAccounts(chart).filter(a => a.required).map(a => a.code)).toEqual(['1020', '1110', '1120']);
    const off = chart.map(a => a.code === '1120' ? { ...a, active: false } : a);
    expect(typedAccounts(off).filter(a => a.required).map(a => a.code)).toEqual(['1020', '1110']);
  });

  it('a missing money account, one that is not typed and an unknown one are refused by name', () => {
    expect(() => checkTypedLines(zeroMoney, chart)).not.toThrow();
    expect(thrown(() => checkTypedLines(zeroMoney.slice(1), chart))).toMatchObject({ status: 400, code: 'OPENING_MONEY_MISSING', details: { accounts: [{ code: '1020' }] } });
    for (const code of ['1010', '1140', '1210', '1220', '1310', '1910', '1920', '2010', '3010', '3020', '3030', '4010', '6010', '6100']) {
      expect(thrown(() => checkTypedLines([...zeroMoney, { account_id: id(code), debit: '1' }], chart))).toMatchObject({ status: 400, code: 'OPENING_ACCOUNT_NOT_TYPED', details: { account: { code } } });
    }
    expect(thrown(() => checkTypedLines([...zeroMoney, { account_id: uuid(777), debit: '1' }], chart))).toMatchObject({ status: 404, code: 'ACCOUNT_NOT_FOUND' });
  });

  it('requests are strict', () => {
    const base = { cut_off_at: CUT, figures_hash: 'a'.repeat(64), lines: zeroMoney };
    const ok = (extra: object) => openingInputSchema.safeParse({ ...base, ...extra }).success;
    expect(openingInputSchema.parse(base).accept_unvalued_stock).toBe(false);
    expect(ok({ accept_unvalued_stock: true, replaces_entry_id: uuid(1), reason: 'Bank ki raqam ghalat thi' })).toBe(true);
    for (const bad of [{ cut_off_at: '2027-01-01' }, { cut_off_at: '2027-01-01T04:00:00Z' }, { figures_hash: 'x' }, { replaces_entry_id: uuid(1) }, { reason: 'x' }, { start_date: START }, { branch_id: 'b' },
      { lines: [{ account_id: id('1020') }] }, { lines: [{ account_id: id('1020'), debit: '1', credit: '1' }] }, { lines: [{ account_id: id('1020'), debit: '-1' }] }, { lines: [{ account_id: id('1020'), debit: 1 }] },
      { lines: [zeroMoney[0], zeroMoney[0]] }, { lines: [{ ...zeroMoney[0], customer_id: uuid(1) }] }]) expect({ bad, ok: ok(bad) }).toEqual({ bad, ok: false });
    expect(accountInputSchema.safeParse({ code: '1111', name: 'Bank B', account_group: 'ASSET', money_kind: 'BANK' }).success).toBe(true);
    expect(accountInputSchema.safeParse({ code: '1111', name: 'Bank B', account_group: 'ASSET', money_kind: 'CARD' }).success).toBe(false);
    expect(accountPatchSchema.safeParse({ money_kind: null }).success).toBe(true);
  });
});

it('every new guard prefix has its own answer', () => {
  for (const [prefix, status, code] of [['OPENING_EXISTS', 409, 'OPENING_EXISTS'], ['OPENING_TOO_EARLY', 409, 'OPENING_TOO_EARLY'], ['OPENING_WRITERS_RUNNING', 409, 'OPENING_TRY_AGAIN'],
    ['OPENING_DATE_INVALID', 409, 'OPENING_TRY_AGAIN'], ['OPENING_CUT_OFF_INVALID', 400, 'OPENING_CUT_OFF_INVALID'], ['OPENING_CUT_OFF_FIXED', 409, 'OPENING_CUT_OFF_FIXED'],
    ['OPENING_ACCOUNT', 400, 'OPENING_ACCOUNT_NOT_TYPED'], ['ENTRIES_BEFORE_START', 409, 'ENTRIES_BEFORE_START'], ['MONTH_BEFORE_START', 409, 'MONTH_BEFORE_START']] as const) {
    const mapped = mapAccountsGuard(Object.assign(new Error(`${prefix}: raw text`), { code: 'P0001' })) as AppError;
    expect([prefix, mapped.status, mapped.code]).toEqual([prefix, status, code]);
    expect(mapped.message).not.toContain('raw text');
  }
  expect(mapAccountsGuard(Object.assign(new Error('x'), { code: '23514', constraint: 'acc_account_money_kind_asset' }))).toMatchObject({ status: 400, code: 'MONEY_KIND_NOT_ALLOWED' });
});

describe('the routes (9) with a fake repository', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  const empty: OpeningBalances = { start_date: START, entry: null };
  const month = { id: uuid(1), start_date: '2026-12-01', end_date: '2026-12-31', status: 'LOCKED' as const, changed_by_name: null, changed_at: null, reason: null, over: true, waiting_entries: 0 };
  const yearData: YearData = { id: uuid(2), name: '2026-27', start_date: '2026-12-01', end_date: '2027-06-30', status: 'OPEN', months: [{ ...month, before_start: true }, { ...month, before_start: false }] };
  function setup(auth: AuthContext | null) {
    const accounts = {
      openingBalances: vi.fn<AccountsRepository['openingBalances']>().mockResolvedValue(empty),
      openingPreview: vi.fn<AccountsRepository['openingPreview']>().mockResolvedValue({ blocked_by: [] } as unknown as OpeningPreview),
      saveOpening: vi.fn<AccountsRepository['saveOpening']>().mockResolvedValue(empty),
      years: vi.fn<AccountsRepository['years']>().mockResolvedValue({ today: START, years: [yearData] }),
      getEntry: vi.fn<AccountsRepository['getEntry']>().mockResolvedValue({ kind: 'OPENING', state: 'POSTED', file_count: 0 } as EntryDetailData),
    };
    const app = buildApp({
      repository: { create: vi.fn(), update: vi.fn(), bulkUpdate: vi.fn(), get: vi.fn(), list: vi.fn(), nextSerial: vi.fn() },
      accountsRepository: accounts as unknown as AccountsRepository, authProvider: async () => auth,
    } as unknown as Parameters<typeof buildApp>[0]);
    apps.push(app);
    const call = (method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = method === 'POST' ? { 'idempotency-key': 'key-10-2' } : {}) =>
      app.inject({ method, url: `/api/accounts${url}`, headers, ...(payload === undefined ? {} : { payload }) });
    return { accounts, call };
  }
  const as = (role: string) => withRoleDefaults<AuthContext>({ userId: `${role.toLowerCase()}-1`, role, branchId: 'branch-1' });
  const body = { cut_off_at: CUT, figures_hash: 'a'.repeat(64), lines: zeroMoney };

  it('preview and save: Owner only; the saved view: also accounts.ledger.view; 403 comes before validation', async () => {
    for (const [role, view] of [['ACCOUNTANT', 200], ['MANAGER', 403], ['CASHIER', 403]] as const) {
      const { accounts, call } = setup(as(role));
      expect((await call('GET', '/opening-balances')).statusCode).toBe(view);
      expect((await call('GET', '/opening-balances/preview')).statusCode).toBe(403);
      expect((await call('POST', '/opening-balances', {}, {})).statusCode).toBe(403);
      expect(accounts.openingPreview).not.toHaveBeenCalled();
      expect(accounts.saveOpening).not.toHaveBeenCalled();
    }
    const anonymous = setup(null);
    for (const [method, url] of [['GET', '/opening-balances'], ['GET', '/opening-balances/preview'], ['POST', '/opening-balances']] as const) expect((await anonymous.call(method, url)).statusCode).toBe(401);
    const { accounts, call } = setup(as('OWNER'));
    expect((await call('GET', '/opening-balances/preview')).statusCode).toBe(200);
    expect((await call('POST', '/opening-balances', body, {})).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await call('POST', '/opening-balances', { ...body, reason: 'x' })).json().error).toBe('VALIDATION_ERROR');
    const saved = await call('POST', '/opening-balances', body);
    expect([saved.statusCode, saved.json()]).toEqual([201, empty]);
    expect(accounts.saveOpening).toHaveBeenCalledExactlyOnceWith({ ...body, accept_unvalued_stock: false }, { key: 'key-10-2', hash: expect.stringMatching(/^[0-9a-f]{64}$/) }, expect.objectContaining({ branchId: 'branch-1' }));
  });

  it('`allowed`: no reversal of an opening entry, no reopening of a month before the books begin', async () => {
    const { call } = setup(as('OWNER'));
    expect((await call('GET', `/entries/${uuid(5)}`)).json().allowed.reverse).toBe(false);
    const months = (await call('GET', '/years')).json().years[0].months;
    expect(months.map((m: { allowed: { reopen: boolean } }) => m.allowed.reopen)).toEqual([false, true]);
    expect(months[0]).not.toHaveProperty('before_start');
  });
});
