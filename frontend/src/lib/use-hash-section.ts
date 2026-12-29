import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * A link such as `/pos/billing#tax` opens the page at that section: once the page has its content (`ready`), the
 * element with the hash's id is scrolled into view and focused. Give the section that `id`, `tabIndex={-1}` and
 * a `scroll-mt-*` that clears the sticky header.
 */
export function useHashSection(ready: boolean): void {
  const { hash } = useLocation();
  useEffect(() => {
    if (!ready || hash.length < 2) return;
    const section = document.getElementById(hash.slice(1));
    if (!section) return;
    section.focus({ preventScroll: true });
    section.scrollIntoView?.({ block: 'start' });
  }, [ready, hash]);
}
