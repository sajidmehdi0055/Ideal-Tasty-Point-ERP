import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

/** How long the section is kept in place while other parts of the page are still loading above it. */
export const HOLD_MS = 3000;
const USER_MOVES = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * A link such as `/pos/billing#tax` opens the page at that section: once the page has its content (`ready`), the
 * element with the hash's id is focused and scrolled into view, and again when a list above it arrives later, until
 * HOLD_MS passes. Anything the user does from the moment the page opens ends it, also before `ready`, so focus and
 * scroll are never taken from him. Give the section that `id`, `tabIndex={-1}` and a `scroll-mt-*` that clears the
 * sticky header.
 */
export function useHashSection(ready: boolean): void {
  const { hash } = useLocation();
  const acted = useRef(false);
  const release = useRef<() => void>(() => {});
  useEffect(() => {
    acted.current = false;
    const act = () => {
      acted.current = true;
      release.current();
    };
    for (const name of USER_MOVES) window.addEventListener(name, act, { passive: true });
    return () => {
      for (const name of USER_MOVES) window.removeEventListener(name, act);
    };
  }, [hash]);
  useEffect(() => {
    if (!ready || acted.current || hash.length < 2) return undefined;
    const section = document.getElementById(hash.slice(1));
    if (!section) return undefined;
    const show = () => section.scrollIntoView?.({ block: 'start' });
    section.focus({ preventScroll: true });
    show();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(show);
    observer.observe(document.body);
    const timer = window.setTimeout(() => observer.disconnect(), HOLD_MS);
    release.current = () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
    return () => release.current();
  }, [ready, hash]);
}
