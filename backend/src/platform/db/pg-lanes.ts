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
