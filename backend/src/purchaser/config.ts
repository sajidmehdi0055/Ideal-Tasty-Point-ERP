import { isAbsolute } from 'node:path';
import { z } from 'zod';

/**
 * Bill photo settings (pur-1-contract.md 7.4, 7.6). Technical limits with the
 * Master's defaults; the database CHECKs and triggers are the ceilings, so a
 * value above them stops the start with a clear message.
 */
export const DB_MAX_PHOTO_BYTES = 5_242_880;
export const DB_DAILY_BYTES = 157_286_400;

export interface PurchaserPhotoConfig {
  /** Absolute folder (PURCHASER_PHOTO_DIR); null = not configured (photo routes 503, the rest works). */
  photoDir: string | null;
  maxBytes: number;
  ratePerHour: number;
  maxConcurrent: number;
  maxPerUser: number;
  bodyDeadlineMs: number;
  /** Absolute send deadline of one photo GET (21, re-check MINOR-NEW-1): the connection is closed when it passes. */
  serveDeadlineMs: number;
  maxUnused: number;
  dailyBytes: number;
  minFreeBytes: number;
  /** Photos served at once, server-wide and per user (21, Security MINOR-1; fixed, not read from the environment). */
  serveMaxConcurrent: number;
  serveMaxPerUser: number;
}

export const PHOTO_DEFAULTS: Omit<PurchaserPhotoConfig, 'photoDir'> = {
  maxBytes: DB_MAX_PHOTO_BYTES, ratePerHour: 60, maxConcurrent: 2, maxPerUser: 1, bodyDeadlineMs: 60_000, serveDeadlineMs: 60_000, maxUnused: 12,
  dailyBytes: DB_DAILY_BYTES, minFreeBytes: 5_368_709_120, serveMaxConcurrent: 8, serveMaxPerUser: 4,
};

export class PurchaserConfigError extends Error {}

const int = (min: number, max = Number.MAX_SAFE_INTEGER) => z.coerce.number().int().min(min).max(max);

/** Reads PURCHASER_PHOTO_* from the environment; throws PurchaserConfigError on a bad value (the API does not start). */
export function loadPurchaserConfig(env: NodeJS.ProcessEnv): PurchaserPhotoConfig {
  const values = Object.fromEntries(Object.entries(env).filter(([key, value]) => key.startsWith('PURCHASER_PHOTO_') && value !== ''));
  const parsed = z.object({
    PURCHASER_PHOTO_DIR: z.string().refine(isAbsolute, 'PURCHASER_PHOTO_DIR must be an absolute path').optional(),
    PURCHASER_PHOTO_MAX_BYTES: int(1).default(PHOTO_DEFAULTS.maxBytes),
    PURCHASER_PHOTO_RATE_PER_HOUR: int(1).default(PHOTO_DEFAULTS.ratePerHour),
    PURCHASER_PHOTO_MAX_CONCURRENT: int(-1_000_000).default(PHOTO_DEFAULTS.maxConcurrent),
    PURCHASER_PHOTO_MAX_PER_USER: int(1).default(PHOTO_DEFAULTS.maxPerUser),
    PURCHASER_PHOTO_BODY_DEADLINE_MS: int(1000).default(PHOTO_DEFAULTS.bodyDeadlineMs),
    PURCHASER_PHOTO_SERVE_DEADLINE_MS: int(1000).default(PHOTO_DEFAULTS.serveDeadlineMs),
    PURCHASER_PHOTO_MAX_UNUSED: int(1).default(PHOTO_DEFAULTS.maxUnused),
    PURCHASER_PHOTO_DAILY_BYTES: int(1).default(PHOTO_DEFAULTS.dailyBytes),
    PURCHASER_PHOTO_MIN_FREE_BYTES: int(0).default(PHOTO_DEFAULTS.minFreeBytes),
  }).safeParse(values);
  if (!parsed.success) {
    throw new PurchaserConfigError(`Bill photo settings: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const v = parsed.data;
  if (v.PURCHASER_PHOTO_DAILY_BYTES > DB_DAILY_BYTES) {
    throw new PurchaserConfigError(`PURCHASER_PHOTO_DAILY_BYTES may not be above the database ceiling ${DB_DAILY_BYTES}`);
  }
  if (v.PURCHASER_PHOTO_MAX_CONCURRENT < 1) throw new PurchaserConfigError('PURCHASER_PHOTO_MAX_CONCURRENT must be at least 1');
  if (v.PURCHASER_PHOTO_MAX_BYTES > DB_MAX_PHOTO_BYTES) {
    throw new PurchaserConfigError(`PURCHASER_PHOTO_MAX_BYTES may not be above the database ceiling ${DB_MAX_PHOTO_BYTES}`);
  }
  return {
    photoDir: v.PURCHASER_PHOTO_DIR ?? null, maxBytes: v.PURCHASER_PHOTO_MAX_BYTES, ratePerHour: v.PURCHASER_PHOTO_RATE_PER_HOUR,
    maxConcurrent: v.PURCHASER_PHOTO_MAX_CONCURRENT, maxPerUser: v.PURCHASER_PHOTO_MAX_PER_USER, bodyDeadlineMs: v.PURCHASER_PHOTO_BODY_DEADLINE_MS,
    serveDeadlineMs: v.PURCHASER_PHOTO_SERVE_DEADLINE_MS,
    maxUnused: v.PURCHASER_PHOTO_MAX_UNUSED, dailyBytes: v.PURCHASER_PHOTO_DAILY_BYTES, minFreeBytes: v.PURCHASER_PHOTO_MIN_FREE_BYTES,
    serveMaxConcurrent: PHOTO_DEFAULTS.serveMaxConcurrent, serveMaxPerUser: PHOTO_DEFAULTS.serveMaxPerUser,
  };
}
