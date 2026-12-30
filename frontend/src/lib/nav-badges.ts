import { useSyncExternalStore } from 'react';

/**
 * Small counts next to sidebar entries, set by a screen while it holds the
 * data (POS-4, docs/engineering/pos-4-contract.md 14.1: "Riders" shows the
 * riders who are late, from the live rows the Counter holds when loaded).
 * Shell code, no dependency; a count of 0 (or a screen that never set one)
 * shows nothing.
 */
const counts = new Map<string, number>();
const listeners = new Set<() => void>();

export function setNavBadge(path: string, count: number): void {
  const next = Math.max(0, Math.floor(count));
  if ((counts.get(path) ?? 0) === next) return;
  if (next === 0) counts.delete(path);
  else counts.set(path, next);
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useNavBadge(path: string): number {
  return useSyncExternalStore(subscribe, () => counts.get(path) ?? 0, () => 0);
}

/** The counts of several entries together: a closed main category of the sidebar (UI-MENU-001). */
export function useNavBadgeTotal(paths: readonly string[]): number {
  return useSyncExternalStore(subscribe, () => paths.reduce((total, path) => total + (counts.get(path) ?? 0), 0), () => 0);
}
