import type { BalanceRow, BalancesAnswer, OpeningAnswer, PaymentOptions, PaymentRow, PaymentSummary, PaymentView, StatementAnswer } from '../types';

/* The figures of the owner-approved pictures (docs/design/mahir-4.4). */
const NONE = { count: 0, amount: '0.00' };
const NOT_ALLOWED = { decide: false, decide_reversal: false, cheque: false, reverse: false };

export const KARACHI = { id: 'sup-karachi', name: 'Karachi Poultry' };
export const PACK_HOUSE = { id: 'sup-pack', name: 'Pack House' };

export const OPTIONS: PaymentOptions = {
  suppliers: [KARACHI, PACK_HOUSE],
  banks: [{ id: 'bank-1', name: 'Meezan', account_last4: '4471' }],
  today: '2026-12-20',
};

export function payment(overrides: Partial<PaymentRow> = {}): PaymentView {
  return {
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
    ...overrides,
    rejected_reversals: [],
  };
}

export const WAITING = payment({ allowed: { ...NOT_ALLOWED, decide: true } });
export const CHEQUE = payment({
  id: 'sp-18', number: 'SP-000018', amount: '80000.00', method: 'CHEQUE', bank_name: 'Meezan', reference: '003412', created_by_name: 'Bilal Khan', created_role: 'MANAGER',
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
    { kind: 'PAID_AT_RECEIVING', date: '2026-12-12', number: 'GR-000139', details: 'Cash', receipt_id: 'rcpt-139', up: null, down: '20000.00', balance: '118400.00' },
    { kind: 'PAYMENT', date: '2026-12-15', number: 'SP-000015', details: 'Cash', up: null, down: '50000.00', balance: '68400.00' },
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
