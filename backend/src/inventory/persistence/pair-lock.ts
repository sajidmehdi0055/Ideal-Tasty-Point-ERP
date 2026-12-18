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

/**
 * Many pairs in ONE statement (moved from POS-6's pg-stock-from-sales.ts by Mahir 5.5; used by the sale consumption
 * and by the wastage approval): every distinct pair, sorted (item, then location: the global order), each lock the
 * ledger trigger's key; recorded for the live data writer.
 */
export async function lockStockPairs(client: PoolClient, pairs: readonly { itemId: string; locationId: string }[]): Promise<void> {
  const sorted = [...new Map(pairs.map(pair => [`${pair.itemId}:${pair.locationId}`, pair])).values()]
    .sort((a, b) => (a.itemId === b.itemId ? (a.locationId < b.locationId ? -1 : 1) : a.itemId < b.itemId ? -1 : 1));
  if (sorted.length === 0) return;
  // unnest returns the rows in array order.
  await client.query({
    name: 'lock-stock-pairs',
    text: `SELECT pg_advisory_xact_lock(hashtextextended(p.item_id || ':' || p.location_id, 0))
           FROM unnest($1::text[], $2::text[]) AS p(item_id, location_id)`,
    values: [sorted.map(pair => pair.itemId), sorted.map(pair => pair.locationId)],
  });
  for (const pair of sorted) markPairLocked(client, pair.itemId, pair.locationId);
}
