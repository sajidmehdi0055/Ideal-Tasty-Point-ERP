import type { PoolClient } from 'pg';

/**
 * Independent reads spread over several connections. The caller opens the connections (for one consistent picture:
 * REPEATABLE READ transactions that all use one exported snapshot); each runs one piece of work at a time.
 */
export type Run = <T>(work: (client: PoolClient) => Promise<T>) => Promise<T>;

export function lanes(clients: readonly PoolClient[]): { run: Run; settle: () => Promise<void> } {
  const free = [...clients];
  const waiting: ((client: PoolClient) => void)[] = [];
  const started: Promise<unknown>[] = [];
  const run: Run = work => {
    const result = (async () => {
      const client = free.pop() ?? await new Promise<PoolClient>(resolve => waiting.push(resolve));
      try {
        return await work(client);
      } finally {
        const next = waiting.shift();
        if (next) next(client);
        else free.push(client);
      }
    })();
    started.push(result);
    return result;
  };
  // Before the transactions end: nothing may still be running, also after a failure (work may start more work).
  const settle = async () => {
    for (let seen = 0; seen < started.length;) {
      const rest = started.slice(seen);
      seen = started.length;
      await Promise.allSettled(rest);
    }
  };
  return { run, settle };
}

/**
 * A cap on the pooled connections one feature holds at a time, so that the rest of the pool stays for everyone else.
 * `acquire` waits its turn (first come, first served); `tryAcquire` takes only a free place and only while nobody
 * waits. Each gives a `release` that must be called once, also after an error.
 */
export function connectionBudget(size: number): { acquire: () => Promise<() => void>; tryAcquire: () => (() => void) | null } {
  let free = size;
  const waiting: (() => void)[] = [];
  const release = () => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    };
  };
  const tryAcquire = () => {
    if (free === 0 || waiting.length > 0) return null;
    free -= 1;
    return release();
  };
  return {
    tryAcquire,
    acquire: async () => tryAcquire() ?? new Promise<() => void>(resolve => waiting.push(() => resolve(release()))),
  };
}
