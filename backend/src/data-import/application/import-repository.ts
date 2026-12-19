import type { AuthContext } from '../../auth/context.js';
import type { ImportKind, ImportSnapshot } from '../domain/kinds.js';

export interface ImportBatchInput {
  kind: ImportKind;
  file_name: string;
  file_sha256: string;
  rows_total: number;
  rows_new: number;
  rows_skipped: number;
}

export interface ImportBatch extends ImportBatchInput {
  id: string;
  branch_id: string;
  actor_user_id: string;
  created_at: string;
}

export interface ImportTransaction {
  loadSnapshot(kind: ImportKind, auth: AuthContext): Promise<ImportSnapshot>;
  /**
   * Appends the import_batch row (same transaction as the imported rows). `id`: the batch id chosen before the rows
   * were written (3.7: menu price history and audit rows point to it; their foreign keys are deferred).
   */
  insertBatch(batch: ImportBatchInput, auth: AuthContext, id?: string): Promise<ImportBatch>;
}

export interface ImportRepository {
  /** The database state an import of `kind` depends on, for auth's branch. */
  loadSnapshot(kind: ImportKind, auth: AuthContext): Promise<ImportSnapshot>;
  /**
   * Runs `work` in ONE transaction that holds the import lock (one commit at a
   * time; while another commit holds it, fails at once with 409 IMPORT_BUSY
   * instead of waiting). Every Inventory repository call made inside it joins this
   * transaction, so the rows, their audit rows and the import_batch row are
   * committed together or not at all.
   */
  inImportTransaction<T>(work: (tx: ImportTransaction) => Promise<T>): Promise<T>;
}
