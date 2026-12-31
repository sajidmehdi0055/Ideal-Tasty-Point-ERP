import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AccountsRepository } from '../../src/accounts/application/accounts-repository.js';
import { ACCOUNT_GROUPS, CHART_SEED, SYSTEM_KEYS } from '../../src/accounts/domain/chart.js';
import {
  accountCells, accountInputSchema, accountPatchSchema, checkBalanced, decisionSchema, entryCells, entryInputSchema, entryListQuerySchema, entryNumberOf,
  firstYearEnd, formatEntryNumber, ledgerCells, ledgerQuerySchema, monthReopenSchema, setupSchema, trialBalanceCells, trialBalanceQuerySchema, yearName,
  type Account, type EntryDetailData, type Ledger, type TrialBalance, type YearData,
} from '../../src/accounts/domain/ledger.js';
import { mapAccountsGuard } from '../../src/accounts/persistence/pg-accounts-repository.js';
import type { AuthContext } from '../../src/auth/context.js';
import { AppError } from '../../src/errors.js';
import { defaultRolePermissions, effectivePermissions, OWNER_ONLY_CODES } from '../../src/identity/domain/permissions.js';
import { csvFile } from '../../src/platform/text/csv.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 10.1 (docs/engineering/mahir-10.1-ledger-core-contract.md 3, 7, 9) without a database: the chart
 * that the set-up creates, request schemas, the exact balance check, year names, numbers, CSV safety, the guards'
 * messages, and every route's permission, key and 404 rules over HTTP with a fake repository.
 */
const A1 = '1e8a523b-6a0f-4a5f-9a43-1f7d2b6c9e10';
const A2 = '2e8a523b-6a0f-4a5f-9a43-1f7d2b6c9e10';
const ENTRY = '3e8a523b-6a0f-4a5f-9a43-1f7d2b6c9e10';
const line = (accountId: string, side: 'debit' | 'credit', amount: string) => ({ account_id: accountId, [side]: amount });
const base = { kind: 'EXPENSE', entry_date: '2027-01-04', narration: 'Bijli ka bill', lines: [line(A1, 'debit', '310000'), line(A2, 'credit', '310000')] };

describe('the chart of the set-up (contract 3.1, design screen 1)', () => {
  it('40 accounts in six groups with unique codes and names; the 24 system keys once each', () => {
    expect(CHART_SEED).toHaveLength(40);
    expect(new Set(CHART_SEED.map(a => a.code)).size).toBe(40);
    expect(new Set(CHART_SEED.map(a => a.name.toLowerCase())).size).toBe(40);
    expect(CHART_SEED.map(a => a.code)).toEqual([...CHART_SEED.map(a => a.code)].sort());
    expect(new Set(CHART_SEED.map(a => a.group))).toEqual(new Set(ACCOUNT_GROUPS));
    expect(CHART_SEED.map(a => a.system_key).filter(Boolean).sort()).toEqual([...SYSTEM_KEYS].sort());
    expect(SYSTEM_KEYS).toHaveLength(24);
    for (const account of CHART_SEED) {
      expect(accountInputSchema.safeParse({ code: account.code, name: account.name, account_group: account.group }).success).toBe(true);
      // The first digit of a design code is its group.
      expect(ACCOUNT_GROUPS[Number(account.code[0]) - 1]).toBe(account.group);
    }
  });

  it('system keys have the codes of contract 3.1; only the four name-list accounts ask for a name; they and the other "Khud" accounts take no hand entry', () => {
    const byKey = Object.fromEntries(CHART_SEED.filter(a => a.system_key).map(a => [a.system_key, a.code]));
    expect(byKey).toEqual({ COUNTER_CASH: '1010', OFFICE_CASH: '1020', CARD_CLEARING: '1130', RIDER_CASH: '1140', CUSTOMERS: '1210', RIDER_DEBT: '1220', DUE_ORDERS: '1240', STOCK: '1310',
      CASH_TO_SORT: '1910', BANK_TO_SORT: '1920', SUPPLIERS: '2010', SALES_TAX: '2110', OWNER_CAPITAL: '3010', OWNER_DRAWINGS: '3020', PAST_PROFIT: '3030', SALES: '4010',
      DELIVERY_INCOME: '4020', DISCOUNT: '4030', REFUND: '4040', FOOD_USED: '5010', WASTAGE: '5020', PURCHASE_TAX: '6100', CASH_DIFFERENCE: '6110', PURCHASE_TAX_CLAIM: '1320' });
    expect(Object.fromEntries(CHART_SEED.filter(a => a.party_kind).map(a => [a.system_key, a.party_kind])))
      .toEqual({ RIDER_CASH: 'RIDER', CUSTOMERS: 'CUSTOMER', RIDER_DEBT: 'RIDER', SUPPLIERS: 'SUPPLIER' });
    expect(CHART_SEED.filter(a => !a.hand_allowed).map(a => a.code)).toEqual(['1010', '1140', '1210', '1220', '1240', '1310', '2010', '2110', '3030', '4010', '4020', '4030', '4040',
      '5010', '5020', '6100', '6110']);
    expect(CHART_SEED.filter(a => !a.hand_allowed).every(a => a.system_key !== null)).toBe(true);
    // Banks and wallets are ordinary accounts (the brief: one "Bank", one "JazzCash / Easypaisa").
    expect(CHART_SEED.filter(a => ['1110', '1120'].includes(a.code))).toMatchObject([{ name: 'Bank', system_key: null, hand_allowed: true },
      { name: 'JazzCash / Easypaisa', system_key: null, hand_allowed: true }]);
  });

  it('the migrations know exactly the same groups and system keys (DUE_ORDERS: 202612310850)', () => {
    const up = readFileSync(resolve('migrations', '202612310500_accounts_ledger_core.sql'), 'utf8').split('-- Down Migration')[0]!;
    const claim = readFileSync(resolve('migrations', '202612310830_accounts_purchase_stock_entries.sql'), 'utf8');
    const list = (after: string, text = up) => [...text.slice(text.indexOf(after)).split(')')[0]!.matchAll(/'([A-Z_]+)'/g)].map(m => m[1]);
    expect(list('account_group IN (')).toEqual([...ACCOUNT_GROUPS]);
    // The list as slice 10.4b (0830) wrote it; UI Counter 7 (0850) adds DUE_ORDERS to whatever list stands, and its Down takes only that one out.
    expect(list('system_key IN (', claim)).toEqual(SYSTEM_KEYS.filter(key => key !== 'DUE_ORDERS'));
    const due = readFileSync(resolve('migrations', '202612310850_pos_due_orders.sql'), 'utf8');
    expect(due).not.toContain('PURCHASE_TAX_CLAIM');
    expect(due.split("uic7_value('acc_account', 'acc_account_system_key_check', 'DUE_ORDERS', true)")).toHaveLength(2);
    expect(due.split("uic7_value('acc_account', 'acc_account_system_key_check', 'DUE_ORDERS', false)")).toHaveLength(2);
  });
});

