import { requirePermission } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import {
  collectionSchema, customerCreateSchema, customerPatchSchema, customersQuerySchema, ledgerQuerySchema, openingBalanceSchema,
} from '../domain/pay-schemas.js';
import type { Collection, CollectionReceipt, CreditRequest, CustomerRow, LedgerEntry } from '../domain/pay-types.js';
import type { PosPaymentRepository } from './payment-repository.js';
import { customerId } from './pay-ids.js';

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
