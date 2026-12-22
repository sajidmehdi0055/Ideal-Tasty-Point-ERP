// Mirrors `GET /api/inventory/purchase-bills` (docs/engineering/mahir-4.2-purchase-bill-contract.md 5.3).
// Money is decimal strings, never JSON numbers. Bill shapes shared with the
// receive form live in ../receiving/types.
import type { ChequeState, PaymentStatus } from '../receiving/types';

export interface PurchaseBillSummary {
  bill_id: string;
  receipt_id: string;
  gr_number: string | number;
  receipt_date: string;
  supplier_id: string;
  supplier_name: string;
  supplier_bill_no: string | null;
  location_name: string;
  po_number: string | null;
  line_count: number;
  items_amount: string;
  discount_amount: string;
  tax_amount: string;
  other_charges: string;
  bill_total: string;
  amount_paid: string;
  balance: string;
  payment_status: PaymentStatus;
  /** Mahir 4.4: the cheque given at receiving; null without one. */
  cheque_state?: ChequeState | null;
  file_count: number;
  /** Mahir 4.3 (contract 5.4, D-12): Σ returns of the bill and balance − returned; absent from older servers. */
  returned_value?: string;
  net_balance?: string;
}

/** `X-Purchase-Bill-Summary` (with `summary=true`). */
export interface PurchaseBillTotals {
  /** Σ bill_total of the current Asia/Karachi month. */
  month_total: string;
  /** Mahir 4.4: what the branch owes its suppliers (the balances tile, not filtered); only with `supplier.balance.view`. */
  we_owe?: string;
  /** Bills without a file. */
  without_files: number;
}

export type PurchaseBillStatusFilter = PaymentStatus | 'OPEN';

export interface PurchaseBillListQuery {
  status?: PurchaseBillStatusFilter;
  supplier_id?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
  has_files?: boolean;
  limit?: number;
  cursor?: string;
  summary?: boolean;
}
