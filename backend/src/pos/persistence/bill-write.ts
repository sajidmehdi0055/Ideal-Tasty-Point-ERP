import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { computeBill, money, signedPaisa } from '../domain/bill-math.js';
import { billForParts, billLabel, paidByGroup, taxLines, type TaxedBill } from '../domain/bill-tax.js';
import type { PaymentInput } from '../domain/pay-schemas.js';
import type { BillSettings, MethodKind, PaymentMethod, ReadBillSettings, StoredBillSettings, TaxRatesSetting, TaxSetting } from '../domain/pay-types.js';
import { paisa } from '../domain/schemas.js';
import { appendMoneyAudit, drawDocNumber } from './money-audit.js';
import { taxRatesOf, type TaxColumns } from './tax-sql.js';

/**
 * The ONLY writer of bills, payments, SALE cash entries and CHARGE ledger rows
 * (docs/engineering/pos-3-contract.md 7.1), shared by Pay & Send, pay later
 * and the approval of a credit request; plus the steps every payment shares:
 * the caller's open shift, the bill context (settings and methods, one
 * statement), the plan check (400 / 409 before any write), the totals and the
 * customer's credit under his row lock.
 */
type Db = Pick<PoolClient, 'query'>;

export interface ShiftRow { id: string; business_day_id: string; pos_counter_id: string; cashier_id: string; counter_name: string }

/** Step (2) of 2.4: the caller's OPEN shift, locked FOR UPDATE (409 NO_OPEN_SHIFT). */
export async function lockOwnOpenShift(client: Db, auth: AuthContext): Promise<ShiftRow> {
  const shift = (await client.query<ShiftRow>({
    name: 'pos3-lock-own-shift',
    text: `SELECT s.id, s.business_day_id, s.pos_counter_id, s.cashier_id, c.name AS counter_name
           FROM pos_shift s JOIN pos_counter c ON c.id = s.pos_counter_id
           WHERE s.cashier_id = $1 AND s.branch_id = $2 AND s.status = 'OPEN' FOR UPDATE OF s`,
    values: [auth.userId, auth.branchId],
  })).rows[0];
  if (!shift) throw new AppError(409, 'NO_OPEN_SHIFT', 'Open your shift to take payments');
  return shift;
}

export interface MethodRow extends PaymentMethod { reference_required: boolean }
export interface BillContext { settings: BillSettings; methods: Map<string, MethodRow> }

/** Settings and every payment method of the branch, in one statement (no lock). */
export async function readBillContext(client: Db, branchId: string): Promise<BillContext> {
  const row = (await client.query<TaxColumns & { receipt_header: string | null; receipt_footer: string | null; bill_mark: string | null;
    tax_invoice: BillSettings['tax_invoice']; next_bill_number: number; methods: MethodRow[] }>({
    name: 'pos3-bill-context',
    text: `SELECT s.tax_mode, s.tax_rate::text AS tax_rate, s.tax_label, s.digital_tax_rate::text AS digital_tax_rate, s.receipt_header, s.receipt_footer, s.bill_mark,
                  jsonb_build_object('on', COALESCE(s.tax_invoice_on, false), 'authority', s.tax_invoice_authority, 'registered_name', s.tax_registered_name,
                    'registration_no', s.tax_registration_no) AS tax_invoice,
                  (COALESCE((SELECT n.last_number FROM pos_doc_counter n WHERE n.branch_id = $1 AND n.doc_kind = 'BILL'), 0) + 1)::int AS next_bill_number,
                  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'kind', m.kind, 'reference_required', m.reference_required,
                              'sort_order', m.sort_order, 'active', m.active, 'account_last4', m.account_last4, 'tax_group', m.tax_group) ORDER BY m.sort_order, lower(m.name), m.id)
                            FROM pos_payment_method m WHERE m.branch_id = $1), '[]'::jsonb) AS methods
           FROM (SELECT 1) one LEFT JOIN pos_setting s ON s.branch_id = $1`,
    values: [branchId],
  })).rows[0]!;
  return {
    settings: {
      tax: taxRatesOf(row), receipt_header: row.receipt_header, receipt_footer: row.receipt_footer, bill_mark: row.bill_mark, tax_invoice: row.tax_invoice,
      next_bill_number: row.next_bill_number,
    },
    methods: new Map(row.methods.map(m => [m.id, m])),
  };
}

