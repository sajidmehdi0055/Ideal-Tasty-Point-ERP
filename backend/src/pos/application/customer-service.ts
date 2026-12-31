import { hasPermission, requirePermission } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import {
  addressCreateSchema, addressPatchSchema, allergyPreferenceSchema, blacklistSchema, collectionSchema, counterCustomerSchema, customerCreateSchema, customerLookupSchema, customerPatchSchema, customersExportSchema, customersQuerySchema, ledgerQuerySchema, openingBalanceSchema,
} from '../domain/pay-schemas.js';
import type {
  Collection, CollectionReceipt, CounterCustomer, CustomerAddress, CustomerDetail, CustomerHistory, CustomerLabels, CustomerLevelRow,
  CustomerListRow, CustomerRow, LedgerEntry,
} from '../domain/pay-types.js';
import type { ApprovalRequest, ApprovalRequestRef } from '../domain/approval-types.js';
import { customerOrdersSchema, customerPeriodSchema, type CustomerOrderRow, type CustomerPageSummary } from '../domain/customer-page.js';
import { customerListLimitsPatchSchema, type CustomerListLimits, type CustomerListsOverview } from '../domain/customer-lists.js';
import { customersCsv } from '../domain/customer-csv.js';
import { customerGroupSchema, levelCreateSchema, levelPatchSchema, levelsQuerySchema } from '../domain/customer-label-schemas.js';
import { approverNotNeeded, checkCounterApprover, type CounterApproval } from './approver-port.js';
import type { PosPaymentRepository } from './payment-repository.js';
import { addressId, customerId, customerLevelId } from './pay-ids.js';
import { requireAllPermissions, requireAnyPermission } from './pos-permissions.js';

/**
 * Who may add a customer or an address at the Counter (mahir-1.2 contract 5, Q-1 option a: whoever takes orders and
 * sees customers; no credit, no editing of existing customers). The one place to change if the owner answers otherwise.
 */
export const COUNTER_CUSTOMER_ADD: readonly [string, ...string[]] = ['pos.order.create', 'customer.view'];
/** Mahir 1.11 (E-2, E-3): who removes a blacklist, sets it directly and approves a Cashier's (the existing code; no new permission). */
const BLACKLIST_APPROVE = 'customer.credit.manage';
/** Mahir 9.4 (mahir-9.4-groups-levels-contract.md 5): who sees what a customer spent; everybody else's answers leave it out. */
const SPEND_VIEW = 'customer.credit.manage';
/** CRM-3 (crm-3-follow-up-calls-contract.md 2, R-3): who sees everybody's follow-up calls. */
const CALLS_MANAGE = 'crm.followup.manage';
/** CRM-4 (crm-4-special-days-contract.md R-4): only Owner and Manager can hold it, unlike customer.credit.manage. */
const NAMED_DAYS_WRITE = CALLS_MANAGE;

/** Customers, credit ledger, opening balance and collection (docs/engineering/pos-3-contract.md 6.8; PKQ-08, PKQ-33, PKQ-34, PKQ-38). */
export class CustomerService {
  constructor(private readonly repository: PosPaymentRepository) {}

  /** Mahir 9.4: sorting by spend tells it, so it needs the right to see it (403). */
  list(context: unknown, query: unknown): Promise<Page<CustomerListRow>> {
    const auth = requirePermission(context, 'customer.view');
    const input = customersQuerySchema.parse(query ?? {});
    if (input.sort === 'spend' || input.sort === 'list_spend') requirePermission(auth, SPEND_VIEW);
    if (input.list === 'COMPLAINT') requirePermission(auth, 'complaint.view');
    return this.repository.listCustomers(input, auth, hasPermission(auth, SPEND_VIEW), hasPermission(auth, CALLS_MANAGE));
  }

  get(context: unknown, id: unknown): Promise<CustomerDetail> {
    const auth = requirePermission(context, 'customer.view');
    return this.repository.customer(customerId(id), auth, hasPermission(auth, SPEND_VIEW), hasPermission(auth, CALLS_MANAGE));
  }

  /* ---------- one customer's page (CRM-1, crm-1-customer-page-contract.md) ---------- */

