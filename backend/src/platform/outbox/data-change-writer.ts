import type { PoolClient } from 'pg';
import { nodeId } from '../node.js';
import { addBulkType, isBulkMode, isPairLocked, isRecordLocked, type LockedRecordType, type StockPair } from './record-locks.js';

/**
 * Live data changes (ADR-0021 D-02; design docs/engineering/live-data-events-design.md
 * 3, 4.1 – 4.3). Called once per business transaction, at its end, with every
 * document it changed and every stock pair it moved. Platform code, next to
 * the outbox writer.
 */
export type DataChangeType = 'TRANSFER' | 'REQUISITION' | 'COUNT';

/** The view permission of each type (design 5.1), also used for BULK rows. MENU: POS-1 (pos-1-contract.md 6.1). */
export const VIEW_PERMISSION: Record<DataChangeType | 'STOCK_POSITION' | 'MENU', string> = {
  TRANSFER: 'transfer.view', REQUISITION: 'requisition.view', COUNT: 'count.view', STOCK_POSITION: 'stock.view', MENU: 'menu.view',
};

export interface DataChangeInput {
  entityType: DataChangeType;
  /** The document id. */
  entityId: string;
  /** For Kitchen scope (5.2): transfer from + to, the demand's kitchen, the counted location. */
  locationIds: string[];
  /** The list API's view permission (5.1). */
  viewPermission: string;
  /** The list row, already validated by the type's strict schema (5.3); live_version is set here. */
  fields: Record<string, unknown>;
}

const HEADER_TABLE: Record<DataChangeType, string> = { TRANSFER: 'stock_transfer', REQUISITION: 'stock_requisition', COUNT: 'stock_count' };

export class DataChangeLockError extends Error {
  constructor() {
    super('DATA_CHANGE_RECORD_NOT_LOCKED');
  }
}

const bump = (alias: string, type: DataChangeType, param: number) => `locked_${alias} AS (
       SELECT id FROM ${HEADER_TABLE[type]} WHERE id = ANY($${param}::uuid[]) ORDER BY id FOR UPDATE NOWAIT
     ), bumped_${alias} AS (
       UPDATE ${HEADER_TABLE[type]} h SET live_version = nextval('outbox_entity_seq') FROM locked_${alias} l WHERE h.id = l.id
       RETURNING h.id, h.live_version
     )`;

/**
 * 0. every document and every moved stock pair must already be locked by this
 *    transaction (programming error otherwise), with backstops that fail at
 *    once instead of waiting out of order: FOR UPDATE NOWAIT on the headers,
 *    pg_try_advisory_xact_lock on the pairs (re-entrant for the holder);
 * 1. bumps each header's live_version (bump-only UPDATE, guard first block);
 * 2. builds each STOCK_POSITION from the pair's final state after all the
 *    transaction's movements (design 4.2): the balance (same sum as the
 *    balances API) and live_version = ledger_seq = the highest ledger number;
 * 3. draws one data seq per change from the branch counter (upsert), held to
 *    COMMIT, so seqs become visible in commit order. The only lock in this
 *    statement that can wait is the counter's;
 * 4. upserts every row; 5. NOTIFY data_change '<branch>'.
 * All of it is ONE named statement (one round trip; design 8.4: + 5 ms).
 * Returns the new live_version of every document (decimal strings).
 */