export interface PlannedPart {
  part_no: number; method: MethodRow; amount: string; tendered: string | null; change_due: string | null;
  reference: string | null; customer_id: string | null;
}

/** 5.2 typo guard [DEFAULT O-23]: cash tendered at most the amount + 100 000.00. */
const MAX_OVER_TENDER = 10_000_000n;

const issue = (path: (string | number)[], message: string) => ({ code: 'custom' as const, path, message, input: undefined });

/**
 * Step (3): the parts' shape (400) and methods (409 PAYMENT_METHOD_INACTIVE,
 * REFERENCE_REQUIRED) before anything is written; a CREDIT part also needs
 * pos.payment.credit (403).
 */
export function validatePlan(payment: PaymentInput, context: BillContext, auth: AuthContext): PlannedPart[] {
  const issues: ReturnType<typeof issue>[] = [];
  const kinds = new Map<MethodKind, number>();
  const plan: PlannedPart[] = [];
  payment.parts.forEach((part, index) => {
    const method = context.methods.get(part.method_id);
    if (!method) {
      issues.push(issue(['payment', 'parts', index, 'method_id'], 'unknown payment method'));
      return;
    }
    kinds.set(method.kind, (kinds.get(method.kind) ?? 0) + 1);
    const path = (field: string) => ['payment', 'parts', index, field];
    const reference = part.reference ?? null;
    if (method.kind === 'CASH') {
      if (part.tendered === undefined) issues.push(issue(path('tendered'), 'a cash part needs the amount given (tendered)'));
      else if (paisa(part.tendered) < paisa(part.amount)) issues.push(issue(path('tendered'), 'tendered must be at least the amount'));
      else if (paisa(part.tendered) > paisa(part.amount) + MAX_OVER_TENDER) issues.push(issue(path('tendered'), 'tendered is more than the amount + 100000'));
    } else if (part.tendered !== undefined) issues.push(issue(path('tendered'), 'only a cash part has tendered'));
    if (method.kind === 'CREDIT') {
      if (part.customer_id === undefined) issues.push(issue(path('customer_id'), 'a credit part needs the customer'));
    } else if (part.customer_id !== undefined) issues.push(issue(path('customer_id'), 'only a credit part has a customer'));
    if ((method.kind === 'CASH' || method.kind === 'CREDIT') && reference !== null) issues.push(issue(path('reference'), 'only a card, online or bank part has a reference'));
    const tendered = method.kind === 'CASH' && part.tendered !== undefined ? part.tendered : null;
    plan.push({
      part_no: index + 1, method, amount: part.amount, tendered,
      change_due: tendered === null ? null : money(paisa(tendered) - paisa(part.amount)), reference, customer_id: part.customer_id ?? null,
    });
  });
  if ((kinds.get('CASH') ?? 0) > 1) issues.push(issue(['payment', 'parts'], 'at most one cash part'));
  if ((kinds.get('CREDIT') ?? 0) > 1) issues.push(issue(['payment', 'parts'], 'at most one credit part'));
  if (issues.length > 0) throw new z.ZodError(issues);
  if (kinds.has('CREDIT') && !hasPermission(auth, 'pos.payment.credit')) {
    throw new AppError(403, 'FORBIDDEN', 'This action needs the permission "pos.payment.credit"');
  }
  const inactive = [...new Set(plan.filter(part => !part.method.active).map(part => part.method.id))];
  if (inactive.length > 0) throw new AppError(409, 'PAYMENT_METHOD_INACTIVE', 'A payment method of this payment is switched off', { method_ids: inactive });
  const missing = plan.find(part => part.method.reference_required && part.reference === null);
  if (missing) {
    throw new AppError(409, 'REFERENCE_REQUIRED', `${missing.method.name} needs a reference`, { part_index: missing.part_no - 1 });
  }
  return plan;
}