  /** Each part only with its own right (R-1, R-2); the server leaves the others out. */
  pageSummary(context: unknown, id: unknown, query: unknown): Promise<CustomerPageSummary> {
    const auth = requirePermission(context, 'customer.view');
    const customer = customerId(id);
    const orders = hasPermission(auth, 'pos.order.view');
    return this.repository.customerPageSummary(customer, customerPeriodSchema.parse(query ?? {}), {
      orders, spend: orders && hasPermission(auth, SPEND_VIEW), complaints: hasPermission(auth, 'complaint.view'),
      reviews: hasPermission(auth, 'review.view'), bookings: hasPermission(auth, 'booking.view'),
      calls: hasPermission(auth, 'crm.followup.view') ? { person: hasPermission(auth, CALLS_MANAGE) ? null : auth.userId } : null,
    }, auth);
  }

  orders(context: unknown, id: unknown, query: unknown): Promise<Page<CustomerOrderRow>> {
    const auth = requireAllPermissions(context, ['customer.view', 'pos.order.view']);
    const customer = customerId(id);
    return this.repository.customerOrders(customer, customerOrdersSchema.parse(query ?? {}), auth);
  }

  /* ---------- groups, levels, export (Mahir parity 9.4, contract 6) ---------- */

  /** `log`: who took the list out, with which filters, and how many rows; whether there was a search, never its text. */
  async exportCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string; log: Record<string, unknown> }> {
    const auth = requirePermission(context, 'customer.export');
    const input = customersExportSchema.parse(query ?? {});
    if (input.list === 'COMPLAINT') requirePermission(auth, 'complaint.view');
    const rows = await this.repository.exportCustomers(input, auth);
    const { search, figures: _always, ...filters } = input;
    void _always;
    return { filename: 'customers.csv', body: customersCsv(rows, input.list === 'TOP'),
      log: { userId: auth.userId, branchId: auth.branchId, filters: { ...filters, searched: search !== undefined }, rows: rows.length } };
  }

  labels(context: unknown): Promise<CustomerLabels> {
    return this.repository.customerLabels(requirePermission(context, 'customer.view'));
  }

  /* ---------- the automatic lists (CRM-2, crm-2-customer-lists-contract.md 4) ---------- */

  lists(context: unknown): Promise<CustomerListsOverview> {
    const auth = requirePermission(context, 'customer.view');
    return this.repository.customerLists(auth, hasPermission(auth, 'complaint.view'));
  }

  listLimits(context: unknown): Promise<CustomerListLimits> {
    return this.repository.customerListLimits(requirePermission(context, 'pos.setup'));
  }

  updateListLimits(context: unknown, body: unknown): Promise<CustomerListLimits> {
    const auth = requirePermission(context, 'pos.setup');
    return this.repository.patchCustomerListLimits(customerListLimitsPatchSchema.parse(body), auth);
  }

  setGroup(context: unknown, body: unknown): Promise<{ changed: number }> {
    const auth = requirePermission(context, 'customer.credit.manage');
    return this.repository.setCustomerGroup(customerGroupSchema.parse(body), auth);
  }

  levels(context: unknown, query: unknown): Promise<Page<CustomerLevelRow>> {
    const auth = requirePermission(context, 'pos.setup');
    return this.repository.listLevels(levelsQuerySchema.parse(query ?? {}), auth);
  }

  createLevel(context: unknown, body: unknown): Promise<CustomerLevelRow> {
    const auth = requirePermission(context, 'pos.setup');
    return this.repository.createLevel(levelCreateSchema.parse(body), auth);
  }

  updateLevel(context: unknown, id: unknown, body: unknown): Promise<CustomerLevelRow> {
    const auth = requirePermission(context, 'pos.setup');
    const level = customerLevelId(id);
    return this.repository.updateLevel(level, levelPatchSchema.parse(body), auth);
  }

  ledger(context: unknown, id: unknown, query: unknown): Promise<Page<LedgerEntry>> {
    const auth = requirePermission(context, 'customer.view');
    const customer = customerId(id);
    return this.repository.ledger(customer, ledgerQuerySchema.parse(query ?? {}), auth);
  }

  create(context: unknown, body: unknown): Promise<CustomerRow> {
    const auth = requirePermission(context, 'customer.credit.manage');
    const input = customerCreateSchema.parse(body);
    if (input.special_days !== undefined) requirePermission(auth, NAMED_DAYS_WRITE);
    return this.repository.createCustomer(input, auth);
  }

  update(context: unknown, id: unknown, body: unknown): Promise<CustomerRow> {
    const auth = requirePermission(context, 'customer.credit.manage');
    const customer = customerId(id);
    const input = customerPatchSchema.parse(body);
    if (input.special_days !== undefined) requirePermission(auth, NAMED_DAYS_WRITE);
    return this.repository.updateCustomer(customer, input, auth);
  }

  /* ---------- Counter (Mahir parity 1.2, contract 3 A1 – A6) ---------- */

  lookup(context: unknown, query: unknown): Promise<{ items: CounterCustomer[] }> {
    const auth = requirePermission(context, 'customer.view');
    return this.repository.lookupCustomers(customerLookupSchema.parse(query ?? {}), auth);
  }

  /** A2; Mahir 1.11 Amendment 1 (E-5): a Cashier's Blacklist tick raises a request, a holder of customer.credit.manage sets it. */
  createAtCounter(context: unknown, body: unknown): Promise<CounterCustomer & { blacklist_request: ApprovalRequestRef | null }> {
    const auth = requireAllPermissions(context, COUNTER_CUSTOMER_ADD);
    return this.repository.createCounterCustomer(counterCustomerSchema.parse(body), auth, hasPermission(auth, BLACKLIST_APPROVE) ? 'DIRECT' : 'REQUEST');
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
   * Mahir 1.11 (B2, D-6) and Amendment 1 (contract 13, PKQ-150): a holder of customer.credit.manage sets (with a
   * reason) or removes the blacklist at once (200; an `approver` -> 400 APPROVER_NOT_NEEDED). A Cashier
   * (COUNTER_CUSTOMER_ADD) only sets: with `approver` a Manager / Owner types his password here (Identity checks it
   * before anything of POS is written) -> 200 at once; without, the set waits for a Manager / Owner -> 202
   * { approval_request, customer } (the customer unchanged). Removal needs customer.credit.manage. 403 before the body
   * is read for a caller with neither code; the other checks after (they depend on the body).
   */
  async setBlacklist(context: unknown, id: unknown, body: unknown, counter?: CounterApproval):
    Promise<{ status: 200; customer: CounterCustomer } | { status: 202; approval_request: ApprovalRequest; customer: CounterCustomer }> {
    const auth = requireAnyPermission(context, [BLACKLIST_APPROVE, COUNTER_CUSTOMER_ADD[0]]);
    const customer = customerId(id);
    const input = blacklistSchema.parse(body);
    if (!input.blacklisted) {
      requirePermission(auth, BLACKLIST_APPROVE);
      return { status: 200, customer: await this.repository.setBlacklist(customer, input, auth) };
    }
    const target = { blacklisted: true as const, reason: input.reason };
    if (hasPermission(auth, BLACKLIST_APPROVE)) {
      if (input.approver) throw approverNotNeeded('You may set this blacklist yourself; do not send an approver');
      return { status: 200, customer: await this.repository.setBlacklist(customer, target, auth) };
    }
    requireAllPermissions(auth, COUNTER_CUSTOMER_ADD);
    if (!input.approver) return { status: 202, ...await this.repository.requestBlacklist(customer, input.reason, auth) };
    const checked = await checkCounterApprover<never>({
      auth, approver: input.approver, orderId: null, counter, replay: async () => null, permission: BLACKLIST_APPROVE, purpose: 'BLACKLIST',
      shiftId: null, customerId: customer,
    });
    if ('replay' in checked) throw new Error('A blacklist has no stored answer to replay');
    return { status: 200, customer: await this.repository.setBlacklist(customer, target, auth, checked.approver.id) };
  }

  /**
   * CRM-6 (crm-6-counter-kitchen-contract.md R-7, PKQ-369): a Cashier writes only the allergy and the preference of an
   * existing, active customer; everything else of the record stays with customer.credit.manage (`update`).
   */
  setAllergyPreference(context: unknown, id: unknown, body: unknown): Promise<CounterCustomer> {
    const auth = requireAllPermissions(context, COUNTER_CUSTOMER_ADD);
    const customer = customerId(id);
    return this.repository.setAllergyPreference(customer, allergyPreferenceSchema.parse(body), auth);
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
