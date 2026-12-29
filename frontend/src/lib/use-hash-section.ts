import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/** How long the section is kept in place while other parts of the page are still loading above it. */
export const HOLD_MS = 3000;
const USER_MOVES = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * A link such as `/pos/billing#tax` opens the page at that section: once the page has its content (`ready`), the
 * element with the hash's id is focused and scrolled into view, and again when a list above it arrives later, until
 * the user does anything or HOLD_MS passes. Give the section that `id`, `tabIndex={-1}` and a `scroll-mt-*` that
 * clears the sticky header.
 */
export function useHashSection(ready: boolean): void {
  const { hash } = useLocation();
  useEffect(() => {
    if (!ready || hash.length < 2) return undefined;
    const section = document.getElementById(hash.slice(1));
    if (!section) return undefined;
    const show = () => section.scrollIntoView?.({ block: 'start' });
    section.focus({ preventScroll: true });
    show();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(show);
    observer.observe(document.body);
    const stop = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      for (const name of USER_MOVES) window.removeEventListener(name, stop);
    };
    const timer = window.setTimeout(stop, HOLD_MS);
    for (const name of USER_MOVES) window.addEventListener(name, stop, { passive: true });
    return stop;
  }, [ready, hash]);
}