/**
 * The bill of an order for what the parts of a plan pay (Mahir 11.3: per tax group). POS-4 (5.1), POS-5 (5.1): its delivery
 * charge, the value cancelled before payment and the discount (before tax), read after the order lock.
 */
export function billOfPlan(itemsTotal: string, plan: readonly Pick<PlannedPart, 'amount' | 'method'>[], tax: TaxRatesSetting | null,
  now: { delivery: string; cancelled: string; discount: string }): TaxedBill & { paid: boolean } {
  return billForParts(computeBill(itemsTotal, null, now.delivery, now.cancelled, now.discount), tax,
    paidByGroup(plan.map(part => ({ amount: part.amount, tax_group: part.method.tax_group }))));
}
/** `tax` of an answer or an audit row: `amount` holds both taxes, `rate` is the bill's (of a two-rate bill the cash rate). */
const taxAnswer = (tax: Pick<TaxSetting, 'mode' | 'label'> | null, bill: TaxedBill) =>
  (tax ? { mode: tax.mode, rate: bill.split.tax_rate!, label: tax.label, amount: bill.split.tax_amount } : null);

/** Mahir 11.3: the bill settings in an answer to `auth`: without pos.bill.setup neither the registered name nor its number. */
export function settingsFor(settings: BillSettings, auth: AuthContext): ReadBillSettings {
  if (hasPermission(auth, 'pos.bill.setup')) return settings;
  const { on, authority } = settings.tax_invoice;
  return { ...settings, tax_invoice: { on, authority } };
}

/**
 * Step (5): the bill from the order total and the settings read; 409 BILL_TOTAL_CHANGED (with the right figures) /
 * PAYMENT_TOTAL_MISMATCH.
 */
export function checkBill(auth: AuthContext, itemsTotal: string, payment: PaymentInput, plan: PlannedPart[], settings: BillSettings,
  now: { delivery: string; cancelled: string; discount: string }): TaxedBill {
  const { paid, ...bill } = billOfPlan(itemsTotal, plan, settings.tax, now);
  const { figures } = bill;
  if (paisa(payment.expected_bill_total) !== paisa(figures.total)) {
    throw new AppError(409, 'BILL_TOTAL_CHANGED', 'The bill total changed; check the new total', {
      subtotal: figures.subtotal, delivery_charge: figures.delivery_charge, tax: taxAnswer(settings.tax, bill),
      total: figures.total, bill_settings: settingsFor(settings, auth), cancelled_total: figures.cancelled_total, discount_total: figures.discount_total, tax_lines: taxLines(bill.split),
    });
  }
  if (!paid) {
    const partsTotal = plan.reduce((sum, part) => sum + paisa(part.amount), 0n);
    throw new AppError(409, 'PAYMENT_TOTAL_MISMATCH', 'The payment parts must add up to the bill total', {
      total: figures.total, parts_total: money(partsTotal),
    });
  }
  return bill;
}

export interface CustomerLock {
  id: string; name: string; phone: string; active: boolean; credit_allowed: boolean; credit_limit: string;
  /** Mahir 1.11 (D-2): read under the same lock (assertCustomerMayTakeCredit). */
  blacklisted: boolean; blacklist_reason: string | null;
  /** Signed ledger balance (PKQ-38): > 0 owed, < 0 advance. */
  balance: string;
}

