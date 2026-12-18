import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import type { DueItem } from '../domain/due-orders.js';
import type { CreateOrderInput } from '../domain/order-schemas.js';
import type { PosOrder, PosOrderRow } from '../domain/order-types.js';
import type {
  AddressCreateInput, AddressPatchInput, BillSettingsInput, CollectionInput, CounterCustomerInput, CustomerLookupQuery, CreditRequestsQuery, CustomerCreateInput, CustomerPatchInput, CustomersQuery, LedgerQuery,
  MethodPatchInput, PaymentInput, ShiftsQuery, UnpaidQuery,
} from '../domain/pay-schemas.js';
import type {
  Bill, BillSettings, Collection, CollectionReceipt, CounterCustomer, CreditRequest, CustomerAddress, CustomerHistory, CustomerRow, LedgerEntry, PaymentMethod, Receipt, ShiftDetail, ShiftSummary,
} from '../domain/pay-types.js';

export interface RetryKey { key: string; hash: string }

export interface PayAndSendResult {
  order: PosOrder; bill: Bill | null; receipt: Receipt | null; credit_request?: CreditRequest; menuVersion: string; replay: boolean;
}
export type PayLaterResult =
  | { status: 201; bill: Bill; receipt: Receipt; order: PosOrderRow; replay: boolean }
  | { status: 202; credit_request: CreditRequest; order: PosOrderRow; replay: boolean };

/**
 * Persistence of POS-3 (docs/engineering/pos-3-contract.md 2.4, 6). Every
 * method is scoped to auth.branchId (another branch's id is "not found").
 * Permissions and request shapes are checked by the services first.
 */
export interface PosPaymentRepository {
  /** `approvedBy`: Mahir 1.8, the approver of a Cashier's order discount, checked by Identity before the call. */
  payAndSend(body: { order: CreateOrderInput; payment: PaymentInput }, retry: RetryKey, auth: AuthContext, approvedBy?: string | null): Promise<PayAndSendResult>;
  /** Mahir 1.8 (B-6): the stored answer of this key and hash, read-only, or null. */
  findPayAndSendReplay(retry: RetryKey, auth: AuthContext): Promise<PayAndSendResult | null>;
  payLater(orderId: string, payment: PaymentInput, retry: RetryKey, auth: AuthContext): Promise<PayLaterResult>;
  orderBill(orderId: string, auth: AuthContext): Promise<{ bill: Bill | null; receipt: Receipt }>;
  getBill(id: string, auth: AuthContext): Promise<{ bill: Bill; receipt: Receipt }>;
  reprint(id: string, auth: AuthContext): Promise<{ bill: Bill; receipt: Receipt }>;
  unpaid(query: UnpaidQuery, auth: AuthContext): Promise<Page<PosOrderRow>>;

  openShift(input: { pos_counter_id: string; opening_float: string }, auth: AuthContext): Promise<ShiftDetail>;
  currentShift(auth: AuthContext): Promise<ShiftDetail | null>;
  getShift(id: string, auth: AuthContext): Promise<ShiftDetail>;
  cashEntry(shiftId: string, input: { kind: 'CASH_IN' | 'CASH_OUT'; amount: string; reason: string }, retry: RetryKey, auth: AuthContext):
    Promise<{ shift: ShiftDetail; replay: boolean }>;
  closeShift(id: string, input: { counted_cash: string; expected_cash: string; note?: string | null | undefined }, auth: AuthContext): Promise<ShiftDetail>;
  reviewShift(id: string, note: string | null, auth: AuthContext): Promise<ShiftDetail>;
  listShifts(query: ShiftsQuery, auth: AuthContext): Promise<{ page: Page<ShiftSummary>; notReviewed: number }>;

  listCustomers(query: CustomersQuery, auth: AuthContext): Promise<Page<CustomerRow>>;
  customer(id: string, auth: AuthContext): Promise<CustomerRow & { ledger: LedgerEntry[]; pending_credit_requests: CreditRequest[] }>;
  ledger(id: string, query: LedgerQuery, auth: AuthContext): Promise<Page<LedgerEntry>>;
  createCustomer(input: CustomerCreateInput, auth: AuthContext): Promise<CustomerRow>;
  updateCustomer(id: string, patch: CustomerPatchInput, auth: AuthContext): Promise<CustomerRow>;
  openingBalance(id: string, input: { amount: string; note: string }, auth: AuthContext): Promise<CustomerRow>;
  collect(id: string, input: CollectionInput, retry: RetryKey, auth: AuthContext):
    Promise<{ collection: Collection; receipt: CollectionReceipt; customer: CustomerRow; replay: boolean }>;
  /* Mahir parity 1.2 (mahir-1.2-customer-address-contract.md 3, A1 – A6): the Counter's customer record and address book. */
  lookupCustomers(query: CustomerLookupQuery, auth: AuthContext): Promise<{ items: CounterCustomer[] }>;
  createCounterCustomer(input: CounterCustomerInput, auth: AuthContext): Promise<CounterCustomer>;
  addresses(customerId: string, auth: AuthContext): Promise<{ items: CustomerAddress[] }>;
  addAddress(customerId: string, input: AddressCreateInput, auth: AuthContext): Promise<CustomerAddress>;
  updateAddress(customerId: string, addressId: string, patch: AddressPatchInput, auth: AuthContext): Promise<CustomerAddress>;
  customerHistory(customerId: string, auth: AuthContext): Promise<CustomerHistory>;

  billSettings(auth: AuthContext): Promise<BillSettings>;
  putBillSettings(input: BillSettingsInput, auth: AuthContext): Promise<BillSettings>;
  methods(active: boolean | undefined, auth: AuthContext): Promise<PaymentMethod[]>;
  createMethod(input: { name: string; kind: string; reference_required: boolean; sort_order?: number | undefined }, auth: AuthContext): Promise<PaymentMethod>;
  patchMethod(id: string, patch: MethodPatchInput, auth: AuthContext): Promise<PaymentMethod>;

  listCreditRequests(query: CreditRequestsQuery, auth: AuthContext): Promise<Page<CreditRequest>>;
  creditRequest(id: string, auth: AuthContext): Promise<CreditRequest>;
  decide(id: string, decision: 'APPROVE' | 'REJECT', note: string | null, auth: AuthContext): Promise<{ credit_request: CreditRequest; bill?: Bill; receipt?: Receipt }>;
  withdraw(id: string, auth: AuthContext): Promise<CreditRequest>;

  /* Mahir parity 2.5 (Due orders, read only): every due item of the branch (domain/due-orders.ts says what counts). */
  dueItems(auth: AuthContext): Promise<{ items: DueItem[]; server_time: string }>;
}
