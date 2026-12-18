import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { appendDataChanges, type DataChangeInput } from '../../platform/outbox/data-change-writer.js';
import { addBulkType, isBulkMode, takeMovedPairs } from '../../platform/outbox/record-locks.js';
import type { StockCountRecord } from '../domain/stock-count.js';
import {
  countLiveFields, countRowOf, requisitionLiveFields, requisitionRowOf, transferLiveFields, transferRowOf, wastageLiveFields,
} from '../domain/live-rows.js';
import type { StockTransferView } from '../domain/stock-transfer.js';
import type { Requisition } from '../domain/requisition.js';
import { requisitionRowsByIds } from './pg-requisition-repository.js';
import { applyStockLevelAlerts } from './store-levels.js';
import { transferRowsByIds } from './pg-stock-transfer-repository.js';

/**
 * The Inventory producer of live data changes (design 4.2): at the end of the
 * repository method that owns the transaction, with every transfer and demand
 * it changed, while their locks are held. Builds each change from the list
 * row builder, validates it, and makes the single writer call. Returns the
 * new live_version per document id, for the method's own answer (7.2).
 * A document given as its full answer (read in this transaction, after its
 * writes; a transfer with its labels) gives its row without a query; one
 * given by id is read. Every stock pair the transaction moved goes in the
 * same call as a STOCK_POSITION (design 4.2); a transaction with movements
 * but no document gets them at COMMIT (live-flush.ts). In an import (bulk
 * mode, 4.3) only the touched types are collected.
 */
export async function writeLiveChanges(
  client: PoolClient, auth: AuthContext,
  docs: {
    transfers?: (string | StockTransferView)[]; requisitions?: (string | Requisition)[]; counts?: StockCountRecord[];
    /** Mahir 5.5: wastage entries (locked or inserted by this transaction), as written. */
    wastages?: { id: string; status: string; location_id: string; live_version: string }[];
  },
): Promise<Map<string, string>> {
  // Mahir 4.1 (D-11): the stock-low state of the moved store items, before the moved pairs are taken.
  await applyStockLevelAlerts(client);
  if (isBulkMode(client)) {
    if ((docs.wastages ?? []).length > 0) addBulkType(client, auth.branchId, 'WASTAGE');
    if ((docs.transfers ?? []).length > 0) addBulkType(client, auth.branchId, 'TRANSFER');
    if ((docs.requisitions ?? []).length > 0) addBulkType(client, auth.branchId, 'REQUISITION');
    if ((docs.counts ?? []).length > 0) addBulkType(client, auth.branchId, 'COUNT');
    if (takeMovedPairs(client, auth.branchId).length > 0) addBulkType(client, auth.branchId, 'STOCK_POSITION');
    return new Map();
  }
  const changes: DataChangeInput[] = [];
  for (const count of docs.counts ?? []) {
    const row = countRowOf(count);
    changes.push({
      entityType: 'COUNT', entityId: row.id, locationIds: [row.location_id], viewPermission: 'count.view',
      fields: countLiveFields.parse(row),
    });
  }
  for (const entry of docs.wastages ?? []) {
    changes.push({
      entityType: 'WASTAGE', entityId: entry.id, locationIds: [entry.location_id], viewPermission: 'wastage.view',
      fields: wastageLiveFields.parse({ id: entry.id, status: entry.status, location_ids: [entry.location_id], live_version: entry.live_version }),
    });
  }
  const labelled = (docs.transfers ?? []).filter((doc): doc is StockTransferView => typeof doc !== 'string');
  const labelledIds = new Set(labelled.map(doc => doc.id));
  const transferIds = [...new Set((docs.transfers ?? []).filter((doc): doc is string => typeof doc === 'string'))].filter(id => !labelledIds.has(id));
  for (const transfer of labelled) {
    const row = transferRowOf(transfer);
    changes.push({
      entityType: 'TRANSFER', entityId: row.id, locationIds: [row.from_location_id, row.to_location_id], viewPermission: 'transfer.view',
      fields: transferLiveFields.parse(row),
    });
  }
  const loaded = (docs.requisitions ?? []).filter((doc): doc is Requisition => typeof doc !== 'string');
  const known = new Set(loaded.map(doc => doc.id));
  const requisitionIds = [...new Set((docs.requisitions ?? []).filter((doc): doc is string => typeof doc === 'string'))].filter(id => !known.has(id));
  for (const requisition of loaded) {
    const row = requisitionRowOf(requisition);
    changes.push({
      entityType: 'REQUISITION', entityId: row.id, locationIds: [row.kitchen_location_id], viewPermission: 'requisition.view',
      fields: requisitionLiveFields.parse(row),
    });
  }
  if (transferIds.length > 0) {
    for (const row of await transferRowsByIds(client, transferIds)) {
      changes.push({
        entityType: 'TRANSFER', entityId: row.id, locationIds: [row.from_location_id, row.to_location_id], viewPermission: 'transfer.view',
        fields: transferLiveFields.parse(row),
      });
    }
  }
  if (requisitionIds.length > 0) {
    for (const row of await requisitionRowsByIds(client, requisitionIds)) {
      changes.push({
        entityType: 'REQUISITION', entityId: row.id, locationIds: [row.kitchen_location_id], viewPermission: 'requisition.view',
        fields: requisitionLiveFields.parse(row),
      });
    }
  }
  return appendDataChanges(client, auth.branchId, changes, takeMovedPairs(client, auth.branchId));
}

/** The answer of a save carries the version its change got (design 7.2: the own event is then dropped as not newer). */
export function withLiveVersion<T extends { id: string; live_version: string }>(row: T, versions: Map<string, string>): T {
  const version = versions.get(row.id);
  return version === undefined ? row : { ...row, live_version: version };
}
