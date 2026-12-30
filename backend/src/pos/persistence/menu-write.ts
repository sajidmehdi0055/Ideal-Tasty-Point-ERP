import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendMenuChange } from '../../platform/outbox/data-change-writer.js';
import { menuLiveFields } from '../domain/live.js';
import type { Versioned } from '../domain/types.js';
import { currentMenuVersion, raiseMenuVersion } from './menu-version.js';
import { shareOpenDayIfAny } from './pos5-common.js';
import { mapDuplicates } from './pos-errors.js';

/** What a write's work returns when the request changes nothing (contract 2.4): the current record, nothing written. */
export class Unchanged<T> {
  constructor(public readonly value: T) {}
}

class RollBackUnchanged<T> {
  constructor(public readonly value: T) {}
}

/**
 * One menu write (contract 2.2 notes, 2.4, 6.1): in one transaction (1) the
 * branch's menu version is raised FIRST (the lock that orders every menu
 * write of the branch), (2) `work` checks its rules and writes the records,
 * price history and audit, (3) the MENU data change is written last. When
 * `work` finds nothing to change, the transaction is rolled back (so the
 * version is not raised and nothing is written) and the answer carries the
 * current version. A lost race on a name / code index answers DUPLICATE_*.
 *
 * `prices`: the write appends to menu_price_history. It then shares the OPEN day before the version (PKQ-359): a deal
 * part's spare is valued at its size's price at the close, so the write commits before the close reads, or changed_at is
 * after closed_at. Never later than the version: an order create holds the day while it needs the sizes this write locks.
 * Not yet on the bulk change and the import: an order create waits for this lock, and they can take seconds (PKQ-359, contract).
 */
export async function menuWrite<T>(
  pool: Pool, auth: AuthContext, work: (client: PoolClient, menuVersion: string) => Promise<T | Unchanged<T>>, options: { prices?: boolean } = {},
): Promise<Versioned<T>> {
  try {
    return await mapDuplicates(() => withRetriedTransaction(pool, async client => {
      if (options.prices) await shareOpenDayIfAny(client, auth.branchId);
      const menuVersion = await raiseMenuVersion(client, auth.branchId);
      const value = await work(client, menuVersion);
      if (value instanceof Unchanged) throw new RollBackUnchanged(value.value);
      await writeMenuChange(client, auth.branchId, menuVersion);
      return { value, menuVersion };
    }));
  } catch (error) {
    if (!(error instanceof RollBackUnchanged)) throw error;
    return { value: error.value as T, menuVersion: await currentMenuVersion(pool, auth.branchId) };
  }
}

/** The POS producer of the MENU live change: validates its fields (strict) and makes the one writer call. */
export async function writeMenuChange(client: PoolClient, branchId: string, menuVersion: string): Promise<void> {
  menuLiveFields.parse({ menu_version: menuVersion, live_version: menuVersion });
  await appendMenuChange(client, branchId, menuVersion);
}

/** A counter or table write: no menu version, no live change (contract 5.4, 6.1). Same Unchanged rule. */
export async function setupWrite<T>(pool: Pool, work: (client: PoolClient) => Promise<T | Unchanged<T>>): Promise<T> {
  try {
    return await mapDuplicates(() => withRetriedTransaction(pool, async client => {
      const value = await work(client);
      if (value instanceof Unchanged) throw new RollBackUnchanged(value.value);
      return value;
    }));
  } catch (error) {
    if (!(error instanceof RollBackUnchanged)) throw error;
    return error.value as T;
  }
}