export async function appendDataChanges(
  client: PoolClient, branchId: string, changes: DataChangeInput[], pairs: StockPair[] = [],
): Promise<Map<string, string>> {
  const unique = [...new Map(changes.map(c => [`${c.entityType}:${c.entityId}`, c])).values()];
  const uniquePairs = [...new Map(pairs.map(p => [`${p.itemId}:${p.locationId}`, p])).values()];
  const versions = new Map<string, string>();
  if (unique.length === 0 && uniquePairs.length === 0) return versions;
  for (const change of unique) {
    if (!isRecordLocked(client, change.entityType as LockedRecordType, change.entityId)) throw new DataChangeLockError();
  }
  for (const pair of uniquePairs) {
    if (!isPairLocked(client, pair.itemId, pair.locationId)) throw new DataChangeLockError();
  }
  const idsOf = (type: DataChangeType) => unique.filter(c => c.entityType === type).map(c => c.entityId).sort();
  const rows = unique.map((change, i) => ({
    ord: i + 1, entity_type: change.entityType, entity_key: change.entityId, entity_id: change.entityId,
    location_ids: change.locationIds, view_permission: change.viewPermission, fields: change.fields,
  }));
  const total = unique.length + uniquePairs.length;
  // A named statement: planned once per connection, not on every save.
  const result = await client.query<{ entity_type: string; id: string | null; live_version: string }>({
    name: 'live-data-change-writer-v2',
    text: `WITH ${bump('t', 'TRANSFER', 1)}, ${bump('r', 'REQUISITION', 2)}, ${bump('c', 'COUNT', 9)},
     bumped AS (
       SELECT 'TRANSFER'::text AS entity_type, id, live_version FROM bumped_t
       UNION ALL SELECT 'REQUISITION'::text, id, live_version FROM bumped_r
       UNION ALL SELECT 'COUNT'::text, id, live_version FROM bumped_c
     ), pairs AS (
       SELECT p.item_id, p.location_id, pg_try_advisory_xact_lock(hashtextextended(p.item_id::text || ':' || p.location_id::text, 0)) AS held
       FROM unnest($7::uuid[], $8::uuid[]) AS p(item_id, location_id)
     ), positions AS (
       SELECT sm.item_id, sm.location_id, sum(sm.quantity_delta)::text AS quantity, COALESCE(max(sm.ledger_seq), 0) AS ledger_seq,
              row_number() OVER (ORDER BY sm.item_id, sm.location_id) AS n
       FROM pairs p JOIN stock_movement sm ON sm.item_id = p.item_id AND sm.location_id = p.location_id
       WHERE p.held
       GROUP BY sm.item_id, sm.location_id
     ), drawn AS (
       INSERT INTO data_change_cursor AS c (branch_id, last_seq) VALUES ($3, $4)
       ON CONFLICT (branch_id) DO UPDATE SET last_seq = c.last_seq + $4
       RETURNING last_seq
     ), incoming AS (
       SELECT r.entity_type, r.entity_key, r.entity_id, r.location_ids, r.view_permission, b.live_version, r.ord::bigint AS ord,
              r.fields || jsonb_build_object('live_version', b.live_version::text) AS fields
       FROM jsonb_to_recordset($5::jsonb) AS r(ord int, entity_type text, entity_key text, entity_id uuid, location_ids uuid[],
                                              view_permission text, fields jsonb)
       JOIN bumped b ON b.entity_type = r.entity_type AND b.id = r.entity_id
       UNION ALL
       SELECT 'STOCK_POSITION', p.item_id::text || ':' || p.location_id::text, NULL::uuid, ARRAY[p.location_id], 'stock.view',
              p.ledger_seq, $10::bigint + p.n,
              jsonb_build_object('item_id', p.item_id, 'location_id', p.location_id, 'quantity', p.quantity,
                                 'ledger_seq', p.ledger_seq::text, 'live_version', p.ledger_seq::text)
       FROM positions p
     ), written AS (
       INSERT INTO data_change AS d (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op, fields, home_node)
       SELECT $3, i.entity_type, i.entity_key, i.entity_id, i.location_ids, i.view_permission, i.live_version,
              drawn.last_seq - $4 + i.ord, 'UPSERT', i.fields, $6
       FROM incoming i CROSS JOIN drawn
       ON CONFLICT (branch_id, entity_type, entity_key) DO UPDATE SET
         location_ids = EXCLUDED.location_ids, view_permission = EXCLUDED.view_permission, live_version = EXCLUDED.live_version,
         seq = EXCLUDED.seq, op = EXCLUDED.op, fields = EXCLUDED.fields, home_node = EXCLUDED.home_node, changed_at = clock_timestamp()
       RETURNING d.entity_type, d.entity_id, d.live_version
     )
     SELECT w.entity_type, w.entity_id::text AS id, w.live_version::text AS live_version, pg_notify('data_change', $3) AS notified FROM written w`,
    values: [
      idsOf('TRANSFER'), idsOf('REQUISITION'), branchId, total, JSON.stringify(rows), nodeId(),
      uniquePairs.map(p => p.itemId), uniquePairs.map(p => p.locationId), idsOf('COUNT'), unique.length,
    ],
  });
  // A missing document, a pair without movements or a pair another transaction holds: refuse (rolls back).
  if (result.rows.length !== total) throw new DataChangeLockError();
  for (const row of result.rows) if (row.id !== null) versions.set(row.id, row.live_version);
  return versions;
}

