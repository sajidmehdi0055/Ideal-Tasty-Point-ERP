import type { Pool, PoolClient } from 'pg';

/** A pooled connection taken out by `holdClient`, until `release`. */
export interface HeldClient {
  readonly client: PoolClient;
  /** Why the connection was lost while it was held; null while it is alive. */
  readonly lost: Error | null;
  /** Gives the connection back, once. A lost one, or `broken` (its state is unknown), is destroyed, not used again. */
  release(broken?: boolean): void;
}

/**
 * Takes a connection out of the pool and listens for its loss (database restart, terminated backend) until it is given
 * back. pg reports a loss as an 'error' event on the client, and an 'error' event without a listener ends the process; the
 * pool listens only while the connection is idle. The event is no news for the caller: its statement in flight and every
 * later one fail, so the work itself fails. `onLost` is for a holder with no statement in flight (LISTEN).
 *
 * The listener is attached in the callback of `connect`, not after an await: the server's last message can come in the same
 * packet as "ready", and is then reported before an awaited step goes on. A wrapper around a pool whose `connect` only
 * answers with a promise works too, but must cover that moment itself.
 */
export async function holdClient(pool: Pick<Pool, 'connect'>, onLost?: () => void): Promise<HeldClient> {
  let lost: Error | null = null;
  const onError = (error: Error) => {
    const first = lost === null;
    lost ??= error;
    if (first) onLost?.();
  };
  const client = await new Promise<PoolClient>((resolve, reject) => {
    const take = (taken: PoolClient) => {
      taken.on('error', onError);
      resolve(taken);
    };
    const answer: unknown = pool.connect((error, taken) => {
      if (taken) take(taken);
      else reject(error ?? new Error('No database connection'));
    });
    if (answer instanceof Promise) answer.then(take, reject);
  });
  return {
    client,
    get lost() { return lost; },
    release(broken = false) {
      // First back to the pool, which attaches its own listener; no moment without one.
      client.release(lost ?? broken);
      client.off('error', onError);
    },
  };
}
