import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { isBulkMode, takeTouchedPairs, type TouchedPair } from '../../platform/outbox/record-locks.js';
import {
  levelsInOrder, levelStatusSql, suggestedQtySql, type ItemKitchenLevel, type KitchenLevelInput,
} from '../domain/item-levels.js';
import { STOCK_AT_CTE } from './item-cost.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { emitBelowAlert } from './outbox-events.js';

/**
 * Mahir slice 6.9, levels per kitchen (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 3, 4, 4a): the
 * kitchen's stock (one expression for the report, the item answer, the silent update and the alert check), the levels
 * beside the item levels of 4.1, the write of the item PATCH, and the kitchen "stock low" check before COMMIT.
 */
type Db = Pick<PoolClient, 'query'>;

/** Every KITCHEN and every FREEZER under one, with its kitchen: location_id, kitchen_id. `branch` is a SQL expression. */
export function kitchenPlacesSql(branch: string): string {
  return `SELECT l.id AS location_id, CASE WHEN l.location_type = 'KITCHEN' THEN l.id ELSE l.parent_id END AS kitchen_id
    FROM stock_location l LEFT JOIN stock_location p ON p.id = l.parent_id
    WHERE l.branch_id = ${branch} AND (l.location_type = 'KITCHEN' OR (l.location_type = 'FREEZER' AND p.location_type = 'KITCHEN'))`;
}

/**
 * The stock of a kitchen (D-1), the single definition: the kitchen, plus its freezers, plus goods on their way between
 * two of these (status SENT, sent quantity). One row per item and kitchen that has any of it: item_id, kitchen_id, stock,
 * ledger_seq (the highest of its ledger entries). Expects a CTE `kitchen_place` (location_id, kitchen_id: all places of
 * each kitchen wanted). `placeStock`: a query with item_id, location_id, quantity, ledger_seq of the ledger at those
 * places; `items`: a query with the item ids.
 */
function kitchenStockSql(placeStock: string, items: string): string {
  return `SELECT s.item_id, kp.kitchen_id, sum(s.quantity) AS stock, max(s.ledger_seq) AS ledger_seq
    FROM (
      ${placeStock}
      UNION ALL
      SELECT tl.item_id, t.to_location_id, tl.sent_quantity, NULL::bigint
      FROM stock_transfer t
      JOIN kitchen_place f ON f.location_id = t.from_location_id
      JOIN kitchen_place d ON d.location_id = t.to_location_id AND d.kitchen_id = f.kitchen_id
      JOIN stock_transfer_line tl ON tl.stock_transfer_id = t.id
      WHERE t.status = 'SENT' AND tl.item_id IN (${items})
    ) s JOIN kitchen_place kp ON kp.location_id = s.location_id
    GROUP BY s.item_id, kp.kitchen_id`;
}

/**
 * The kitchen levels CTEs, beside itemLevelsCtes (one ledger scan, `stock_at`, serves both). Expects the CTEs `base` (id)
 * and `stock_at`. `kitchens`: a SQL uuid[] parameter that narrows the kitchens, NULL = all. Adds `kitchen_levels`, one
 * row per base item and active kitchen: item_id, kitchen_id, kitchen_name, stock (NULL = never had an entry there),
 * alert_qty, reorder_qty, max_qty, status (D-2), suggested_qty (D-3). Numbers are numeric; callers cast to text.
 */
export function kitchenLevelsCtes(branch: string, kitchens: string): string {
  return `kitchen AS (
    SELECT l.id, l.name FROM stock_location l
    WHERE l.branch_id = ${branch} AND l.location_type = 'KITCHEN' AND l.active AND (${kitchens}::uuid[] IS NULL OR l.id = ANY(${kitchens}::uuid[]))
  ),
  kitchen_place AS (SELECT kp.location_id, kp.kitchen_id FROM (${kitchenPlacesSql(branch)}) kp WHERE kp.kitchen_id IN (SELECT id FROM kitchen)),
  kitchen_stock AS (${kitchenStockSql('SELECT sa.item_id, sa.location_id, sa.quantity, NULL::bigint AS ledger_seq FROM stock_at sa', 'SELECT id FROM base')}),
  kitchen_raw AS (
    SELECT b.id AS item_id, k.id AS kitchen_id, k.name AS kitchen_name, round(ks.stock, 6) AS stock, kl.alert_qty, kl.reorder_qty, kl.max_qty
    FROM base b CROSS JOIN kitchen k
    LEFT JOIN kitchen_stock ks ON ks.item_id = b.id AND ks.kitchen_id = k.id
    LEFT JOIN item_kitchen_level kl ON kl.item_id = b.id AND kl.location_id = k.id
  ),
  kitchen_status AS (
    SELECT r.*, ${levelStatusSql('COALESCE(r.stock, 0)', 'r.alert_qty', 'r.reorder_qty', 'r.max_qty')} AS status FROM kitchen_raw r
  ),
  kitchen_levels AS (
    SELECT s.*, ${suggestedQtySql('s.status', 'COALESCE(s.stock, 0)', 's.reorder_qty', 's.max_qty')} AS suggested_qty FROM kitchen_status s
  )`;
}

