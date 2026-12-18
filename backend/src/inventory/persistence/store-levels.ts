import type { PoolClient } from 'pg';
import { isBulkMode, peekMovedPairs } from '../../platform/outbox/record-locks.js';
import { storeLocationsSql } from './item-cost.js';
import { emitBelowAlert } from './outbox-events.js';

/**
 * Mahir parity slice 4.1 (docs/engineering/mahir-4.1-prices-levels-contract.md D-11, 5.6, 6 B-4): the
 * "below the alert level" state per item, on the branch total of its store locations.
 */
type Db = Pick<PoolClient, 'query'>;

/** The store total of one item (D-6): its stock at the given store locations (a SQL subquery), 0 when none. */
function storeTotalSql(item: string, storeLocations: string): string {
  return `COALESCE((SELECT sum(sm.quantity_delta) FROM stock_movement sm WHERE sm.item_id = ${item} AND sm.location_id IN (${storeLocations})), 0)`;
}

/**
 * Setting or changing a level (item create / edit) updates the state silently: below = alert set and store
 * total < alert. No notification (D-11 silent-on-edit).
 */
export async function syncStockAlertState(client: Db, itemId: string, branchId: string): Promise<void> {
  await client.query(
    `INSERT INTO item_stock_alert (item_id, branch_id, below_alert)
     SELECT im.id, im.branch_id,
            im.alert_qty IS NOT NULL AND ${storeTotalSql('im.id', storeLocationsSql('$2'))} < im.alert_qty
     FROM item_master im WHERE im.id = $1 AND im.branch_id = $2
     ON CONFLICT (item_id) DO UPDATE SET below_alert = EXCLUDED.below_alert, changed_at = clock_timestamp()
       WHERE item_stock_alert.below_alert IS DISTINCT FROM EXCLUDED.below_alert`,
    [itemId, branchId],
  );
}

interface Candidate {
  item_id: string; item_code: string; item_name: string; below: boolean; previous: boolean | null;
  ledger_seq: string; location_id: string;
}

/**
 * Called right before the moved pairs of the transaction are taken (live-changes.ts writer call, and the
 * COMMIT flush in transaction.ts), with the pair locks still held. For every item with an alert level that
 * this transaction moved at a store location: the state rows are locked in item id order, the store total is
 * read after the lock (it sees every movement committed before), and the state is written. A crossing from
 * not below to below raises `stock.below_alert` once (dedupe: item + highest ledger_seq of its store pairs);
 * an item without a state row gets one silently. In an import (bulk mode) the state only. Runs once per set
 * of pairs: a second call finds the state already written.
 */
export async function applyStockLevelAlerts(client: Db & object): Promise<void> {
  const moved = peekMovedPairs(client);
  if (moved.length === 0) return;
  const bulk = isBulkMode(client);
  for (const branchId of [...new Set(moved.map(entry => entry.branchId))].sort()) {
    const pairs = moved.filter(entry => entry.branchId === branchId).map(entry => entry.pair);
    const candidates = await client.query<{ item_id: string }>(
      `SELECT DISTINCT m.item_id::text AS item_id
       FROM unnest($1::uuid[], $2::uuid[]) AS m(item_id, location_id)
       JOIN item_master im ON im.id = m.item_id AND im.branch_id = $3 AND im.alert_qty IS NOT NULL
       WHERE m.location_id IN (${storeLocationsSql('$3')})
       ORDER BY 1`,
      [pairs.map(p => p.itemId), pairs.map(p => p.locationId), branchId],
    );
    const itemIds = candidates.rows.map(row => row.item_id);
    if (itemIds.length === 0) continue;
    // Lock order: the state rows in item id order, after the moved pairs.
    await client.query('SELECT 1 FROM item_stock_alert WHERE item_id = ANY($1::uuid[]) ORDER BY item_id FOR UPDATE', [itemIds]);
    const movedStore = pairs.filter(p => itemIds.includes(p.itemId));
    const result = await client.query<Candidate>(
      `WITH store_loc AS (${storeLocationsSql('$2')}),
       moved AS (SELECT * FROM unnest($3::uuid[], $4::uuid[]) AS m(item_id, location_id) WHERE m.location_id IN (SELECT id FROM store_loc)),
       totals AS (
         SELECT im.id AS item_id, im.item_code, im.item_name, im.alert_qty,
                ${storeTotalSql('im.id', 'SELECT id FROM store_loc')} AS store_total,
                (SELECT max(sm.ledger_seq) FROM stock_movement sm
                  WHERE sm.item_id = im.id AND sm.location_id IN (SELECT id FROM store_loc)) AS ledger_seq,
                (SELECT min(m.location_id::text) FROM moved m WHERE m.item_id = im.id) AS location_id
         FROM item_master im WHERE im.id = ANY($1::uuid[]) AND im.branch_id = $2
       )
       SELECT t.item_id::text AS item_id, t.item_code, t.item_name, t.store_total < t.alert_qty AS below, a.below_alert AS previous,
              COALESCE(t.ledger_seq, 0)::text AS ledger_seq, t.location_id
       FROM totals t
       LEFT JOIN item_stock_alert a ON a.item_id = t.item_id
       ORDER BY t.item_id`,
      [itemIds, branchId, movedStore.map(p => p.itemId), movedStore.map(p => p.locationId)],
    );
    for (const row of result.rows) {
      if (row.previous === row.below) continue;
      await client.query(
        `INSERT INTO item_stock_alert (item_id, branch_id, below_alert) VALUES ($1, $2, $3)
         ON CONFLICT (item_id) DO UPDATE SET below_alert = EXCLUDED.below_alert, changed_at = clock_timestamp()`,
        [row.item_id, branchId, row.below],
      );
      if (row.previous === false && row.below && !bulk) {
        // No actor: the check runs at the end of the transaction, after the movements of possibly several writers.
        await emitBelowAlert(client, branchId, null, {
          item_id: row.item_id, item_code: row.item_code, item_name: row.item_name, location_id: row.location_id, ledger_seq: row.ledger_seq,
        });
      }
    }
  }
}
