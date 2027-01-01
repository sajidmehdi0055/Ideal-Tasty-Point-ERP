import type {
  Account,
  AccountGroup,
  AccountLink,
  CheckedDay,
  Checks,
  ClosePreview,
  EntryDetail,
  EntryRow,
  FoodFigures,
  Ledger,
  Links,
  Month,
  MonthClose,
  OpeningBalances,
  OpeningEntry,
  OpeningPreview,
  OpeningTypedAccount,
  NamedPendingEvent,
  PendingEvent,
  PurchaseTax,
  SortPair,
  ToSortLine,
  ToSortPage,
  TrialBalance,
  TrialBalanceFigures,
  Year,
  YearsAnswer,
} from '../types';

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

/* Mahir 10.3: the pictures AutoEntries, Links, Sort and Checks in the shapes of backend/src/accounts/domain/counter.ts. */
export const GAS = account('6040', 'Gas', 'EXPENSE');
export const ADVANCE = account('1230', 'Staff ka advance', 'ASSET');
export const DIFFERENCE = account('6110', 'Galle mein cash ka farq', 'EXPENSE', { system_key: 'CASH_DIFFERENCE', hand_allowed: false });
export const CASH_TO_SORT = account('1910', 'Cash, sort karna baqi', 'ASSET', { system_key: 'CASH_TO_SORT' });
export const OLD_BANK = account('1115', 'Bank Bay', 'ASSET', { money_kind: 'BANK', active: false });
export const COUNTER_ACCOUNTS: Account[] = [COUNTER, OFFICE, TEST_BANK, OLD_BANK, TEST_WALLET, ADVANCE, CASH_TO_SORT, DRAWINGS, GAS, OLD_EXPENSE, DIFFERENCE];

const link = (id: string, name: string, to: Account | null, fits: boolean | null = to ? true : null, active = true): AccountLink => ({ id, name, active, account: to, fits });
export const LINKS: Links = {
  heads: [link('h-gas', 'Gas', GAS), link('h-chai', 'Chai pani', null), link('h-old', 'Purana kharcha', ADVANCE, true, false)],
  methods: [{ ...link('p-a', 'Wallet A', TEST_WALLET), kind: 'ONLINE' }, { ...link('p-b', 'Bank transfer', OLD_BANK, false), kind: 'BANK' }],
};

export function sortLine(patch: Partial<ToSortLine> = {}): ToSortLine {
  return {
    line_id: 'l-gas', account: 'CASH', entry_id: 'e-ae2', entry_number: 'AE-000002', kind: 'AUTO', rule: 'C10', date: '2027-01-02', days_old: 5, remark: 'Gas cylinder', narration: 'Counter, 2 Jan',
    debit: '4500.00', credit: '0.00', sorted_amount: '0.00', waiting_amount: '0.00', left_amount: '4500.00', reversal_waiting: false, ...patch,
  };
}
export const SORT_LINES: ToSortLine[] = [
  sortLine(),
  sortLine({ line_id: 'l-supplier', date: '2027-01-03', remark: 'Supplier ko diya', debit: '12000.00', waiting_amount: '12000.00', left_amount: '0.00' }),
  sortLine({ line_id: 'l-advance', date: '2027-01-04', remark: 'Staff ko advance', debit: '5000.00', sorted_amount: '2000.00', left_amount: '3000.00' }),
  sortLine({ line_id: 'l-in', date: '2027-01-05', remark: 'Khula cash, office se', debit: '0.00', credit: '10000.00', left_amount: '10000.00' }),
  sortLine({ line_id: 'l-float', date: '2027-01-06', rule: 'C14', remark: 'Counter 1', debit: '500.00', left_amount: '500.00' }),
];
export const TO_SORT: ToSortPage = {
  totals: [
    { account: 'CASH', lines: 5, debit: '22000.00', credit: '10000.00', sorted: '2000.00', waiting: '12000.00', left_debit: '8000.00', left_credit: '10000.00' },
    { account: 'BANK', lines: 1, debit: '900.00', credit: '0.00', sorted: '0.00', waiting: '0.00', left_debit: '900.00', left_credit: '0.00' },
  ],
  lines: SORT_LINES,
  next_cursor: null,
};
export const TO_SORT_BANK: ToSortPage = {
  ...TO_SORT,
  lines: [sortLine({ line_id: 'l-bank', account: 'BANK', rule: 'C1', remark: 'Wallet B', debit: '900.00', left_amount: '900.00' })],
};

