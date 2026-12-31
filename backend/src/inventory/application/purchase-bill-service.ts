import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { FileStorage } from '../../platform/files/file-storage.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';
import { billIdSchema, purchaseBillListQuerySchema } from '../domain/purchase-bill.js';
import type { BillFileUpload, PurchaseBillRepository } from './purchase-bill-repository.js';

/**
 * Mahir 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md D-8, 5.3, 5.4): the bills list and the bill files.
 * See bills, amounts and files: receipt.view + purchase.view; add a file: receipt.create + purchase.view.
 */
export function requireBillView(context: unknown): AuthContext {
  requirePermission(context, 'receipt.view');
  return requirePermission(context, 'purchase.view');
}

export function requireBillFileAdd(context: unknown): AuthContext {
  requirePermission(context, 'receipt.create');
  return requirePermission(context, 'purchase.view');
}

export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{1,128}$/;

/** Idempotency-Key (required for a file upload). */
export function requiredRequestKey(value: unknown): string {
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY.test(value)) {
    throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key (1–128 letters, digits, underscores or hyphens) is required');
  }
  return value;
}

const billNotFound = () => new AppError(404, 'PURCHASE_BILL_NOT_FOUND', 'Purchase bill not found');
const fileNotFound = () => new AppError(404, 'BILL_FILE_NOT_FOUND', 'Bill file not found');

export class PurchaseBillService {
  constructor(private readonly repository: PurchaseBillRepository) {}

  async list(query: unknown, context: unknown) {
    const auth = requireBillView(context);
    const { summary: wantSummary, ...parsed } = purchaseBillListQuerySchema.parse(query ?? {});
    const paged = parsed.cursor && parsed.limit === undefined ? { ...parsed, limit: PAGE_DEFAULT_LIMIT } : parsed;
    const page = await this.repository.list(paged, auth);
    if (!wantSummary) return { page, summary: null };
    // Mahir 4.4 (contract 5): what we owe all suppliers only for supplier.balance.view (the key is absent otherwise).
    const weOwe = hasPermission(auth, 'supplier.balance.view');
    const summary = { ...await this.repository.summary(parsed, auth, weOwe) };
    if (!weOwe) delete summary.we_owe;
    return { page, summary };
  }

  /** Mahir 10.4a (contract 2): the accounts to choose from at receiving, for whoever may write the bill of a receipt. */
  async paymentAccounts(context: unknown) {
    return { accounts: await this.repository.paymentAccounts(requireBillFileAdd(context)) };
  }

  async addFile(billId: unknown, upload: BillFileUpload, context: unknown, storage: FileStorage, minFreeBytes: number,
    onOrphan?: (storagePath: string, removed: boolean) => void) {
    const auth = requireBillFileAdd(context);
    const id = billIdSchema.safeParse(billId);
    if (!id.success) throw billNotFound();
    const saved = await this.repository.addFile(id.data.toLowerCase(), upload, auth, storage, minFreeBytes, onOrphan);
    if (!saved) throw billNotFound();
    return saved;
  }

  async file(billId: unknown, fileId: unknown, context: unknown) {
    const auth = requireBillView(context);
    const bill = billIdSchema.safeParse(billId);
    const file = billIdSchema.safeParse(fileId);
    if (!bill.success || !file.success) throw fileNotFound();
    const found = await this.repository.file(bill.data.toLowerCase(), file.data.toLowerCase(), auth);
    if (!found) throw fileNotFound();
    return found;
  }
}
