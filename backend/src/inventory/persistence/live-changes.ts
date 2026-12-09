import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { appendDataChanges, type DataChangeInput } from '../../platform/outbox/data-change-writer.js';
import { requisitionLiveFields, transferLiveFields } from '../domain/live-rows.js';
import { requisitionRowsByIds } from './pg-requisition-repository.js';
import { transferRowsByIds } from './pg-stock-transfer-repository.js';

/**
 * The Inventory producer of live data changes (design 4.2): at the end of the
 * repository method that owns the transaction, with every transfer and demand
 * it changed, while their locks are held. Builds each change from the list
 * row builder, validates it, and makes the single writer call. Returns the
 * new live_version per document id, for the method's own answer (7.2).
 */
export async function writeLiveChanges(
  client: PoolClient, auth: AuthContext, docs: { transfers?: string[]; requisitions?: string[] },
): Promise<Map<string, string>> {
  const changes: DataChangeInput[] = [];
  const transferIds = [...new Set(docs.transfers ?? [])];
  const requisitionIds = [...new Set(docs.requisitions ?? [])];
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
  return appendDataChanges(client, auth.branchId, changes);
}

/** The answer of a save carries the version its change got (design 7.2: the own event is then dropped as not newer). */
export function withLiveVersion<T extends { id: string; live_version: string }>(row: T, versions: Map<string, string>): T {
  const version = versions.get(row.id);
  return version === undefined ? row : { ...row, live_version: version };
}