/**
 * Imports (design 4.3): one BULK row per entity type the shared transaction
 * touched, drawn once from the counter at its end. Screens showing the type
 * reload their visible page; Kitchen users (no location) reload on next open.
 */
export async function appendBulkChanges(client: PoolClient, branchId: string, types: string[]): Promise<void> {
  if (types.length === 0) return;
  await client.query({
    name: 'live-data-bulk-writer',
    text: `WITH drawn AS (
       INSERT INTO data_change_cursor AS c (branch_id, last_seq) VALUES ($1, $2)
       ON CONFLICT (branch_id) DO UPDATE SET last_seq = c.last_seq + $2
       RETURNING last_seq
     ), written AS (
       INSERT INTO data_change AS d (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op, fields, home_node)
       SELECT $1, 'BULK', t.type, NULL, '{}'::uuid[], t.permission, drawn.last_seq - $2 + t.ord, drawn.last_seq - $2 + t.ord, 'BULK',
              jsonb_build_object('entity_type', t.type), $5
       FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS t(type, permission, ord) CROSS JOIN drawn
       ON CONFLICT (branch_id, entity_type, entity_key) DO UPDATE SET
         live_version = EXCLUDED.live_version, seq = EXCLUDED.seq, op = EXCLUDED.op, fields = EXCLUDED.fields,
         home_node = EXCLUDED.home_node, changed_at = clock_timestamp()
       RETURNING d.seq
     )
     SELECT count(*) AS n, pg_notify('data_change', $1) FROM written`,
    values: [branchId, types.length, types, types.map(type => VIEW_PERMISSION[type as keyof typeof VIEW_PERMISSION] ?? 'stock.view'), nodeId()],
  });
}

/**
 * POS-1 (docs/engineering/pos-1-contract.md 6.1): the selling menu's "read it
 * again" signal, one MENU row per branch (`entity_key` 'MENU', no location,
 * `menu.view`), live_version = the menu version. Called once at the end of
 * every transaction that raised the branch's menu version. ONE named
 * statement that (a) refuses unless this transaction raised that version
 * (`pos_menu_version.raised_tx`; the version row is the transaction's lock,
 * DataChangeLockError otherwise), (b) draws one data seq, (c) upserts the
 * row, (d) NOTIFY data_change. In an import (bulk mode) the type is only
 * collected and becomes one BULK row (a `data_reset` for MENU) at its end.
 */
