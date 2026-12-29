import type { Account, AccountGroup, EntryDetail, EntryRow, Ledger, Month, OpeningBalances, OpeningEntry, OpeningPreview, OpeningTypedAccount, TrialBalance, TrialBalanceFigures, Year, YearsAnswer } from '../types';

/* Test data in the shapes of backend/src/accounts/domain/ledger.ts (figures of the pictures docs/design/mahir-10). */

const account = (code: string, name: string, account_group: AccountGroup, extra: Partial<Account> = {}): Account => ({
  id: `acc-${code}`,
  code,
  name,
  account_group,
  system_key: null,
  hand_allowed: true,
  party_kind: null,
  money_kind: null,
  active: true,
  ...extra,
});

export const COUNTER = account('1010', 'Counter ka galla', 'ASSET', { system_key: 'COUNTER_CASH', money_kind: 'CASH', hand_allowed: false });
export const OFFICE = account('1020', 'Office cash', 'ASSET', { system_key: 'OFFICE_CASH', money_kind: 'CASH' });
export const BANK = account('1110', 'HBL', 'ASSET', { money_kind: 'BANK' });
export const SUPPLIERS = account('2010', 'Suppliers ka baqaya', 'LIABILITY', { system_key: 'SUPPLIERS', hand_allowed: false, party_kind: 'SUPPLIER' });
export const CAPITAL = account('3010', 'Owner ka lagaya hua paisa', 'OWNER', { system_key: 'OWNER_CAPITAL' });
export const DRAWINGS = account('3020', 'Owner ne ghar ke liye nikala', 'OWNER', { system_key: 'OWNER_DRAWINGS' });
export const SALES = account('4010', 'Khane ki sale', 'INCOME', { system_key: 'SALES', hand_allowed: false });
export const OTHER_INCOME = account('4090', 'Doosri aamdani', 'INCOME');
export const FOOD_USED = account('5010', 'Istemal hua maal', 'FOOD_COST', { system_key: 'FOOD_USED', hand_allowed: false });
export const POWER = account('6030', 'Bijli', 'EXPENSE');
export const OLD_EXPENSE = account('6080', 'Advertising', 'EXPENSE', { active: false });
export const ACCOUNTS: Account[] = [COUNTER, OFFICE, BANK, SUPPLIERS, CAPITAL, DRAWINGS, SALES, OTHER_INCOME, FOOD_USED, POWER, OLD_EXPENSE];

export function entry(patch: Partial<EntryRow> = {}): EntryRow {
  return {
    id: 'e-33',
    number: 'JV-000033',
    kind: 'EXPENSE',
    entry_date: '2027-02-01',
    narration: 'Oven ki repair',
    reference: null,
    state: 'WAITING',
    amount: '18000.00',
    created_by_name: 'Bilal Khan',
    created_role: 'MANAGER',
    created_at: '2027-02-01T06:00:00.000Z',
    posted_at: null,
    decision: null,
    reverses: null,
    reversal: null,
    file_count: 0,
    allowed: { decide: false, reverse: false, add_file: false },
    ...patch,
  };
}
export const WAITING = entry({ allowed: { decide: true, reverse: false, add_file: true } });
export const POSTED = entry({
  id: 'e-30',
  number: 'JV-000030',
  kind: 'TRANSFER',
  entry_date: '2027-01-31',
  narration: 'Office cash se HBL',
  reference: 'DS 4411',
  state: 'POSTED',
  amount: '800000.00',
  created_by_name: 'Imran Ahmed',
  created_role: 'OWNER',
  posted_at: '2027-01-31T10:00:00.000Z',
  allowed: { decide: false, reverse: true, add_file: true },
});
export const REJECTED = entry({
  id: 'e-24',
  number: 'JV-000024',
  entry_date: '2027-01-23',
  narration: 'Internet',
  state: 'REJECTED',
  amount: '6000.00',
  decision: { outcome: 'REJECTED', reason: 'Bill do dafa likha gaya', by: 'Imran Ahmed', at: '2027-01-24T05:00:00.000Z' },
});
export const REVERSED = entry({
  id: 'e-19',
  number: 'JV-000019',
  kind: 'OWNER_DREW',
  entry_date: '2027-01-18',
  narration: 'Ghar ke liye',
  state: 'REVERSED',
  amount: '250000.00',
  posted_at: '2027-01-18T10:00:00.000Z',
  reversal: { id: 'e-20', number: 'JV-000020' },
});
export const ENTRIES: EntryRow[] = [WAITING, POSTED, REJECTED, REVERSED];

