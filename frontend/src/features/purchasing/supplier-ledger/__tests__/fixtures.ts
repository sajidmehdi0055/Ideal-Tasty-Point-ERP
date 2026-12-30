import type { PaymentPart } from '../../../stock/receiving/types';
import type { BalanceRow, BalancesAnswer, OpeningAnswer, PaymentOptions, PaymentRow, PaymentSummary, PaymentView, StatementAnswer } from '../types';

/* The figures of the owner-approved pictures (docs/design/mahir-4.4). */
const NONE = { count: 0, amount: '0.00' };
const NOT_ALLOWED = { decide: false, decide_reversal: false, cheque: false, reverse: false };

export const KARACHI = { id: 'sup-karachi', name: 'Karachi Poultry' };
export const PACK_HOUSE = { id: 'sup-pack', name: 'Pack House' };

export const OPTIONS: PaymentOptions = {
  suppliers: [KARACHI, PACK_HOUSE],
  accounts: [{ id: 'bank-1', name: 'Bank Alif', kind: 'BANK', account_last4: '4471' }, { id: 'wallet-1', name: 'Wallet Bay', kind: 'ONLINE', account_last4: null }],
  today: '2026-12-20',
};

export const part = (overrides: Partial<PaymentPart> = {}): PaymentPart => ({
  id: 'part-1', part_no: 1, amount: '40000.00', method: 'CASH', cash_from: 'OFFICE', account_name: null, reference: null, state: 'WAITING_APPROVAL', counted_on: null, cheque: null, ...overrides,
});

/** `parts` left out: one part that says what the row says. */
export function payment(overrides: Partial<PaymentRow> = {}): PaymentView {
  const row = { ...ROW, ...overrides };
  const only = part({
    id: `part-${row.id}`, amount: row.amount, method: row.method === 'PARTS' ? 'CASH' : row.method, cash_from: row.method === 'CASH' ? 'OFFICE' : null, account_name: row.bank_name, reference: row.reference,
    state: row.state, counted_on: row.counted_on, cheque: row.cheque,
  });
  return {
    ...row,
    parts: overrides.parts ?? [only],
    counted_amount: overrides.counted_amount ?? (row.counted_on ? row.amount : '0.00'),
    to_clear_amount: overrides.to_clear_amount ?? (row.state === 'CHEQUE_TO_CLEAR' ? row.amount : '0.00'),
    rejected_reversals: [],
  };
}

const ROW: Omit<PaymentRow, 'parts' | 'counted_amount' | 'to_clear_amount'> = {
    source: 'PAYMENT',
    id: 'sp-19',
    number: 'SP-000019',
    direction: 'TO_SUPPLIER',
    supplier: KARACHI,
    amount: '40000.00',
    method: 'CASH',
    bank_name: null,
    reference: null,
    note: null,
    date: '2026-12-20',
    created_by_name: 'Sana Riaz',
    created_role: 'CASHIER',
    created_at: '2026-12-20T09:00:00Z',
    state: 'WAITING_APPROVAL',
    counted_on: null,
    decision: null,
    cheque: null,
    reversal: null,
    allowed: NOT_ALLOWED,
};

/** 10,000 in three parts, OK'd: bank and Galla count, the cheque waits (picture PayList). */
export const IN_PARTS = payment({
  id: 'sp-61', number: 'SP-000061', amount: '10000.00', method: 'PARTS', state: 'CHEQUE_TO_CLEAR', counted_on: '2026-12-20', counted_amount: '7500.00', to_clear_amount: '2500.00',
  allowed: { ...NOT_ALLOWED, cheque: true },
  parts: [
    part({ id: 'p-1', amount: '6000.00', method: 'BANK', cash_from: null, account_name: 'Bank Alif', reference: 'TRX 55210', state: 'COUNTED', counted_on: '2026-12-20' }),
    part({ id: 'p-2', part_no: 2, amount: '1500.00', cash_from: 'COUNTER', state: 'COUNTED', counted_on: '2026-12-20' }),
    part({ id: 'p-3', part_no: 3, amount: '2500.00', method: 'CHEQUE', cash_from: null, account_name: 'Bank Alif', reference: 'CHQ 004512', state: 'CHEQUE_TO_CLEAR' }),
  ],
});
/** Written before slice 10.4a: no place. */
export const OLD = payment({ id: 'sp-31', number: 'SP-000031', amount: '6000.00', state: 'COUNTED', counted_on: '2026-12-01', parts: [part({ id: 'sp-31', amount: '6000.00', cash_from: null, state: 'COUNTED', counted_on: '2026-12-01' })] });