export async function appendMenuChange(client: PoolClient, branchId: string, menuVersion: string): Promise<void> {
  if (isBulkMode(client)) {
    addBulkType(client, branchId, 'MENU');
    return;
  }
  const result = await client.query<{ seq: string }>({
    name: 'live-data-menu-writer-v1',
    text: `WITH raised AS (
       SELECT version FROM pos_menu_version WHERE branch_id = $1 AND raised_tx = pg_current_xact_id() AND version = $2::bigint
     ), drawn AS (
       INSERT INTO data_change_cursor AS c (branch_id, last_seq) SELECT $1, 1 FROM raised
       ON CONFLICT (branch_id) DO UPDATE SET last_seq = c.last_seq + 1
       RETURNING last_seq
     ), written AS (
       INSERT INTO data_change AS d (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op, fields, home_node)
       SELECT $1, 'MENU', 'MENU', NULL, '{}'::uuid[], $3, $2::bigint, drawn.last_seq, 'UPSERT',
              jsonb_build_object('menu_version', $2::text, 'live_version', $2::text), $4
       FROM drawn
       ON CONFLICT (branch_id, entity_type, entity_key) DO UPDATE SET
         location_ids = EXCLUDED.location_ids, view_permission = EXCLUDED.view_permission, live_version = EXCLUDED.live_version,
         seq = EXCLUDED.seq, op = EXCLUDED.op, fields = EXCLUDED.fields, home_node = EXCLUDED.home_node, changed_at = clock_timestamp()
       RETURNING d.seq
     )
     SELECT w.seq::text AS seq, pg_notify('data_change', $1) AS notified FROM written w`,
    values: [branchId, menuVersion, VIEW_PERMISSION.MENU, nodeId()],
  });
  if (result.rows.length !== 1) throw new DataChangeLockError();
}

/** POS-2 (pos-2-contract.md 9.1): the POS types and their view permissions (also CHECKed in the database); POS-4 (11.2) POS_RIDER. */
export const POS_VIEW_PERMISSION = { POS_ORDER: 'pos.order.view', KDS_TICKET: 'kds.ticket.view', POS_RIDER: 'pos.rider.view', KDS_SPARE: 'kds.ticket.view' } as const;

/** One POS row to publish: the record id and its strict live fields (without live_version, set here). */
export interface PosChangeInput { id: string; fields: Record<string, unknown> }

/**
 * POS-2 (pos-2-contract.md 9.3): called once at the end of every transaction
 * that changes an order or a ticket (create, add items, Ready, take back,
 * Done), after its writes. ONE named statement, the pattern of
 * appendDataChanges: refuses records the transaction has not locked or
 * inserted (DataChangeLockError), bumps live_version (FOR UPDATE NOWAIT
 * backstop), draws the seqs from the branch counter, upserts the rows and
 * NOTIFY data_change '<branch>'. A KDS_TICKET row's department is taken in
 * SQL from kds_ticket (the bump returns it), never from a JS argument
 * (security review MINOR 4); the upsert never changes a key's department.
 * Returns the new live_version of every record (decimal strings).
 * POS-4 (pos-4-contract.md 11.2): `riders` (POS_RIDER rows, a third locked /
 * bumped CTE on pos_rider), written after the rider is locked.
 */
