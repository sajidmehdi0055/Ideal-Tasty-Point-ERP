import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSession, setAccessToken } from '../../../lib/api-client';
import { IDEMPOTENCY_KEY_PATTERN, newIdempotencyKey } from '../../../lib/idempotency';
import { jsonResponse } from '../../../test/auth';
import {
  JPEG_QUALITY,
  JPEG_QUALITY_SMALLER,
  MAX_RATE_LIMIT_RETRIES,
  preparePhoto,
  resetUploadQueueForTests,
  scaledSize,
  uploadPrepared,
} from '../photo-pipeline';
import { clearPhotoUrls, PHOTO_FETCH_MAX_TRIES, photoUrl, photoUrlCount, PHOTO_URL_CACHE_SIZE, setPhotoRetrySleepForTests } from '../photo-url';
import { checkFreeText, checkNameText, checkUrduName, hasRefused } from '../text';
import { stubObjectUrls } from './fixtures';

const PHOTO = { id: 'photo-1', media_type: 'image/jpeg', size_bytes: 1, width: 1, height: 1, created_at: '2026-12-13T09:00:00Z' };

function stubBitmap(width: number, height: number) {
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width, height, close: vi.fn() })));
}

/** toBlob answers a blob of `sizes[quality]` bytes; records the canvas size and every call. */
function stubCanvas(sizeFor: (quality: number) => number) {
  const draws: { width: number; height: number }[] = [];
  const blobs: { type: string; quality: number }[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const size = () => ({ width: this.width, height: this.height });
    return { drawImage: () => draws.push(size()) } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback: BlobCallback, type?: string, quality?: number) => {
    blobs.push({ type: type ?? '', quality: quality ?? 0 });
    callback(new Blob([new Uint8Array(sizeFor(quality ?? 0))], { type: 'image/jpeg' }));
  });
  return { draws, blobs };
}

/** An <img> that never decodes (HEIC on Android Chrome, a broken file). */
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
  clearPhotoUrls();
  clearSession();
});

