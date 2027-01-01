import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import type { PosPaymentRepository, RetryKey } from '../application/payment-repository.js';
import type { CreateOrderInput } from '../domain/order-schemas.js';
import type {
  AddressCreateInput, AddressPatchInput, BillSettingsInput, BlacklistTarget, CollectionInput, CounterCustomerInput, CustomerLookupQuery, CreditRequestsQuery, CustomerCreateInput, CustomerPatchInput, CustomersFilter, CustomersQuery, LedgerQuery,
  CashEntryWrite, ExpenseHeadCreateInput, ExpenseHeadPatchInput, ExpensesQuery, MethodCreateInput, MethodPatchInput, PaymentInput, ShiftsQuery, UnpaidQuery,
} from '../domain/pay-schemas.js';
import type { CustomerOrdersQuery, CustomerPageRights, CustomerPeriod } from '../domain/customer-page.js';
import type { CustomerListLimitsPatch } from '../domain/customer-lists.js';
import { patchListLimits, readListLimits } from './customer-list-settings-store.js';
import { customerOrders, customerPageSummary } from './customer-page-store.js';
import type { CustomerGroupInput, LevelCreateInput, LevelPatchInput, LevelsQuery } from '../domain/customer-label-schemas.js';
import type { Approver } from '../application/approver-port.js';
import {
  createExpenseHead, createMethod, listExpenseHeads, listMethods, patchExpenseHead, patchMethod, putBillSettings, readBillSettings,
} from './bill-settings-store.js';
import { settingsFor } from './bill-write.js';
import { decideCreditRequest, getCreditRequest, listCreditRequests, withdrawCreditRequest } from './credit-request-store.js';
import {
  collect, createCustomer, customerDetail, customerLedger, customerListsOverview, exportCustomers, listCustomers, openingBalance, updateCustomer,
} from './customer-store.js';
import { createLevel, customerLabels, listLevels, setCustomerGroup, updateLevel } from './customer-label-store.js';
import { readDueItems } from './due-orders-sql.js';
import {
  addAddress, createCounterCustomer, customerHistory, listAddresses, lookupCustomers, requestCustomerBlacklist, setCustomerBlacklist, updateAddress,
} from './customer-address-store.js';
import type { PutInDueInput } from '../domain/due-orders.js';
import { putInDue, takeOutOfDue } from './due-write.js';
import { findPayAndSendReplay, getBill, orderBill, payAndSend, payLater, reprintBill, unpaidOrders } from './pay-and-send.js';
import { mapMenuRace } from './pg-pos-order-repository.js';
import {
  cashEntry, closeShift, currentShift, findCashReplay, getShift, listExpenses, listShifts, openShift, reviewShift,
} from './shift-sql.js';

/** PostgreSQL implementation of POS-3 (the same pool as POS-2 and the notifications module: live data and outbox). */
export class PgPosPaymentRepository implements PosPaymentRepository {
  constructor(private readonly pool: Pool) {}

  payAndSend(body: { order: CreateOrderInput; payment: PaymentInput }, retry: RetryKey, auth: AuthContext, approvedBy: string | null = null) {
    return payAndSend(this.pool, auth, body, retry, work => mapMenuRace(this.pool, auth.branchId, work), approvedBy);
  }
  findPayAndSendReplay(retry: RetryKey, auth: AuthContext) { return findPayAndSendReplay(this.pool, auth, retry); }
  payLater(orderId: string, payment: PaymentInput, retry: RetryKey, auth: AuthContext) { return payLater(this.pool, auth, orderId, payment, retry); }
  putInDue(orderId: string, input: PutInDueInput, auth: AuthContext) { return putInDue(this.pool, auth, orderId, input); }
  takeOutOfDue(orderId: string, auth: AuthContext) { return takeOutOfDue(this.pool, auth, orderId); }
  orderBill(orderId: string, auth: AuthContext) { return orderBill(this.pool, auth, orderId); }
  getBill(id: string, auth: AuthContext) { return getBill(this.pool, auth, id); }
  reprint(id: string, auth: AuthContext) { return reprintBill(this.pool, auth, id); }
  unpaid(query: UnpaidQuery, auth: AuthContext) { return unpaidOrders(this.pool, auth, query); }

  openShift(input: { pos_counter_id: string; opening_float: string }, auth: AuthContext) { return openShift(this.pool, auth, input); }
  currentShift(auth: AuthContext) { return currentShift(this.pool, auth); }
  getShift(id: string, auth: AuthContext) { return getShift(this.pool, auth, id); }
  cashEntry(shiftId: string, input: CashEntryWrite, retry: RetryKey, auth: AuthContext, receiver: Approver | null = null) {
    return cashEntry(this.pool, auth, shiftId, input, retry, receiver);
  }
  findCashReplay(retry: RetryKey, auth: AuthContext) { return findCashReplay(this.pool, auth, retry); }
  listExpenses(query: ExpensesQuery & { cashierId: string | null }, auth: AuthContext) { return listExpenses(this.pool, auth, query); }
  closeShift(id: string, input: { counted_cash: string; expected_cash: string; note?: string | null | undefined }, auth: AuthContext) {
    return closeShift(this.pool, auth, id, input);
  }
  reviewShift(id: string, note: string | null, auth: AuthContext) { return reviewShift(this.pool, auth, id, note); }
  listShifts(query: ShiftsQuery, auth: AuthContext) { return listShifts(this.pool, auth, query); }

