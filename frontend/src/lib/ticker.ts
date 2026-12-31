/**
 * One shared clock for many running times: it ticks every `everyMs` while something listens and stops with the last
 * listener. `now()` is the last tick while running, so every reader of one tick sees the same time.
 */
export function createTicker(everyMs: number): { subscribe: (listener: () => void) => () => void; now: () => number } {
  let now = Date.now();
  let timer: ReturnType<typeof setInterval> | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      if (!timer) {
        now = Date.now();
        timer = setInterval(() => {
          now = Date.now();
          for (const fn of [...listeners]) fn();
        }, everyMs);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
    now: () => (timer ? now : Date.now()),
  };
}
