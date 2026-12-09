import type { PoolClient } from 'pg';
import { markPairLocked } from '../../platform/outbox/record-locks.js';

/**
 * The per item + location advisory lock (count design 1.5: the same lock as
 * the ledger trigger), held to the end of the transaction. Every movement
 * writer takes it in the global order (item, then location). It is also
 * recorded for the live data writer (design 4.1 step 0), which refuses a
 * STOCK_POSITION for a pair this transaction did not lock.
 */
export async function lockStockPair(client: PoolClient, itemId: string, locationId: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))", [itemId, locationId]);
  markPairLocked(client, itemId, locationId);
}
