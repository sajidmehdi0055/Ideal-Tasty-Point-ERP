import { useEffect, useLayoutEffect, useRef } from 'react';

/** Reads again when the window comes back to the front (contract 10: no polling). Two events of one return count once. */
export function useRefreshOnReturn(refresh: () => void): void {
  const ref = useRef(refresh);
  useLayoutEffect(() => {
    ref.current = refresh;
  });
  useEffect(() => {
    let last = 0;
    const again = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 1000) return;
      last = Date.now();
      ref.current();
    };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, []);
}
