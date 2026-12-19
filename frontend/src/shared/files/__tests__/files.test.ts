import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, clearSession, setAccessToken } from '../../../lib/api-client';
import { errorResponse, jsonResponse } from '../../../test/auth';
import {
  JPEG_QUALITY,
  JPEG_QUALITY_SMALLER,
  MAX_RATE_LIMIT_RETRIES,
  PDF_TYPE,
  prepareFile,
  resetUploadQueueForTests,
  scaledSize,
  uploadWithRetry,
} from '../file-pipeline';
import { fetchBytes, uploadBytes } from '../file-transfer';
import { clearFileUrls, FILE_FETCH_MAX_TRIES, FILE_URL_CACHE_SIZE, fileUrl, fileUrlCount, setFileRetrySleepForTests } from '../file-url';

const RULES = { maxBytes: 5 * 1024 * 1024, allowedTypes: ['image/jpeg', 'image/png', 'image/webp', PDF_TYPE] };

function stubObjectUrls() {
  let next = 0;
  const create = vi.fn(() => `blob:test/${++next}`);
  const revoke = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', { value: create, configurable: true, writable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: revoke, configurable: true, writable: true });
  return { create, revoke };
}

function stubBitmap(width: number, height: number) {
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width, height, close: vi.fn() })));
}

function stubCanvas(sizeFor: (quality: number) => number) {
  const draws: { width: number; height: number }[] = [];
  const blobs: number[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const size = () => ({ width: this.width, height: this.height });
    return { drawImage: () => draws.push(size()) } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback: BlobCallback, _type?: string, quality?: number) => {
    blobs.push(quality ?? 0);
    callback(new Blob([new Uint8Array(sizeFor(quality ?? 0))], { type: 'image/jpeg' }));
  });
  return { draws, blobs };
}

function stubUndecodableImage() {
  vi.stubGlobal('createImageBitmap', vi.fn(async () => {
    throw new Error('decode failed');
  }));
  vi.stubGlobal(
    'Image',
    class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        setTimeout(() => this.onerror?.(), 0);
      }
    },
  );
}

beforeEach(() => {
  stubObjectUrls();
  resetUploadQueueForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearFileUrls();
  clearSession();
  setFileRetrySleepForTests(null);
});

describe('File pipeline (restored photo pipeline, generalised)', () => {
  it('re-encodes an image on a canvas: long side 1 600 px, JPEG 0.82; again at 0.7 when large', async () => {
    stubBitmap(3000, 4000);
    const canvas = stubCanvas(quality => (quality === JPEG_QUALITY ? 1_000_000 : 400_000));
    const result = await prepareFile(new File([new Uint8Array(3_000_000)], 'IMG.HEIC', { type: 'image/heic' }), RULES);
    expect(result).toMatchObject({ ok: true, mediaType: 'image/jpeg', reencoded: true });
    expect(canvas.draws).toEqual([{ width: 1200, height: 1600 }]);
    expect(canvas.blobs).toEqual([JPEG_QUALITY, JPEG_QUALITY_SMALLER]);
    expect(scaledSize(1000, 800)).toEqual({ width: 1000, height: 800 });
  });

  it('sends a PDF as it is, within the size limit', async () => {
    const pdf = new File(['%PDF-1.4 %%EOF'], 'bill.pdf', { type: PDF_TYPE });
    expect(await prepareFile(pdf, RULES)).toEqual({ ok: true, blob: pdf, mediaType: PDF_TYPE, reencoded: false });
    const big = new File([new Uint8Array(RULES.maxBytes + 1)], 'big.pdf', { type: PDF_TYPE });
    expect(await prepareFile(big, RULES)).toEqual({ ok: false, reason: 'TOO_LARGE' });
    expect(await prepareFile(pdf, { ...RULES, allowedTypes: ['image/jpeg'] })).toEqual({ ok: false, reason: 'NOT_ALLOWED' });
  });

  it('sends an undecodable image of an allowed type as it is; refuses others', async () => {
    stubUndecodableImage();
    const png = new File([new Uint8Array(10)], 'a.png', { type: 'image/png' });
    expect(await prepareFile(png, RULES)).toMatchObject({ ok: true, blob: png, mediaType: 'image/png', reencoded: false });
    expect(await prepareFile(new File([new Uint8Array(10)], 'a.heic', { type: 'image/heic' }), RULES)).toEqual({ ok: false, reason: 'UNREADABLE' });
    expect(await prepareFile(new File(['x'], 'a.txt', { type: 'text/plain' }), RULES)).toEqual({ ok: false, reason: 'NOT_ALLOWED' });
  });

  it('waits out the rate-limit code with the same upload, at most 5 times', async () => {
    const sleep = vi.fn(async () => undefined);
    const limited = new ApiError(429, 'BILL_FILE_RATE_LIMITED', 'busy', undefined, { retry_after: '3' });
    const upload = vi.fn().mockRejectedValueOnce(limited).mockResolvedValueOnce('done');
    await expect(uploadWithRetry(upload, { rateLimitedCode: 'BILL_FILE_RATE_LIMITED', sleep })).resolves.toBe('done');
    expect(sleep).toHaveBeenCalledWith(3000);

    const always = vi.fn().mockRejectedValue(limited);
    await expect(uploadWithRetry(always, { rateLimitedCode: 'BILL_FILE_RATE_LIMITED', sleep })).rejects.toBe(limited);
    expect(always).toHaveBeenCalledTimes(MAX_RATE_LIMIT_RETRIES + 1);

    const other = new ApiError(415, 'BILL_FILE_TYPE_NOT_ALLOWED', 'no');
    const once = vi.fn().mockRejectedValue(other);
    await expect(uploadWithRetry(once, { rateLimitedCode: 'BILL_FILE_RATE_LIMITED', sleep })).rejects.toBe(other);
    expect(once).toHaveBeenCalledTimes(1);
  });
});