export async function appendPosChanges(
  client: PoolClient, branchId: string,
  changes: { orders: PosChangeInput[]; tickets: PosChangeInput[]; riders?: PosChangeInput[]; spares?: PosChangeInput[] },
): Promise<Map<string, string>> {
  const orders = [...new Map(changes.orders.map(c => [c.id, c])).values()];
  const tickets = [...new Map(changes.tickets.map(c => [c.id, c])).values()];
  const riders = [...new Map((changes.riders ?? []).map(c => [c.id, c])).values()];
  const spares = [...new Map((changes.spares ?? []).map(c => [c.id, c])).values()];
  const versions = new Map<string, string>();
  if (orders.length === 0 && tickets.length === 0 && riders.length === 0 && spares.length === 0) return versions;
  for (const order of orders) if (!isRecordLocked(client, 'POS_ORDER', order.id)) throw new DataChangeLockError();
  for (const ticket of tickets) if (!isRecordLocked(client, 'KDS_TICKET', ticket.id)) throw new DataChangeLockError();
  for (const rider of riders) if (!isRecordLocked(client, 'POS_RIDER', rider.id)) throw new DataChangeLockError();
  for (const spare of spares) if (!isRecordLocked(client, 'KDS_SPARE', spare.id)) throw new DataChangeLockError();
  const rows = [
    ...orders.map((change, i) => ({ ord: i + 1, entity_type: 'POS_ORDER', entity_id: change.id, view_permission: POS_VIEW_PERMISSION.POS_ORDER, fields: change.fields })),
    ...tickets.map((change, i) => ({
      ord: orders.length + i + 1, entity_type: 'KDS_TICKET', entity_id: change.id, view_permission: POS_VIEW_PERMISSION.KDS_TICKET, fields: change.fields,
    })),
    ...riders.map((change, i) => ({
      ord: orders.length + tickets.length + i + 1, entity_type: 'POS_RIDER', entity_id: change.id, view_permission: POS_VIEW_PERMISSION.POS_RIDER,
      fields: change.fields,
    })),
    ...spares.map((change, i) => ({
      ord: orders.length + tickets.length + riders.length + i + 1, entity_type: 'KDS_SPARE', entity_id: change.id,
      view_permission: POS_VIEW_PERMISSION.KDS_SPARE, fields: change.fields,
    })),
  ];
  const total = rows.length;
  const result = await client.query<{ entity_type: string; id: string; live_version: string }>({
    name: 'live-data-pos-writer-v3',
    text: `WITH locked_o AS (
       SELECT id FROM pos_order WHERE id = ANY($1::uuid[]) AND branch_id = $3 ORDER BY id FOR UPDATE NOWAIT
     ), bumped_o AS (
       UPDATE pos_order h SET live_version = nextval('outbox_entity_seq') FROM locked_o l WHERE h.id = l.id
       RETURNING h.id, h.live_version, NULL::uuid AS department_id
     ), locked_k AS (
       SELECT id FROM kds_ticket WHERE id = ANY($2::uuid[]) AND branch_id = $3 ORDER BY id FOR UPDATE NOWAIT
     ), bumped_k AS (
       UPDATE kds_ticket h SET live_version = nextval('outbox_entity_seq') FROM locked_k l WHERE h.id = l.id
       RETURNING h.id, h.live_version, h.department_id
     ), locked_r AS (
       SELECT id FROM pos_rider WHERE id = ANY($7::uuid[]) AND branch_id = $3 ORDER BY id FOR UPDATE NOWAIT
     ), bumped_r AS (
       UPDATE pos_rider h SET live_version = nextval('outbox_entity_seq') FROM locked_r l WHERE h.id = l.id
       RETURNING h.id, h.live_version, NULL::uuid AS department_id
     ), locked_s AS (
       -- POS-5 (pos-5-contract.md 10.4): a spare has no live_version column; its version is drawn from the
       -- same sequence, its department read here from pos_spare (never from a JS argument).
       SELECT id, department_id FROM pos_spare WHERE id = ANY($8::uuid[]) AND branch_id = $3 ORDER BY id FOR UPDATE NOWAIT
     ), bumped_s AS (
       SELECT id, nextval('outbox_entity_seq') AS live_version, department_id FROM locked_s
     ), bumped AS (
       SELECT 'POS_ORDER'::text AS entity_type, id, live_version, department_id FROM bumped_o
       UNION ALL SELECT 'KDS_TICKET'::text, id, live_version, department_id FROM bumped_k
       UNION ALL SELECT 'POS_RIDER'::text, id, live_version, department_id FROM bumped_r
       UNION ALL SELECT 'KDS_SPARE'::text, id, live_version, department_id FROM bumped_s
     ), drawn AS (
       INSERT INTO data_change_cursor AS c (branch_id, last_seq) VALUES ($3, $4)
       ON CONFLICT (branch_id) DO UPDATE SET last_seq = c.last_seq + $4
       RETURNING last_seq
     ), incoming AS (
       SELECT r.entity_type, r.entity_id, r.view_permission, b.live_version, b.department_id, r.ord::bigint AS ord,
              r.fields || jsonb_build_object('live_version', b.live_version::text) AS fields
       FROM jsonb_to_recordset($5::jsonb) AS r(ord int, entity_type text, entity_id uuid, view_permission text, fields jsonb)
       JOIN bumped b ON b.entity_type = r.entity_type AND b.id = r.entity_id
     ), written AS (
       INSERT INTO data_change AS d (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op,
                                     fields, home_node, department_id)
       SELECT $3, i.entity_type, i.entity_id::text, i.entity_id, '{}'::uuid[], i.view_permission, i.live_version,
              drawn.last_seq - $4 + i.ord, 'UPSERT', i.fields, $6, i.department_id
       FROM incoming i CROSS JOIN drawn
       ON CONFLICT (branch_id, entity_type, entity_key) DO UPDATE SET
         location_ids = EXCLUDED.location_ids, view_permission = EXCLUDED.view_permission, live_version = EXCLUDED.live_version,
         seq = EXCLUDED.seq, op = EXCLUDED.op, fields = EXCLUDED.fields, home_node = EXCLUDED.home_node, changed_at = clock_timestamp()
       RETURNING d.entity_type, d.entity_id, d.live_version
     )
     SELECT w.entity_type, w.entity_id::text AS id, w.live_version::text AS live_version, pg_notify('data_change', $3) AS notified FROM written w`,
    values: [orders.map(o => o.id).sort(), tickets.map(t => t.id).sort(), branchId, total, JSON.stringify(rows), nodeId(), riders.map(r => r.id).sort(),
      spares.map(s => s.id).sort()],
  });
  // A record that is missing, of another branch or held by another transaction: refuse (rolls back).
  if (result.rows.length !== total) throw new DataChangeLockError();
  for (const row of result.rows) versions.set(row.id, row.live_version);
  return versions;
}

