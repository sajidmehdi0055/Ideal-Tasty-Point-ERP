import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  SupplierBalanceQuery, SupplierBalances, SupplierChequeInput, SupplierDecisionInput, SupplierOpeningInput, SupplierOpenings,
  SupplierPaymentDetail, SupplierPaymentFilters, SupplierPaymentInput, SupplierPaymentOptions, SupplierPaymentRecord, SupplierPaymentSummary,
  SupplierStatementData, SupplierStatementQuery,
} from '../domain/supplier-ledger.js';

/** The caller's Idempotency-Key and the request hash (without a password). */
export interface LedgerRetry { key: string; hash: string }
/** `own`: only the caller's own supplier payments (no supplier.payment.view), never a cheque given at receiving. */
export interface PaymentScope { own: boolean }
export interface PaymentPageQuery extends SupplierPaymentFilters { limit: number; cursor?: [string, string] | undefined }
export type ChequeSubject = { payment_id: string } | { purchase_bill_id: string };

/**
 * Mahir 4.4 (docs/engineering/mahir-4.4-supplier-ledger-contract.md 3, 4, 5): every method works on the caller's branch
 * (`auth.branchId`); null = missing or of another branch. A write under an Idempotency-Key the caller used before
 * answers the first record's present view (409 IDEMPOTENCY_CONFLICT for another body).
 */
export interface SupplierLedgerRepository {
  options(auth: AuthContext): Promise<SupplierPaymentOptions>;
  listPayments(query: PaymentPageQuery, scope: PaymentScope, auth: AuthContext): Promise<Page<SupplierPaymentRecord>>;
  /** At most `max + 1` rows, newest first. */
  exportPayments(filters: SupplierPaymentFilters, max: number, auth: AuthContext): Promise<SupplierPaymentRecord[]>;
  paymentSummary(auth: AuthContext): Promise<SupplierPaymentSummary>;
  getPayment(id: string, scope: PaymentScope, auth: AuthContext): Promise<SupplierPaymentDetail | null>;
  /** The stored answer of a payment or reversal written under the key (no password needed to see it again); null when none. */
  findReplay(record: 'PAYMENT' | 'REVERSAL', retry: LedgerRetry, auth: AuthContext): Promise<SupplierPaymentDetail | null>;
  /** `approvedBy`: the Owner whose password Identity accepted, else null. Throws 404 SUPPLIER_NOT_FOUND, 409 SUPPLIER_INACTIVE, 400 INVALID_SUPPLIER_PAYMENT. */
  createPayment(input: SupplierPaymentInput, approvedBy: string | null, retry: LedgerRetry, auth: AuthContext): Promise<SupplierPaymentDetail>;
  createReversal(paymentId: string, reason: string, approvedBy: string | null, retry: LedgerRetry, auth: AuthContext): Promise<SupplierPaymentDetail | null>;
  /** `reversalId` null: the decision on the payment itself. */
  decide(paymentId: string, reversalId: string | null, input: SupplierDecisionInput, retry: LedgerRetry, auth: AuthContext): Promise<SupplierPaymentDetail | null>;
  markCheque(subject: ChequeSubject, input: SupplierChequeInput, retry: LedgerRetry, auth: AuthContext): Promise<SupplierPaymentDetail | null>;
  /** Null when the supplier does not exist. */
  total(supplierId: string, auth: AuthContext): Promise<string | null>;
  balances(query: SupplierBalanceQuery, auth: AuthContext): Promise<SupplierBalances>;
  /** Throws 400 STATEMENT_TOO_LARGE. */
  statement(supplierId: string, query: SupplierStatementQuery, auth: AuthContext): Promise<SupplierStatementData | null>;
  openings(supplierId: string, auth: AuthContext): Promise<SupplierOpenings | null>;
  /** Throws 409 OPENING_CHANGED, 409 OPENING_AFTER_FIRST_ENTRY, 400 OPENING_DATE_IN_FUTURE. */
  saveOpening(supplierId: string, input: SupplierOpeningInput, retry: LedgerRetry, auth: AuthContext): Promise<SupplierOpenings | null>;
}