const compare = (ledger: string, source: string, difference = '0.00') => ({ ledger, source, difference });
const party = (ledger = '0.00') => ({ ...compare(ledger, ledger), equal: true, differing: [] });
export function checkedDay(date: string, patch: Partial<CheckedDay> = {}): CheckedDay {
  return {
    day_id: `d-${date.slice(8)}`, business_date: date, closed_at: `${date}T20:10:00.000Z`, state: 'POSTED', entry: { id: `e-${date}`, number: `AE-0000${date.slice(8)}` },
    sales: { ...compare('90000.00', '90000.00'), cancelled_later: '0.00' },
    methods: (['CASH', 'CARD', 'BANK', 'CREDIT'] as const).map(kind => ({ kind, ...compare('100.00', '100.00') })),
    counter_cash: { ...compare('40500.00', '40500.00'), counters: [{ id: 'k-1', name: 'Counter 1', counted: '25000.00' }, { id: 'k-2', name: 'Counter 2', counted: '15500.00' }] },
    rider_cash: party('700.00'), rider_debt: party(), customers: party('5000.00'), due_orders: compare('990.00', '990.00'), ...patch,
  };
}
const notCompared = { entry: null, sales: null, methods: null, counter_cash: null, rider_cash: null, rider_debt: null, customers: null, due_orders: null };
const supplierDay = (date: string, value: Checks['suppliers'][number]['suppliers'] = party('64700.00')) => ({ date, suppliers: value });
const stockDay = (date: string, patch: Partial<Checks['stock'][number]> = {}) => ({ date, purchases: compare('9800.00', '9800.00'), returned: compare('0.00', '0.00'), wasted: compare('0.00', '0.00'), ...patch });
const NO_PURCHASE = { closing_stock: null, late: [], unrated_wastage: [], unbooked_opening: [], pending_events: [] };
export const EQUAL_CHECKS: Checks = {
  ...NO_PURCHASE, suppliers: [supplierDay('2027-01-05')], stock: [stockDay('2027-01-05')],
  month: '2027-01', start_date: '2027-01-01', checked_at: '2027-01-08T05:00:00.000Z', differences: 0, all_equal: true, days: [checkedDay('2027-01-05')], pending: [],
  to_sort: [{ account: 'CASH', ...compare('1.00', '1.00') }, { account: 'BANK', ...compare('0.00', '0.00') }], both_sides: compare('10.00', '10.00'),
};
export const CHECKS: Checks = {
  ...EQUAL_CHECKS,
  suppliers: [supplierDay('2027-01-04'), supplierDay('2027-01-06'), supplierDay('2027-01-07', null), supplierDay('2027-01-08', null)],
  stock: ['2027-01-04', '2027-01-06', '2027-01-07', '2027-01-08'].map(date => stockDay(date)),
  differences: 1,
  all_equal: false,
  days: [
    checkedDay('2027-01-04', { sales: { ...compare('90000.00', '90000.00'), cancelled_later: '1250.00' } }),
    checkedDay('2027-01-06', { counter_cash: { ...compare('41000.00', '40500.00', '500.00'), counters: checkedDay('2027-01-06').counter_cash!.counters } }),
    checkedDay('2027-01-07', { ...notCompared, state: 'WAITING', closed_at: '2027-01-07T20:10:00.000Z' }),
    checkedDay('2027-01-08', { ...notCompared, state: 'DAY_OPEN', closed_at: null }),
  ],
  pending: [
    { day_id: 'd-07', business_date: '2027-01-07', closed_at: '2027-01-07T20:10:00.000Z', reason: 'WAITING' },
    { day_id: 'd-08', business_date: '2027-01-08', closed_at: null, reason: 'DAY_OPEN' },
  ],
};

/* Mahir 10.4b: the pictures Tax, Checks2, Pairs and MonthClose in the shapes of backend/src/accounts/domain/stock-entries.ts. */
export const TAX: PurchaseTax = { claimed_back: true, changed_by: null, changed_at: null, claim_balance: '37500.00' };
export const pendingPaper = (patch: Partial<PendingEvent> = {}): PendingEvent => ({
  kind: 'PURCHASE_BILL', source_id: 'b-1', step: 'SAVED', number: 'GR-000230', event_date: '2027-01-06', entry_date: '2027-01-06', reason: 'WAITING', ...patch,
});
/** In the checks, with its supplier. */
export const namedPaper = (patch: Partial<NamedPendingEvent> = {}): NamedPendingEvent => ({ ...pendingPaper(), supplier_name: 'Supplier C', ...patch });
/** Business days on 4 and 6 January only; suppliers differ on the 6th, stock on the 5th, a day without a business day. */
export const PURCHASE_CHECKS: Checks = {
  ...EQUAL_CHECKS,
  differences: 2,
  all_equal: false,
  days: [checkedDay('2027-01-04'), checkedDay('2027-01-06')],
  suppliers: [
    supplierDay('2027-01-04'),
    supplierDay('2027-01-05'),
    supplierDay('2027-01-06', { ...compare('64700.00', '62700.00', '2000.00'), equal: false, differing: [{ id: 's-b', name: 'Supplier B', ...compare('20500.00', '18500.00', '2000.00') }] }),
    supplierDay('2027-01-07', null),
  ],
  stock: [stockDay('2027-01-04'), stockDay('2027-01-05', { wasted: compare('0.00', '500.00', '-500.00') }), stockDay('2027-01-06'), stockDay('2027-01-07', { purchases: null, returned: null, wasted: null })],
  closing_stock: { ...compare('560000.00', '560000.00'), report_value: '558000.00' },
  late: [
    { id: 'e-late', number: 'AE-000031', kind: 'PURCHASE_BILL', narration: 'Supplier ka bill, GR-000212, Supplier A', event_date: '2027-01-04', entry_date: '2027-02-02' },
    { id: 'e-waste', number: 'AE-000032', kind: 'WASTAGE', narration: 'WST-000004', event_date: '2027-01-04', entry_date: '2027-02-02' },
  ],
  unrated_wastage: [{ number: 'WST-000003', date: '2027-01-05', items: [{ name: 'Item A', quantity: '2.000000', unit: 'KG' }], partly: false }],
  pending_events: [namedPaper({ number: 'GR-000230', event_date: '2027-01-07' })],
};

