import { ApiError } from '../../lib/api-client';
import { uploadPhoto } from './api';
import { PHOTO_TEXT } from './messages';
import type { PhotoRef } from './types';

/**
 * Bill photos in the browser (pur-1-contract 7.2, 13.8):
 *
 * 1. Camera (`capture="environment"`) or Gallery (JPEG / PNG / WebP / HEIC).
 * 2. Decoded with createImageBitmap(file, { imageOrientation: 'from-image' })
 *    (fallback: an <img>), scaled so the long side is ≤ 1 600 px, drawn on a
 *    canvas and re-encoded as JPEG 0.82 — again at 0.7 when that is over
 *    900 KB. The canvas output is upright and carries no EXIF (no GPS).
 * 3. Not decodable: a JPEG / PNG / WebP file of at most 5 MiB is sent as it
 *    is (old phones); anything else gets "This photo could not be opened…".
 * 4. Uploads start at once, at most 2 at a time, each with its own
 *    Idempotency-Key; 429 PHOTO_RATE_LIMITED is retried by itself after its
 *    Retry-After (at most 5 times, same key); any other failure shows Retry.
 */

export const CAMERA_ACCEPT = 'image/*';
export const GALLERY_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';
export const MAX_PHOTOS = 4;
export const MAX_LONG_SIDE = 1600;
export const JPEG_QUALITY = 0.82;
export const JPEG_QUALITY_SMALLER = 0.7;
export const SMALLER_ABOVE_BYTES = 900 * 1000;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const UPLOAD_CONCURRENCY = 2;
export const MAX_RATE_LIMIT_RETRIES = 5;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export type UploadType = (typeof ALLOWED_TYPES)[number];
export type Prepared = { ok: true; blob: Blob; mediaType: UploadType; reencoded: boolean } | { ok: false; message: string };

interface Drawable {
  width: number;
  height: number;
  source: CanvasImageSource;
  release: () => void;
}

async function decodeWithBitmap(file: Blob): Promise<Drawable> {
  if (typeof createImageBitmap !== 'function') throw new Error('createImageBitmap is not available');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  return { width: bitmap.width, height: bitmap.height, source: bitmap, release: () => bitmap.close?.() };
}

function decodeWithImage(file: Blob): Promise<Drawable> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      resolve({ width: image.naturalWidth, height: image.naturalHeight, source: image, release: () => URL.revokeObjectURL(url) });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The image could not be decoded'));
    };
    image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(blob => resolve(blob), 'image/jpeg', quality));
}

/** The scaled size: the long side at most MAX_LONG_SIDE, the aspect kept, never enlarged. */
export function scaledSize(width: number, height: number): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= MAX_LONG_SIDE) return { width, height };
  const factor = MAX_LONG_SIDE / long;
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}

async function reencode(drawable: Drawable): Promise<Blob> {
  const size = scaledSize(drawable.width, drawable.height);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No 2D canvas');
  context.drawImage(drawable.source, 0, 0, size.width, size.height);
  let blob = await canvasToBlob(canvas, JPEG_QUALITY);
  if (blob && blob.size > SMALLER_ABOVE_BYTES) blob = (await canvasToBlob(canvas, JPEG_QUALITY_SMALLER)) ?? blob;
  if (!blob || blob.size === 0) throw new Error('The canvas gave no image');
  return blob;
}

function allowedOriginal(file: Blob): UploadType | null {
  const type = (ALLOWED_TYPES as readonly string[]).includes(file.type) ? (file.type as UploadType) : null;
  return type && file.size > 0 && file.size <= MAX_UPLOAD_BYTES ? type : null;
}

/** Steps 2 and 3 of 7.2: the bytes to upload, or the message for an undecodable photo. */
export async function preparePhoto(file: Blob): Promise<Prepared> {
  let drawable: Drawable | null = null;
  try {
    try {
      drawable = await decodeWithBitmap(file);
    } catch {
      drawable = await decodeWithImage(file);
    }
    const blob = await reencode(drawable);
    return { ok: true, blob, mediaType: 'image/jpeg', reencoded: true };
  } catch {
    const original = allowedOriginal(file);
    if (original) return { ok: true, blob: file, mediaType: original, reencoded: false };
    return { ok: false, message: PHOTO_TEXT.couldNotOpen };
  } finally {
    drawable?.release();
  }
}

/** Seconds from Retry-After (7.3: seconds; 1 for the in-flight limits); 1 when missing or unreadable. */
export function retryAfterMs(error: ApiError): number {
  const raw = error.details?.retry_after;
  const seconds = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 120) * 1000 : 1000;
}

// --- At most UPLOAD_CONCURRENCY uploads at a time from this tab. ---
let running = 0;
const waiting: (() => void)[] = [];

async function withUploadSlot<T>(task: () => Promise<T>): Promise<T> {
  if (running >= UPLOAD_CONCURRENCY) await new Promise<void>(resolve => waiting.push(resolve));
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

export interface UploadOptions {
  /** Told each time a 429 is waited out (attempt 1 … 5). */
  onRateLimited?: (attempt: number, waitMs: number) => void;
  /** Test seam: how to wait. */
  sleep?: (ms: number) => Promise<void>;
  /** The slot was removed: stop retrying. */
  cancelled?: () => boolean;
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Step 4 of 7.2: upload with the slot's key; a 429 is retried by itself (same key), at most 5 times. */
export async function uploadPrepared(blob: Blob, mediaType: UploadType, idempotencyKey: string, options: UploadOptions = {}): Promise<PhotoRef> {
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await withUploadSlot(() => uploadPhoto(blob, mediaType, idempotencyKey));
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'PHOTO_RATE_LIMITED' || attempt >= MAX_RATE_LIMIT_RETRIES || options.cancelled?.()) {
        throw error;
      }
      const wait = retryAfterMs(error);
      options.onRateLimited?.(attempt + 1, wait);
      await sleep(wait);
      if (options.cancelled?.()) throw error;
    }
  }
}

/** The plain-English text of a failed upload (7.3 error codes). */
export function describeUploadError(error: unknown): string {
  if (!(error instanceof ApiError)) return PHOTO_TEXT.uploadFailed;
  switch (error.code) {
    case 'NETWORK_ERROR':
      return PHOTO_TEXT.offline;
    case 'PHOTO_TOO_LARGE':
      return PHOTO_TEXT.tooLarge;
    case 'PHOTO_TYPE_NOT_ALLOWED':
    case 'PHOTO_INVALID':
      return PHOTO_TEXT.invalid;
    case 'PHOTO_RATE_LIMITED':
      return PHOTO_TEXT.rateLimited;
    case 'TOO_MANY_UNUSED_PHOTOS':
      return PHOTO_TEXT.tooManyUnused;
    case 'PHOTO_DAILY_LIMIT':
      return PHOTO_TEXT.dailyLimit;
    case 'PHOTO_STORAGE_UNAVAILABLE':
    case 'PHOTO_STORAGE_FULL':
      return PHOTO_TEXT.storage;
    case 'IDEMPOTENCY_CONFLICT':
      return PHOTO_TEXT.conflict;
  }
  if (error.status === 403) return PHOTO_TEXT.forbidden;
  return `${PHOTO_TEXT.uploadFailed} (${error.code})`;
}

/** Test seam: forget queued uploads (between tests). */
export function resetUploadQueueForTests(): void {
  running = 0;
  waiting.length = 0;
}