  listCustomers(query: CustomersQuery, auth: AuthContext, withSpend: boolean, withCalls: boolean) { return listCustomers(this.pool, auth.branchId, query, withSpend, withCalls); }
  customer(id: string, auth: AuthContext, withSpend: boolean, withCalls: boolean) { return customerDetail(this.pool, auth.branchId, id, withSpend, withCalls); }
  exportCustomers(query: CustomersFilter, auth: AuthContext) { return exportCustomers(this.pool, auth.branchId, query); }
  customerPageSummary(id: string, period: CustomerPeriod, rights: CustomerPageRights, auth: AuthContext) { return customerPageSummary(this.pool, auth.branchId, id, period, rights); }
  customerOrders(id: string, query: CustomerOrdersQuery, auth: AuthContext) { return customerOrders(this.pool, auth.branchId, id, query); }
  customerLists(auth: AuthContext, withComplaints: boolean) { return customerListsOverview(this.pool, auth.branchId, withComplaints); }
  customerListLimits(auth: AuthContext) { return readListLimits(readerFor(this.pool), auth.branchId); }
  patchCustomerListLimits(patch: CustomerListLimitsPatch, auth: AuthContext) { return patchListLimits(this.pool, auth, patch); }
  customerLabels(auth: AuthContext) { return customerLabels(this.pool, auth.branchId); }
  setCustomerGroup(input: CustomerGroupInput, auth: AuthContext) { return setCustomerGroup(this.pool, auth, input); }
  listLevels(query: LevelsQuery, auth: AuthContext) { return listLevels(this.pool, auth.branchId, query); }
  createLevel(input: LevelCreateInput, auth: AuthContext) { return createLevel(this.pool, auth, input); }
  updateLevel(id: string, patch: LevelPatchInput, auth: AuthContext) { return updateLevel(this.pool, auth, id, patch); }
  ledger(id: string, query: LedgerQuery, auth: AuthContext) { return customerLedger(this.pool, auth.branchId, id, query); }
  createCustomer(input: CustomerCreateInput, auth: AuthContext) { return createCustomer(this.pool, auth, input); }
  updateCustomer(id: string, patch: CustomerPatchInput, auth: AuthContext) { return updateCustomer(this.pool, auth, id, patch); }
  openingBalance(id: string, input: { amount: string; note: string }, auth: AuthContext) { return openingBalance(this.pool, auth, id, input); }
  collect(id: string, input: CollectionInput, retry: RetryKey, auth: AuthContext) { return collect(this.pool, auth, id, input, retry); }
  lookupCustomers(query: CustomerLookupQuery, auth: AuthContext) { return lookupCustomers(this.pool, auth.branchId, query); }
  createCounterCustomer(input: CounterCustomerInput, auth: AuthContext, blacklist: 'DIRECT' | 'REQUEST') {
    return createCounterCustomer(this.pool, auth, input, blacklist);
  }
  addresses(customerId: string, auth: AuthContext) { return listAddresses(this.pool, auth.branchId, customerId); }
  addAddress(customerId: string, input: AddressCreateInput, auth: AuthContext) { return addAddress(this.pool, auth, customerId, input); }
  updateAddress(customerId: string, addressId: string, patch: AddressPatchInput, auth: AuthContext) {
    return updateAddress(this.pool, auth, customerId, addressId, patch);
  }
  customerHistory(customerId: string, auth: AuthContext) { return customerHistory(this.pool, auth.branchId, customerId); }
  setBlacklist(customerId: string, input: BlacklistTarget, auth: AuthContext, approvedBy?: string) {
    return setCustomerBlacklist(this.pool, auth, customerId, input, approvedBy ?? null);
  }
  requestBlacklist(customerId: string, reason: string, auth: AuthContext) { return requestCustomerBlacklist(this.pool, auth, customerId, reason); }

  async billSettings(auth: AuthContext) { return settingsFor(await readBillSettings(readerFor(this.pool), auth.branchId), auth); }
  putBillSettings(input: BillSettingsInput, auth: AuthContext) { return putBillSettings(this.pool, auth, input); }
  methods(active: boolean | undefined, auth: AuthContext) { return listMethods(this.pool, auth.branchId, active); }
  createMethod(input: MethodCreateInput, auth: AuthContext) {
    return createMethod(this.pool, auth, input);
  }
  patchMethod(id: string, patch: MethodPatchInput, auth: AuthContext) { return patchMethod(this.pool, auth, id, patch); }
  expenseHeads(all: boolean, auth: AuthContext) { return listExpenseHeads(this.pool, auth.branchId, all); }
  createExpenseHead(input: ExpenseHeadCreateInput, auth: AuthContext) { return createExpenseHead(this.pool, auth, input); }
  patchExpenseHead(id: string, patch: ExpenseHeadPatchInput, auth: AuthContext) { return patchExpenseHead(this.pool, auth, id, patch); }

  listCreditRequests(query: CreditRequestsQuery, auth: AuthContext) { return listCreditRequests(this.pool, auth, query); }
  creditRequest(id: string, auth: AuthContext) { return getCreditRequest(this.pool, auth, id); }
  decide(id: string, decision: 'APPROVE' | 'REJECT', note: string | null, auth: AuthContext) { return decideCreditRequest(this.pool, auth, id, decision, note); }
  withdraw(id: string, auth: AuthContext) { return withdrawCreditRequest(this.pool, auth, id); }

  dueItems(auth: AuthContext) { return readDueItems(readerFor(this.pool), auth.branchId); }
}
