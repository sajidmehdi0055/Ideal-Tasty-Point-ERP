import { useEffect, useState } from 'react';

/**
 * Progressive rendering of a long, fully loaded list (ADR-0021 D-03, "a save
 * showing on screen < 300 ms"): the first `step` rows are in the DOM, and
 * `step` more are added each time the sentinel after the last row comes near
 * the viewport (scrolling, or keyboard focus moving down). Every row stays
 * reachable; nothing is fetched. A small DOM keeps the browser's own work
 * after a save (style, layout, paint of the whole page when a dialog closes)
 * short on a slow phone.
 *
 * Without IntersectionObserver (old browsers, jsdom) every row is rendered.
 * `resetKey` (the filters) starts again from the first `step` rows.
 */
export function useProgressiveRows(total: number, resetKey: string, step = 100) {
  const supported = typeof IntersectionObserver !== 'undefined';
  const [shown, setShown] = useState({ key: resetKey, count: step });
  const count = !supported ? total : shown.key === resetKey ? shown.count : step;
  // A callback ref (state), so the observer follows the sentinel element as it is mounted.
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const more = count < total;

  useEffect(() => {
    if (!supported || !more || !sentinel) return;
    // The nearest scrolling ancestor is the root (a table in its own scroll box), so the margin applies there.
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setShown(current => ({ key: resetKey, count: (current.key === resetKey ? current.count : step) + step }));
        }
      },
      { root: scrollParent(sentinel), rootMargin: '400px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [supported, more, resetKey, step, count, sentinel]);

  return { count: Math.min(count, total), more, setSentinel };
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}
