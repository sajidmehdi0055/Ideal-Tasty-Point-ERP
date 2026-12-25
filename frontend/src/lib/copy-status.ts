import { useSyncExternalStore } from 'react';

/**
 * Whether this server is the live copy on the VPS and how old it is (ADR-0028). Every API answer of the copy carries
 * `X-ITP-Copy-Age` (seconds, or "none" before the first data); the restaurant's own server never sends it, so nothing
 * here runs there and no extra request is made.
 */
export const COPY_AGE_HEADER = 'x-itp-copy-age';
/** Same limit as the server (backend copy-state.ts), plus one poll of the bar. */
export const COPY_LIVE_SECONDS = 45;

export interface CopyAge {
  /** Seconds since the last data of the restaurant when the answer came; null: none has arrived yet. */
  ageSeconds: number | null;
  /** When that answer came (this device's clock): the age keeps growing while no answer comes. */
  at: number;
}

let current: CopyAge | null = null;
const listeners = new Set<() => void>();

export function noteCopyAge(header: string | null | undefined): void {
  if (header === null || header === undefined) return;
  const seconds = /^\d+$/.test(header) ? Number(header) : null;
  current = { ageSeconds: seconds, at: Date.now() };
  for (const listener of [...listeners]) listener();
}

/** For tests. */
export function resetCopyAge(): void {
  current = null;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCopyAge(): CopyAge | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

/** "abhi", "12 minute", "3 ghante", "2 din" (whole units, rounded down). */
export function ageText(seconds: number): string {
  if (seconds < 60) return 'abhi';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} minute pehle`;
  if (seconds < 7200) return '1 ghanta pehle';
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} ghante pehle`;
  return `${Math.floor(seconds / 86_400)} din pehle`;
}
