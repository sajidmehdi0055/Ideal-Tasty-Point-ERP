import type { AuthContext } from '../../auth/context.js';
import type { FileStorage } from '../../platform/files/file-storage.js';
import type { Page } from '../domain/paging.js';
import type { MoneyAccount } from '../domain/payment-parts.js';
import type { BillFile, BillFileType, PurchaseBillListQuery, PurchaseBillRow, PurchaseBillSummary } from '../domain/purchase-bill.js';

/** A stored bill file ready to be served (the bytes are read and checked by the route). */
export interface ServableBillFile {
  id: string;
  media_type: BillFileType;
  sha256: string;
  storage_path: string;
  gr_number: string;
}

/** The bytes of one upload after the route's checks (type sniffed, image metadata stripped). */
export interface BillFileUpload {
  bytes: Buffer;
  media_type: BillFileType;
  original_size_bytes: number;
  request_key: string;
}

/**
 * Mahir 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md 5.3, 5.4): bills list, summary and files.
 * Every method is branch-scoped by `auth.branchId`.
 */
export interface PurchaseBillRepository {
  list(query: Omit<PurchaseBillListQuery, 'summary'>, auth: AuthContext): Promise<Page<PurchaseBillRow>>;
  /** Mahir 10.4a: the active banks and wallets of the branch, for the money given at receiving. */
  paymentAccounts(auth: AuthContext): Promise<MoneyAccount[]>;
  /** `withWeOwe` (Mahir 4.4): add `we_owe`, the caller holds supplier.balance.view. */
  summary(query: Omit<PurchaseBillListQuery, 'summary'>, auth: AuthContext, withWeOwe: boolean, now?: Date): Promise<PurchaseBillSummary>;
  /**
   * Stores one file of a bill (insert-only). Null when the bill is missing or in another branch.
   * Throws AppError 409 BILL_FILE_LIMIT (5 per bill), 409 IDEMPOTENCY_CONFLICT, 503 BILL_FILE_STORAGE_UNAVAILABLE
   * (`reason: 'DISK_FULL'`, free space below `minFreeBytes`).
   */
  addFile(billId: string, upload: BillFileUpload, auth: AuthContext, storage: FileStorage, minFreeBytes: number,
    onOrphan?: (storagePath: string, removed: boolean) => void): Promise<{ file: BillFile; replay: boolean } | null>;
  /** Null when the bill or file is missing, in another branch, or the file is not of the bill. */
  file(billId: string, fileId: string, auth: AuthContext): Promise<ServableBillFile | null>;
}
