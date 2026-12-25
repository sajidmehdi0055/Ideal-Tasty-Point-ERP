import { useCallback, useEffect, useRef, useState } from 'react';

export type KeyedLoad<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; data: T; readAt: string };

/**
 * One read for the filters named by `key` (Mahir 4.5 screens): a new key shows "loading" until its own answer
 * arrives (an older answer is never shown for it); `retry` reads the same key again. `key` null = nothing to read.
 */
export function useKeyedLoad<T>(
  key: string | null,
  load: () => Promise<T>,
  describeError: (error: unknown) => string,
): { load: KeyedLoad<T>; retry: () => void } {
  const [answer, setAnswer] = useState<{ key: string; token: number; load: KeyedLoad<T> } | null>(null);
  const [token, setToken] = useState(0);
  const loadRef = useRef(load);
  const describeRef = useRef(describeError);
  useEffect(() => {
    loadRef.current = load;
    describeRef.current = describeError;
  });

  useEffect(() => {
    if (key === null) return undefined;
    let ignore = false;
    loadRef.current().then(
      data => {
        if (!ignore) setAnswer({ key, token, load: { status: 'live', data, readAt: new Date().toISOString() } });
      },
      (error: unknown) => {
        if (!ignore) setAnswer({ key, token, load: { status: 'error', message: describeRef.current(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [key, token]);

  const retry = useCallback(() => setToken(value => value + 1), []);
  const current: KeyedLoad<T> = answer && key !== null && answer.key === key && answer.token === token ? answer.load : { status: 'loading' };
  return { load: current, retry };
}
