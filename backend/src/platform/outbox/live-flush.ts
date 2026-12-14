import type { PoolClient } from 'pg';
import { appendBulkChanges, appendDataChanges, appendPurchaserChanges } from './data-change-writer.js';
import { addBulkType, branchesWithMovedPairs, isBulkMode, takeBulkTypes, takeMovedPairs, takePurchaserChanges } from './record-locks.js';

/**
 * Called right before COMMIT of every transaction (inventory
 * withTransaction): stock pairs moved by a transaction whose method made no
 * writer call of its own (opening stock, adjustments, receipts) get their
 * STOCK_POSITION here, after all the movements and under the pair locks
 * (design 4.2). In an import (bulk mode) the touched types become one BULK
 * row each instead (design 4.3). PUR-1 (pur-1-contract.md 10.3): the queued
 * purchaser rows are written last, so their seqs are above every other row of
 * the transaction; an import never queues them (refused if one did).
 */
export async function flushPendingLiveChanges(client: PoolClient): Promise<void> {
  if (isBulkMode(client)) {
    if (takePurchaserChanges(client).size > 0) throw new Error('Purchaser live rows are never written in an import');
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
  for (const [branchId, changes] of takePurchaserChanges(client)) {
    const orders = [];
    const purchases = [];
    const accounts = [];
    const matches = [];
    for (const change of changes) {
      if (change.kind === 'order') orders.push({ poId: change.poId, userId: change.userId, fields: change.fields });
      else if (change.kind === 'purchase') purchases.push({ id: change.id, fields: change.fields });
      else if (change.kind === 'account') accounts.push({ purchaserId: change.purchaserId, fields: change.fields });
      else matches.push({ poLineId: change.poLineId, fields: change.fields });
    }
    await appendPurchaserChanges(client, branchId, { orders, purchases, accounts, matches });
  }
}
