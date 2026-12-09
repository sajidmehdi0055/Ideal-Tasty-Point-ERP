import type { PoolClient } from 'pg';
import { nodeId } from '../node.js';
import { isRecordLocked, type LockedRecordType } from './record-locks.js';

/**
 * Live data changes (ADR-0021 D-02; design docs/engineering/live-data-events-design.md
 * 3, 4.1). Called once per business transaction, at its end, with every
 * document it changed. Platform code, next to the outbox writer.
 */
export type DataChangeType = 'TRANSFER' | 'REQUISITION';

export interface DataChangeInput {
  entityType: DataChangeType;
  /** The document id. */
  entityId: string;
  /** For Kitchen scope (5.2): transfer from + to, the demand's kitchen. */
  locationIds: string[];
  /** The list API's view permission (5.1). */
  viewPermission: string;
  /** The list row, already validated by the type's strict schema (5.3); live_version is set here. */
  fields: Record<string, unknown>;
}

const HEADER_TABLE: Record<DataChangeType, string> = { TRANSFER: 'stock_transfer', REQUISITION: 'stock_requisition' };

export class DataChangeLockError extends Error {
  constructor() {
    super('DATA_CHANGE_RECORD_NOT_LOCKED');
  }
}

/**
 * 0. every document must already be locked by this transaction (programming
 *    error otherwise), with a FOR UPDATE NOWAIT backstop so a missed lock
 *    fails at once instead of waiting out of order;
 * 1. bumps each header's live_version (bump-only UPDATE, guard first block);
 * 2. draws one data seq per change from the branch counter (upsert), held to
 *    COMMIT, so seqs become visible in commit order. The only lock in this
 *    statement that can wait is the counter's: the documents are already
 *    locked by the transaction, and NOWAIT fails instead of waiting;
 * 3. upserts every row; 4. NOTIFY data_change '<branch>'.
 * All of it is ONE statement (one round trip; live data design 8.4: + 5 ms).
 * Returns the new live_version of every document (decimal strings).
 */
export async function appendDataChanges(client: PoolClient, branchId: string, changes: DataChangeInput[]): Promise<Map<string, string>> {
  const unique = [...new Map(changes.map(c => [`${c.entityType}:${c.entityId}`, c])).values()];
  const versions = new Map<string, string>();
  if (unique.length === 0) return versions;
  for (const change of unique) {
    if (!isRecordLocked(client, change.entityType as LockedRecordType, change.entityId)) throw new DataChangeLockError();
  }
  const idsOf = (type: DataChangeType) => unique.filter(c => c.entityType === type).map(c => c.entityId).sort();
  const rows = unique.map((change, i) => ({
    ord: i + 1, entity_type: change.entityType, entity_key: change.entityId, entity_id: change.entityId,
    location_ids: change.locationIds, view_permission: change.viewPermission, fields: change.fields,
  }));
  // A named statement: planned once per connection, not on every save.
  const result = await client.query<{ id: string; live_version: string }>({
    name: 'live-data-change-writer',
    text: `WITH locked_t AS (
       SELECT id FROM ${HEADER_TABLE.TRANSFER} WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE NOWAIT
     ), bumped_t AS (
       UPDATE ${HEADER_TABLE.TRANSFER} h SET live_version = nextval('outbox_entity_seq') FROM locked_t l WHERE h.id = l.id
       RETURNING h.id, h.live_version
     ), locked_r AS (
       SELECT id FROM ${HEADER_TABLE.REQUISITION} WHERE id = ANY($2::uuid[]) ORDER BY id FOR UPDATE NOWAIT
     ), bumped_r AS (
       UPDATE ${HEADER_TABLE.REQUISITION} h SET live_version = nextval('outbox_entity_seq') FROM locked_r l WHERE h.id = l.id
       RETURNING h.id, h.live_version
     ), bumped AS (
       SELECT 'TRANSFER'::text AS entity_type, id, live_version FROM bumped_t
       UNION ALL SELECT 'REQUISITION'::text, id, live_version FROM bumped_r
     ), drawn AS (
       INSERT INTO data_change_cursor AS c (branch_id, last_seq) VALUES ($3, $4)
       ON CONFLICT (branch_id) DO UPDATE SET last_seq = c.last_seq + $4
       RETURNING last_seq
     ), written AS (
       INSERT INTO data_change AS d (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op, fields, home_node)
       SELECT $3, r.entity_type, r.entity_key, r.entity_id, r.location_ids, r.view_permission, b.live_version,
              drawn.last_seq - $4 + r.ord, 'UPSERT', r.fields || jsonb_build_object('live_version', b.live_version::text), $6
       FROM jsonb_to_recordset($5::jsonb) AS r(ord int, entity_type text, entity_key text, entity_id uuid, location_ids uuid[],
                                              view_permission text, fields jsonb)
       JOIN bumped b ON b.entity_type = r.entity_type AND b.id = r.entity_id
       CROSS JOIN drawn
       ON CONFLICT (branch_id, entity_type, entity_key) DO UPDATE SET
         location_ids = EXCLUDED.location_ids, view_permission = EXCLUDED.view_permission, live_version = EXCLUDED.live_version,
         seq = EXCLUDED.seq, op = EXCLUDED.op, fields = EXCLUDED.fields, home_node = EXCLUDED.home_node, changed_at = clock_timestamp()
       RETURNING d.entity_id, d.live_version
     )
     SELECT w.entity_id::text AS id, w.live_version::text AS live_version, pg_notify('data_change', $3) AS notified FROM written w`,
    values: [idsOf('TRANSFER'), idsOf('REQUISITION'), branchId, unique.length, JSON.stringify(rows), nodeId()],
  });
  if (result.rows.length !== unique.length) throw new Error('A changed document was not found to bump');
  for (const row of result.rows) versions.set(row.id, row.live_version);
  return versions;
}