describe('requests (7)', () => {
  it('an entry: strict, hand kinds only, decimal-string amounts with at most 2 places, plain text', () => {
    const ok = (extra: object) => entryInputSchema.safeParse({ ...base, ...extra }).success;
    expect(ok({})).toBe(true);
    for (const kind of ['EXPENSE', 'MONEY_IN', 'TRANSFER', 'OWNER_DREW', 'JOURNAL']) expect(ok({ kind })).toBe(true);
    for (const kind of ['SORT', 'OPENING', 'REVERSAL', 'AUTO', 'YEAR_CLOSE', 'expense']) expect({ kind, ok: ok({ kind }) }).toEqual({ kind, ok: false });
    for (const amount of ['-5', '1.234', '1e3', ' 5', '', '1234567890123']) expect({ amount, ok: ok({ lines: [line(A1, 'debit', amount), line(A2, 'credit', '5')] }) }).toEqual({ amount, ok: false });
    expect(ok({ lines: [{ account_id: A1, debit: 100 }, line(A2, 'credit', '100')] })).toBe(false);
    expect(ok({ lines: [{ account_id: 'x', debit: '1' }, line(A2, 'credit', '1')] })).toBe(false);
    expect(ok({ lines: [{ ...line(A1, 'debit', '1'), entry_id: ENTRY }, line(A2, 'credit', '1')] })).toBe(false);
    expect(ok({ lines: Array.from({ length: 101 }, () => line(A1, 'debit', '1')) })).toBe(false);
    for (const extra of [{ branch_id: 'b' }, { state: 'POSTED' }, { needs_decision: false }, { entry_number: 1 }, { created_by: A1 }, { event_date: '2027-01-01' }]) expect(ok(extra)).toBe(false);
    for (const extra of [{ narration: ' ' }, { narration: 'x'.repeat(501) }, { narration: 'a\u0000b' }, { reference: '' }, { reference: 'x'.repeat(61) }, { reference: 'a\nb' },
      { entry_date: '2027-02-30' }, { entry_date: '04-01-2027' }]) expect({ extra, ok: ok(extra) }).toEqual({ extra, ok: false });
    expect(entryInputSchema.parse({ ...base, narration: '  Bijli  ', reference: ' CHQ 12 ' })).toMatchObject({ narration: 'Bijli', reference: 'CHQ 12' });
  });

  it('the balance check is exact to the paisa and names what is wrong', () => {
    const reason = (lines: object[]) => {
      try {
        checkBalanced(entryInputSchema.parse({ ...base, lines }).lines);
        return null;
      } catch (error) {
        return (error as AppError).details;
      }
    };
    expect(reason(base.lines)).toBeNull();
    // Sums a float would get wrong.
    expect(reason([line(A1, 'debit', '0.1'), line(A1, 'debit', '0.2'), line(A2, 'credit', '0.3')])).toBeNull();
    expect(reason([line(A1, 'debit', '999999999999.99'), line(A1, 'debit', '999999999999.99'), line(A2, 'credit', '999999999999.99'), line(A2, 'credit', '999999999999.99')])).toBeNull();
    expect(reason([line(A1, 'debit', '999999999999.99'), line(A2, 'credit', '999999999999.98')])).toEqual({ reason: 'SIDES_DIFFER', debit: '999999999999.99', credit: '999999999999.98' });
    expect(reason([line(A1, 'debit', '100'), line(A2, 'credit', '100.00')])).toBeNull();
    expect(reason([line(A1, 'debit', '100'), line(A2, 'credit', '99.99')])).toEqual({ reason: 'SIDES_DIFFER', debit: '100.00', credit: '99.99' });
    expect(reason([line(A1, 'debit', '100')])).toEqual({ reason: 'TOO_FEW_LINES' });
    expect(reason([])).toEqual({ reason: 'TOO_FEW_LINES' });
    expect(reason([line(A1, 'debit', '0'), line(A2, 'credit', '0')])).toEqual({ reason: 'LINE_ONE_SIDE', line: 1 });
    expect(reason([line(A1, 'debit', '5'), { account_id: A2 }])).toEqual({ reason: 'LINE_ONE_SIDE', line: 2 });
    expect(reason([line(A1, 'debit', '5'), { account_id: A2, debit: '5', credit: '5' }])).toEqual({ reason: 'LINE_ONE_SIDE', line: 2 });
    expect(reason([line(A1, 'debit', '5'), { account_id: A2, debit: '0', credit: '5' }])).toBeNull();
  });

  it('accounts, set-up, years, months and decisions', () => {
    expect(accountInputSchema.safeParse({ code: '6195', name: 'Chai pani', account_group: 'EXPENSE' }).success).toBe(true);
    for (const bad of [{ code: '61 95' }, { code: '' }, { code: '-6195' }, { code: '1234567890123' }, { name: ' ' }, { name: 'x'.repeat(81) }, { name: 'a\tb' },
      { account_group: 'PROFIT' }, { system_key: 'SALES' }, { hand_allowed: false }, { party_kind: 'CUSTOMER' }, { active: false }, { branch_id: 'x' }]) {
      expect({ bad, ok: accountInputSchema.safeParse({ code: '6195', name: 'Chai pani', account_group: 'EXPENSE', ...bad }).success }).toEqual({ bad, ok: false });
    }
    expect(accountPatchSchema.safeParse({ name: 'New name' }).success).toBe(true);
    expect(accountPatchSchema.safeParse({ active: false, code: '6196', account_group: 'ASSET' }).success).toBe(true);
    for (const bad of [{}, { system_key: null }, { hand_allowed: true }, { party_kind: null }, { active: 'no' }, { id: A1 }]) expect(accountPatchSchema.safeParse(bad).success).toBe(false);
    expect(setupSchema.safeParse({ start_date: '2027-01-01' }).success).toBe(true);
    for (const bad of ['2027-01-02', '2027-13-01', '1999-12-01', '2100-02-01', '01-01-2027', 20270101]) expect(setupSchema.safeParse({ start_date: bad }).success).toBe(false);
    expect(setupSchema.safeParse({ start_date: '2027-01-01', end_date: '2027-12-31' }).success).toBe(false);
    expect(monthReopenSchema.safeParse({ reason: 'Ek bill reh gaya' }).success).toBe(true);
    for (const bad of [{}, { reason: '' }, { reason: '   ' }, { reason: 'x'.repeat(501) }]) expect(monthReopenSchema.safeParse(bad).success).toBe(false);
    expect(decisionSchema.safeParse({ decision: 'APPROVE' }).success).toBe(true);
    expect(decisionSchema.safeParse({ decision: 'REJECT', reason: 'Bill nahi hai' }).success).toBe(true);
    for (const bad of [{ decision: 'REJECT' }, { decision: 'APPROVE', reason: 'ok' }, { decision: 'APPROVED' }, { decision: 'APPROVE', via_password: true }]) {
      expect(decisionSchema.safeParse(bad).success).toBe(false);
    }
    expect(ledgerQuerySchema.safeParse({ account_id: A1, date_from: '2027-01-01', date_to: '2027-01-31' }).success).toBe(true);
    for (const bad of [{}, { account_id: 'x' }, { account_id: A1, date_from: '2027-02-01', date_to: '2027-01-31' }, { account_id: A1, branch_id: 'b' }]) {
      expect(ledgerQuerySchema.safeParse(bad).success).toBe(false);
    }
    expect(trialBalanceQuerySchema.parse({ hide_empty: 'false' })).toEqual({ hide_empty: false });
    expect(trialBalanceQuerySchema.safeParse({ hide_empty: '0' }).success).toBe(false);
    expect(entryListQuerySchema.safeParse({ state: 'WAITING', kind: 'AUTO', limit: '50', search: 'JV-12' }).success).toBe(true);
    for (const bad of [{ state: 'OPEN' }, { kind: 'x' }, { limit: '0' }, { cursor: 'abc' }, { created_by: A1 }]) expect(entryListQuerySchema.safeParse(bad).success).toBe(false);
  });

  it('PKQ-192 Q-2 (a): the first year ends on the next 30 June and is named by its two years', () => {
    expect(['2027-01-01', '2026-07-01', '2026-12-01', '2027-06-01', '2027-07-01'].map(firstYearEnd))
      .toEqual(['2027-06-30', '2027-06-30', '2027-06-30', '2027-06-30', '2028-06-30']);
    expect(['2027-06-30', '2028-06-30', '2100-06-30', '2001-06-30'].map(yearName)).toEqual(['2026-27', '2027-28', '2099-00', '2000-01']);
  });

  it('entry numbers: JV-000012 / AE-000012, and what a search text names', () => {
    expect([formatEntryNumber('JV', '12'), formatEntryNumber('AE', '1234567')]).toEqual(['JV-000012', 'AE-1234567']);
    expect(entryNumberOf('JV-000012')).toEqual({ series: 'JV', number: '12' });
    expect(entryNumberOf(' ae 7 ')).toEqual({ series: 'AE', number: '7' });
    expect(entryNumberOf('000033')).toEqual({ series: null, number: '33' });
    for (const other of ['SP-000012', 'Bijli', 'JV-', '12a', '']) expect(entryNumberOf(other)).toBeNull();
  });
});

