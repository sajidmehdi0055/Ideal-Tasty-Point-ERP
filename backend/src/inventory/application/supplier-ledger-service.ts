import { approverNotNeeded, checkCounterApprover, type ApproverInput, type CounterApproval } from '../../auth/approver-check.js';
import { hasPermission, requireAnyPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { requestHash } from '../../platform/idempotency/idempotency.js';
import { CSV_EXPORT_MAX_ROWS, csvFile } from '../../platform/text/csv.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';
import {
  BALANCE_CSV_COLUMNS, balanceCells, checkPaymentInput, PAYMENT_CSV_COLUMNS, paymentCells, STATEMENT_CSV_COLUMNS, statementCells,
  supplierBalanceQuerySchema, supplierChequeSchema, supplierDecisionSchema, supplierOpeningSchema, supplierPaymentExportQuerySchema,
  supplierPaymentInputSchema, supplierPaymentListQuerySchema, supplierReversalInputSchema, supplierStatementQuerySchema, type PaymentRow,
  type PaymentView, type SupplierBalances, type SupplierOpenings, type SupplierPaymentDetail, type SupplierPaymentOptions,
  type SupplierPaymentRecord, type SupplierStatement,
} from '../domain/supplier-ledger.js';
import { requiredRequestKey } from './purchase-bill-service.js';
import type { ChequeSubject, LedgerRetry, PaymentScope, SupplierLedgerRepository } from './supplier-ledger-repository.js';

/** A typing guard for the opening balance's date (a year such as 0202 is a mistake). */
export const OPENING_EARLIEST_DATE = '2000-01-01';

const paymentNotFound = () => new AppError(404, 'SUPPLIER_PAYMENT_NOT_FOUND', 'Supplier payment not found');
const supplierNotFound = () => new AppError(404, 'SUPPLIER_NOT_FOUND', 'Supplier not found');
const exportTooLarge = () => new AppError(400, 'SUPPLIER_EXPORT_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} rows in one file; narrow the dates or filters`,
  { max_rows: CSV_EXPORT_MAX_ROWS });

const idOf = (value: unknown, notFound: () => AppError): string => {
  const parsed = idSchema.safeParse(value);
  if (!parsed.success) throw notFound();
  return parsed.data;
};
const found = <T>(value: T | null, notFound: () => AppError): T => {
  if (value === null) throw notFound();
  return value;
};

/** `allowed` (contract 5): the caller's permission and the state together; the write routes check both again. */
const row = <T extends SupplierPaymentRecord>(payment: T, auth: AuthContext): T & Pick<PaymentRow, 'allowed'> => {
  const approve = hasPermission(auth, 'supplier.payment.approve');
  return {
    ...payment,
    allowed: {
      decide: payment.state === 'WAITING_APPROVAL' && approve,
      decide_reversal: payment.state === 'REVERSAL_WAITING' && approve,
      cheque: payment.state === 'CHEQUE_TO_CLEAR' && hasPermission(auth, 'supplier.payment.clear'),
      reverse: payment.state === 'COUNTED' && payment.source === 'PAYMENT' && hasPermission(auth, 'supplier.payment.reverse'),
    },
  };
};

/** All payments with supplier.payment.view; only his own with supplier.payment.record (never a cheque given at receiving). */
function paymentReader(context: unknown): { auth: AuthContext; scope: PaymentScope } {
  const auth = requireAnyPermission(context, ['supplier.payment.view', 'supplier.payment.record']);
  return { auth, scope: { own: !hasPermission(auth, 'supplier.payment.view') } };
}

/**
 * Mahir 4.4 (docs/engineering/mahir-4.4-supplier-ledger-contract.md 2, 5, 6): supplier payments with the Owner's approval
 * (list or password), cheque clearing, reversal, opening balance, balances and statement. Permission first (403), then the
 * request (400), then the repository.
 */
export class SupplierLedgerService {
  constructor(private readonly repository: SupplierLedgerRepository) {}

  options(context: unknown): Promise<SupplierPaymentOptions> {
    return this.repository.options(requirePermission(context, 'supplier.payment.record'));
  }

  async list(query: unknown, context: unknown) {
    const { auth, scope } = paymentReader(context);
    const { summary: wantSummary, limit = PAGE_DEFAULT_LIMIT, cursor, ...filters } = supplierPaymentListQuerySchema.parse(query ?? {});
    const page = await this.repository.listPayments({ ...filters, limit, cursor }, scope, auth);
    return {
      page: { ...page, rows: page.rows.map(payment => row(payment, auth)) },
      summary: wantSummary && !scope.own ? await this.repository.paymentSummary(auth) : null,
    };
  }

  async exportCsv(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'supplier.payment.view');
    const rows = await this.repository.exportPayments(supplierPaymentExportQuerySchema.parse(query ?? {}), CSV_EXPORT_MAX_ROWS, auth);
    if (rows.length > CSV_EXPORT_MAX_ROWS) throw exportTooLarge();
    return { filename: 'supplier-payments.csv', body: csvFile(PAYMENT_CSV_COLUMNS, rows.map(paymentCells)) };
  }

  async get(id: unknown, context: unknown): Promise<PaymentView> {
    const { auth, scope } = paymentReader(context);
    return row(found(await this.repository.getPayment(idOf(id, paymentNotFound), scope, auth), paymentNotFound), auth);
  }

  /**
   * The approver path shared by a payment and a reversal (Mahir 1.8 pattern): an Owner sends no approver (400); a stored
   * record of the same key and body comes back without the password; else Identity checks it. Answers the Owner's id.
   */
  private async approval(auth: AuthContext, approver: ApproverInput | undefined, record: 'PAYMENT' | 'REVERSAL', retry: LedgerRetry,
    counter: CounterApproval, supplierOf: () => Promise<string>): Promise<{ replay: SupplierPaymentDetail } | { approvedBy: string | null }> {
    if (!approver) return { approvedBy: null };
    if (hasPermission(auth, 'supplier.payment.approve')) throw approverNotNeeded('You are an Owner: this counts at once; do not send an approver');
    const checked = await checkCounterApprover({
      auth, approver, orderId: null, shiftId: null, counter, replay: () => this.repository.findReplay(record, retry, auth),
      permission: 'supplier.payment.approve', purpose: 'SUPPLIER_PAYMENT', supplierId: await supplierOf(),
    });
    return 'replay' in checked ? checked : { approvedBy: checked.approver.id };
  }

  async create(body: unknown, context: unknown, keyHeader: unknown, counter: CounterApproval): Promise<PaymentView> {
    const auth = requirePermission(context, 'supplier.payment.record');
    const key = requiredRequestKey(keyHeader);
    const { approver, ...input } = supplierPaymentInputSchema.parse(body);
    checkPaymentInput(input);
    const retry = { key, hash: requestHash('POST /api/inventory/supplier-payments', { ...input, approver: approver?.username }) };
    const approval = await this.approval(auth, approver, 'PAYMENT', retry, counter, async () => input.supplier_id);
    return row('replay' in approval ? approval.replay : await this.repository.createPayment(input, approval.approvedBy, retry, auth), auth);
  }

  async reverse(id: unknown, body: unknown, context: unknown, keyHeader: unknown, counter: CounterApproval): Promise<PaymentView> {
    const auth = requirePermission(context, 'supplier.payment.reverse');
    const key = requiredRequestKey(keyHeader);
    const { approver, reason } = supplierReversalInputSchema.parse(body);
    const paymentId = idOf(id, paymentNotFound);
    const retry = { key, hash: requestHash(`REVERSE:${paymentId}`, { reason, approver: approver?.username }) };
    const approval = await this.approval(auth, approver, 'REVERSAL', retry, counter,
      async () => found(await this.repository.getPayment(paymentId, { own: false }, auth), paymentNotFound).supplier.id);
    const saved = 'replay' in approval ? approval.replay : await this.repository.createReversal(paymentId, reason, approval.approvedBy, retry, auth);
    return row(found(saved, paymentNotFound), auth);
  }

  /** `reversalId` undefined: the decision on the payment itself. */
  async decide(id: unknown, reversalId: unknown, body: unknown, context: unknown, keyHeader: unknown): Promise<PaymentView> {
    const auth = requirePermission(context, 'supplier.payment.approve');
    const key = requiredRequestKey(keyHeader);
    const input = supplierDecisionSchema.parse(body);
    const paymentId = idOf(id, paymentNotFound);
    const reversal = reversalId === undefined ? null : idOf(reversalId, paymentNotFound);
    const retry = { key, hash: requestHash(`DECIDE:${paymentId}:${reversal ?? ''}`, input) };
    return row(found(await this.repository.decide(paymentId, reversal, input, retry, auth), paymentNotFound), auth);
  }

  async cheque(subject: { payment: unknown } | { bill: unknown }, body: unknown, context: unknown, keyHeader: unknown): Promise<PaymentView> {
    const auth = requirePermission(context, 'supplier.payment.clear');
    const key = requiredRequestKey(keyHeader);
    const input = supplierChequeSchema.parse(body);
    const of: ChequeSubject = 'bill' in subject ? { purchase_bill_id: idOf(subject.bill, paymentNotFound) } : { payment_id: idOf(subject.payment, paymentNotFound) };
    const saved = await this.repository.markCheque(of, input, { key, hash: requestHash('CHEQUE', { ...of, ...input }) }, auth);
    return row(found(saved, paymentNotFound), auth);
  }

  /** PKQ-166: the one figure of the payment form, nothing else. */
  async total(supplierId: unknown, context: unknown): Promise<{ balance: string }> {
    const auth = requireAnyPermission(context, ['supplier.balance.total', 'supplier.balance.view']);
    return { balance: found(await this.repository.total(idOf(supplierId, supplierNotFound), auth), supplierNotFound) };
  }

  async balances(query: unknown, context: unknown): Promise<SupplierBalances> {
    const auth = requirePermission(context, 'supplier.balance.view');
    return this.repository.balances(supplierBalanceQuerySchema.parse(query ?? {}), auth);
  }

  async balancesCsv(query: unknown, context: unknown) {
    const { rows } = await this.balances(query, context);
    if (rows.length > CSV_EXPORT_MAX_ROWS) throw exportTooLarge();
    return { filename: 'supplier-balances.csv', body: csvFile(BALANCE_CSV_COLUMNS, rows.map(balanceCells)) };
  }

  async statement(supplierId: unknown, query: unknown, context: unknown): Promise<SupplierStatement> {
    const auth = requirePermission(context, 'supplier.balance.view');
    const statement = found(
      await this.repository.statement(idOf(supplierId, supplierNotFound), supplierStatementQuerySchema.parse(query ?? {}), auth), supplierNotFound);
    return {
      ...statement, pending: statement.pending.map(payment => row(payment, auth)),
      reversals_waiting: statement.reversals_waiting.map(payment => row(payment, auth)),
    };
  }

  async statementCsv(supplierId: unknown, query: unknown, context: unknown) {
    return { filename: 'supplier-statement.csv', body: csvFile(STATEMENT_CSV_COLUMNS, statementCells(await this.statement(supplierId, query, context))) };
  }

  async openings(supplierId: unknown, context: unknown): Promise<SupplierOpenings> {
    const auth = requirePermission(context, 'supplier.balance.view');
    return found(await this.repository.openings(idOf(supplierId, supplierNotFound), auth), supplierNotFound);
  }

  async saveOpening(supplierId: unknown, body: unknown, context: unknown, keyHeader: unknown): Promise<SupplierOpenings> {
    const auth = requirePermission(context, 'supplier.opening.manage');
    const key = requiredRequestKey(keyHeader);
    const input = supplierOpeningSchema.parse(body);
    if (input.as_of_date < OPENING_EARLIEST_DATE) {
      throw new AppError(400, 'OPENING_DATE_INVALID', `The date of an opening balance cannot be before ${OPENING_EARLIEST_DATE}`, { earliest: OPENING_EARLIEST_DATE });
    }
    const supplier = idOf(supplierId, supplierNotFound);
    return found(await this.repository.saveOpening(supplier, input, { key, hash: requestHash(`OPENING:${supplier}`, input) }, auth), supplierNotFound);
  }
}
