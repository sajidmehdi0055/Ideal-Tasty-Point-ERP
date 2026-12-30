import { apiClient, downloadCsv } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type {
  BalanceFilters,
  BalancesAnswer,
  ChequeInput,
  DecisionInput,
  OpeningAnswer,
  OpeningInput,
  PaymentFilters,
  PaymentInput,
  PaymentOptions,
  PaymentRow,
  PaymentSummary,
  PaymentView,
  ReversalInput,
  StatementAnswer,
  StatementFilters,
} from './types';

/** Mahir 4.4 API client (docs/engineering/mahir-4.4-supplier-ledger-contract.md 5). Every POST carries an `Idempotency-Key`. */
const PAYMENTS = '/api/inventory/supplier-payments';
const BALANCES = '/api/inventory/supplier-balances';
export const PAYMENT_SUMMARY_HEADER = 'X-Supplier-Payment-Summary';

type Download = Promise<{ blob: Blob; filename: string }>;

const path = (base: string, ...parts: string[]) => [base, ...parts.map(encodeURIComponent)].join('/');
const post = <T>(url: string, body: unknown, key: string) => apiClient.post<T>(url, body, { headers: { 'Idempotency-Key': key } });

/** Active suppliers (no contact), active banks and wallets and the server's today (`supplier.payment.record`). */
export function getPaymentOptions(): Promise<PaymentOptions> {
  return apiClient.get<PaymentOptions>(`${PAYMENTS}/options`);
}

/** The supplier's total balance and nothing else (`supplier.balance.total` or `supplier.balance.view`). */
export async function getSupplierTotal(supplierId: string): Promise<string> {
  return (await apiClient.get<{ balance: string }>(`${path(BALANCES, supplierId)}/total`)).balance;
}

export function createPayment(input: PaymentInput, key: string): Promise<PaymentView> {
  return post<PaymentView>(PAYMENTS, input, key);
}

export async function listPayments(
  filters: PaymentFilters,
  page: { limit?: number; cursor?: string | null; summary?: boolean } = {},
): Promise<PageResult<PaymentRow> & { summary: PaymentSummary | null }> {
  const answer = await getPage<PaymentRow>(`${PAYMENTS}${queryString({ ...filters, limit: page.limit, cursor: page.cursor, summary: page.summary || undefined })}`);
  const header = answer.headers.get(PAYMENT_SUMMARY_HEADER);
  return { rows: answer.rows, nextCursor: answer.nextCursor, summary: header ? (JSON.parse(header) as PaymentSummary) : null };
}

export function downloadPaymentsCsv(filters: PaymentFilters): Download {
  return downloadCsv(`${PAYMENTS}/export.csv${queryString({ ...filters })}`, 'supplier-payments.csv');
}

export function getPayment(id: string): Promise<PaymentView> {
  return apiClient.get<PaymentView>(path(PAYMENTS, id));
}

export function decidePayment(id: string, input: DecisionInput, key: string): Promise<PaymentView> {
  return post<PaymentView>(`${path(PAYMENTS, id)}/decision`, input, key);
}

export function createReversal(id: string, input: ReversalInput, key: string): Promise<PaymentView> {
  return post<PaymentView>(`${path(PAYMENTS, id)}/reversal`, input, key);
}

export function decideReversal(id: string, reversalId: string, input: DecisionInput, key: string): Promise<PaymentView> {
  return post<PaymentView>(`${path(PAYMENTS, id, 'reversal', reversalId)}/decision`, input, key);
}

/** A payment's cheque, or (source RECEIVING) the cheque of a bill given at receiving. */
export function recordCheque(row: Pick<PaymentRow, 'id' | 'source'>, input: ChequeInput, key: string): Promise<PaymentView> {
  return post<PaymentView>(`${row.source === 'RECEIVING' ? path(PAYMENTS, 'receiving', row.id) : path(PAYMENTS, row.id)}/cheque`, input, key);
}

export function getBalances(filters: BalanceFilters): Promise<BalancesAnswer> {
  return apiClient.get<BalancesAnswer>(`${BALANCES}${queryString({ ...filters })}`);
}

export function downloadBalancesCsv(filters: BalanceFilters): Download {
  return downloadCsv(`${BALANCES}/export.csv${queryString({ ...filters })}`, 'supplier-balances.csv');
}

export function getStatement(supplierId: string, filters: StatementFilters): Promise<StatementAnswer> {
  return apiClient.get<StatementAnswer>(`${path(BALANCES, supplierId)}/statement${queryString({ ...filters })}`);
}

export function downloadStatementCsv(supplierId: string, filters: StatementFilters): Download {
  return downloadCsv(`${path(BALANCES, supplierId)}/statement.csv${queryString({ ...filters })}`, 'supplier-statement.csv');
}

export function getOpening(supplierId: string): Promise<OpeningAnswer> {
  return apiClient.get<OpeningAnswer>(`${path(BALANCES, supplierId)}/opening`);
}

export function saveOpening(supplierId: string, input: OpeningInput, key: string): Promise<OpeningAnswer> {
  return post<OpeningAnswer>(`${path(BALANCES, supplierId)}/opening`, input, key);
}
