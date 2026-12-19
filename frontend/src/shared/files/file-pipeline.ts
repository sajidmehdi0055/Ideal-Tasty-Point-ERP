import { ApiError } from '../../lib/api-client';

/**
 * Files in the browser before upload (restored from the removed Purchaser
 * photo pipeline, git 3fc8ae6^ features/purchaser/photo-pipeline.ts,
 * generalised: the size limit, the allowed types and the rate-limit code are
 * options of the caller).
 *
 * 1. An image is decoded with createImageBitmap(file, { imageOrientation:
 *    'from-image' }) (fallback: an <img>), scaled so the long side is
 *    ≤ 1 600 px, drawn on a canvas and re-encoded as JPEG 0.82 — again at 0.7
 *    when that is over 900 KB. The canvas output is upright and carries no
 *    EXIF (no GPS).
 * 2. An image that cannot be decoded is sent as it is when its own type is
 *    allowed and it is within the size limit (old phones).
 * 3. A PDF (when allowed) is sent as it is, within the size limit.
 * 4. Uploads run at most 2 at a time from this tab; the caller's rate-limit
 *    code (429) is retried by itself after its Retry-After (at most 5 times,
 *    same Idempotency-Key); any other failure goes back to the caller.
 */

export const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';
export const PDF_TYPE = 'application/pdf';
export const MAX_LONG_SIDE = 1600;
export const JPEG_QUALITY = 0.82;
export const JPEG_QUALITY_SMALLER = 0.7;
export const SMALLER_ABOVE_BYTES = 900 * 1000;
export const UPLOAD_CONCURRENCY = 2;
export const MAX_RATE_LIMIT_RETRIES = 5;

export interface FileRules {
  /** Largest upload, in bytes. */
  maxBytes: number;
  /** Media types the server stores (an image may arrive in another decodable type and leaves as JPEG). */
  allowedTypes: readonly string[];
}

export type PreparedFile =
  | { ok: true; blob: Blob; mediaType: string; reencoded: boolean }
  | { ok: false; reason: 'TOO_LARGE' | 'NOT_ALLOWED' | 'UNREADABLE' };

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

/** Steps 1–3: the bytes to upload, or why the file cannot go. */
export async function prepareFile(file: Blob, rules: FileRules): Promise<PreparedFile> {
  if (file.type === PDF_TYPE) {
    if (!rules.allowedTypes.includes(PDF_TYPE)) return { ok: false, reason: 'NOT_ALLOWED' };
    if (file.size === 0) return { ok: false, reason: 'UNREADABLE' };
    if (file.size > rules.maxBytes) return { ok: false, reason: 'TOO_LARGE' };
    return { ok: true, blob: file, mediaType: PDF_TYPE, reencoded: false };
  }
  if (!file.type.startsWith('image/')) return { ok: false, reason: 'NOT_ALLOWED' };
  let drawable: Drawable | null = null;
  try {
    try {
      drawable = await decodeWithBitmap(file);
    } catch {
      drawable = await decodeWithImage(file);
    }
    const blob = await reencode(drawable);
    if (blob.size > rules.maxBytes) return { ok: false, reason: 'TOO_LARGE' };
    return { ok: true, blob, mediaType: 'image/jpeg', reencoded: true };
  } catch {
    if (!rules.allowedTypes.includes(file.type)) return { ok: false, reason: 'UNREADABLE' };
    if (file.size === 0) return { ok: false, reason: 'UNREADABLE' };
    if (file.size > rules.maxBytes) return { ok: false, reason: 'TOO_LARGE' };
    return { ok: true, blob: file, mediaType: file.type, reencoded: false };
  } finally {
    drawable?.release();
  }
}

/** Milliseconds from Retry-After (seconds; capped at 120 s); 1 s when missing or unreadable. */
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
  /** The 429 error code that is waited out and retried (e.g. `BILL_FILE_RATE_LIMITED`). */
  rateLimitedCode: string;
  /** Told each time a 429 is waited out (attempt 1 … 5). */
  onRateLimited?: (attempt: number, waitMs: number) => void;
  /** Test seam: how to wait. */
  sleep?: (ms: number) => Promise<void>;
  /** The upload was abandoned: stop retrying. */
  cancelled?: () => boolean;
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Step 4: run one upload in a slot; the rate-limit code is retried by itself (same key), at most 5 times. */
export async function uploadWithRetry<T>(upload: () => Promise<T>, options: UploadOptions): Promise<T> {
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await withUploadSlot(upload);
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== options.rateLimitedCode || attempt >= MAX_RATE_LIMIT_RETRIES || options.cancelled?.()) {
        throw error;
      }
      const wait = retryAfterMs(error);
      options.onRateLimited?.(attempt + 1, wait);
      await sleep(wait);
      if (options.cancelled?.()) throw error;
    }
  }
}

/** Test seam: forget queued uploads (between tests). */
export function resetUploadQueueForTests(): void {
  running = 0;
  waiting.length = 0;
}