/**
 * PUR-1 (pur-1-contract.md 10.1): the user-scoped purchaser types and their view permissions (also CHECKed in the database).
 * PUR-2 (pur-2-contract.md 10.1): PURCHASER_ACCOUNT (user-scoped: the account holder) and PURCHASER_MATCH (branch-wide).
 */
export const PURCHASER_VIEW_PERMISSION = {
  PURCHASER_PO: 'purchaser.po.view', PURCHASER_PURCHASE: 'purchaser.purchase.view_all',
  PURCHASER_ACCOUNT: 'purchaser.account.view_all', PURCHASER_MATCH: 'purchaser.match.view',
} as const;

/** One PURCHASER_PO row: the PO, the user it is scoped to and its strict fields (without live_version, set here). */
export interface PurchaserOrderChangeInput { poId: string; userId: string; fields: Record<string, unknown> }
/** One PURCHASER_PURCHASE row: the purchase and its strict fields; its user is taken in SQL from the purchase. */
export interface PurchaserPurchaseChangeInput { id: string; fields: Record<string, unknown> }
/** PUR-2: one PURCHASER_ACCOUNT row: the account (its purchaser's user id) and its strict fields; the user is taken in SQL. */
export interface PurchaserAccountChangeInput { purchaserId: string; fields: Record<string, unknown> }
/** PUR-2: one PURCHASER_MATCH row: the reviewed PO line and its strict fields; live_version = the line's review count. */
export interface PurchaserMatchChangeInput { poLineId: string; fields: Record<string, unknown> }

/**
 * PUR-1 (pur-1-contract.md 10.3): written ONLY by flushPendingLiveChanges,
 * right before COMMIT, from the rows the transaction queued with
 * queuePurchaserChange, so the seqs are drawn after every other write of the
 * transaction (review MINOR-6). ONE named statement in the pattern of
 * appendPosChanges: refuses records the transaction has not marked locked
 * (PURCHASE_ORDER, PURCHASER_PURCHASE, PURCHASER_ACCOUNT, PURCHASER_MATCH;
 * DataChangeLockError), bumps purchase_order.live_version /
 * purchaser_purchase.live_version / purchaser_account.live_version (FOR
 * UPDATE NOWAIT backstop), takes each purchase's and account's user from its
 * row in SQL (never from JS), draws the seqs, upserts (an upsert never
 * changes a key's user) and NOTIFY data_change. PUR-2 (10.3): a
 * PURCHASER_MATCH row's live_version is the number of reviews of its line
 * (append-only, so it only grows), read under the line's advisory lock. The
 * database guards (platform_guard_data_change_user, purchaser_guard_data_change_pur2)
 * are the backstop for the field allowlists. A PO's rows for several users share one bump.
 */