export function detail(row: EntryRow, patch: Partial<EntryDetail> = {}): EntryDetail {
  return {
    ...row,
    lines: [
      { line_no: 1, account: { id: POWER.id, code: POWER.code, name: POWER.name }, debit: row.amount, credit: '0.00', remark: 'December' },
      { line_no: 2, account: { id: BANK.id, code: BANK.code, name: BANK.name }, debit: '0.00', credit: row.amount, remark: null },
    ],
    files: [],
    ...patch,
  };
}

export const LEDGER: Ledger = {
  account: BANK,
  date_from: '2027-01-01',
  date_to: '2027-01-31',
  opening_balance: '620000.00',
  lines: [
    { entry_id: 'e-3', number: 'JV-000003', kind: 'EXPENSE', date: '2027-01-04', narration: 'December ka bijli ka bill', remark: null, debit: '0.00', credit: '310000.00', balance: '310000.00' },
    { entry_id: 'e-8', number: 'JV-000008', kind: 'TRANSFER', date: '2027-01-08', narration: 'JazzCash se bank mein', remark: 'slip 12', debit: '250000.00', credit: '0.00', balance: '560000.00' },
  ],
  totals: { debit: '250000.00', credit: '310000.00' },
  closing_balance: '560000.00',
};

const figures = (patch: Partial<TrialBalanceFigures>): TrialBalanceFigures => ({
  opening_debit: '0.00', opening_credit: '0.00', movement_debit: '0.00', movement_credit: '0.00', closing_debit: '0.00', closing_credit: '0.00', ...patch,
});
export const TRIAL: TrialBalance = {
  date_from: '2027-01-01',
  date_to: '2027-01-31',
  rows: [
    { account: { id: BANK.id, code: BANK.code, name: BANK.name, account_group: 'ASSET' }, ...figures({ opening_debit: '620000.00', movement_debit: '250000.00', movement_credit: '310000.00', closing_debit: '560000.00' }) },
    { account: { id: CAPITAL.id, code: CAPITAL.code, name: CAPITAL.name, account_group: 'OWNER' }, ...figures({ opening_credit: '620000.00', closing_credit: '620000.00' }) },
    { account: { id: POWER.id, code: POWER.code, name: POWER.name, account_group: 'EXPENSE' }, ...figures({ movement_debit: '310000.00', movement_credit: '250000.00', closing_debit: '60000.00' }) },
  ],
  totals: figures({ opening_debit: '620000.00', opening_credit: '620000.00', movement_debit: '560000.00', movement_credit: '560000.00', closing_debit: '620000.00', closing_credit: '620000.00' }),
  difference: '0.00',
};

const month = (id: string, start: string, end: string, patch: Partial<Month> = {}): Month => ({
  id,
  start_date: start,
  end_date: end,
  status: 'OPEN',
  changed_by_name: null,
  changed_at: null,
  reason: null,
  over: true,
  waiting_entries: 0,
  allowed: { lock: false, reopen: false },
  ...patch,
});
export const JANUARY = month('m-1', '2027-01-01', '2027-01-31', { status: 'LOCKED', changed_by_name: 'Imran Ahmed', changed_at: '2027-02-05T06:00:00.000Z', allowed: { lock: false, reopen: true } });
export const FEBRUARY = month('m-2', '2027-02-01', '2027-02-28', { allowed: { lock: true, reopen: false } });
export const MARCH = month('m-3', '2027-03-01', '2027-03-31', { waiting_entries: 2 });
export const APRIL = month('m-4', '2027-04-01', '2027-04-30', { over: false });
export const YEAR: Year = { id: 'y-1', name: '2026-27', start_date: '2027-01-01', end_date: '2027-06-30', status: 'OPEN', months: [JANUARY, FEBRUARY, MARCH, APRIL] };
export const YEARS: YearsAnswer = { today: '2027-04-10', years: [YEAR] };

/* Mahir 10.2: the figures of picture Year in the shapes of backend/src/accounts/domain/opening.ts; bank and people invented. */
export const TEST_BANK = account('1110', 'Bank Alif', 'ASSET', { money_kind: 'BANK' });
export const TEST_WALLET = account('1120', 'Wallet Bay', 'ASSET', { money_kind: 'WALLET' });
export const CUSTOMERS = account('1210', 'Customers ka udhaar', 'ASSET', { system_key: 'CUSTOMERS', hand_allowed: false, party_kind: 'CUSTOMER' });
export const STOCK = account('1310', 'Stock (maal)', 'ASSET', { system_key: 'STOCK', hand_allowed: false });
export const MACHINERY = account('1510', 'Machinery aur furniture', 'ASSET');
export const SALARY_DUE = account('2120', 'Tankhwah jo deni baqi hai', 'LIABILITY');
const typedAccount = (from: Account, required = from.money_kind !== null): OpeningTypedAccount => ({ ...from, required, saved: null });

