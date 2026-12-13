import { useEffect, useState } from 'react';
import { ApiError, getSessionEpoch } from '../../lib/api-client';
import { fetchPhoto } from './api';
import { PHOTO_TEXT } from './messages';

/**
 * Photo URLs (pur-1-contract 7.5, 13.8): a photo is fetched with the session's
 * bearer token and `cache: 'no-store'`, then shown through an object URL.
 * At most 30 object URLs are kept in memory (oldest revoked first); all of
 * them are revoked when the session changes (sign-out: the session epoch
 * moves) and by `clearPhotoUrls()`. Nothing is left in the browser's HTTP
 * cache; thumbnails are the same image scaled by CSS.
 */
export const PHOTO_URL_CACHE_SIZE = 30;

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
    clearPhotoUrls();
  }
}

/** Revokes every object URL (sign-out, shell unmount). */
export function clearPhotoUrls(): void {
  for (const entry of cache.values()) URL.revokeObjectURL(entry.url);
  cache.clear();
  pending.clear();
}

function trim(): void {
  if (cache.size <= PHOTO_URL_CACHE_SIZE) return;
  // Oldest first (Map keeps insertion order); one still on screen is kept if possible.
  for (const [id, entry] of cache) {
    if (cache.size <= PHOTO_URL_CACHE_SIZE) break;
    if (entry.users > 0) continue;
    URL.revokeObjectURL(entry.url);
    cache.delete(id);
  }
  while (cache.size > PHOTO_URL_CACHE_SIZE) {
    const first = cache.keys().next().value as string;
    URL.revokeObjectURL(cache.get(first)!.url);
    cache.delete(first);
  }
}

/** The object URL of a photo, fetched once and kept (in memory) while it is among the last 30. */
export function photoUrl(id: string): Promise<string> {
  checkEpoch();
  const hit = cache.get(id);
  if (hit) {
    // Refresh its place (most recently used last).
    cache.delete(id);
    cache.set(id, hit);
    return Promise.resolve(hit.url);
  }
  const running = pending.get(id);
  if (running) return running;
  const startedIn = epoch;
  const request = fetchPhoto(id)
    .then(blob => {
      pending.delete(id);
      if (startedIn !== getSessionEpoch()) throw new ApiError(401, 'SESSION_EXPIRED', 'Signed out.');
      const url = URL.createObjectURL(blob);
      cache.set(id, { url, users: 0 });
      trim();
      return url;
    })
    .catch((error: unknown) => {
      pending.delete(id);
      throw error;
    });
  pending.set(id, request);
  return request;
}

/** Number of object URLs held (tests). */
export function photoUrlCount(): number {
  return cache.size;
}

export type PhotoUrlState = { status: 'loading' } | { status: 'ready'; url: string } | { status: 'error'; message: string };

export function describePhotoError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'PHOTO_FILE_MISSING') return PHOTO_TEXT.missingOnServer;
    if (error.code === 'PHOTO_INTEGRITY') return PHOTO_TEXT.integrity;
    if (error.code === 'NETWORK_ERROR') return PHOTO_TEXT.offline;
    if (error.status === 404) return PHOTO_TEXT.notFound;
  }
  return PHOTO_TEXT.loadFailed;
}

/** The photo's object URL for a component; its use is counted so the cache keeps it while shown. */
export function usePhotoUrl(id: string | null): PhotoUrlState {
  const [state, setState] = useState<{ id: string | null; value: PhotoUrlState }>({ id, value: { status: 'loading' } });
  useEffect(() => {
    if (!id) return undefined;
    let ignore = false;
    let counted = false;
    photoUrl(id)
      .then(url => {
        if (ignore) return;
        const entry = cache.get(id);
        if (entry) {
          entry.users += 1;
          counted = true;
        }
        setState({ id, value: { status: 'ready', url } });
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ id, value: { status: 'error', message: describePhotoError(error) } });
      });
    return () => {
      ignore = true;
      if (counted) {
        const entry = cache.get(id);
        if (entry) entry.users = Math.max(0, entry.users - 1);
      }
    };
  }, [id]);
  if (!id) return { status: 'loading' };
  return state.id === id ? state.value : { status: 'loading' };
}
