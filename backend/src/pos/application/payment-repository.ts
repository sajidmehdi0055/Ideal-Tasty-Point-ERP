import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import type { DueItem } from '../domain/due-orders.js';
import type { CreateOrderInput } from '../domain/order-schemas.js';
import type { PosOrder, PosOrderRow } from '../domain/order-types.js';
import type {
  AddressCreateInput, AddressPatchInput, AllergyPreferenceInput, BillSettingsInput, BlacklistTarget, CollectionInput, CounterCustomerInput, CustomerLookupQuery, CreditRequestsQuery, CustomerCreateInput, CustomerPatchInput, CustomersFilter, CustomersQuery, LedgerQuery,
  CashEntryWrite, ExpenseHeadCreateInput, ExpenseHeadPatchInput, ExpensesQuery, MethodCreateInput, MethodPatchInput, PaymentInput, ShiftsQuery, UnpaidQuery,
} from '../domain/pay-schemas.js';
import type {
  Bill, BillSettings, ReadBillSettings, Collection, CollectionReceipt, CounterCustomer, CreditRequest, CustomerAddress, CustomerDetail, CustomerExportRow, CustomerHistory,
  CustomerLabels, CustomerLevelRow, CustomerListRow, CustomerRow, ExpenseHead, ExpenseRow,
  ExpenseTotals, LedgerEntry, PaymentMethod, Receipt, ShiftDetail, ShiftSummary,
} from '../domain/pay-types.js';
import type { CustomerListLimits, CustomerListLimitsPatch, CustomerListsOverview } from '../domain/customer-lists.js';
import type { CustomerOrderRow, CustomerOrdersQuery, CustomerPageRights, CustomerPageSummary, CustomerPeriod } from '../domain/customer-page.js';
import type { CustomerGroupInput, LevelCreateInput, LevelPatchInput, LevelsQuery } from '../domain/customer-label-schemas.js';
import type { Approver } from './approver-port.js';
import type { ApprovalRequest, ApprovalRequestRef } from '../domain/approval-types.js';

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
  /** Mahir 1.10: `receiver` = a cash handover's receiver, checked by Identity before the call. */
  cashEntry(shiftId: string, input: CashEntryWrite, retry: RetryKey, auth: AuthContext, receiver?: Approver | null):
    Promise<{ shift: ShiftDetail; replay: boolean }>;
  /** Mahir 1.10 (6.2 step 3): the stored answer of this key and hash, read-only, or null (another hash -> 409). */
  findCashReplay(retry: RetryKey, auth: AuthContext): Promise<{ shift: ShiftDetail; replay: boolean } | null>;
  /** Mahir 1.10 (6.3): `cashierId` set = only that cashier's shifts. */
  listExpenses(query: ExpensesQuery & { cashierId: string | null }, auth: AuthContext): Promise<{ page: Page<ExpenseRow>; totals: ExpenseTotals }>;
  closeShift(id: string, input: { counted_cash: string; expected_cash: string; note?: string | null | undefined }, auth: AuthContext): Promise<ShiftDetail>;
  reviewShift(id: string, note: string | null, auth: AuthContext): Promise<ShiftDetail>;
  listShifts(query: ShiftsQuery, auth: AuthContext): Promise<{ page: Page<ShiftSummary>; notReviewed: number }>;

  /** Mahir 9.4: `withSpend` = the caller may see what a customer spent. */
  listCustomers(query: CustomersQuery, auth: AuthContext, withSpend: boolean, withCalls: boolean): Promise<Page<CustomerListRow>>;
  customer(id: string, auth: AuthContext, withSpend: boolean, withCalls: boolean): Promise<CustomerDetail>;
  /* Mahir parity 9.4 (mahir-9.4-groups-levels-contract.md 6): the customer file, the labels, a customer's group, the levels. */
  exportCustomers(query: CustomersFilter, auth: AuthContext): Promise<CustomerExportRow[]>;
  customerLabels(auth: AuthContext): Promise<CustomerLabels>;
  /* CRM-2 (crm-2-customer-lists-contract.md 4): the automatic lists and their limits. */
  customerLists(auth: AuthContext, withComplaints: boolean): Promise<CustomerListsOverview>;
  customerListLimits(auth: AuthContext): Promise<CustomerListLimits>;
  patchCustomerListLimits(patch: CustomerListLimitsPatch, auth: AuthContext): Promise<CustomerListLimits>;
  /* CRM-1 (crm-1-customer-page-contract.md 3): one customer's page. */
  customerPageSummary(id: string, period: CustomerPeriod, rights: CustomerPageRights, auth: AuthContext): Promise<CustomerPageSummary>;
  customerOrders(id: string, query: CustomerOrdersQuery, auth: AuthContext): Promise<Page<CustomerOrderRow>>;
  setCustomerGroup(input: CustomerGroupInput, auth: AuthContext): Promise<{ changed: number }>;
  listLevels(query: LevelsQuery, auth: AuthContext): Promise<Page<CustomerLevelRow>>;
  createLevel(input: LevelCreateInput, auth: AuthContext): Promise<CustomerLevelRow>;
  updateLevel(id: string, patch: LevelPatchInput, auth: AuthContext): Promise<CustomerLevelRow>;
  ledger(id: string, query: LedgerQuery, auth: AuthContext): Promise<Page<LedgerEntry>>;
  createCustomer(input: CustomerCreateInput, auth: AuthContext): Promise<CustomerRow>;
  updateCustomer(id: string, patch: CustomerPatchInput, auth: AuthContext): Promise<CustomerRow>;
  openingBalance(id: string, input: { amount: string; note: string }, auth: AuthContext): Promise<CustomerRow>;
  collect(id: string, input: CollectionInput, retry: RetryKey, auth: AuthContext):
    Promise<{ collection: Collection; receipt: CollectionReceipt; customer: CustomerRow; replay: boolean }>;
  /* Mahir parity 1.2 (mahir-1.2-customer-address-contract.md 3, A1 – A6): the Counter's customer record and address book. */
  lookupCustomers(query: CustomerLookupQuery, auth: AuthContext): Promise<{ items: CounterCustomer[] }>;
  /** Mahir 1.11 Amendment 1 (E-5): `blacklist` DIRECT sets a ticked blacklist at once; REQUEST raises a BLACKLIST request. */
  createCounterCustomer(input: CounterCustomerInput, auth: AuthContext, blacklist: 'DIRECT' | 'REQUEST'):
    Promise<CounterCustomer & { blacklist_request: ApprovalRequestRef | null }>;
  addresses(customerId: string, auth: AuthContext): Promise<{ items: CustomerAddress[] }>;
  addAddress(customerId: string, input: AddressCreateInput, auth: AuthContext): Promise<CustomerAddress>;
  updateAddress(customerId: string, addressId: string, patch: AddressPatchInput, auth: AuthContext): Promise<CustomerAddress>;
  customerHistory(customerId: string, auth: AuthContext): Promise<CustomerHistory>;
  /** CRM-6 (R-7): the allergy and the preference of an active customer, from the Counter. */
  setAllergyPreference(customerId: string, input: AllergyPreferenceInput, auth: AuthContext): Promise<CounterCustomer>;
  /* Mahir parity 1.11 (mahir-1.11-customer-delivery-contract.md 5 B2): set or remove a customer's blacklist. */
  /** Amendment 1: `approvedBy` = the approver checked at the counter for a Cashier's set (E-3 b). */
  setBlacklist(customerId: string, input: BlacklistTarget, auth: AuthContext, approvedBy?: string): Promise<CounterCustomer>;
  /** Amendment 1 (E-1): a Cashier's blacklist waits for a Manager / Owner (202; the customer unchanged). */
  requestBlacklist(customerId: string, reason: string, auth: AuthContext): Promise<{ approval_request: ApprovalRequest; customer: CounterCustomer }>;

  billSettings(auth: AuthContext): Promise<ReadBillSettings>;
  putBillSettings(input: BillSettingsInput, auth: AuthContext): Promise<BillSettings>;
  methods(active: boolean | undefined, auth: AuthContext): Promise<PaymentMethod[]>;
  createMethod(input: MethodCreateInput, auth: AuthContext): Promise<PaymentMethod>;
  patchMethod(id: string, patch: MethodPatchInput, auth: AuthContext): Promise<PaymentMethod>;
  /* Mahir 1.10 (mahir-1.10-top-bar-contract.md 6.1): expense heads, the payment-methods pattern. */
  expenseHeads(all: boolean, auth: AuthContext): Promise<ExpenseHead[]>;
  createExpenseHead(input: ExpenseHeadCreateInput, auth: AuthContext): Promise<ExpenseHead>;
  patchExpenseHead(id: string, patch: ExpenseHeadPatchInput, auth: AuthContext): Promise<ExpenseHead>;

  listCreditRequests(query: CreditRequestsQuery, auth: AuthContext): Promise<Page<CreditRequest>>;
  creditRequest(id: string, auth: AuthContext): Promise<CreditRequest>;
  decide(id: string, decision: 'APPROVE' | 'REJECT', note: string | null, auth: AuthContext): Promise<{ credit_request: CreditRequest; bill?: Bill; receipt?: Receipt }>;
  withdraw(id: string, auth: AuthContext): Promise<CreditRequest>;

  /* Mahir parity 2.5 (Due orders, read only): every due item of the branch (domain/due-orders.ts says what counts). */
  dueItems(auth: AuthContext): Promise<{ items: DueItem[]; server_time: string }>;
}