export async function appendPurchaserChanges(
  client: PoolClient, branchId: string, changes: {
    orders: PurchaserOrderChangeInput[]; purchases: PurchaserPurchaseChangeInput[];
    accounts?: PurchaserAccountChangeInput[]; matches?: PurchaserMatchChangeInput[];
  },
): Promise<void> {
  const orders = [...new Map(changes.orders.map(c => [`${c.poId}:${c.userId}`, c])).values()];
  const purchases = [...new Map(changes.purchases.map(c => [c.id, c])).values()];
  const accounts = [...new Map((changes.accounts ?? []).map(c => [c.purchaserId, c])).values()];
  const matches = [...new Map((changes.matches ?? []).map(c => [c.poLineId, c])).values()];
  if (orders.length === 0 && purchases.length === 0 && accounts.length === 0 && matches.length === 0) return;
  for (const order of orders) if (!isRecordLocked(client, 'PURCHASE_ORDER', order.poId)) throw new DataChangeLockError();
  for (const purchase of purchases) if (!isRecordLocked(client, 'PURCHASER_PURCHASE', purchase.id)) throw new DataChangeLockError();
  for (const account of accounts) if (!isRecordLocked(client, 'PURCHASER_ACCOUNT', account.purchaserId)) throw new DataChangeLockError();
  for (const match of matches) if (!isRecordLocked(client, 'PURCHASER_MATCH', match.poLineId)) throw new DataChangeLockError();
  const rows = [
    ...orders.map(change => ({
      entity_type: 'PURCHASER_PO', entity_id: change.poId, user_id: change.userId,
      view_permission: PURCHASER_VIEW_PERMISSION.PURCHASER_PO, fields: change.fields,
    })),
    ...purchases.map(change => ({
      entity_type: 'PURCHASER_PURCHASE', entity_id: change.id, user_id: null,
      view_permission: PURCHASER_VIEW_PERMISSION.PURCHASER_PURCHASE, fields: change.fields,
    })),
    ...accounts.map(change => ({
      entity_type: 'PURCHASER_ACCOUNT', entity_id: change.purchaserId, user_id: null,
      view_permission: PURCHASER_VIEW_PERMISSION.PURCHASER_ACCOUNT, fields: change.fields,
    })),
    ...matches.map(change => ({
      entity_type: 'PURCHASER_MATCH', entity_id: change.poLineId, user_id: null,
      view_permission: PURCHASER_VIEW_PERMISSION.PURCHASER_MATCH, fields: change.fields,
    })),
  ].map((row, i) => ({ ord: i + 1, ...row }));
  const total = rows.length;
  const result = await client.query<{ entity_type: string; id: string }>({
    name: 'live-data-purchaser-writer-v2',
    text: `WITH locked_o AS (
       SELECT id FROM purchase_order WHERE id = ANY($1::uuid[]) AND branch_id = $3 ORDER BY id FOR UPDATE NOWAIT
     ), bumped_o AS (
       UPDATE purchase_order h SET live_version = nextval('outbox_entity_seq') FROM locked_o l WHERE h.id = l.id
       RETURNING h.id, h.live_version, NULL::uuid AS user_id
     ), locked_p AS (
       SELECT id FROM purchaser_purchase WHERE id = ANY($2::uuid[]) AND branch_id = $3 ORDER BY id FOR UPDATE NOWAIT
     ), bumped_p AS (
       UPDATE purchaser_purchase h SET live_version = nextval('outbox_entity_seq') FROM locked_p l WHERE h.id = l.id
       RETURNING h.id, h.live_version, h.purchaser_id AS user_id
     ), locked_a AS (
       SELECT purchaser_id FROM purchaser_account WHERE purchaser_id = ANY($7::uuid[]) AND branch_id = $3 ORDER BY purchaser_id FOR UPDATE NOWAIT
     ), bumped_a AS (
       UPDATE purchaser_account h SET live_version = nextval('outbox_entity_seq') FROM locked_a l WHERE h.purchaser_id = l.purchaser_id
       RETURNING h.purchaser_id AS id, h.live_version, h.purchaser_id AS user_id
     ), counted_m AS (
       SELECT m.id, (SELECT count(*) FROM purchaser_match_review r WHERE r.purchase_order_line_id = m.id AND r.branch_id = $3) AS live_version,
              NULL::uuid AS user_id
       FROM unnest($8::uuid[]) AS m(id)
     ), bumped AS (
       SELECT 'PURCHASER_PO'::text AS entity_type, id, live_version, user_id FROM bumped_o
       UNION ALL SELECT 'PURCHASER_PURCHASE'::text, id, live_version, user_id FROM bumped_p
       UNION ALL SELECT 'PURCHASER_ACCOUNT'::text, id, live_version, user_id FROM bumped_a
       UNION ALL SELECT 'PURCHASER_MATCH'::text, id, live_version, user_id FROM counted_m WHERE live_version > 0
     ), drawn AS (
       INSERT INTO data_change_cursor AS c (branch_id, last_seq) VALUES ($3, $4)
       ON CONFLICT (branch_id) DO UPDATE SET last_seq = c.last_seq + $4
       RETURNING last_seq
     ), incoming AS (
       SELECT r.entity_type, r.entity_id, r.view_permission, b.live_version, r.ord::bigint AS ord,
              COALESCE(b.user_id, r.user_id) AS user_id,
              CASE WHEN r.entity_type = 'PURCHASER_PO' THEN r.entity_id::text || ':' || r.user_id::text ELSE r.entity_id::text END AS entity_key,
              r.fields || jsonb_build_object('live_version', b.live_version::text) AS fields
       FROM jsonb_to_recordset($5::jsonb) AS r(ord int, entity_type text, entity_id uuid, user_id uuid, view_permission text, fields jsonb)
       JOIN bumped b ON b.entity_type = r.entity_type AND b.id = r.entity_id
     ), written AS (
       INSERT INTO data_change AS d (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op,
                                     fields, home_node, user_id)
       SELECT $3, i.entity_type, i.entity_key, i.entity_id, '{}'::uuid[], i.view_permission, i.live_version,
              drawn.last_seq - $4 + i.ord, 'UPSERT', i.fields, $6, i.user_id
       FROM incoming i CROSS JOIN drawn
       ON CONFLICT (branch_id, entity_type, entity_key) DO UPDATE SET
         location_ids = EXCLUDED.location_ids, view_permission = EXCLUDED.view_permission, live_version = EXCLUDED.live_version,
         seq = EXCLUDED.seq, op = EXCLUDED.op, fields = EXCLUDED.fields, home_node = EXCLUDED.home_node, changed_at = clock_timestamp()
       RETURNING d.entity_type, d.entity_id
     )
     SELECT w.entity_type, w.entity_id::text AS id, pg_notify('data_change', $3) AS notified FROM written w`,
    values: [[...new Set(orders.map(o => o.poId))].sort(), purchases.map(p => p.id).sort(), branchId, total, JSON.stringify(rows), nodeId(),
      accounts.map(a => a.purchaserId).sort(), matches.map(m => m.poLineId).sort()],
  });
  // A record that is missing, of another branch or held by another transaction: refuse (rolls back).
  if (result.rows.length !== total) throw new DataChangeLockError();
}
