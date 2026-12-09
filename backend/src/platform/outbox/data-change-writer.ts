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
 * 2. draws one data seq per change from the branch counter — the last lock
 *    that can wait, held to COMMIT, so seqs become visible in commit order;
 * 3. upserts every row in one statement; 4. NOTIFY data_change '<branch>'.
 * Returns the new live_version of every document (decimal strings).
 */
export async function appendDataChanges(client: PoolClient, branchId: string, changes: DataChangeInput[]): Promise<Map<string, string>> {
  const unique = [...new Map(changes.map(c => [`${c.entityType}:${c.entityId}`, c])).values()];
  const versions = new Map<string, string>();
  if (unique.length === 0) return versions;
  for (const change of unique) {
    if (!isRecordLocked(client, change.entityType as LockedRecordType, change.entityId)) throw new DataChangeLockError();
  }
  for (const type of Object.keys(HEADER_TABLE) as DataChangeType[]) {
    const ids = unique.filter(c => c.entityType === type).map(c => c.entityId).sort();
    if (ids.length === 0) continue;
    const table = HEADER_TABLE[type];
    await client.query(`SELECT id FROM ${table} WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE NOWAIT`, [ids]);
    const bumped = await client.query<{ id: string; live_version: string }>(
      `UPDATE ${table} SET live_version = nextval('outbox_entity_seq') WHERE id = ANY($1::uuid[]) RETURNING id, live_version::text AS live_version`,
      [ids],
    );
    for (const row of bumped.rows) versions.set(row.id, row.live_version);
  }
  await client.query('INSERT INTO data_change_cursor (branch_id) VALUES ($1) ON CONFLICT (branch_id) DO NOTHING', [branchId]);
  const drawn = await client.query<{ last_seq: string }>(
    'UPDATE data_change_cursor SET last_seq = last_seq + $2 WHERE branch_id = $1 RETURNING last_seq', [branchId, unique.length],
  );
  const first = Number(drawn.rows[0]!.last_seq) - unique.length + 1;
  const rows = unique.map((change, i) => {
    const version = versions.get(change.entityId);
    if (version === undefined) throw new Error('A changed document was not found to bump');
    return {
      entity_type: change.entityType, entity_key: change.entityId, entity_id: change.entityId, location_ids: change.locationIds,
      view_permission: change.viewPermission, live_version: version, seq: first + i,
      fields: { ...change.fields, live_version: version },
    };
  });
  await client.query(
    `INSERT INTO data_change (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op, fields, home_node)
     SELECT $1, r.entity_type, r.entity_key, r.entity_id, r.location_ids, r.view_permission, r.live_version, r.seq, 'UPSERT', r.fields, $3
     FROM jsonb_to_recordset($2::jsonb) AS r(entity_type text, entity_key text, entity_id uuid, location_ids uuid[], view_permission text,
                                            live_version bigint, seq bigint, fields jsonb)
     ON CONFLICT (branch_id, entity_type, entity_key) DO UPDATE SET
       location_ids = EXCLUDED.location_ids, view_permission = EXCLUDED.view_permission, live_version = EXCLUDED.live_version,
       seq = EXCLUDED.seq, op = EXCLUDED.op, fields = EXCLUDED.fields, home_node = EXCLUDED.home_node, changed_at = clock_timestamp()`,
    [branchId, JSON.stringify(rows), nodeId()],
  );
  await client.query("SELECT pg_notify('data_change', $1)", [branchId]);
  return versions;
}