/** `kitchen_levels` of the item answer (5): every active kitchen the caller may see, by name. */
export async function readKitchenLevels(db: Db, itemId: string, auth: AuthContext): Promise<ItemKitchenLevel[]> {
  const scope = await allowedLocationIds(db as Pool, auth);
  const result = await db.query<ItemKitchenLevel>(
    `WITH base AS (SELECT im.id FROM item_master im WHERE im.id = $2 AND im.branch_id = $1),
     ${STOCK_AT_CTE},
     ${kitchenLevelsCtes('$1', '$3')}
     SELECT kitchen_id::text AS location_id, kitchen_name AS location_name, stock::text AS stock, alert_qty::text AS alert_qty,
            reorder_qty::text AS reorder_qty, max_qty::text AS max_qty, status, suggested_qty::text AS suggested_qty
     FROM kitchen_levels ORDER BY kitchen_name, kitchen_id`,
    [auth.branchId, itemId, scope],
  );
  return result.rows;
}

/** The levels of an item as its audit keeps them: every kitchen with a level, by name (3 "Audit"). */
export interface KitchenLevelAudit { location_id: string; location_name: string; alert_qty: string | null; reorder_qty: string | null; max_qty: string | null }

async function auditLevels(client: Db, itemId: string): Promise<KitchenLevelAudit[]> {
  return (await client.query<KitchenLevelAudit>(
    `SELECT kl.location_id::text AS location_id, l.name AS location_name, kl.alert_qty::text AS alert_qty, kl.reorder_qty::text AS reorder_qty,
            kl.max_qty::text AS max_qty
     FROM item_kitchen_level kl JOIN stock_location l ON l.id = kl.location_id
     WHERE kl.item_id = $1 AND (kl.alert_qty IS NOT NULL OR kl.reorder_qty IS NOT NULL OR kl.max_qty IS NOT NULL)
     ORDER BY l.name, l.id`,
    [itemId],
  )).rows;
}

const maxTooLow = (details?: { location_id: string; location_name: string }) => new AppError(400, 'INVALID_ITEM_LEVELS',
  `The max quantity${details ? ` at ${details.location_name}` : ''} must not be below the reorder or the alert quantity`, details);

/** The database's own refusal of max below reorder or alert (a difference beyond what the service's check sees). */
export function kitchenLevelError(constraint: unknown): AppError | null {
  return constraint === 'item_kitchen_level_order' ? maxTooLow() : null;
}

/**
 * Writes the kitchen levels of an item PATCH, inside the item's transaction and under its FOR UPDATE lock (3
 * "Concurrency"): the named kitchens FOR SHARE in id order (404 / 400 / 409 before any write), then the upserts, then the
 * alert state, silently: below = alert set and stock below it, from the ledger (no movement of the item can be open: it
 * would hold the item row). Kitchens not named stay. Returns the levels before and after, for the item's audit row.
 */
