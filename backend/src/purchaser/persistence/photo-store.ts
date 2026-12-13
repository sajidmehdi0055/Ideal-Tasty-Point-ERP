import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { hasPermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { purchaseOrderLabels } from '../../inventory/contracts/purchaser-reads.js';
import { readerFor, withTransaction } from '../../inventory/persistence/transaction.js';
import type { ImageType, StrippedImage } from '../domain/image-meta.js';
import type { PhotoRef } from '../domain/types.js';
import type { PhotoStorage } from './photo-storage.js';

/**
 * Bill photo records (pur-1-contract.md 7.3 steps 4 – 6, 7.5). The upload is
 * its own READ COMMITTED transaction: the per-uploader lock first (the
 * insert trigger takes the same one), then the retry-key lock, then the caps,
 * the file and the row.
 */
const EXTENSION: Record<ImageType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export interface PhotoCaps { dailyBytes: number; maxUnused: number; minFreeBytes: number }

export interface ServablePhoto {
  id: string; media_type: ImageType; size_bytes: number; sha256: string; storage_path: string;
  purchase_number: string | null; current_position: number | null;
}

type PhotoRow = Omit<PhotoRef, 'created_at'> & { created_at: Date; sha256: string };

const toRef = (row: PhotoRow): PhotoRef => ({
  id: row.id, media_type: row.media_type, size_bytes: row.size_bytes, width: row.width, height: row.height, created_at: row.created_at.toISOString(),
});

export const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export async function storePhoto(
  pool: Pool, storage: PhotoStorage, auth: AuthContext, key: string, originalSize: number, type: ImageType, image: StrippedImage, caps: PhotoCaps,
  /** 7.4: told about a file written for a row that failed (removed, or left unreferenced when the account may not delete). */
  onOrphan: (storagePath: string, removed: boolean) => void = () => undefined,
): Promise<{ photo: PhotoRef; replay: boolean }> {
  const digest = sha256(image.bytes);
  return withTransaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`purchaser_photo_uploader:${auth.userId}`]);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [JSON.stringify(['photo', auth.branchId, auth.userId, key])]);
    const previous = await client.query<PhotoRow>(
      `SELECT id, media_type, size_bytes, width, height, created_at, sha256 FROM purchaser_photo
       WHERE branch_id = $1 AND uploaded_by = $2 AND request_key = $3`,
      [auth.branchId, auth.userId, key],
    );
    const saved = previous.rows[0];
    if (saved) {
      if (saved.sha256 !== digest) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used with a different photo');
      return { photo: toRef(saved), replay: true };
    }
    // Step 5: caps (a replay never reaches them).
    const day = await client.query<{ bytes: string }>(
      `SELECT COALESCE(sum(original_size_bytes), 0)::text AS bytes FROM purchaser_photo
       WHERE uploaded_by = $1 AND created_at > now() - interval '24 hours'`,
      [auth.userId],
    );
    if (Number(day.rows[0]!.bytes) + originalSize > caps.dailyBytes) {
      throw new AppError(409, 'PHOTO_DAILY_LIMIT', 'Too many photos today; try again tomorrow or ask the Manager');
    }
    const unused = await client.query<{ unused: number }>(
      `SELECT count(*)::int AS unused FROM purchaser_photo ph
       WHERE ph.uploaded_by = $1 AND ph.created_at > now() - interval '24 hours'
         AND NOT EXISTS (SELECT 1 FROM purchaser_purchase p
                         JOIN purchaser_purchase_photo pp ON pp.purchase_id = p.id AND pp.revision = p.revision AND pp.photo_id = ph.id
                         WHERE p.id = ph.purchase_id AND p.status IN ('SUBMITTED', 'RECEIVED'))`,
      [auth.userId],
    );
    if (unused.rows[0]!.unused >= caps.maxUnused) {
      throw new AppError(409, 'TOO_MANY_UNUSED_PHOTOS', 'Too many photos not on a saved purchase; save your purchases first');
    }
    if (await storage.freeBytes() < caps.minFreeBytes) {
      throw new AppError(507, 'PHOTO_STORAGE_FULL', 'The server disk is almost full; photos cannot be stored. Tell the Owner.');
    }
    // Step 6: file (month of upload, Asia/Karachi), then the row.
    const id = randomUUID();
    const month = (await client.query<{ ym: string }>(`SELECT to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY/MM') AS ym`)).rows[0]!.ym;
    const storagePath = `${month}/${id}.${EXTENSION[type]}`;
    await storage.write(storagePath, image.bytes);
    try {
      const inserted = await client.query<PhotoRow>(
        `INSERT INTO purchaser_photo (id, branch_id, uploaded_by, request_key, media_type, size_bytes, original_size_bytes, width, height, sha256, storage_path)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id, media_type, size_bytes, width, height, created_at, sha256`,
        [id, auth.branchId, auth.userId, key, type, image.bytes.length, originalSize, image.width, image.height, digest, storagePath],
      );
      return { photo: toRef(inserted.rows[0]!), replay: false };
    } catch (error) {
      onOrphan(storagePath, await storage.tryRemove(storagePath));
      throw error;
    }
  });
}