export const WAITING = payment({ allowed: { ...NOT_ALLOWED, decide: true } });
export const CHEQUE = payment({
  id: 'sp-18', number: 'SP-000018', amount: '80000.00', method: 'CHEQUE', bank_name: 'Bank Alif', reference: '003412', created_by_name: 'Bilal Khan', created_role: 'MANAGER',
  state: 'CHEQUE_TO_CLEAR', allowed: { ...NOT_ALLOWED, cheque: true },
});
export const RECEIVING_CHEQUE = payment({
  source: 'RECEIVING', id: 'bill-139', number: 'GR-000139', receipt_id: 'rcpt-139', amount: '20000.00', method: 'CHEQUE', state: 'CHEQUE_TO_CLEAR', allowed: { ...NOT_ALLOWED, cheque: true },
});
export const REJECTED = payment({
  id: 'sp-17', number: 'SP-000017', supplier: PACK_HOUSE, amount: '5000.00', state: 'REJECTED',
  decision: { outcome: 'REJECTED', reason: 'Do dafa likh di thi', by: 'Imran Ahmed', at: '2026-12-19T10:00:00Z', via_password: false },
});
export const COUNTED = payment({ id: 'sp-15', number: 'SP-000015', amount: '50000.00', state: 'COUNTED', counted_on: '2026-12-15', allowed: { ...NOT_ALLOWED, reverse: true } });

export const REVERSAL_WAITING = payment({
  id: 'sp-12', number: 'SP-000012', amount: '60000.00', state: 'REVERSAL_WAITING', counted_on: '2026-12-08',
  reversal: { id: 'rev-12', reason: 'Ghalat supplier', by: 'Hina Malik', at: '2026-12-20T08:00:00Z', reversed_at: null },
});

export const SUMMARY: PaymentSummary = {
  waiting: { count: 2, amount: '65000.00' },
  cheques: { count: 2, amount: '125000.00' },
  month: { count: 5, amount: '193000.00' },
};

const balance = (overrides: Partial<BalanceRow>): BalanceRow => ({
  supplier: { ...KARACHI, type: 'CREDIT', active: true },
  balance: '171600.00',
  last_bill: { date: '2026-12-18', amount: '72000.00' },
  last_payment: { date: '2026-12-15', method: 'CASH', amount: '50000.00' },
  waiting: { count: 1, amount: '40000.00' },
  cheques: { count: 1, amount: '80000.00' },
  ...overrides,
});

export const BALANCES: BalancesAnswer = {
  totals: { we_owe: '364750.00', we_owe_count: 3, they_owe: '3200.00', they_owe_count: 1, waiting: SUMMARY.waiting, cheques: SUMMARY.cheques },
  rows: [balance({}), balance({ supplier: { ...PACK_HOUSE, type: 'CREDIT', active: false }, balance: '-3200.00', last_bill: null, last_payment: null, waiting: NONE, cheques: NONE })],
  rows_balance: '168400.00',
};

export const STATEMENT: StatementAnswer = {
  supplier: { ...KARACHI, type: 'CREDIT', active: true },
  brought_forward: { date: '2026-12-01', balance: '50000.00' },
  lines: [
    { kind: 'BILL', date: '2026-12-12', number: 'GR-000139', details: 'Bill no. 4467', receipt_id: 'rcpt-139', up: '88400.00', down: null, balance: '138400.00' },
    { kind: 'PAID_AT_RECEIVING', date: '2026-12-12', number: 'GR-000139', details: 'Cash · Counter', receipt_id: 'rcpt-139', up: null, down: '20000.00', balance: '118400.00' },
    { kind: 'PAYMENT', date: '2026-12-15', number: 'SP-000015', details: 'Cash · Office · Cash · Counter wala note', up: null, down: '50000.00', balance: '68400.00' },
    { kind: 'PAYMENT', date: '2026-12-16', number: 'SP-000016', details: 'Cash', up: '1000.00', down: null, balance: '69400.00' },
  ],
  totals: { up: '89400.00', down: '70000.00' },
  closing_balance: '69400.00',
  current_balance: '69400.00',
  pending: [CHEQUE, WAITING],
  balance_if_all_count: '-50600.00',
  opening: null,
};

export const NO_OPENING: OpeningAnswer = { first_entry_date: '2026-12-05', versions: [] };
export const OPENING: OpeningAnswer = {
  first_entry_date: '2026-12-05',
  versions: [{ version_no: 1, amount: '42000.00', as_of_date: '2026-12-01', note: null, reason: null, by: 'Imran Ahmed', at: '2026-12-20T09:00:00Z' }],
};