export async function writeKitchenLevels(
  client: PoolClient, auth: AuthContext, itemId: string, levels: readonly KitchenLevelInput[],
): Promise<{ before: KitchenLevelAudit[]; after: KitchenLevelAudit[] }> {
  const ids = levels.map(level => level.location_id);
  const scope = await allowedLocationIds(client, auth);
  const locations = new Map((await client.query<{ id: string; name: string; location_type: string; active: boolean }>(
    'SELECT id::text AS id, name, location_type, active FROM stock_location WHERE id = ANY($1::uuid[]) AND branch_id = $2 ORDER BY id FOR SHARE',
    [ids, auth.branchId],
  )).rows.map(row => [row.id, row]));
  if (ids.some(id => !locations.has(id) || (scope !== null && !scope.includes(id)))) {
    throw new AppError(404, 'LOCATION_NOT_FOUND', 'Stock location not found');
  }
  for (const id of ids) {
    const { name, location_type: type, active } = locations.get(id)!;
    const details = { location_id: id, location_name: name };
    if (type !== 'KITCHEN') throw new AppError(400, 'INVALID_LEVEL_LOCATION', `${name} is not a kitchen; only a kitchen has its own levels`, details);
    if (!active) throw new AppError(409, 'LOCATION_INACTIVE', `${name} is switched off; its levels cannot be changed`, details);
  }
  for (const level of levels) {
    if (!levelsInOrder(level)) throw maxTooLow({ location_id: level.location_id, location_name: locations.get(level.location_id)!.name });
  }
  const before = await auditLevels(client, itemId);
  await client.query(
    `INSERT INTO item_kitchen_level (item_id, location_id, branch_id, alert_qty, reorder_qty, max_qty)
     SELECT $1, v.location_id, $2, v.alert_qty, v.reorder_qty, v.max_qty
     FROM unnest($3::uuid[], $4::numeric[], $5::numeric[], $6::numeric[]) AS v(location_id, alert_qty, reorder_qty, max_qty)
     ORDER BY v.location_id
     ON CONFLICT (item_id, location_id) DO UPDATE SET alert_qty = EXCLUDED.alert_qty, reorder_qty = EXCLUDED.reorder_qty, max_qty = EXCLUDED.max_qty,
       below_alert = item_kitchen_level.below_alert AND EXCLUDED.alert_qty IS NOT NULL, updated_at = clock_timestamp()`,
    [itemId, auth.branchId, ids, levels.map(level => level.alert_qty), levels.map(level => level.reorder_qty), levels.map(level => level.max_qty)],
  );
  await client.query(
    `WITH kitchen_place AS (SELECT kp.location_id, kp.kitchen_id FROM (${kitchenPlacesSql('$2')}) kp WHERE kp.kitchen_id = ANY($3::uuid[])),
     kitchen_stock AS (${kitchenStockSql(`SELECT $1::uuid AS item_id, kp.location_id, l.quantity, l.ledger_seq
       FROM kitchen_place kp CROSS JOIN LATERAL (${ledgerAtSql('$1', 'kp.location_id')}) l`, 'SELECT $1::uuid')}),
     state AS (
       SELECT kl.location_id, kl.alert_qty IS NOT NULL AND COALESCE(ks.stock, 0) < kl.alert_qty AS below
       FROM item_kitchen_level kl LEFT JOIN kitchen_stock ks ON ks.kitchen_id = kl.location_id
       WHERE kl.item_id = $1 AND kl.location_id = ANY($3::uuid[])
     )
     UPDATE item_kitchen_level kl SET below_alert = state.below FROM state
     WHERE kl.item_id = $1 AND kl.location_id = state.location_id AND kl.below_alert <> state.below`,
    [itemId, auth.branchId, ids],
  );
  return { before, after: await auditLevels(client, itemId) };
}

/** The ledger of one item at ONE place, summed (never `= ANY(...)`: that read every entry of the item, contract 4a). */
function ledgerAtSql(item: string, location: string): string {
  return `SELECT sum(sm.quantity_delta) AS quantity, max(sm.ledger_seq) AS ledger_seq
    FROM stock_movement sm WHERE sm.item_id = ${item} AND sm.location_id = ${location}`;
}

/**
 * The check of one branch in one statement: touched pairs -> their kitchen -> its row with an alert level (primary key;
 * an item without one ends here) -> the stock now -> the rows whose state changes. $4 = false in an import: the pairs
 * this transaction moved are then summed from the ledger too. Otherwise the live writer has just stored their exact
 * balance and ledger_seq in data_change (STOCK_POSITION), read here by its key; it is never read for a pair this
 * transaction did not write. `inactive` crossings change the state only (D-6).
 */
