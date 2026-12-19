// Mirrors `GET /api/inventory/purchase-bills` (docs/engineering/mahir-4.2-purchase-bill-contract.md 5.3).
// Money is decimal strings, never JSON numbers. Bill shapes shared with the
// receive form live in ../receiving/types.
import type { PaymentStatus } from '../receiving/types';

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
  file_count: number;
}

/** `X-Purchase-Bill-Summary` (with `summary=true`). */
export interface PurchaseBillTotals {
  /** Σ bill_total of the current Asia/Karachi month. */
  month_total: string;
  /** Σ balance (the filters except the dates). */
  balance_total: string;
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
