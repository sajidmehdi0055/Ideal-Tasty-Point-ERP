import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { describePosError } from '../messages';

/** Contract 8 "Live refresh": time itself changes the states, so the floor and the bookings are read again this often. */
export const REFRESH_MS = 30_000;

export interface FreshRead<T> {
  /** The answer for the present key; null until the first one. */
  data: T | null;
  /** The last read failed; `data` keeps what was read before. */
  error: string | null;
  reload: () => void;
}

/**
 * Reads now, when `key` changes, every 30 seconds while the window is visible, on return to it, and on `reload()`.
 * `key` null: nothing to read yet.
 */
export function useFreshRead<T>(key: string | null, read: () => Promise<T>): FreshRead<T> {
  const [answer, setAnswer] = useState<{ key: string; data: T | null; error: string | null } | null>(null);
  const [token, setToken] = useState(0);
  const readRef = useRef(read);
  useLayoutEffect(() => {
    readRef.current = read;
  });
  const reload = useCallback(() => setToken(value => value + 1), []);

  useEffect(() => {
    if (key === null) return undefined;
    let ignore = false;
    readRef.current().then(
      data => {
        if (!ignore) setAnswer({ key, data, error: null });
      },
      (error: unknown) => {
        if (!ignore) setAnswer(current => ({ key, data: current?.key === key ? current.data : null, error: describePosError(error) }));
      },
    );
    return () => {
      ignore = true;
    };
  }, [key, token]);

  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') reload();
    };
    const timer = setInterval(again, REFRESH_MS);
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  }, [reload]);

  const current = answer !== null && answer.key === key ? answer : null;
  return { data: current?.data ?? null, error: current?.error ?? null, reload };
}