const CHECK_SQL = `WITH touched AS (
    SELECT t.item_id, t.location_id, t.moved AND $4::boolean AS written
    FROM unnest($1::uuid[], $2::uuid[], $3::boolean[]) AS t(item_id, location_id, moved)
  ), watched AS (
    SELECT DISTINCT kl.item_id, kl.location_id AS kitchen_id, kl.alert_qty, kl.below_alert
    FROM touched t JOIN stock_location l ON l.id = t.location_id
    JOIN item_kitchen_level kl ON kl.item_id = t.item_id AND kl.location_id = CASE WHEN l.location_type = 'KITCHEN' THEN l.id ELSE l.parent_id END
    WHERE kl.alert_qty IS NOT NULL AND kl.branch_id = $5
  ), kitchen_place AS (
    SELECT p.id AS location_id, k.kitchen_id FROM (SELECT DISTINCT kitchen_id FROM watched) k
    JOIN stock_location p ON p.id = k.kitchen_id OR (p.parent_id = k.kitchen_id AND p.location_type = 'FREEZER')
  ), kitchen_stock AS (${kitchenStockSql(`SELECT w.item_id, kp.location_id, now_at.quantity, now_at.ledger_seq
      FROM watched w JOIN kitchen_place kp ON kp.kitchen_id = w.kitchen_id
      LEFT JOIN touched t ON t.item_id = w.item_id AND t.location_id = kp.location_id AND t.written
      CROSS JOIN LATERAL (
        SELECT (dc.fields ->> 'quantity')::numeric AS quantity, (dc.fields ->> 'ledger_seq')::bigint AS ledger_seq FROM data_change dc
        WHERE t.written AND dc.branch_id = $5 AND dc.entity_type = 'STOCK_POSITION' AND dc.entity_key = w.item_id::text || ':' || kp.location_id::text
        UNION ALL
        SELECT s.quantity, s.ledger_seq FROM (${ledgerAtSql('w.item_id', 'kp.location_id')} AND t.written IS NULL) s
      ) now_at`, 'SELECT item_id FROM watched')}
  ), changed AS (
    UPDATE item_kitchen_level kl SET below_alert = NOT kl.below_alert
    FROM watched w LEFT JOIN kitchen_stock ks ON ks.item_id = w.item_id AND ks.kitchen_id = w.kitchen_id
    WHERE kl.item_id = w.item_id AND kl.location_id = w.kitchen_id AND w.below_alert <> (COALESCE(ks.stock, 0) < w.alert_qty)
    RETURNING kl.item_id, kl.location_id AS kitchen_id, kl.below_alert, COALESCE(ks.ledger_seq, 0) AS ledger_seq
  )
  SELECT c.item_id::text AS item_id, im.item_code, im.item_name, c.kitchen_id::text AS kitchen_id, k.name AS kitchen_name, c.ledger_seq::text AS ledger_seq
  FROM changed c JOIN item_master im ON im.id = c.item_id JOIN stock_location k ON k.id = c.kitchen_id
  WHERE c.below_alert AND im.active AND k.active ORDER BY c.item_id, c.kitchen_id`;

interface Crossing { item_id: string; item_code: string; item_name: string; kitchen_id: string; kitchen_name: string; ledger_seq: string }

/**
 * The kitchen "stock low" check (4a), called by withTransaction after flushPendingLiveChanges and right before COMMIT.
 * It must stay after the flush: every movement then holds the branch's data_change_cursor to COMMIT, so two of them are
 * never here together (no wait for each other's level rows, and each sees every earlier commit: one message per
 * crossing); the other writer of these rows, the item PATCH, is kept out by the item row lock. No touched pair: no query.
 */
export async function applyKitchenLevelAlerts(client: Db & object): Promise<void> {
  const touched = takeTouchedPairs(client);
  if (touched.length === 0) return;
  const bulk = isBulkMode(client);
  const byBranch = new Map<string, TouchedPair[]>();
  for (const pair of touched) byBranch.set(pair.branchId, [...(byBranch.get(pair.branchId) ?? []), pair]);
  for (const [branchId, pairs] of [...byBranch].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const crossings = await client.query<Crossing>({
      name: 'kitchen-level-alerts-v1', text: CHECK_SQL,
      values: [pairs.map(pair => pair.itemId), pairs.map(pair => pair.locationId), pairs.map(pair => pair.moved), !bulk, branchId],
    });
    if (bulk) continue; // An import: the state only.
    for (const { kitchen_id: id, kitchen_name: name, ...item } of crossings.rows) {
      await emitBelowAlert(client, branchId, null, { ...item, location_id: id }, { id, name });
    }
  }
}