/** The customer of the branch, locked FOR UPDATE, with his signed balance (the last balance_after, 0 if none). */
export async function lockCustomer(client: Db, branchId: string, customerId: string): Promise<CustomerLock | null> {
  const row = (await client.query<Omit<CustomerLock, 'balance'>>({
    name: 'pos3-lock-customer',
    text: `SELECT id, name, phone, active, credit_allowed, credit_limit::text AS credit_limit, blacklisted, blacklist_reason FROM pos_customer
           WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
    values: [customerId, branchId],
  })).rows[0];
  if (!row) return null;
  const balance = (await client.query<{ balance: string }>({
    name: 'pos3-customer-balance',
    text: `SELECT COALESCE((SELECT balance_after FROM pos_customer_ledger WHERE customer_id = $1 ORDER BY entry_no DESC LIMIT 1), 0)::numeric(14,2)::text AS balance`,
    values: [customerId],
  })).rows[0]!.balance;
  return { ...row, balance };
}

/** balance + credit - limit (paisa): > 0 means over the limit. */
export function overBy(customer: Pick<CustomerLock, 'balance' | 'credit_limit'>, credit: string): bigint {
  return signedPaisa(customer.balance) + paisa(credit) - paisa(customer.credit_limit);
}

export interface WriteBillInput {
  /** The cashier whose shift receives the money (the payer, or the requester of an approved credit request). */
  cashierId: string;
  shift: Pick<ShiftRow, 'id' | 'business_day_id' | 'pos_counter_id'>;
  orderId: string;
  bill: TaxedBill;
  /** The rest of the setting the bill keeps: how the tax is called, the mark, the tax invoice (Mahir 11.3). */
  tax: Pick<TaxSetting, 'mode' | 'label'> | null;
  settings: Pick<StoredBillSettings, 'bill_mark' | 'tax_invoice'>;
  plan: PlannedPart[];
  /** Approval only: names the request on the CHARGE row, and runs `afterPayments` (request -> APPROVED) before it. */
  creditRequest?: { id: string; number: number; approvedBy: string; afterPayments: (billId: string) => Promise<void> };
  /** POS-4 (pos-4-contract.md 8.1): the rider receipt that writes this bill. */
  riderSettlementId?: string;
}

export interface WrittenBill { id: string; bill_number: number; bill_label: string; paid_at: string }

/**
 * Write order (2.2 notes): bill -> its payments -> (approval) the request
 * APPROVED -> SALE entries and CHARGE rows -> paid_at -> audit BILL / PAY.
 * The caller holds the shift, the order and (credit) the customer locks.
 */
export async function writeBill(client: Db, auth: AuthContext, input: WriteBillInput): Promise<WrittenBill> {
  const billId = randomUUID();
  const billNumber = await drawDocNumber(client, auth.branchId, 'BILL');
  const { tax, bill: { figures, split }, settings: { bill_mark: mark, tax_invoice: invoice } } = input;
  const paidAt = (await client.query<{ paid_at: string }>({
    name: 'mahir113-insert-bill',
    text: `INSERT INTO pos_bill (id, branch_id, bill_number, order_id, business_day_id, shift_id, pos_counter_id, paid_by, subtotal, tax_mode,
             tax_rate, tax_label, tax_amount, total, delivery_charge, rider_settlement_id, cancelled_total, discount_total,
             tax_group, digital_tax_rate, digital_amount, digital_tax_amount, bill_mark, tax_invoice_authority, tax_registered_name, tax_registration_no)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)
           RETURNING to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS paid_at`,
    values: [billId, auth.branchId, billNumber, input.orderId, input.shift.business_day_id, input.shift.id, input.shift.pos_counter_id,
      input.cashierId, figures.subtotal, tax?.mode ?? null, split.tax_rate, tax?.label ?? null, figures.tax_amount, figures.total,
      figures.delivery_charge, input.riderSettlementId ?? null, figures.cancelled_total, figures.discount_total,
      split.tax_group, split.digital?.rate ?? null, split.digital?.amount ?? null, split.digital?.tax ?? null, mark,
      invoice.on ? invoice.authority : null, invoice.on ? invoice.registered_name : null, invoice.on ? invoice.registration_no : null],
  })).rows[0]!.paid_at;
  const label = billLabel(mark, billNumber);
  const payments = input.plan.map(part => ({ ...part, id: randomUUID() }));
  if (payments.length > 0) {
    const column = <T>(pick: (p: typeof payments[number]) => T) => payments.map(pick);
    await client.query({
      name: 'mahir113-insert-payments',
      text: `INSERT INTO pos_payment (id, branch_id, bill_id, part_no, shift_id, method_id, method_kind, method_name, amount, reference, tendered,
               change_due, customer_id, received_by, tax_group)
             SELECT p.id, $1, $2, p.part_no, $3, p.method_id, p.method_kind, p.method_name, p.amount, p.reference, p.tendered, p.change_due,
                    p.customer_id, $4, p.tax_group
             FROM unnest($5::uuid[], $6::smallint[], $7::uuid[], $8::text[], $9::text[], $10::numeric[], $11::text[], $12::numeric[],
                         $13::numeric[], $14::uuid[], $15::text[]) WITH ORDINALITY
                  AS p(id, part_no, method_id, method_kind, method_name, amount, reference, tendered, change_due, customer_id, tax_group, ord)
             ORDER BY p.ord`,
      values: [auth.branchId, billId, input.shift.id, input.cashierId, column(p => p.id), column(p => p.part_no), column(p => p.method.id),
        column(p => p.method.kind), column(p => p.method.name), column(p => p.amount), column(p => p.reference), column(p => p.tendered),
        column(p => p.change_due), column(p => p.customer_id), column(p => (split.tax_group === null ? null : p.method.tax_group))],
    });
  }
  if (input.creditRequest) await input.creditRequest.afterPayments(billId);
  for (const payment of payments.filter(p => p.method.kind === 'CASH')) {
    await client.query({
      name: 'pos3-insert-sale-entry',
      text: `INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, payment_id, created_by) VALUES ($1, $2, $3, 'SALE', $4, $5, $6)`,
      values: [randomUUID(), auth.branchId, input.shift.id, payment.amount, payment.id, input.cashierId],
    });
  }
  const charges: { customer_id: string; balance_after: string }[] = [];
  for (const payment of payments.filter(p => p.method.kind === 'CREDIT')) {
    const balanceAfter = (await client.query<{ balance_after: string }>({
      name: 'pos3-insert-charge',
      text: `INSERT INTO pos_customer_ledger (id, branch_id, customer_id, kind, amount, payment_id, credit_request_id, created_by)
             VALUES ($1, $2, $3, 'CHARGE', $4, $5, $6, $7) RETURNING balance_after::text AS balance_after`,
      values: [randomUUID(), auth.branchId, payment.customer_id, payment.amount, payment.id, input.creditRequest?.id ?? null, input.cashierId],
    })).rows[0]!.balance_after;
    charges.push({ customer_id: payment.customer_id!, balance_after: balanceAfter });
  }
  await client.query({ name: 'pos3-order-paid', text: 'UPDATE pos_order SET paid_at = clock_timestamp() WHERE id = $1', values: [input.orderId] });
  await appendMoneyAudit(client, auth, {
    entityType: 'BILL', entityId: billId, action: 'PAY', before: null,
    after: {
      bill_number: billNumber, order_id: input.orderId, shift_id: input.shift.id, paid_by: input.cashierId,
      subtotal: figures.subtotal, cancelled_total: figures.cancelled_total, delivery_charge: figures.delivery_charge, discount_total: figures.discount_total,
      tax: taxAnswer(tax, input.bill), tax_lines: taxLines(split), total: figures.total, bill_label: label,
      parts: input.plan.map(p => ({
        part_no: p.part_no, method_id: p.method.id, method_kind: p.method.kind, method_name: p.method.name, amount: p.amount,
        reference: p.reference, tendered: p.tendered, change_due: p.change_due, customer_id: p.customer_id,
      })),
      charges,
      ...(input.creditRequest ? { approved_by: input.creditRequest.approvedBy, credit_request_id: input.creditRequest.id } : {}),
      ...(input.riderSettlementId ? { rider_receipt_id: input.riderSettlementId } : {}),
    },
  });
  return { id: billId, bill_number: billNumber, bill_label: label, paid_at: paidAt };
}

/** The plan as stored on a credit request (2.4 Pay & Send 6b): money as 2-decimal strings, customer_id only on the CREDIT part. */
export function planJson(plan: PlannedPart[]): Record<string, unknown>[] {
  return plan.map(part => ({
    part_no: part.part_no, method_id: part.method.id, method_kind: part.method.kind, method_name: part.method.name, amount: part.amount,
    tendered: part.tendered, reference: part.reference, ...(part.method.kind === 'CREDIT' ? { customer_id: part.customer_id } : {}),
  }));
}