describe('CSV files and guard messages', () => {
  const account: Account = { id: A1, code: '6030', name: '=HYPERLINK("x")', account_group: 'EXPENSE', system_key: null, hand_allowed: true, party_kind: null, money_kind: null, active: true };
  it('text cells are safe for a spreadsheet, money cells are plain numbers', () => {
    expect(csvFile(['Code'], [accountCells(account)])).toContain(`6030,"'=HYPERLINK(""x"")",EXPENSE,Hand,,Yes`);
    expect(accountCells({ ...account, name: 'Stock', hand_allowed: false, system_key: 'STOCK', active: false }).map(cell => Object.values(cell)[0]))
      .toEqual(['6030', 'Stock', 'EXPENSE', 'Software', null, 'No']);
    expect(accountCells({ ...account, system_key: 'OFFICE_CASH' })[3]).toEqual({ text: 'Software and hand' });
    const entry = { id: ENTRY, number: 'JV-000003', kind: 'EXPENSE', entry_date: '2027-01-04', narration: '+92 300', reference: null, state: 'POSTED', amount: '310000.00',
      created_by_name: 'Ali', created_role: 'ACCOUNTANT', created_at: '2027-01-04T05:00:00.000Z', posted_at: null,
      decision: { outcome: 'APPROVED', reason: null, by: 'Owner', at: '2027-01-04T06:00:00.000Z' }, reverses: null, reversal: null, file_count: 0 } as const;
    expect(csvFile(['x'], [entryCells(entry)]).split('\r\n')[1]).toBe(`JV-000003,2027-01-04,EXPENSE,'+92 300,,310000.00,POSTED,Ali,2027-01-04T05:00:00.000Z,Owner,`);
    const ledger: Ledger = { account, date_from: '2027-01-01', date_to: null, opening_balance: '-620000.00', closing_balance: '-930000.00', totals: { debit: '0.00', credit: '310000.00' },
      lines: [{ entry_id: ENTRY, number: 'JV-000003', kind: 'EXPENSE', date: '2027-01-04', narration: 'Bijli', remark: null, debit: '0.00', credit: '310000.00', balance: '-930000.00' }] };
    expect(csvFile(['x'], ledgerCells(ledger)).split('\r\n').slice(1, 4)).toEqual(['2027-01-01,,Opening balance,,,,-620000.00', '2027-01-04,JV-000003,Bijli,,0.00,310000.00,-930000.00',
      ',,Total,,0.00,310000.00,-930000.00']);
    const figures = { opening_debit: '1.00', opening_credit: '0.00', movement_debit: '2.00', movement_credit: '3.00', closing_debit: '0.00', closing_credit: '0.00' };
    const trial: TrialBalance = { date_from: null, date_to: null, rows: [{ account, ...figures }], totals: figures, difference: '0.00' };
    expect(csvFile(['x'], trialBalanceCells(trial)).split('\r\n').slice(1, 3)).toEqual([`6030,"'=HYPERLINK(""x"")",1.00,0.00,2.00,3.00,0.00,0.00`, ',Total,1.00,0.00,2.00,3.00,0.00,0.00']);
  });

  it('the guards: a known prefix or constraint becomes its API error without the raw text; anything else stays an unexpected error', () => {
    const raised = (message: string, code = 'P0001', constraint?: string) => Object.assign(new Error(message), { code, ...(constraint ? { constraint } : {}) });
    const expected: Record<string, [number, string]> = {
      MONTH_LOCKED: [409, 'MONTH_LOCKED'], NO_YEAR: [409, 'NO_YEAR'], YEAR_CLOSED: [409, 'YEAR_CLOSED'], YEAR_OVERLAP: [409, 'YEAR_OVERLAP'],
      MONTH_NOT_OVER: [409, 'MONTH_NOT_OVER'], MONTH_HAS_WAITING: [409, 'MONTH_HAS_WAITING'], MONTH_STATE_CHANGED: [409, 'MONTH_STATE_CHANGED'],
      ACCOUNT_INACTIVE: [409, 'ACCOUNT_INACTIVE'], ACCOUNT_NOT_BY_HAND: [409, 'ACCOUNT_NOT_BY_HAND'], ACCOUNT_IN_USE: [409, 'ACCOUNT_IN_USE'],
      SYSTEM_ACCOUNT: [409, 'SYSTEM_ACCOUNT'], ACCOUNT_NOT_FOUND: [404, 'ACCOUNT_NOT_FOUND'], PARTY_NOT_FOUND: [404, 'PARTY_NOT_FOUND'], PARTY_REQUIRED: [400, 'PARTY_REQUIRED'],
      ENTRY_NOT_BALANCED: [400, 'ENTRY_NOT_BALANCED'], ENTRY_NOT_WAITING: [409, 'ENTRY_NOT_WAITING'], ENTRY_NOT_POSTED: [409, 'ENTRY_NOT_POSTED'],
      REVERSAL_EXISTS: [409, 'REVERSAL_EXISTS'], ENTRY_IS_AUTOMATIC: [409, 'ENTRY_IS_AUTOMATIC'], ENTRY_IS_REVERSAL: [409, 'ENTRY_IS_REVERSAL'],
      ACC_OWNER_ONLY: [403, 'FORBIDDEN'], ACTOR_INVALID: [403, 'FORBIDDEN'],
    };
    for (const [prefix, [status, code]] of Object.entries(expected)) {
      const mapped = mapAccountsGuard(raised(`${prefix}: raw text with user 42`));
      expect({ prefix, mapped }).toMatchObject({ prefix, mapped: { status, code } });
      expect(String((mapped as Error).message)).not.toContain('raw text');
    }
    // Every prefix the migration raises is mapped (none would become a 500).
    const up = readFileSync(resolve('migrations', '202612310500_accounts_ledger_core.sql'), 'utf8').split('-- Down Migration')[0]!;
    const prefixes = [...new Set([...up.matchAll(/RAISE EXCEPTION '([A-Z_]+):/g)].map(m => m[1]!))].sort();
    expect(prefixes.filter(prefix => !['ENTRY_KIND_NOT_BUILT', 'REVERSAL_NOT_MIRROR'].includes(prefix))).toEqual(Object.keys(expected).sort());
    expect(mapAccountsGuard(raised('x', '23505', 'acc_account_code_unique'))).toMatchObject({ status: 409, code: 'ACCOUNT_CODE_EXISTS' });
    expect(mapAccountsGuard(raised('x', '23505', 'acc_account_name_unique'))).toMatchObject({ status: 409, code: 'ACCOUNT_NAME_EXISTS' });
    expect(mapAccountsGuard(raised('x', '23505', 'acc_entry_decision_entry_unique'))).toMatchObject({ status: 409, code: 'ENTRY_NOT_WAITING' });
    expect(mapAccountsGuard(raised('x', '23505', 'acc_year_start_unique'))).toMatchObject({ status: 409, code: 'YEAR_OVERLAP' });
    for (const constraint of ['acc_entry_line_customer_fk', 'acc_entry_line_rider_fk', 'acc_entry_line_supplier_id_fkey', 'acc_entry_line_staff_id_fkey']) {
      expect(mapAccountsGuard(raised('x', '23503', constraint))).toMatchObject({ status: 404, code: 'PARTY_NOT_FOUND' });
    }
    const known = new AppError(409, 'NOT_SET_UP', 'x');
    for (const other of [raised('Entry line: a line is written only together with its entry'), raised('REVERSAL_NOT_MIRROR: x'), raised('ENTRY_KIND_NOT_BUILT: x'),
      raised('MONTH_LOCKED: x', '23505'), raised('x', '23505', 'acc_entry_number_unique'), raised('x', '23503', 'acc_entry_line_account_fk'), new Error('x'), known]) {
      expect(mapAccountsGuard(other)).toBe(other);
    }
  });
});

describe('over HTTP without a database', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  const unused = {
    repository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), get: vi.fn() },
    uomRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
    brandRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
    packVariantRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
    supplierRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
    purchaseRecordRepository: { create: vi.fn(), list: vi.fn(), getRateComparison: vi.fn() },
    stockLocationRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
    stockRepository: { createOpening: vi.fn(), createAdjustment: vi.fn(), listBalances: vi.fn(), listMovements: vi.fn(), listNegativeBalances: vi.fn() },
    goodsReceiptRepository: { create: vi.fn(), list: vi.fn(), get: vi.fn() },
    purchaseOrderRepository: { create: vi.fn(), update: vi.fn(), cancel: vi.fn(), close: vi.fn(), list: vi.fn(), get: vi.fn() },
    stockTransferRepository: { send: vi.fn(), receive: vi.fn(), cancel: vi.fn(), list: vi.fn(), get: vi.fn() },
  };
  const account: Account = { id: A1, code: '6030', name: 'Bijli', account_group: 'EXPENSE', system_key: null, hand_allowed: true, party_kind: null, money_kind: null, active: true };
  const detail = (extra: Partial<EntryDetailData> = {}): EntryDetailData => ({
    id: ENTRY, number: 'JV-000003', kind: 'EXPENSE', entry_date: '2027-01-04', narration: 'Bijli', reference: null, state: 'POSTED', amount: '310000.00',
    created_by_name: 'Ali', created_role: 'ACCOUNTANT', created_at: '2027-01-04T05:00:00.000Z', posted_at: '2027-01-04T06:00:00.000Z', decision: null, reverses: null,
    reversal: null, file_count: 0, lines: [], files: [], ...extra,
  });
  const yearData: YearData = { id: A2, name: '2026-27', start_date: '2027-01-01', end_date: '2027-06-30', status: 'OPEN', months: [
    { id: A1, start_date: '2027-01-01', end_date: '2027-01-31', status: 'OPEN', changed_by_name: null, changed_at: null, reason: null, over: true, waiting_entries: 0 },
    { id: A2, start_date: '2027-02-01', end_date: '2027-02-28', status: 'OPEN', changed_by_name: null, changed_at: null, reason: null, over: true, waiting_entries: 2 },
    { id: ENTRY, start_date: '2027-03-01', end_date: '2027-03-31', status: 'LOCKED', changed_by_name: 'Owner', changed_at: '2027-04-02T05:00:00.000Z', reason: null, over: true, waiting_entries: 0 },
    { id: ENTRY, start_date: '2027-04-01', end_date: '2027-04-30', status: 'OPEN', changed_by_name: null, changed_at: null, reason: null, over: false, waiting_entries: 0 },
  ] };
  function setup(auth: AuthContext | null) {
    const accounts = {
      listAccounts: vi.fn<AccountsRepository['listAccounts']>().mockResolvedValue([account]),
      createAccount: vi.fn<AccountsRepository['createAccount']>().mockResolvedValue(account),
      updateAccount: vi.fn<AccountsRepository['updateAccount']>().mockResolvedValue(account),
      setup: vi.fn<AccountsRepository['setup']>().mockResolvedValue({ accounts: [account], years: [yearData] }),
      years: vi.fn<AccountsRepository['years']>().mockResolvedValue({ today: '2027-04-10', years: [yearData] }),
      createYear: vi.fn<AccountsRepository['createYear']>().mockResolvedValue(yearData),
      setMonthState: vi.fn<AccountsRepository['setMonthState']>().mockResolvedValue(yearData),
      openingBalances: vi.fn<AccountsRepository['openingBalances']>(),
      openingPreview: vi.fn<AccountsRepository['openingPreview']>(),
      saveOpening: vi.fn<AccountsRepository['saveOpening']>(),
      createEntry: vi.fn<AccountsRepository['createEntry']>().mockResolvedValue(detail()),
      listEntries: vi.fn<AccountsRepository['listEntries']>().mockResolvedValue({ rows: [detail()], next_cursor: 'next' }),
      exportEntries: vi.fn<AccountsRepository['exportEntries']>().mockResolvedValue([detail()]),
      getEntry: vi.fn<AccountsRepository['getEntry']>().mockResolvedValue(detail()),
      decide: vi.fn<AccountsRepository['decide']>().mockResolvedValue(detail()),
      reverse: vi.fn<AccountsRepository['reverse']>().mockResolvedValue(detail({ kind: 'REVERSAL' })),
      addFile: vi.fn<AccountsRepository['addFile']>().mockResolvedValue(null),
      file: vi.fn<AccountsRepository['file']>().mockResolvedValue(null),
      ledger: vi.fn<AccountsRepository['ledger']>().mockResolvedValue(null),
      trialBalance: vi.fn<AccountsRepository['trialBalance']>().mockResolvedValue({ date_from: null, date_to: null, rows: [], totals: {
        opening_debit: '0.00', opening_credit: '0.00', movement_debit: '0.00', movement_credit: '0.00', closing_debit: '0.00', closing_credit: '0.00' }, difference: '0.00' }),
      // Mahir 10.3, tested in mahir-10.3-counter-entries.test.ts.
      links: vi.fn<AccountsRepository['links']>(),
      setLink: vi.fn<AccountsRepository['setLink']>(),
      toSort: vi.fn<AccountsRepository['toSort']>(),
      exportToSort: vi.fn<AccountsRepository['exportToSort']>(),
      sortEntry: vi.fn<AccountsRepository['sortEntry']>(),
      checks: vi.fn<AccountsRepository['checks']>(),
      booksBegun: vi.fn<AccountsRepository['booksBegun']>(),
      postingBranches: vi.fn<AccountsRepository['postingBranches']>(),
      pendingDays: vi.fn<AccountsRepository['pendingDays']>(),
      postDay: vi.fn<AccountsRepository['postDay']>(),
      // Mahir 10.4b, tested in mahir-10.4b-stock-entries.test.ts.
      closePreview: vi.fn<AccountsRepository['closePreview']>(),
      purchaseTax: vi.fn<AccountsRepository['purchaseTax']>(),
      setPurchaseTax: vi.fn<AccountsRepository['setPurchaseTax']>(),
      sortPairs: vi.fn<AccountsRepository['sortPairs']>(),
      pendingEvents: vi.fn<AccountsRepository['pendingEvents']>(),
      postEvent: vi.fn<AccountsRepository['postEvent']>(),
    } satisfies AccountsRepository;
    const app = buildApp({ ...unused, accountsRepository: accounts, authProvider: async () => auth });
    apps.push(app);
    const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, headers: Record<string, string> = method === 'POST' ? { 'idempotency-key': 'key-10-1' } : {}) =>
      app.inject({ method, url: `/api/accounts${url}`, headers, ...(payload === undefined ? {} : { payload }) });
    return { app, accounts, call };
  }
  const as = (role: string, extra: string[] = []) => {
    const context = withRoleDefaults<AuthContext>({ userId: `${role.toLowerCase()}-1`, role, branchId: 'branch-1' });
    return { ...context, permissions: new Set([...context.permissions!, ...extra]) };
  };

  it('the starting roles of contract 7 (PKQ-192): who holds which accounts code', () => {
    const accountsOf = (role: string) => defaultRolePermissions(role).filter(code => code.startsWith('accounts.'));
    expect(accountsOf('OWNER')).toEqual(['accounts.entry.record', 'accounts.ledger.view', 'accounts.chart.manage', 'accounts.period.lock', 'accounts.entry.approve', 'accounts.period.reopen']);
    expect(accountsOf('ACCOUNTANT')).toEqual(['accounts.entry.record', 'accounts.ledger.view']);
    expect(accountsOf('MANAGER')).toEqual(['accounts.entry.record']);
    for (const role of ['CASHIER', 'STORE_KEEPER', 'KITCHEN', 'STATION']) expect(accountsOf(role)).toEqual([]);
    expect([...OWNER_ONLY_CODES].filter(code => code.startsWith('accounts.')).sort()).toEqual(['accounts.entry.approve', 'accounts.period.reopen']);
    // The Owner may give chart, month lock and ledger to others; approval and reopening never, whatever is stored.
    const granted = effectivePermissions('MANAGER', defaultRolePermissions('MANAGER'), ['accounts.chart.manage', 'accounts.period.lock', 'accounts.ledger.view',
      'accounts.entry.approve', 'accounts.period.reopen'].map(code => ({ code, effect: 'GRANT' as const })));
    expect(granted.filter(code => code.startsWith('accounts.'))).toEqual(['accounts.entry.record', 'accounts.ledger.view', 'accounts.chart.manage', 'accounts.period.lock']);
    expect(effectivePermissions('STATION', ['accounts.entry.record'], [{ code: 'accounts.ledger.view', effect: 'GRANT' }])).toEqual([]);
  });

  it('401 without a login and 403 without the code come before any validation or repository call', async () => {
    const anonymous = setup(null);
    expect((await anonymous.call('GET', '/accounts')).statusCode).toBe(401);
    expect((await anonymous.call('POST', '/entries', base)).statusCode).toBe(401);
    const cashier = setup(as('CASHIER'));
    for (const [method, url, payload] of [['GET', '/accounts'], ['GET', '/years'], ['GET', '/entries'], ['GET', `/entries/${ENTRY}`], ['GET', '/ledger'], ['GET', '/trial-balance'],
      ['POST', '/entries', {}], ['POST', '/setup', {}], ['POST', '/years', {}], ['POST', '/accounts', {}], ['PATCH', `/accounts/${A1}`, {}],
      ['POST', `/months/${A1}/lock`, {}], ['POST', `/months/${A1}/reopen`, {}], ['POST', `/entries/${ENTRY}/decision`, {}], ['POST', `/entries/${ENTRY}/reversal`, {}],
      ['GET', '/accounts/export.csv'], ['GET', '/entries/export.csv'], ['GET', '/ledger/export.csv'], ['GET', '/trial-balance/export.csv']] as const) {
      const response = await cashier.call(method, url, payload, {});
      expect({ url, status: response.statusCode, error: response.json().error }).toEqual({ url, status: 403, error: 'FORBIDDEN' });
    }
    for (const mock of Object.values(cashier.accounts)) expect(mock).not.toHaveBeenCalled();
  });

  it('a write needs an Idempotency-Key; a malformed id is a 404; a missing record is a 404', async () => {
    const owner = setup(as('OWNER'));
    for (const [url, payload] of [['/entries', base], ['/setup', { start_date: '2027-01-01' }], ['/years', { start_date: '2027-07-01' }],
      ['/accounts', { code: '6195', name: 'Chai', account_group: 'EXPENSE' }], [`/months/${A1}/lock`, {}], [`/months/${A1}/reopen`, { reason: 'x' }],
      [`/entries/${ENTRY}/decision`, { decision: 'APPROVE' }], [`/entries/${ENTRY}/reversal`, { reason: 'x' }]] as const) {
      expect({ url, error: (await owner.call('POST', url, payload, {})).json().error }).toEqual({ url, error: 'IDEMPOTENCY_KEY_REQUIRED' });
      expect({ url, error: (await owner.call('POST', url, payload, { 'idempotency-key': 'has space' })).json().error }).toEqual({ url, error: 'INVALID_IDEMPOTENCY_KEY' });
      expect({ url, status: (await owner.call('POST', url, payload)).statusCode < 300 }).toEqual({ url, status: true });
    }
    expect((await owner.call('GET', '/entries/not-an-id')).json()).toMatchObject({ error: 'ENTRY_NOT_FOUND' });
    expect((await owner.call('POST', '/entries/not-an-id/decision', { decision: 'APPROVE' })).json()).toMatchObject({ error: 'ENTRY_NOT_FOUND' });
    expect((await owner.call('PATCH', '/accounts/not-an-id', { name: 'x' })).json()).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' });
    expect((await owner.call('POST', '/months/7/lock', {})).json()).toMatchObject({ error: 'MONTH_NOT_FOUND' });
    owner.accounts.getEntry.mockResolvedValue(null);
    owner.accounts.updateAccount.mockResolvedValue(null);
    owner.accounts.setMonthState.mockResolvedValue(null);
    owner.accounts.decide.mockResolvedValue(null);
    owner.accounts.reverse.mockResolvedValue(null);
    expect((await owner.call('GET', `/entries/${ENTRY}`)).statusCode).toBe(404);
    expect((await owner.call('PATCH', `/accounts/${A1}`, { name: 'x' })).statusCode).toBe(404);
    expect((await owner.call('POST', `/months/${A1}/lock`, {})).statusCode).toBe(404);
    expect((await owner.call('POST', `/entries/${ENTRY}/decision`, { decision: 'APPROVE' })).statusCode).toBe(404);
    expect((await owner.call('POST', `/entries/${ENTRY}/reversal`, { reason: 'x' })).statusCode).toBe(404);
    expect((await owner.call('GET', `/ledger?account_id=${A1}`)).json()).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' });
  });

  it('an unbalanced entry never reaches the repository; a good one goes with the key, a hash and the caller\'s branch', async () => {
    const accountant = setup(as('ACCOUNTANT'));
    const bad = await accountant.call('POST', '/entries', { ...base, lines: [line(A1, 'debit', '10'), line(A2, 'credit', '9')] });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: 'ENTRY_NOT_BALANCED', message: 'Both sides of an entry must be equal', reason: 'SIDES_DIFFER', debit: '10.00', credit: '9.00' }]);
    expect((await accountant.call('POST', '/entries', { ...base, lines: [line(A1, 'debit', '10')] })).json()).toMatchObject({ error: 'ENTRY_NOT_BALANCED', reason: 'TOO_FEW_LINES' });
    expect((await accountant.call('POST', '/entries', { ...base, branch_id: 'branch-2' })).statusCode).toBe(400);
    expect(accountant.accounts.createEntry).not.toHaveBeenCalled();
    const saved = await accountant.call('POST', '/entries', base);
    expect(saved.statusCode).toBe(201);
    const [input, retry, auth] = accountant.accounts.createEntry.mock.calls[0]!;
    expect(input).toMatchObject({ kind: 'EXPENSE', entry_date: '2027-01-04' });
    expect(retry).toEqual({ key: 'key-10-1', hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(auth).toMatchObject({ userId: 'accountant-1', branchId: 'branch-1' });
    // Another body under the same key has another hash (the repository answers 409 IDEMPOTENCY_CONFLICT with it).
    await accountant.call('POST', '/entries', { ...base, narration: 'Gas' });
    expect(accountant.accounts.createEntry.mock.calls[1]![1].hash).not.toBe(retry.hash);
  });

  it('Q-16 (a): a Manager reads, reverses and adds files only to his own entries; with accounts.ledger.view all', async () => {
    const manager = setup(as('MANAGER'));
    await manager.call('GET', '/entries');
    await manager.call('GET', `/entries/${ENTRY}`);
    await manager.call('POST', `/entries/${ENTRY}/reversal`, { reason: 'Ghalti' });
    expect(manager.accounts.listEntries.mock.calls[0]![1]).toEqual({ own: true });
    expect(manager.accounts.getEntry.mock.calls[0]![1]).toEqual({ own: true });
    expect(manager.accounts.reverse.mock.calls[0]![2]).toEqual({ own: true });
    for (const url of ['/ledger', '/trial-balance', '/years', '/entries/export.csv']) expect((await manager.call('GET', url)).statusCode).toBe(403);
    expect((await manager.call('GET', '/accounts')).json()).toEqual([account]);
    for (const context of [as('ACCOUNTANT'), as('OWNER'), as('MANAGER', ['accounts.ledger.view'])]) {
      const reader = setup(context);
      await reader.call('GET', '/entries');
      await reader.call('GET', `/entries/${ENTRY}`);
      await reader.call('POST', `/entries/${ENTRY}/reversal`, { reason: 'Ghalti' });
      expect(reader.accounts.listEntries.mock.calls[0]![1]).toEqual({ own: false });
      expect(reader.accounts.getEntry.mock.calls[0]![1]).toEqual({ own: false });
      expect(reader.accounts.reverse.mock.calls[0]![2]).toEqual({ own: false });
    }
    const paged = await manager.call('GET', '/entries?limit=1');
    expect(paged.headers['x-next-cursor']).toBe('next');
  });

  it('`allowed` follows the state and the caller\'s codes (no dead buttons)', async () => {
    const states: [Partial<EntryDetailData>, string, object][] = [
      [{ state: 'WAITING' }, 'OWNER', { decide: true, reverse: false, add_file: true }],
      [{ state: 'WAITING' }, 'ACCOUNTANT', { decide: false, reverse: false, add_file: true }],
      [{ state: 'POSTED' }, 'ACCOUNTANT', { decide: false, reverse: true, add_file: true }],
      [{ state: 'POSTED', kind: 'AUTO' }, 'OWNER', { decide: false, reverse: false, add_file: true }],
      [{ state: 'POSTED', kind: 'REVERSAL' }, 'OWNER', { decide: false, reverse: false, add_file: true }],
      [{ state: 'REVERSED' }, 'OWNER', { decide: false, reverse: false, add_file: true }],
      [{ state: 'REVERSAL_WAITING' }, 'OWNER', { decide: false, reverse: false, add_file: true }],
      [{ state: 'REJECTED', file_count: 5 }, 'OWNER', { decide: false, reverse: false, add_file: false }],
    ];
    for (const [entry, role, allowed] of states) {
      const ctx = setup(as(role));
      ctx.accounts.getEntry.mockResolvedValue(detail(entry));
      expect({ entry, role, allowed: (await ctx.call('GET', `/entries/${ENTRY}`)).json().allowed }).toEqual({ entry, role, allowed });
    }
    const viewer = setup(as('CASHIER', ['accounts.ledger.view']));
    expect((await viewer.call('GET', `/entries/${ENTRY}`)).json().allowed).toEqual({ decide: false, reverse: false, add_file: false });
    // Months: lock only a finished open month without waiting entries; reopen only for the Owner.
    const allowedOf = async (context: AuthContext) => (await setup(context).call('GET', '/years')).json().years[0].months.map((m: { allowed: object }) => m.allowed);
    expect(await allowedOf(as('OWNER'))).toEqual([{ lock: true, reopen: false }, { lock: false, reopen: false }, { lock: false, reopen: true }, { lock: false, reopen: false }]);
    expect(await allowedOf(as('MANAGER', ['accounts.period.lock']))).toEqual([{ lock: true, reopen: false }, { lock: false, reopen: false }, { lock: false, reopen: false }, { lock: false, reopen: false }]);
    expect(await allowedOf(as('ACCOUNTANT'))).toEqual(Array.from({ length: 4 }, () => ({ lock: false, reopen: false })));
    const closed = setup(as('OWNER'));
    closed.accounts.years.mockResolvedValue({ today: '2027-04-10', years: [{ ...yearData, status: 'CLOSED' }] });
    expect((await closed.call('GET', '/years')).json().years[0].months.every((m: { allowed: { lock: boolean; reopen: boolean } }) => !m.allowed.lock && !m.allowed.reopen)).toBe(true);
  });

  it('chart, set-up, years and month lock: who may, and what reaches the repository', async () => {
    const owner = setup(as('OWNER'));
    expect((await owner.call('POST', '/setup', { start_date: '2027-01-01' })).statusCode).toBe(201);
    expect(owner.accounts.setup.mock.calls[0]![0]).toBe('2027-01-01');
    expect((await owner.call('POST', '/setup', { start_date: '2027-01-15' })).statusCode).toBe(400);
    expect((await owner.call('POST', `/months/${A1}/reopen`, { reason: ' Ek bill reh gaya ' })).statusCode).toBe(200);
    expect(owner.accounts.setMonthState.mock.calls[0]!.slice(0, 3)).toEqual([A1, 'REOPEN', 'Ek bill reh gaya']);
    expect((await owner.call('POST', `/months/${A1}/reopen`, {})).statusCode).toBe(400);
    expect((await owner.call('POST', `/months/${A1}/lock`, { reason: 'x' })).statusCode).toBe(400);
    expect((await owner.call('POST', `/months/${A1}/lock`, {})).statusCode).toBe(200);
    expect(owner.accounts.setMonthState.mock.calls[1]!.slice(0, 3)).toEqual([A1, 'LOCK', null]);
    expect((await owner.call('POST', '/accounts', { code: '6195', name: 'Chai pani', account_group: 'EXPENSE' })).statusCode).toBe(201);
    expect((await owner.call('PATCH', `/accounts/${A1}`, { system_key: 'SALES' })).statusCode).toBe(400);
    expect((await owner.call('PATCH', `/accounts/${A1}`, { active: false })).statusCode).toBe(200);
    expect(owner.accounts.updateAccount.mock.calls[0]!.slice(0, 2)).toEqual([A1, { active: false }]);
    // The Accountant has none of the Owner's four codes; a Manager given chart and lock still cannot set up or reopen.
    const accountant = setup(as('ACCOUNTANT'));
    for (const [method, url, payload] of [['POST', '/setup', { start_date: '2027-01-01' }], ['POST', '/years', { start_date: '2027-07-01' }],
      ['POST', '/accounts', { code: '6195', name: 'Chai', account_group: 'EXPENSE' }], ['PATCH', `/accounts/${A1}`, { name: 'x' }], ['POST', `/months/${A1}/lock`, {}],
      ['POST', `/months/${A1}/reopen`, { reason: 'x' }], ['POST', `/entries/${ENTRY}/decision`, { decision: 'APPROVE' }]] as const) {
      expect({ url, status: (await accountant.call(method, url, payload)).statusCode }).toEqual({ url, status: 403 });
    }
    expect((await accountant.call('GET', '/years')).statusCode).toBe(200);
    const trusted = setup(as('MANAGER', ['accounts.chart.manage', 'accounts.period.lock']));
    expect((await trusted.call('POST', '/years', { start_date: '2027-07-01' })).statusCode).toBe(201);
    expect((await trusted.call('POST', `/months/${A1}/lock`, {})).statusCode).toBe(200);
    expect((await trusted.call('GET', '/years')).statusCode).toBe(200);
    expect((await trusted.call('POST', `/months/${A1}/reopen`, { reason: 'x' })).statusCode).toBe(403);
    expect((await trusted.call('POST', '/setup', { start_date: '2027-01-01' })).statusCode).toBe(403);
    expect((await trusted.call('POST', `/entries/${ENTRY}/decision`, { decision: 'APPROVE' })).statusCode).toBe(403);
  });

  it('no route deletes, and an entry is never edited', async () => {
    const owner = setup(as('OWNER'));
    for (const [method, url] of [['DELETE', `/entries/${ENTRY}`], ['PATCH', `/entries/${ENTRY}`], ['PUT', `/entries/${ENTRY}`], ['DELETE', `/accounts/${A1}`],
      ['DELETE', `/months/${A1}`], ['DELETE', `/entries/${ENTRY}/decision`], ['DELETE', `/entries/${ENTRY}/files/${A1}`]] as const) {
      const response = await owner.app.inject({ method, url: `/api/accounts${url}`, payload: {} });
      expect({ url, method, status: response.statusCode }).toEqual({ url, method, status: 404 });
    }
  });
});