describe('Photo pipeline in the browser (contract 7.2)', () => {
  it('re-encodes on a canvas: long side 1 600 px, JPEG 0.82, upright and without EXIF', async () => {
    stubBitmap(3000, 4000);
    const canvas = stubCanvas(() => 400_000);
    const file = new File([new Uint8Array(3_000_000)], 'IMG_0001.HEIC', { type: 'image/heic' });
    const result = await preparePhoto(file);
    expect(result).toMatchObject({ ok: true, mediaType: 'image/jpeg', reencoded: true });
    expect(canvas.draws).toEqual([{ width: 1200, height: 1600 }]);
    expect(canvas.blobs).toEqual([{ type: 'image/jpeg', quality: JPEG_QUALITY }]);
    expect(createImageBitmap).toHaveBeenCalledWith(file, { imageOrientation: 'from-image' });
    expect(scaledSize(1000, 800)).toEqual({ width: 1000, height: 800 });
  });

  it('encodes again at 0.7 when the first JPEG is over 900 KB', async () => {
    stubBitmap(1600, 1200);
    const canvas = stubCanvas(quality => (quality > 0.8 ? 1_200_000 : 700_000));
    const result = await preparePhoto(new File([new Uint8Array(10)], 'bill.jpg', { type: 'image/jpeg' }));
    expect(canvas.blobs.map(entry => entry.quality)).toEqual([JPEG_QUALITY, JPEG_QUALITY_SMALLER]);
    expect(result.ok && result.blob.size).toBe(700_000);
  });

  it('cannot decode: an allowed original of at most 5 MiB is uploaded as it is', async () => {
    stubUndecodableImage();
    const original = new File([new Uint8Array(1_000_000)], 'old-phone.jpg', { type: 'image/jpeg' });
    const result = await preparePhoto(original);
    expect(result).toEqual({ ok: true, blob: original, mediaType: 'image/jpeg', reencoded: false });
  });

  it('cannot decode a HEIC (or an original over 5 MiB): "This photo could not be opened…"', async () => {
    stubUndecodableImage();
    const heic = await preparePhoto(new File([new Uint8Array(100)], 'IMG.HEIC', { type: 'image/heic' }));
    expect(heic).toEqual({ ok: false, message: 'This photo could not be opened. Take it again with the camera.' });
    const huge = await preparePhoto(new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' }));
    expect(huge.ok).toBe(false);
  });

  it('retries 429 PHOTO_RATE_LIMITED by itself after Retry-After, with the same key, at most 5 times', async () => {
    setAccessToken('token-1');
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls <= 2) {
        return new Response(JSON.stringify({ error: 'PHOTO_RATE_LIMITED', message: 'busy' }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '2' } });
      }
      return jsonResponse({ photo: PHOTO }, 201);
    });
    vi.stubGlobal('fetch', fetchMock);
    const sleep = vi.fn(async () => undefined);
    const waits: number[] = [];
    const key = newIdempotencyKey();
    const photo = await uploadPrepared(new Blob([new Uint8Array(10)], { type: 'image/jpeg' }), 'image/jpeg', key, { sleep, onRateLimited: (_attempt, ms) => waits.push(ms) });
    expect(photo.id).toBe('photo-1');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([2000, 2000]);
    for (const call of fetchMock.mock.calls as unknown as [string, RequestInit][]) {
      const headers = new Headers(call[1].headers);
      expect(call[0]).toBe('/api/purchaser/photos');
      expect(headers.get('Idempotency-Key')).toBe(key);
      expect(headers.get('Content-Type')).toBe('image/jpeg');
      expect(headers.get('Authorization')).toBe('Bearer token-1');
    }
    expect(key).toMatch(IDEMPOTENCY_KEY_PATTERN);

    // Always 429: gives up after the 5th retry and shows Retry.
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'PHOTO_RATE_LIMITED', message: 'busy' }), { status: 429, headers: { 'Retry-After': '1' } }));
    fetchMock.mockClear();
    await expect(uploadPrepared(new Blob(['x']), 'image/jpeg', key, { sleep })).rejects.toMatchObject({ code: 'PHOTO_RATE_LIMITED' });
    expect(fetchMock).toHaveBeenCalledTimes(MAX_RATE_LIMIT_RETRIES + 1);
  });

  it('other failures are not retried by themselves', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'PHOTO_INVALID', message: 'bad' }), { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(uploadPrepared(new Blob(['x']), 'image/jpeg', 'k1', { sleep: async () => undefined })).rejects.toMatchObject({ code: 'PHOTO_INVALID' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('at most 2 uploads at a time', async () => {
    const releases: (() => void)[] = [];
    let inFlight = 0;
    let most = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>(resolve => {
            inFlight += 1;
            most = Math.max(most, inFlight);
            releases.push(() => {
              inFlight -= 1;
              resolve(jsonResponse({ photo: PHOTO }, 201));
            });
          }),
      ),
    );
    const uploads = [1, 2, 3].map(n => uploadPrepared(new Blob([String(n)]), 'image/jpeg', `k${n}`));
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases.shift()!();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    while (releases.length > 0) releases.shift()!();
    await Promise.all(uploads);
    expect(most).toBe(2);
  });
});

