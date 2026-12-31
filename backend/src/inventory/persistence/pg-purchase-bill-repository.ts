import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { storeFile } from '../../platform/files/file-store.js';
import type { FileStorage } from '../../platform/files/file-storage.js';
import type { BillFileUpload, PurchaseBillRepository, ServableBillFile } from '../application/purchase-bill-repository.js';
import type { Page } from '../domain/paging.js';
import {
  formatGrNumber, type BillFile, type BillFileType, type PurchaseBillListQuery, type PurchaseBillRow, type PurchaseBillSummary,
} from '../domain/purchase-bill.js';
import { moneyAccounts } from './payment-parts.js';
import { billOfBranch, listPurchaseBills, purchaseBillSummary } from './purchase-bill.js';
import { readerFor, withTransaction } from './transaction.js';

/** Mahir 4.2 (contract 5.3, 5.4): bills list, summary and files (branch from `auth.branchId`). */
const EXTENSION: Record<BillFileType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const BILL_FILE_LIMIT = 5;

export class PgPurchaseBillRepository implements PurchaseBillRepository {
  constructor(private readonly pool: Pool) {}

  list(query: Omit<PurchaseBillListQuery, 'summary'>, auth: AuthContext): Promise<Page<PurchaseBillRow>> {
    return listPurchaseBills(readerFor(this.pool), query, auth.branchId);
  }

  paymentAccounts(auth: AuthContext) {
    return moneyAccounts(readerFor(this.pool), auth.branchId);
  }

  summary(query: Omit<PurchaseBillListQuery, 'summary'>, auth: AuthContext, withWeOwe: boolean, now?: Date): Promise<PurchaseBillSummary> {
    return purchaseBillSummary(readerFor(this.pool), query, auth.branchId, withWeOwe, now);
  }

  async addFile(
    billId: string, upload: BillFileUpload, auth: AuthContext, storage: FileStorage, minFreeBytes: number,
    onOrphan?: (storagePath: string, removed: boolean) => void,
  ): Promise<{ file: BillFile; replay: boolean } | null> {
    return withTransaction(this.pool, async client => {
      const bill = await billOfBranch(client, billId, auth.branchId);
      if (!bill) return null;
      const fileOf = async (id: string): Promise<BillFile> => {
        const row = (await client.query<Omit<BillFile, 'created_at'> & { created_at: Date }>(
          `SELECT f.id, f.media_type, f.size_bytes, f.created_at, u.display_name AS uploaded_by_name
           FROM purchase_bill_file f LEFT JOIN app_user u ON u.id::text = f.uploaded_by WHERE f.id = $1`, [id])).rows[0]!;
        return { ...row, created_at: row.created_at.toISOString() };
      };
      const stored = await storeFile(client, storage, {
        lockKey: JSON.stringify(['bill_file', auth.branchId, auth.userId, upload.request_key]),
        replay: async c => {
          const previous = (await c.query<{ id: string; sha256: string; purchase_bill_id: string }>(
            `SELECT id, sha256, purchase_bill_id FROM purchase_bill_file WHERE branch_id = $1 AND uploaded_by = $2 AND request_key = $3`,
            [auth.branchId, auth.userId, upload.request_key])).rows[0];
          if (!previous) return null;
          // The same key for another bill is another request.
          if (previous.purchase_bill_id !== bill.id) {
            throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a file of another bill');
          }
          return { sha256: previous.sha256, value: await fileOf(previous.id) };
        },
        check: async c => {
          // The insert trigger takes the same per-bill lock and refuses a sixth file; checked first for a clear answer.
          await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`purchase_bill_file:${bill.id}`]);
          const files = (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM purchase_bill_file WHERE purchase_bill_id = $1', [bill.id])).rows[0]!.n;
          if (files >= BILL_FILE_LIMIT) {
            throw new AppError(409, 'BILL_FILE_LIMIT', `A bill has at most ${BILL_FILE_LIMIT} files`, { limit: BILL_FILE_LIMIT });
          }
        },
        insert: async (c, file) => {
          await c.query(
            `INSERT INTO purchase_bill_file (id, branch_id, purchase_bill_id, media_type, size_bytes, original_size_bytes, sha256, storage_path,
               uploaded_by, request_key)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [file.id, auth.branchId, bill.id, upload.media_type, file.size_bytes, upload.original_size_bytes, file.sha256, file.storage_path,
              auth.userId, upload.request_key],
          );
          return fileOf(file.id);
        },
      }, {
        bytes: upload.bytes, extension: EXTENSION[upload.media_type], minFreeBytes,
        storageFull: () => new AppError(503, 'BILL_FILE_STORAGE_UNAVAILABLE', 'The server disk is almost full; bill files cannot be stored. Tell the Owner.',
          { reason: 'DISK_FULL' }),
        ...(onOrphan ? { onOrphan } : {}),
      });
      return { file: stored.value, replay: stored.replay };
    });
  }

  async file(billId: string, fileId: string, auth: AuthContext): Promise<ServableBillFile | null> {
    const result = await readerFor(this.pool).query<Omit<ServableBillFile, 'gr_number'> & { bill_number: string }>(
      `SELECT f.id, f.media_type, f.sha256, f.storage_path, b.bill_number::text AS bill_number
       FROM purchase_bill_file f JOIN purchase_bill b ON b.id = f.purchase_bill_id
       WHERE f.id = $1 AND f.purchase_bill_id = $2 AND f.branch_id = $3 AND b.branch_id = $3`,
      [fileId, billId, auth.branchId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const { bill_number: billNumber, ...file } = row;
    return { ...file, gr_number: formatGrNumber(billNumber) };
  }
}
