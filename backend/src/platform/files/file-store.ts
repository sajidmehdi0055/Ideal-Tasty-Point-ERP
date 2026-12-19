import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AppError } from '../../errors.js';
import type { FileStorage } from './file-storage.js';

/**
 * The write of one uploaded file, restored from the removed Purchaser module (git 3fc8ae6^,
 * purchaser/persistence/photo-store.ts) and generalised: the module gives its own lock key, replay lookup, checks
 * and insert, and runs this inside its own READ COMMITTED transaction (`client`): the retry-key lock, the replay (same key and same bytes → the saved
 * row; same key and other bytes → 409 IDEMPOTENCY_CONFLICT), the module's checks, the free-space floor, then the
 * file (exclusive create, `<YYYY>/<MM>/<id>.<ext>` in the Asia/Karachi month of the upload) and the row. A row that
 * fails after its file was written removes the file again (best effort; reported through `onOrphan`).
 */
export const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export interface StoreFileSteps<T> {
  /** Advisory transaction lock key of the retry key (e.g. JSON of module, branch, user, key). */
  lockKey: string;
  /** The row saved earlier with the same retry key, with its SHA-256; null when none. */
  replay(client: PoolClient): Promise<{ sha256: string; value: T } | null>;
  /** The module's own checks before the file is written (e.g. the parent exists, a count limit). */
  check(client: PoolClient): Promise<void>;
  /** Inserts the row of the written file. */
  insert(client: PoolClient, file: { id: string; storage_path: string; sha256: string; size_bytes: number }): Promise<T>;
}

export interface StoreFileOptions {
  bytes: Buffer;
  extension: string;
  minFreeBytes: number;
  /** The module's error when the disk is almost full. */
  storageFull: () => AppError;
  onOrphan?: (storagePath: string, removed: boolean) => void;
}

export async function storeFile<T>(
  client: PoolClient, storage: FileStorage, steps: StoreFileSteps<T>, options: StoreFileOptions,
): Promise<{ value: T; replay: boolean }> {
  const digest = sha256(options.bytes);
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [steps.lockKey]);
  const previous = await steps.replay(client);
  if (previous) {
    if (previous.sha256 !== digest) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used with a different file');
    return { value: previous.value, replay: true };
  }
  await steps.check(client);
  if (await storage.freeBytes() < options.minFreeBytes) throw options.storageFull();
  const id = randomUUID();
  const month = (await client.query<{ ym: string }>(`SELECT to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY/MM') AS ym`)).rows[0]!.ym;
  const storagePath = `${month}/${id}.${options.extension}`;
  await storage.write(storagePath, options.bytes);
  try {
    return { value: await steps.insert(client, { id, storage_path: storagePath, sha256: digest, size_bytes: options.bytes.length }), replay: false };
  } catch (error) {
    options.onOrphan?.(storagePath, await storage.tryRemove(storagePath));
    throw error;
  }
}