/**
 * 7.5: who may open a photo. The first rule that holds allows; otherwise null
 * (404, no hint that it exists): (1) the uploader holding purchaser.po.view,
 * any state; (2) a purchaser.purchase.view_all holder who is not KITCHEN /
 * STATION (21, Master decision: as for the live rows, 10.2), a photo in the
 * current revision of a submitted purchase of his branch; (3) a receipt.create holder
 * who is not KITCHEN / STATION, a photo in the current revision of a SUBMITTED
 * purchase of his branch whose PO is ISSUED or PARTIALLY_RECEIVED.
 */
export async function photoForCaller(pool: Pool, auth: AuthContext, photoId: string): Promise<ServablePhoto | null> {
  const reader = readerFor(pool);
  const result = await reader.query<ServablePhoto & { uploaded_by: string; purchase_status: string | null; submitted: boolean | null; purchase_order_id: string | null }>(
    `SELECT ph.id, ph.uploaded_by, ph.media_type, ph.size_bytes, ph.sha256, ph.storage_path,
            p.id AS purchase_id, p.purchase_number, p.status AS purchase_status, p.submitted_at IS NOT NULL AS submitted,
            p.purchase_order_id, pp.position AS current_position
     FROM purchaser_photo ph
     LEFT JOIN purchaser_purchase p ON p.id = ph.purchase_id
     LEFT JOIN purchaser_purchase_photo pp ON pp.purchase_id = p.id AND pp.revision = p.revision AND pp.photo_id = ph.id
     WHERE ph.id = $1 AND ph.branch_id = $2`,
    [photoId, auth.branchId],
  );
  const row = result.rows[0];
  if (!row) return null;
  const servable: ServablePhoto = {
    id: row.id, media_type: row.media_type, size_bytes: row.size_bytes, sha256: row.sha256, storage_path: row.storage_path,
    purchase_number: row.purchase_number, current_position: row.current_position,
  };
  if (row.uploaded_by === auth.userId && hasPermission(auth, 'purchaser.po.view')) return servable;
  const current = row.current_position !== null;
  const screenRole = auth.role === 'KITCHEN' || auth.role === 'STATION';
  if (current && row.submitted && hasPermission(auth, 'purchaser.purchase.view_all') && !screenRole) return servable;
  if (current && row.purchase_status === 'SUBMITTED' && row.purchase_order_id && hasPermission(auth, 'receipt.create') && !screenRole) {
    const po = (await purchaseOrderLabels(reader, auth.branchId, [row.purchase_order_id])).get(row.purchase_order_id);
    if (po && (po.status === 'ISSUED' || po.status === 'PARTIALLY_RECEIVED')) return servable;
  }
  return null;
}