export const PREVIEW: OpeningPreview = {
  start_date: '2027-01-01',
  cut_off_at: '2027-01-01T04:05:06.789Z',
  figures_hash: 'a'.repeat(64),
  software_rows: [
    { account: COUNTER, debit: '45000.00', credit: '0.00', parts: [
      { id: 'k-1', name: 'Counter 1', debit: '45000.00', credit: '0.00', counted_at: '2026-12-31T18:40:00.000Z' },
      { id: 'k-2', name: 'Counter 2', debit: '0.00', credit: '0.00', counted_at: '2026-12-30T17:15:00.000Z' },
    ] },
    {
      account: CUSTOMERS,
      debit: '132000.50',
      credit: '2000.50',
      parts: [
        { id: 'c-1', name: 'Zubair Test', debit: '132000.50', credit: '0.00', counted_at: null },
        { id: 'c-2', name: 'Advance Test', debit: '0.00', credit: '2000.50', counted_at: null },
      ],
    },
    { account: STOCK, debit: '540000.00', credit: '0.00', parts: [] },
    { account: SUPPLIERS, debit: '0.00', credit: '470000.00', parts: [{ id: 's-1', name: 'Supplier Test', debit: '0.00', credit: '470000.00', counted_at: null }] },
  ],
  unvalued_stock: [],
  typed_accounts: [typedAccount(OFFICE), typedAccount(TEST_BANK), typedAccount(TEST_WALLET), typedAccount(MACHINERY), typedAccount(SALARY_DUE)],
  replaces_entry_id: null,
  saved_entry: null,
  blocked_by: [],
  open_day_date: null,
};
export const UNVALUED: OpeningPreview['unvalued_stock'] = [
  { item_id: 'i-1', item_code: 'ITM-1', item_name: 'Paper cup', location_id: 'l-1', location_name: 'Main Store', quantity: '120.000000', reason: 'NO_RATE' },
  { item_id: 'i-1', item_code: 'ITM-1', item_name: 'Paper cup', location_id: null, location_name: null, quantity: '10.000000', reason: 'NO_RATE' },
  { item_id: 'i-2', item_code: 'ITM-2', item_name: 'Maida', location_id: 'l-1', location_name: 'Main Store', quantity: '-3.500000', reason: 'MINUS' },
];
const savedRow = (from: Account, debit: string, credit: string, remark: string | null = null) => ({ account: from, debit, credit, remark });
export const OPENING_ENTRY: OpeningEntry = {
  id: 'e-op',
  number: 'JV-000041',
  entry_date: '2027-01-01',
  cut_off_at: '2027-01-01T04:05:06.789Z',
  state: 'POSTED',
  created_by_name: 'Imran Ahmed',
  created_at: '2027-01-01T04:30:00.000Z',
  rows: [
    savedRow(COUNTER, '45000.00', '0.00'),
    savedRow(OFFICE, '150000.00', '0.00'),
    savedRow(TEST_BANK, '620000.00', '0.00'),
    savedRow(TEST_WALLET, '85000.00', '0.00'),
    savedRow(CUSTOMERS, '132000.50', '2000.50'),
    savedRow(STOCK, '540000.00', '0.00', '2 items ke baghair (rate nahi ya minus stock)'),
    savedRow(MACHINERY, '1800000.00', '0.00'),
    savedRow(SUPPLIERS, '0.00', '470000.00'),
    savedRow(CAPITAL, '0.00', '2900000.00'),
  ],
  totals: { debit: '3372000.50', credit: '3372000.50' },
};
export const NOT_SAVED: OpeningBalances = { start_date: '2027-01-01', entry: null };
export const SAVED: OpeningBalances = { start_date: '2027-01-01', entry: OPENING_ENTRY };
/** The preview of a correction: nothing has changed since OPENING_ENTRY. */
export const CORRECTION: OpeningPreview = {
  ...PREVIEW,
  cut_off_at: '2027-01-02T04:00:00.000Z',
  figures_hash: 'c'.repeat(64),
  replaces_entry_id: OPENING_ENTRY.id,
  saved_entry: OPENING_ENTRY,
  typed_accounts: PREVIEW.typed_accounts.map(from => {
    const row = OPENING_ENTRY.rows.find(({ account: { id } }) => id === from.id);
    return { ...from, saved: row ? { debit: row.debit, credit: row.credit } : null };
  }),
};