const cashOut = sortLine({ line_id: 'l-out', date: '2027-01-03', remark: 'Supplier ko diya', debit: '12000.00', left_amount: '12000.00' });
const toSupplier = sortLine({ line_id: 'l-sp', entry_number: 'AE-000009', rule: 'P4', date: '2027-01-04', remark: 'SP-000058, Supplier A', debit: '0.00', credit: '12000.00', left_amount: '12000.00' });
export const PAIR: SortPair = { lines: [cashOut, toSupplier], amount: '12000.00' };
/** A payment and its own reversal: the reversal's line goes first. */
export const REVERSED_PAIR: SortPair = {
  lines: [sortLine({ line_id: 'l-r8', rule: 'P8', date: '2027-01-05', remark: 'SP-000060, Supplier B', debit: '700.00', left_amount: '700.00' }), sortLine({ line_id: 'l-r4', rule: 'P4', date: '2027-01-04', remark: 'SP-000060, Supplier B', debit: '0.00', credit: '700.00', left_amount: '700.00' })],
  amount: '700.00',
};

export const FIGURES: FoodFigures = {
  opening_stock: '620000.00', purchases: '1130000.00', returned: '45000.00', returned_lost: '0.00', wasted: '18000.00', adjusted: '9000.00', count_difference: '20000.00', other_used: '1098000.00', late_opening: '0.00',
  closing_stock: '560000.00', food_used: '1127000.00', food_cost: '1145000.00',
};
export const STORE_2 = { location_id: 'loc-2', name: 'Store 2', items: 14, open_counts: 0 };
export const KITCHEN = { location_id: 'loc-k', name: 'Kitchen', items: 3, open_counts: 1 };
export const CLOSE_PREVIEW: ClosePreview = {
  id: 'm-2', start_date: '2027-02-01', end_date: '2027-02-28', status: 'OPEN', blocked_by: [], waiting_entries: 0, unposted_days: [], unposted_events: [], earlier_month: null,
  figures: FIGURES, uncounted: [], unvalued: [], due_orders: { count: 0, total: '0.00', rows: [] }, can_lock: true, needs_owner: false,
};
/** Board 20, picture MonthDue. */
export const DUE_LEFT: ClosePreview['due_orders'] = {
  count: 3, total: '4850.00',
  rows: [
    { order_id: 'o-1', order_number: 1042, business_date: '2027-01-12', customer_name: 'Customer A', customer_phone: '0300-0000001', due_by_name: 'Cashier 1', due: '1850.00' },
    { order_id: 'o-2', order_number: 1391, business_date: '2027-02-27', customer_name: 'Customer B', customer_phone: null, due_by_name: 'Cashier 2', due: '2400.00' },
    { order_id: 'o-3', order_number: 1467, business_date: '2027-02-28', customer_name: 'Customer C', customer_phone: '0300-0000003', due_by_name: 'Cashier 1', due: '600.00' },
  ],
};
export const UNCOUNTED_PREVIEW: ClosePreview = {
  ...CLOSE_PREVIEW, uncounted: [STORE_2, KITCHEN], needs_owner: true,
  unvalued: [{ item_id: 'i-b', item_name: 'Item B', location_id: 'loc-2', location_name: 'Store 2', quantity: '6.000000', unit: 'KG', reason: 'NO_RATE' }],
};
export const MONTH_CLOSE: MonthClose = {
  close_no: 1, entry: { id: 'e-close', number: 'AE-000040' }, figures: FIGURES, uncounted: [STORE_2], unvalued: [], closed_by: 'Imran Ahmed', closed_at: '2027-02-05T06:00:00.000Z',
};
