import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import type { GoodsReceiptLine } from '../domain/goods-receipt.js';
import { levelStatusSql, suggestedQtySql } from '../domain/item-levels.js';

/**
 * Mahir parity slice 4.1 (docs/engineering/mahir-4.1-prices-levels-contract.md 2 D-1..D-6, D-13, 3, 6 B-1):
 * receipt costing (weighted average per item and base unit) and the one levels query used by the item list,
 * the item detail and the reorder list. The ledger, purchase records and receipt lines are only read.
 */
type Db = Pick<PoolClient, 'query'>;

/**
 * Serialises the costing of these items with every other receipt of them (also at another location, where the
 * pair locks differ, and also before an item has a cost row to lock): one transaction advisory lock per item,
 * in id order, taken after the receipt's pair locks (deadlock-free by order; only receipts take it).
 */
export async function lockItemCosts(client: Db, itemIds: readonly string[]): Promise<void> {
  for (const itemId of [...new Set(itemIds)].sort()) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('item_cost:' || $1::text, 0))", [itemId]);
  }
}

/**
 * D-2 / D-3 for one receipt line, after its movement and line are written (under lockItemCosts):
 * old stock = the item's branch stock before this line's movement (all locations plus goods in transit between
 * them, SQL inventory_item_in_transit; earlier lines of the same receipt included); old stock ≤ 0 → new avg = the line's unit rate (line value ÷ base_quantity);
 * otherwise new avg = round((old stock × old avg + line value) ÷ (old stock + base_quantity), 6), where
 * an unknown old avg is the default price, else the line's unit rate. Writes one RECEIPT history row and the
 * current row. Never refuses: a failure is an error and rolls the receipt back.
 * Mahir 4.2 (contract D-4, B-2, PKQ-118): the line value is the bill line's landed amount (line amount − discount
 * share + charges share; tax is not cost); without one it is round(pack_quantity × rate, 6).
 */
export async function applyReceiptLineCost(client: Db, auth: AuthContext, line: GoodsReceiptLine, lineValue?: string): Promise<void> {
  const history = await client.query<{ id: string; branch_id: string; avg_after: string }>(
    `WITH facts AS (
       SELECT im.branch_id, im.default_price, ic.avg_cost AS avg_before,
              (SELECT COALESCE(sum(sm.quantity_delta), 0) FROM stock_movement sm WHERE sm.item_id = im.id AND sm.id <> $2)
                + inventory_item_in_transit(im.id) AS stock_before,
              COALESCE($10::numeric, round($3::numeric * $4::numeric, 6)) AS line_value, $5::numeric AS base_quantity
       FROM item_master im LEFT JOIN item_cost ic ON ic.item_id = im.id
       WHERE im.id = $1 AND im.branch_id = $6
     ), calc AS (
       SELECT f.*, round(f.line_value / f.base_quantity, 6) AS unit_rate FROM facts f
     )
     INSERT INTO item_cost_history (id, branch_id, item_id, source, goods_receipt_line_id, purchase_record_id,
       stock_before, avg_before, quantity, line_value, avg_after, actor_id)
     SELECT gen_random_uuid(), c.branch_id, $1, 'RECEIPT', $7, $8, c.stock_before, c.avg_before, c.base_quantity,
            c.line_value,
            CASE WHEN c.stock_before <= 0 THEN c.unit_rate
                 ELSE round((c.stock_before * COALESCE(c.avg_before, c.default_price, c.unit_rate) + c.line_value)
                            / (c.stock_before + c.base_quantity), 6) END,
            $9
     FROM calc c
     RETURNING id, branch_id, avg_after::text AS avg_after`,
    [line.item_id, line.stock_movement_id, line.pack_quantity, line.rate, line.base_quantity, auth.branchId, line.id,
      line.purchase_record_id, auth.userId, lineValue ?? null],
  );
  const row = history.rows[0];
  if (!row) throw new Error('Receipt line cost: the item of the line was not found in the branch');
  await client.query(
    `INSERT INTO item_cost (item_id, branch_id, avg_cost, last_history_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (item_id) DO UPDATE SET avg_cost = EXCLUDED.avg_cost, last_history_id = EXCLUDED.last_history_id, updated_at = clock_timestamp()`,
    [line.item_id, row.branch_id, row.avg_after, row.id],
  );
}

/**
 * The branch's store locations (D-6): every STORE and every FREEZER whose parent is a STORE
 * (kitchens and kitchen freezers excluded). `branch` is a SQL expression (a parameter).
 */
export function storeLocationsSql(branch: string): string {
  return `SELECT l.id FROM stock_location l LEFT JOIN stock_location p ON p.id = l.parent_id
    WHERE l.branch_id = ${branch} AND (l.location_type = 'STORE' OR (l.location_type = 'FREEZER' AND p.location_type = 'STORE'))`;
}

