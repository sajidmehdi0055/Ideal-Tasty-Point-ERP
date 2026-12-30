import { useCallback, useRef } from 'react';
import { newIdempotencyKey } from './idempotency';

/** One `Idempotency-Key` per write, kept for a retry of the same write. */
export function useRequestKeys(): (slot: string) => string {
  const keys = useRef(new Map<string, string>());
  return useCallback((slot: string) => {
    const key = keys.current.get(slot) ?? newIdempotencyKey();
    keys.current.set(slot, key);
    return key;
  }, []);
}
