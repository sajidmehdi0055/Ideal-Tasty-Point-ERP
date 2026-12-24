import { useEffect, useLayoutEffect, useRef } from 'react';

/** DASH-1: a screen hears that a new notification arrived on the app stream (no dependency on the provider). */
const listeners = new Set<() => void>();

export function announceNewNotification(): void {
  for (const listener of [...listeners]) listener();
}

export function useNewNotification(handler: () => void): void {
  const ref = useRef(handler);
  useLayoutEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    const listener = () => ref.current();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
}
