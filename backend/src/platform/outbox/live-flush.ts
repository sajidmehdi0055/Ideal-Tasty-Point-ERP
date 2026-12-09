import type { PoolClient } from 'pg';
import { appendBulkChanges, appendDataChanges } from './data-change-writer.js';
import { addBulkType, branchesWithMovedPairs, isBulkMode, takeBulkTypes, takeMovedPairs } from './record-locks.js';

/**
 * Called right before COMMIT of every transaction (inventory
 * withTransaction): stock pairs moved by a transaction whose method made no
 * writer call of its own (opening stock, adjustments, receipts) get their
 * STOCK_POSITION here, after all the movements and under the pair locks
 * (design 4.2). In an import (bulk mode) the touched types become one BULK
 * row each instead (design 4.3).
 */
export async function flushPendingLiveChanges(client: PoolClient): Promise<void> {
  if (isBulkMode(client)) {
    for (const branchId of branchesWithMovedPairs(client)) {
      takeMovedPairs(client, branchId);
      addBulkType(client, branchId, 'STOCK_POSITION');
    }
    for (const [branchId, types] of takeBulkTypes(client)) await appendBulkChanges(client, branchId, types);
    return;
  }
  for (const branchId of branchesWithMovedPairs(client)) {
    await appendDataChanges(client, branchId, [], takeMovedPairs(client, branchId));
  }
}