describe('File transfer', () => {
  it('posts the raw bytes with the bearer token, the media type and the Idempotency-Key', async () => {
    setAccessToken('token-1');
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'f-1' }, 201));
    vi.stubGlobal('fetch', fetchMock);
    const body = new Blob(['%PDF'], { type: PDF_TYPE });
    await expect(uploadBytes('/api/inventory/purchase-bills/b1/files', body, PDF_TYPE, 'key-1')).resolves.toEqual({ id: 'f-1' });
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/api/inventory/purchase-bills/b1/files');
    expect(init.body).toBe(body);
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('Bearer token-1');
    expect(headers.get('Content-Type')).toBe(PDF_TYPE);
    expect(headers.get('Idempotency-Key')).toBe('key-1');
  });

  it('turns an error body into an ApiError with Retry-After', async () => {
    const response = errorResponse(429, 'BILL_FILE_RATE_LIMITED');
    response.headers.set('Retry-After', '7');
    vi.stubGlobal('fetch', vi.fn(async () => response));
    await expect(fetchBytes('/x')).rejects.toMatchObject({ status: 429, code: 'BILL_FILE_RATE_LIMITED', details: { retry_after: '7' } });
  });
});

describe('File URLs', () => {
  it('fetches once per key, keeps at most 30 object URLs and retries a rate-limited fetch', async () => {
    const fetcher = vi.fn(async () => new Blob(['x']));
    const first = await fileUrl({ key: 'a', fetch: fetcher });
    expect(await fileUrl({ key: 'a', fetch: fetcher })).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
    for (let index = 0; index < FILE_URL_CACHE_SIZE + 5; index += 1) await fileUrl({ key: `k${index}`, fetch: fetcher });
    expect(fileUrlCount()).toBe(FILE_URL_CACHE_SIZE);

    setFileRetrySleepForTests(async () => undefined);
    const limited = new ApiError(429, 'BILL_FILE_RATE_LIMITED', 'busy');
    const flaky = vi.fn().mockRejectedValue(limited);
    await expect(fileUrl({ key: 'z', fetch: flaky, rateLimitedCode: 'BILL_FILE_RATE_LIMITED' })).rejects.toBe(limited);
    expect(flaky).toHaveBeenCalledTimes(FILE_FETCH_MAX_TRIES);
  });
});
