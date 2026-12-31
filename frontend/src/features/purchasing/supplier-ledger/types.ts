// Mirrors docs/engineering/mahir-4.4-supplier-ledger-contract.md 5 (`/api/inventory` supplier payments and balances).
// Money is decimal strings with 2 places, dates are YYYY-MM-DD. Every balance comes from the server (contract 3):
// nothing here adds or subtracts one.
import type { Role } from '../../../lib/auth-types';
import type { MoneyAccount, PaymentMethod, PaymentPart, PaymentPartInput, PaymentState, ShownPaymentMethod } from '../../stock/receiving/types';
import type { SupplierType } from '../../suppliers/types';

export type PaymentDirection = 'TO_SUPPLIER' | 'FROM_SUPPLIER';
export type { PaymentState } from '../../stock/receiving/types';

export const REFERENCE_MAX = 60;
export const NOTE_MAX = 500;

interface Named {
  id: string;
  name: string;
}

export interface CountAmount {
  count: number;
  amount: string;
}

export interface PaymentRow {
  /** RECEIVING: a cheque given at goods receiving (`id` = the bill's id, `number` = the GR no). */
  source: 'PAYMENT' | 'RECEIVING';
  id: string;
  number: string;
  receipt_id?: string;
  direction: PaymentDirection;
  supplier: Named;
  amount: string;
  /** PARTS with several parts (Mahir 10.4a). */
  method: ShownPaymentMethod;
  /** Every part of a payment (one of an old one); of a bill (RECEIVING) its cheques, which `amount` adds up. */
  parts: PaymentPart[];
  /** What of `amount` counts or counted in the balance, and what is a cheque still to clear. */
  counted_amount: string;
  to_clear_amount: string;
  /** Account, reference and cheque of the only part; null with several (see `parts`). */
  bank_name: string | null;
  reference: string | null;
  note: string | null;
  date: string;
  created_by_name: string;
  created_role: Role;
  created_at: string;
  state: PaymentState;
  /** The day it began to count (D-2); null while it does not. */
  counted_on: string | null;
  decision: { outcome: 'APPROVED' | 'REJECTED'; reason: string | null; by: string; at: string; via_password: boolean } | null;
  cheque: PaymentPart['cheque'];
  reversal: { id: string; reason: string; by: string; at: string; reversed_at: string | null } | null;
  /** What the caller may do now (permission and state together, from the server). */
  allowed: { decide: boolean; decide_reversal: boolean; cheque: boolean; reverse: boolean };
}

export interface PaymentView extends PaymentRow {
  rejected_reversals: { reason: string; by: string; at: string; decision_reason: string | null; decided_by: string; decided_at: string }[];
}

export interface PaymentOptions {
  suppliers: Named[];
  accounts: MoneyAccount[];
  today: string;
}

/** An Owner's user name and password, for one call only. */
export interface Approver {
  username: string;
  password: string;
}

export interface PaymentInput {
  direction: PaymentDirection;
  supplier_id: string;
  amount: string;
  /** 1 to 10 parts that add up to `amount`. */
  parts: PaymentPartInput[];
  note?: string;
  approver?: Approver;
}

/** One state, or OPEN = waiting payment, waiting reversal and cheque to clear. */
export type PaymentStateFilter = PaymentState | 'OPEN';

export interface PaymentFilters {
  search?: string;
  supplier_id?: string;
  state?: PaymentStateFilter;
  method?: PaymentMethod;
  date_from?: string;
  date_to?: string;
}

/** `X-Supplier-Payment-Summary` (with `summary=true`, `supplier.payment.view` only). */
export interface PaymentSummary {
  waiting: CountAmount;
  cheques: CountAmount;
  month: CountAmount;
}

export type DecisionInput = { decision: 'APPROVE' } | { decision: 'REJECT'; reason: string };
/** `part_id`: which cheque; always sent, a payment may have several. */
export type ChequeInput = { outcome: 'CLEARED'; part_id: string } | { outcome: 'BOUNCED'; reason: string; part_id: string };
export interface ReversalInput {
  reason: string;
  approver?: Approver;
}

export type BalanceFilter = 'WITH_BALANCE' | 'ALL' | 'OWES_US';
export interface BalanceFilters {
  filter: BalanceFilter;
  type?: SupplierType;
  search?: string;
}

export interface BalanceSupplier extends Named {
  type: SupplierType;
  active: boolean;
}

export interface BalanceRow {
  supplier: BalanceSupplier;
  /** Below zero: the supplier owes us. */
  balance: string;
  last_bill: { date: string; amount: string } | null;
  last_payment: { date: string; method: ShownPaymentMethod; amount: string } | null;
  waiting: CountAmount;
  cheques: CountAmount;
}

export interface BalancesAnswer {
  /** The whole branch: the filters do not change them. */
  totals: { we_owe: string; we_owe_count: number; they_owe: string; they_owe_count: number; waiting: CountAmount; cheques: CountAmount };
  rows: BalanceRow[];
  rows_balance: string;
}

export type StatementLineKind = 'OPENING' | 'BILL' | 'PAID_AT_RECEIVING' | 'RETURN' | 'PAYMENT' | 'REVERSAL';
export type StatementKindFilter = 'BILL' | 'PAYMENT' | 'RETURN';

export interface StatementLine {
  kind: StatementLineKind;
  date: string;
  number: string | null;
  details: string | null;
  receipt_id?: string;
  up: string | null;
  down: string | null;
  balance: string;
}

export interface StatementFilters {
  date_from?: string;
  date_to?: string;
  kind?: StatementKindFilter;
}

export interface StatementAnswer {
  supplier: BalanceSupplier;
  brought_forward: { date: string; balance: string } | null;
  lines: StatementLine[];
  totals: { up: string; down: string };
  closing_balance: string;
  current_balance: string;
  /** WAITING_APPROVAL payments and cheques to clear: not in the balance. (Answers before ae388130 also carried the waiting reversals here.) */
  pending: PaymentRow[];
  /** Reversals waiting for the Owner: still in the balance (D-4). */
  reversals_waiting?: PaymentRow[];
  balance_if_all_count: string;
  opening: { version_no: number; amount: string; as_of_date: string; after_first_entry?: boolean } | null;
}

export interface OpeningAnswer {
  first_entry_date: string | null;
  /** The opening's as-of date is after the supplier's first bill or payment (it may count twice). */
  after_first_entry?: boolean;
  /** Newest first; an amount below zero = the supplier owed us. */
  versions: { version_no: number; amount: string; as_of_date: string; note: string | null; reason: string | null; by: string; at: string }[];
}

export type OpeningSide = 'WE_OWE' | 'SUPPLIER_OWES';

export interface OpeningInput {
  side: OpeningSide;
  amount: string;
  as_of_date: string;
  note?: string;
  expected_version: number;
  reason?: string;
}