/**
 * The levels CTEs (contract 3 "Levels SQL"). Expects a preceding CTE `base` with the columns id, alert_qty,
 * reorder_qty, max_qty and default_price of the items wanted (one branch: `branch`, a SQL parameter), and adds
 * the CTE `levels` with one row per base item:
 * item_id, store_stock (physical store locations only; goods in transit are in no location), branch_stock (all
 * locations plus goods in transit, SQL inventory_item_in_transit), status, suggested_qty (D-6, D-7), last_rate, min_rate, max_rate,
 * last_purchase_date, last_purchase_record_id (D-5: per base unit, all purchase records of the item; the receipt
 * line's snapshot factor, else the pack's current one), avg_cost, cost_source, unit_cost, stock_value (D-13:
 * branch stock × (avg, else default price), rounded to 2 decimals; NULL for negative stock or no price).
 * Numbers are numeric; callers cast to text.
 */
export function itemLevelsCtes(branch: string): string {
  return `store_loc AS (${storeLocationsSql(branch)}),
  stock AS (
    SELECT sm.item_id, sum(sm.quantity_delta) AS branch_stock,
           COALESCE(sum(sm.quantity_delta) FILTER (WHERE sm.location_id IN (SELECT id FROM store_loc)), 0) AS store_stock
    FROM stock_movement sm WHERE sm.item_id IN (SELECT id FROM base) GROUP BY sm.item_id
  ),
  rates AS (
    SELECT pr.id, pr.item_id, pr.purchase_date, pr.created_at,
           round(pr.rate / COALESCE(l.conversion_factor, pv.conversion_factor), 6) AS unit_rate
    FROM purchase_record pr JOIN pack_variant pv ON pv.id = pr.pack_variant_id
    LEFT JOIN goods_receipt_line l ON l.purchase_record_id = pr.id
    WHERE pr.item_id IN (SELECT id FROM base)
  ),
  rate_range AS (SELECT item_id, min(unit_rate) AS min_rate, max(unit_rate) AS max_rate FROM rates GROUP BY item_id),
  last_buy AS (SELECT DISTINCT ON (item_id) item_id, id, unit_rate, purchase_date FROM rates
    ORDER BY item_id, purchase_date DESC, created_at DESC, id DESC),
  levels_raw AS (
    SELECT b.id AS item_id, b.alert_qty, b.reorder_qty, b.max_qty,
           round(COALESCE(s.store_stock, 0), 6) AS store_stock,
           round(COALESCE(s.branch_stock, 0) + inventory_item_in_transit(b.id), 6) AS branch_stock,
           lb.unit_rate AS last_rate, rr.min_rate, rr.max_rate, lb.purchase_date AS last_purchase_date, lb.id AS last_purchase_record_id,
           ic.avg_cost, COALESCE(ic.avg_cost, b.default_price) AS unit_cost,
           CASE WHEN ic.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN b.default_price IS NOT NULL THEN 'DEFAULT' END AS cost_source
    FROM base b
    LEFT JOIN stock s ON s.item_id = b.id
    LEFT JOIN item_cost ic ON ic.item_id = b.id
    LEFT JOIN rate_range rr ON rr.item_id = b.id
    LEFT JOIN last_buy lb ON lb.item_id = b.id
  ),
  levels_status AS (
    SELECT r.*, ${levelStatusSql('r.store_stock', 'r.alert_qty', 'r.reorder_qty', 'r.max_qty')} AS status FROM levels_raw r
  ),
  levels AS (
    SELECT ls.*, ${suggestedQtySql('ls.status', 'ls.store_stock', 'ls.reorder_qty', 'ls.max_qty')} AS suggested_qty,
           CASE WHEN ls.unit_cost IS NULL OR ls.branch_stock < 0 THEN NULL ELSE round(ls.branch_stock * ls.unit_cost, 2) END AS stock_value
    FROM levels_status ls
  )`;
}

/** The text columns of `levels` for an ItemLevels answer (prefix `lv_` so they never collide with item columns). */
export const LEVELS_COLUMNS = `lv.store_stock::text AS lv_store_stock, lv.branch_stock::text AS lv_branch_stock, lv.status AS lv_status,
  lv.suggested_qty::text AS lv_suggested_qty, lv.last_rate::text AS lv_last_rate, lv.min_rate::text AS lv_min_rate,
  lv.max_rate::text AS lv_max_rate, to_char(lv.last_purchase_date, 'YYYY-MM-DD') AS lv_last_purchase_date,
  lv.avg_cost::text AS lv_avg_cost, lv.cost_source AS lv_cost_source, lv.stock_value::text AS lv_stock_value`;

export interface LevelsColumns {
  lv_store_stock: string; lv_branch_stock: string; lv_status: string; lv_suggested_qty: string | null;
  lv_last_rate: string | null; lv_min_rate: string | null; lv_max_rate: string | null; lv_last_purchase_date: string | null;
  lv_avg_cost: string | null; lv_cost_source: 'AVERAGE' | 'DEFAULT' | null; lv_stock_value: string | null;
}
