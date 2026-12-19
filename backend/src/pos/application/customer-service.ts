import { hasPermission, requirePermission } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import {
  addressCreateSchema, addressPatchSchema, blacklistSchema, collectionSchema, counterCustomerSchema, customerCreateSchema, customerLookupSchema, customerPatchSchema, customersQuerySchema, ledgerQuerySchema, openingBalanceSchema,
} from '../domain/pay-schemas.js';
import type {
  Collection, CollectionReceipt, CounterCustomer, CreditRequest, CustomerAddress, CustomerHistory, CustomerRow, LedgerEntry,
} from '../domain/pay-types.js';
import type { PosPaymentRepository } from './payment-repository.js';
import { addressId, customerId } from './pay-ids.js';
import { requireAllPermissions, requireAnyPermission } from './pos-permissions.js';

/**
 * Who may add a customer or an address at the Counter (mahir-1.2 contract 5, Q-1 option a: whoever takes orders and
 * sees customers; no credit, no editing of existing customers). The one place to change if the owner answers otherwise.
 */
export const COUNTER_CUSTOMER_ADD: readonly [string, ...string[]] = ['pos.order.create', 'customer.view'];

/** Customers, credit ledger, opening balance and collection (docs/engineering/pos-3-contract.md 6.8; PKQ-08, PKQ-33, PKQ-34, PKQ-38). */
export class CustomerService {
  constructor(private readonly repository: PosPaymentRepository) {}

  list(context: unknown, query: unknown): Promise<Page<CustomerRow>> {
    const auth = requirePermission(context, 'customer.view');
    return this.repository.listCustomers(customersQuerySchema.parse(query ?? {}), auth);
  }

  get(context: unknown, id: unknown): Promise<CustomerRow & { ledger: LedgerEntry[]; pending_credit_requests: CreditRequest[] }> {
    const auth = requirePermission(context, 'customer.view');
    return this.repository.customer(customerId(id), auth);
  }

  ledger(context: unknown, id: unknown, query: unknown): Promise<Page<LedgerEntry>> {
    const auth = requirePermission(context, 'customer.view');
    const customer = customerId(id);
    return this.repository.ledger(customer, ledgerQuerySchema.parse(query ?? {}), auth);
  }

  create(context: unknown, body: unknown): Promise<CustomerRow> {
    const auth = requirePermission(context, 'customer.credit.manage');
    return this.repository.createCustomer(customerCreateSchema.parse(body), auth);
  }

  update(context: unknown, id: unknown, body: unknown): Promise<CustomerRow> {
    const auth = requirePermission(context, 'customer.credit.manage');
    const customer = customerId(id);
    return this.repository.updateCustomer(customer, customerPatchSchema.parse(body), auth);
  }

  /* ---------- Counter (Mahir parity 1.2, contract 3 A1 – A6) ---------- */

  lookup(context: unknown, query: unknown): Promise<{ items: CounterCustomer[] }> {
    const auth = requirePermission(context, 'customer.view');
    return this.repository.lookupCustomers(customerLookupSchema.parse(query ?? {}), auth);
  }

  createAtCounter(context: unknown, body: unknown): Promise<CounterCustomer> {
    const auth = requireAllPermissions(context, COUNTER_CUSTOMER_ADD);
    return this.repository.createCounterCustomer(counterCustomerSchema.parse(body), auth);
  }

  addresses(context: unknown, id: unknown): Promise<{ items: CustomerAddress[] }> {
    const auth = requirePermission(context, 'customer.view');
    return this.repository.addresses(customerId(id), auth);
  }

  addAddress(context: unknown, id: unknown, body: unknown): Promise<CustomerAddress> {
    const auth = requireAllPermissions(context, COUNTER_CUSTOMER_ADD);
    const customer = customerId(id);
    return this.repository.addAddress(customer, addressCreateSchema.parse(body), auth);
  }

  updateAddress(context: unknown, id: unknown, address: unknown, body: unknown): Promise<CustomerAddress> {
    const auth = requirePermission(context, 'customer.credit.manage');
    const customer = customerId(id);
    const target = addressId(address);
    return this.repository.updateAddress(customer, target, addressPatchSchema.parse(body), auth);
  }

  /**
   * Mahir 1.11 (B2, D-6, PKQ-150 (b)): set the blacklist (with a reason) with COUNTER_CUSTOMER_ADD or
   * customer.credit.manage; remove it only with customer.credit.manage. 403 before the body is read for a caller with
   * neither; the remove check after (it depends on the body).
   */
  setBlacklist(context: unknown, id: unknown, body: unknown): Promise<CounterCustomer> {
    const auth = requireAnyPermission(context, ['customer.credit.manage', COUNTER_CUSTOMER_ADD[0]]);
    const customer = customerId(id);
    const input = blacklistSchema.parse(body);
    if (!hasPermission(auth, 'customer.credit.manage')) {
      if (input.blacklisted) requireAllPermissions(auth, COUNTER_CUSTOMER_ADD);
      else requirePermission(auth, 'customer.credit.manage');
    }
    return this.repository.setBlacklist(customer, input, auth);
  }

  history(context: unknown, id: unknown): Promise<CustomerHistory> {
    const auth = requireAllPermissions(context, ['customer.view', 'pos.order.view']);
    return this.repository.customerHistory(customerId(id), auth);
  }

  openingBalance(context: unknown, id: unknown, body: unknown): Promise<CustomerRow> {
    const auth = requirePermission(context, 'customer.credit.manage');
    const customer = customerId(id);
    return this.repository.openingBalance(customer, openingBalanceSchema.parse(body), auth);
  }

  collect(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined):
    Promise<{ collection: Collection; receipt: CollectionReceipt; customer: CustomerRow; replay: boolean }> {
    const auth = requirePermission(context, 'customer.credit.collect');
    const key = idempotencyKeyOf(keyHeader);
    const customer = customerId(id);
    const input = collectionSchema.parse(body);
    return this.repository.collect(customer, input, { key, hash: requestHash(`COLLECT:${customer}`, body) }, auth);
  }
}
