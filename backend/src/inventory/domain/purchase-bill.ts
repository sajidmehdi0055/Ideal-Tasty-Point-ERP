import { z } from 'zod';
import { AppError } from '../../errors.js';
import { loadFileStorageConfig, type FileStorageConfig, type FileStorageDefaults } from '../../platform/files/file-storage.js';
import { UPLOAD_FILE_TYPES, type UploadFileType } from '../../platform/files/file-types.js';
import { rupees } from '../../platform/validation/schemas.js';
import { cursorParam, dateParam, limitParam, searchParam, timestampText } from './paging.js';
import { checkPaymentParts, INVALID_PART_MESSAGES, paymentPartsSchema, type InvalidPartReason, type PaymentPart } from './payment-parts.js';

/**
 * Mahir parity slice 4.2, purchase bill (docs/engineering/mahir-4.2-purchase-bill-contract.md 2, 5): the bill block
 * of a goods receipt, its answer shapes and the bills list query. Amounts travel as decimal strings (never JSON
 * numbers); every figure is computed in PostgreSQL (persistence/purchase-bill.ts), never with JS floats.
 */

export { rupees };

export const PAYMENT_STATUSES = ['UNPAID', 'PARTLY', 'PAID'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** 5.1: the optional `bill` block of POST /api/inventory/receipts (strict). */
export const billInputSchema = z.object({
  discount_type: z.enum(['AMOUNT', 'PERCENT']),
  /** Rupees (AMOUNT) or a percentage 0 … 100 of the items amount (PERCENT). */
  discount_value: rupees('discount_value'),
  tax_amount: rupees('tax_amount'),
  other_charges: rupees('other_charges'),
  amount_paid: rupees('amount_paid'),
  /** Mahir 10.4a (contract 2): how it was paid, 1 … 10 parts that add up to amount_paid; empty or absent when nothing was given. */
  payments: paymentPartsSchema.optional(),
}).strict();
export type BillInput = z.infer<typeof billInputSchema>;

/** D-8: the bill of a receipt saved without a `bill` block (no discount, tax or charges; UNPAID). */
export const ZERO_BILL: BillInput = { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0' };

export type InvalidBillReason =
  | 'DISCOUNT_NOT_BELOW_ITEMS' | 'PERCENT_OVER_100' | 'PAID_OVER_TOTAL'
  | 'LINE_NOT_POSITIVE' | 'ALLOCATION_NOT_POSSIBLE' | 'TOTAL_NOT_POSITIVE' | 'AMOUNT_TOO_LARGE'
  | InvalidPartReason;

const MESSAGES: Record<InvalidBillReason, string> = {
  DISCOUNT_NOT_BELOW_ITEMS: 'The discount must be less than the items amount',
  PERCENT_OVER_100: 'A discount percentage must be from 0 to 100',
  PAID_OVER_TOTAL: 'The amount paid cannot be more than the bill total',
  LINE_NOT_POSITIVE: 'After the discount, every line must still cost more than 0',
  ALLOCATION_NOT_POSSIBLE: 'The discount, tax or charges are too small to be spread over these lines; change them by a few paisa',
  TOTAL_NOT_POSITIVE: 'The bill total must be more than 0',
  AMOUNT_TOO_LARGE: 'The items amount must be below 1,000,000,000,000',
  ...INVALID_PART_MESSAGES,
};

export function invalidBill(reason: InvalidBillReason, details: Record<string, unknown> = {}): AppError {
  return new AppError(400, 'INVALID_BILL', MESSAGES[reason], { reason, ...details });
}

const isZero = (value: string) => /^0+(\.0+)?$/.test(value);

/** The checks that need no line amounts (percent, what each part needs); the rest are in the receipt transaction (computeBill, the sum of the parts). */
export function checkBillInput(bill: BillInput): void {
  if (bill.discount_type === 'PERCENT' && Number(bill.discount_value) > 100) throw invalidBill('PERCENT_OVER_100');
  const parts = bill.payments ?? [];
  // A part is always more than 0, so money without a part, or a part without money, can never add up.
  if (isZero(bill.amount_paid) !== (parts.length === 0)) throw invalidBill('PARTS_NOT_EQUAL');
  checkPaymentParts(parts, invalidBill);
}

/** 5.2: a bill file (photo or PDF of the supplier's bill). */
export interface BillFile {
  id: string;
  media_type: string;
  size_bytes: number;
  created_at: string;
  uploaded_by_name: string | null;
}

export type BillChequeState = 'TO_CLEAR' | 'CLEARED' | 'BOUNCED';

/** 5.2: the bill of a receipt (purchase.view). */
export interface PurchaseBillView {
  id: string;
  /** Per branch, 1, 2, 3 …; shown `GR-000123` (formatGrNumber). */
  gr_number: string;
  items_amount: string;
  discount_type: 'AMOUNT' | 'PERCENT';
  discount_value: string;
  discount_amount: string;
  tax_amount: string;
  other_charges: string;
  bill_total: string;
  amount_paid: string;
  /** Mahir 10.4a: every part of the money given at receiving, with its state; empty when nothing was given. */
  payments: PaymentPart[];
  payment_status: PaymentStatus;
  balance: string;
  /** Mahir 4.3 (5.4, D-12): Σ return value of this bill; net_balance = balance − returned_value (below 0: the supplier owes us). */
  returned_value: string;
  net_balance: string;
  /**
   * Mahir 4.4 (contract 5, PKQ-167), 10.4a: the cheques given at receiving. TO_CLEAR while one waits, else CLEARED if one
   * cleared, else BOUNCED; null when none was given.
   */
  cheque_state: BillChequeState | null;
  files: BillFile[];
}

/** 5.2: a receipt line's bill shares (purchase.view); landed = amount − discount share + charges share. */
export interface BillLineShares {
  discount_share: string;
  tax_share: string;
  charges_share: string;
  /** item.cost.view only (Mahir 4.4 contract 5, 4.2 D-8); the key is absent otherwise. */
  landed_amount?: string;
}

/** `GR-000123` (D-1). */
export function formatGrNumber(billNumber: string | number): string {
  return `GR-${String(billNumber).padStart(6, '0')}`;
}

/** 5.3: GET /api/inventory/purchase-bills. */
export const purchaseBillListQuerySchema = z.object({
  /** OPEN = not PAID (UNPAID or PARTLY). */
  status: z.enum(['UNPAID', 'PARTLY', 'PAID', 'OPEN']).optional(),
  supplier_id: z.uuid().optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  /** Supplier name, supplier bill no or GR no (case-insensitive; "GR-12", "000012" and "12" find GR-000012). */
  search: searchParam.optional(),
  has_files: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([dateParam, timestampText, z.uuid()])).optional(),
  /** `true` adds `X-Purchase-Bill-Summary`. */
  summary: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
}).strict().refine(
  value => !value.date_from || !value.date_to || value.date_from <= value.date_to,
  { message: 'date_from must not be after date_to', path: ['date_from'] },
);
export type PurchaseBillListQuery = z.infer<typeof purchaseBillListQuerySchema>;

export interface PurchaseBillRow {
  bill_id: string;
  receipt_id: string;
  gr_number: string;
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
  /** Mahir 4.3 (5.4, D-12): as PurchaseBillView. */
  returned_value: string;
  net_balance: string;
  /** Mahir 4.4: as PurchaseBillView. */
  cheque_state: BillChequeState | null;
  file_count: number;
}

export const PURCHASE_BILL_SUMMARY_HEADER = 'x-purchase-bill-summary';
/**
 * `X-Purchase-Bill-Summary` (`?summary=true`), over the list filters: `month_total` = Σ bill total of the current
 * Asia/Karachi month (and inside the date filters, if any); `without_files` = bills without a file (all filters);
 * `we_owe` (Mahir 4.4 contract 5; supplier.balance.view only, absent otherwise) = the supplier balances tile, whatever the filters.
 */
export interface PurchaseBillSummary {
  month_total: string;
  we_owe?: string;
  without_files: number;
}

export const billIdSchema = z.uuid();
/** The four file types of every bill photo (one list, platform/files/file-types.ts; Mahir 10.1 shares it with Accounts). */
export const BILL_FILE_TYPES = UPLOAD_FILE_TYPES;
export type BillFileType = UploadFileType;
export const BILL_FILE_EXTENSIONS = ['jpg', 'png', 'webp', 'pdf'] as const;

/** D-7, 5.5: the database ceiling of one file (purchase_bill_file.size_bytes CHECK). */
export const DB_MAX_BILL_FILE_BYTES = 5_242_880;

/** 5.5 defaults (technical limits; the BILL_FILES_* settings change them). */
export const BILL_FILES_DEFAULTS: FileStorageDefaults = {
  maxBytes: DB_MAX_BILL_FILE_BYTES, ratePerHour: 60, maxConcurrent: 2, maxPerUser: 1, bodyDeadlineMs: 60_000, serveDeadlineMs: 60_000,
  minFreeBytes: 5_368_709_120, serveMaxConcurrent: 8, serveMaxPerUser: 4,
};

/** BILL_FILES_* from the environment (server start); throws FileConfigError on a bad value. */
export function loadBillFilesConfig(env: NodeJS.ProcessEnv): FileStorageConfig {
  return loadFileStorageConfig('BILL_FILES', env, BILL_FILES_DEFAULTS, DB_MAX_BILL_FILE_BYTES);
}