describe('Photo URLs (7.5, 13.8)', () => {
  it('fetches with the bearer token and cache: no-store, keeps at most 30 object URLs, revokes on clear and on sign-out', async () => {
    setAccessToken('token-2');
    const fetchMock = vi.fn(async () => new Response(new Blob([new Uint8Array(4)], { type: 'image/jpeg' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const urls = stubObjectUrls();
    await photoUrl('p-1');
    await photoUrl('p-1'); // from memory, not fetched again
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/api/purchaser/photos/p-1');
    expect(init.cache).toBe('no-store');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer token-2');

    for (let n = 2; n <= PHOTO_URL_CACHE_SIZE + 1; n += 1) await photoUrl(`p-${n}`);
    expect(photoUrlCount()).toBe(PHOTO_URL_CACHE_SIZE);
    expect(urls.revoke).toHaveBeenCalledTimes(1);

    clearSession(); // sign-out moves the session epoch
    await photoUrl('p-new');
    expect(photoUrlCount()).toBe(1);
    expect(urls.revoke).toHaveBeenCalledTimes(1 + PHOTO_URL_CACHE_SIZE);
  });

  it('a missing file says so (410)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'PHOTO_FILE_MISSING', message: 'gone' }), { status: 410 })));
    await expect(photoUrl('p-x')).rejects.toMatchObject({ code: 'PHOTO_FILE_MISSING' });
  });

  describe('429 PHOTO_RATE_LIMITED (21, re-check nit)', () => {
    const busy = (seconds: string) =>
      new Response(JSON.stringify({ error: 'PHOTO_RATE_LIMITED', message: 'busy', retry_after: Number(seconds) }), { status: 429, headers: { 'Retry-After': seconds } });
    const image = () => new Response(new Blob([new Uint8Array(4)], { type: 'image/jpeg' }), { status: 200 });
    let waits: number[] = [];
    beforeEach(() => {
      waits = [];
      setPhotoRetrySleepForTests(async ms => { waits.push(ms); });
      stubObjectUrls();
    });
    afterEach(() => setPhotoRetrySleepForTests(null));

    it('is fetched again after each Retry-After and then shown', async () => {
      const answers = [busy('2'), busy('1')];
      const fetchMock = vi.fn(async () => answers.shift() ?? image());
      vi.stubGlobal('fetch', fetchMock);
      await expect(photoUrl('p-busy-1')).resolves.toMatch(/^blob:/);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(waits).toEqual([2000, 1000]);
    });

    it(`gives up after ${PHOTO_FETCH_MAX_TRIES} tries in all; a later call fetches anew`, async () => {
      const fetchMock = vi.fn(async () => busy('1'));
      vi.stubGlobal('fetch', fetchMock);
      expect(PHOTO_FETCH_MAX_TRIES).toBe(3);
      await expect(photoUrl('p-busy-2')).rejects.toMatchObject({ code: 'PHOTO_RATE_LIMITED' });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(waits).toEqual([1000, 1000]);
      fetchMock.mockImplementation(async () => image());
      await expect(photoUrl('p-busy-2')).resolves.toMatch(/^blob:/);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it('another error is not retried; a sign-out during the wait stops it', async () => {
      const missing = vi.fn(async () => new Response(JSON.stringify({ error: 'PHOTO_FILE_MISSING', message: 'gone' }), { status: 410 }));
      vi.stubGlobal('fetch', missing);
      await expect(photoUrl('p-busy-3')).rejects.toMatchObject({ code: 'PHOTO_FILE_MISSING' });
      expect(missing).toHaveBeenCalledTimes(1);
      expect(waits).toEqual([]);

      const fetchMock = vi.fn(async () => busy('1'));
      vi.stubGlobal('fetch', fetchMock);
      setPhotoRetrySleepForTests(async () => { clearSession(); });
      await expect(photoUrl('p-busy-4')).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});

describe('Free text rules (POS text rules, review MINOR-10)', () => {
  it('refuses control, separator, bidi and hidden characters; keeps ZWNJ / RLM inside Urdu', () => {
    for (const bad of ['a\u202eb', 'a\u2066b', 'a\u0000b', 'a\u001fb', 'a\u2028b', 'a\u200bb', 'a\ufff9b', 'a\u061cb', 'line\nbreak']) {
      expect(hasRefused(bad)).toBe(true);
    }
    expect(checkNameText('Chacha\u202eKiryana', 'Shop name', { min: 2, max: 100 })).toEqual({ error: 'Shop name has a hidden or special character; please retype it.' });
    expect(checkUrduName('چاول\u200cدانہ')).toEqual({ value: 'چاول\u200cدانہ' });
    expect(checkUrduName('\u200fچاول')).toEqual({ value: '\u200fچاول' });
    expect(checkUrduName('   ')).toEqual({ value: null });
    expect(checkNameText('  Chacha   Kiryana ', 'Shop name', { min: 2, max: 100 })).toEqual({ value: 'Chacha Kiryana' });
    expect(checkFreeText('ok', 'Reason', { min: 3, max: 300 })).toEqual({ error: 'Reason: at least 3 characters.' });
    expect(checkFreeText('No bill\ufe0f', 'Reason', { min: 3, max: 300 })).toEqual({ value: 'No bill' });
  });
});
