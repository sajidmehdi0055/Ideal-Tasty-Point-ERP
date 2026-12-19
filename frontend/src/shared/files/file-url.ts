import { useEffect, useRef, useState } from 'react';
import { ApiError, getSessionEpoch } from '../../lib/api-client';
import { retryAfterMs } from './file-pipeline';

/**
 * Object URLs of protected files (restored from the removed Purchaser photo
 * viewer, git 3fc8ae6^ features/purchaser/photo-url.ts, generalised: the
 * caller names the file by a key and says how to fetch its bytes).
 *
 * A file is fetched with the session's bearer token and `cache: 'no-store'`,
 * then shown through an object URL. At most 30 object URLs are kept in
 * memory (oldest revoked first); all of them are revoked when the session
 * changes (sign-out moves the session epoch) and by `clearFileUrls()`.
 * Nothing is left in the browser's HTTP cache. A 429 with the caller's
 * rate-limit code is fetched again after its Retry-After, at most
 * FILE_FETCH_MAX_TRIES tries in all.
 */
export const FILE_URL_CACHE_SIZE = 30;
export const FILE_FETCH_MAX_TRIES = 3;

export interface FileSource {
  /** Unique name of the file in this tab (e.g. `bill-file:<id>`). */
  key: string;
  fetch: () => Promise<Blob>;
  /** The 429 code that is waited out (e.g. `BILL_FILE_RATE_LIMITED`). */
  rateLimitedCode?: string;
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
let sleep = defaultSleep;
/** Test seam: how to wait out a Retry-After (null: the real timer). */
export function setFileRetrySleepForTests(fn: ((ms: number) => Promise<void>) | null): void {
  sleep = fn ?? defaultSleep;
}

const signedOut = () => new ApiError(401, 'SESSION_EXPIRED', 'Signed out.');

async function fetchWithRetry(source: FileSource, startedIn: number): Promise<Blob> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await source.fetch();
    } catch (error) {
      if (!(error instanceof ApiError) || !source.rateLimitedCode || error.code !== source.rateLimitedCode || attempt >= FILE_FETCH_MAX_TRIES) {
        throw error;
      }
      await sleep(retryAfterMs(error));
      if (startedIn !== getSessionEpoch()) throw signedOut();
    }
  }
}

interface Entry {
  url: string;
  users: number;
}

const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<string>>();
let epoch = getSessionEpoch();

function checkEpoch(): void {
  const now = getSessionEpoch();
  if (now !== epoch) {
    epoch = now;
    clearFileUrls();
  }
}

/** Revokes every object URL (sign-out, tests). */
export function clearFileUrls(): void {
  for (const entry of cache.values()) URL.revokeObjectURL(entry.url);
  cache.clear();
  pending.clear();
}

function trim(): void {
  if (cache.size <= FILE_URL_CACHE_SIZE) return;
  // Oldest first (Map keeps insertion order); one still on screen is kept if possible.
  for (const [key, entry] of cache) {
    if (cache.size <= FILE_URL_CACHE_SIZE) break;
    if (entry.users > 0) continue;
    URL.revokeObjectURL(entry.url);
    cache.delete(key);
  }
  while (cache.size > FILE_URL_CACHE_SIZE) {
    const first = cache.keys().next().value as string;
    URL.revokeObjectURL(cache.get(first)!.url);
    cache.delete(first);
  }
}

/** The object URL of a file, fetched once and kept (in memory) while it is among the last 30. */
export function fileUrl(source: FileSource): Promise<string> {
  checkEpoch();
  const { key } = source;
  const hit = cache.get(key);
  if (hit) {
    // Refresh its place (most recently used last).
    cache.delete(key);
    cache.set(key, hit);
    return Promise.resolve(hit.url);
  }
  const running = pending.get(key);
  if (running) return running;
  const startedIn = epoch;
  const request = fetchWithRetry(source, startedIn)
    .then(blob => {
      pending.delete(key);
      if (startedIn !== getSessionEpoch()) throw signedOut();
      const url = URL.createObjectURL(blob);
      cache.set(key, { url, users: 0 });
      trim();
      return url;
    })
    .catch((error: unknown) => {
      pending.delete(key);
      throw error;
    });
  pending.set(key, request);
  return request;
}

/** Number of object URLs held (tests). */
export function fileUrlCount(): number {
  return cache.size;
}

export type FileUrlState = { status: 'loading' } | { status: 'ready'; url: string } | { status: 'error'; error: unknown; retry: () => void };

/** A file's object URL for a component (null: nothing to show yet); its use is counted so the cache keeps it while shown. */
export function useFileUrl(source: FileSource | null): FileUrlState {
  const key = source?.key ?? null;
  const [state, setState] = useState<{ key: string | null; value: FileUrlState }>({ key, value: { status: 'loading' } });
  // Bumped by Retry: the effect runs again and fetches anew (a failed fetch is never kept).
  const [round, setRound] = useState(0);
  // The key names the file; a new `source` object for the same key is the same file.
  const sourceRef = useRef(source);
  useEffect(() => {
    sourceRef.current = source;
  });
  useEffect(() => {
    const current = sourceRef.current;
    if (!key || !current) return undefined;
    const fileKey = current.key;
    let ignore = false;
    let counted = false;
    fileUrl(current)
      .then(url => {
        if (ignore) return;
        const entry = cache.get(fileKey);
        if (entry) {
          entry.users += 1;
          counted = true;
        }
        setState({ key: fileKey, value: { status: 'ready', url } });
      })
      .catch((error: unknown) => {
        if (ignore) return;
        const retry = () => {
          setState({ key: fileKey, value: { status: 'loading' } });
          setRound(n => n + 1);
        };
        setState({ key: fileKey, value: { status: 'error', error, retry } });
      });
    return () => {
      ignore = true;
      if (counted) {
        const entry = cache.get(fileKey);
        if (entry) entry.users = Math.max(0, entry.users - 1);
      }
    };
  }, [key, round]);
  if (!key) return { status: 'loading' };
  return state.key === key ? state.value : { status: 'loading' };
}
