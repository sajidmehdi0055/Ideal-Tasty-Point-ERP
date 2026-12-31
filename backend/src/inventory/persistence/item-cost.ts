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
 * One change of an item's weighted average cost (4.1 D-2 / D-3; Mahir 4.3 B-3, D-11), after its movement and source
 * line are written (under lockItemCosts). `quantity` and `value` are signed (base unit, rupees): a RECEIPT brings
 * goods in (> 0), a PURCHASE_RETURN takes them out at the receipt line's landed cost (< 0). `value` null: the
 * receipt's round(pack_quantity × rate, 6). Old stock = the item's branch stock before this movement (all locations
 * plus goods in transit between them, SQL inventory_item_in_transit; earlier lines of the same document included).
 * RECEIPT: old stock ≤ 0 → new avg = the line's unit rate (value ÷ quantity); otherwise
 * round((old stock × old avg + value) ÷ (old stock + quantity), 6), an unknown old avg being the default price, else
 * the unit rate. PURCHASE_RETURN (D-11, O-8): the same formula with the old average; when the stock after is ≤ 0 or
 * the result ≤ 0 the average stays the old one (the history row records avg_before = avg_after). Writes one history
 * row and the current row. Never refuses: a failure is an error and rolls the document back.
 */
export interface ItemCostChange {
  source: 'RECEIPT' | 'PURCHASE_RETURN';
  item_id: string;
  stock_movement_id: string;
  quantity: string;
  value: string | null;
  /** RECEIPT: the line, its purchase record and, for a null value, its packs and rate. */
  goods_receipt_line_id?: string;
  purchase_record_id?: string;
  pack_quantity?: string;
  rate?: string;
  /** PURCHASE_RETURN: the return line. */
  purchase_return_line_id?: string;
}

export async function applyItemCostChange(client: Db, auth: AuthContext, change: ItemCostChange): Promise<void> {
  const history = await client.query<{ id: string; branch_id: string; avg_after: string }>(
    `WITH facts AS (
       SELECT im.branch_id, im.default_price, ic.avg_cost AS avg_before,
              (SELECT COALESCE(sum(sm.quantity_delta), 0) FROM stock_movement sm WHERE sm.item_id = im.id AND sm.id <> $2)
                + inventory_item_in_transit(im.id) AS stock_before,
              COALESCE($10::numeric, round($3::numeric * $4::numeric, 6)) AS line_value, $5::numeric AS quantity
       FROM item_master im LEFT JOIN item_cost ic ON ic.item_id = im.id
       WHERE im.id = $1 AND im.branch_id = $6
     ), calc AS (
       SELECT f.*, round(f.line_value / f.quantity, 6) AS unit_rate,
              CASE WHEN f.stock_before + f.quantity > 0
                   THEN round((f.stock_before * COALESCE(f.avg_before, f.default_price, round(f.line_value / f.quantity, 6)) + f.line_value)
                              / (f.stock_before + f.quantity), 6) END AS weighted
       FROM facts f
     )
     INSERT INTO item_cost_history (id, branch_id, item_id, source, goods_receipt_line_id, purchase_record_id, purchase_return_line_id,
       stock_before, avg_before, quantity, line_value, avg_after, actor_id)
     SELECT gen_random_uuid(), c.branch_id, $1, $11::text, $7::uuid, $8::uuid, $12::uuid, c.stock_before, c.avg_before, c.quantity, c.line_value,
            CASE WHEN $11::text = 'RECEIPT' THEN CASE WHEN c.stock_before <= 0 THEN c.unit_rate ELSE c.weighted END
                 WHEN c.weighted IS NULL OR c.weighted <= 0 THEN c.avg_before
                 ELSE c.weighted END,
            $9
     FROM calc c
     RETURNING id, branch_id, avg_after::text AS avg_after`,
    [change.item_id, change.stock_movement_id, change.pack_quantity ?? null, change.rate ?? null, change.quantity, auth.branchId,
      change.goods_receipt_line_id ?? null, change.purchase_record_id ?? null, auth.userId, change.value, change.source,
      change.purchase_return_line_id ?? null],
  );
  const row = history.rows[0];
  if (!row) throw new Error('Item cost: the item was not found in the branch');
  await client.query(
    `INSERT INTO item_cost (item_id, branch_id, avg_cost, last_history_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (item_id) DO UPDATE SET avg_cost = EXCLUDED.avg_cost, last_history_id = EXCLUDED.last_history_id, updated_at = clock_timestamp()`,
    [change.item_id, row.branch_id, row.avg_after, row.id],
  );
}

/**
 * A receipt line's cost change (4.1 D-2, B-1). Mahir 4.2 (contract D-4, B-2, PKQ-118): the line value is the bill
 * line's landed amount (line amount − discount share + charges share; tax is not cost); without one it is
 * round(pack_quantity × rate, 6).
 */
export async function applyReceiptLineCost(client: Db, auth: AuthContext, line: GoodsReceiptLine, lineValue?: string): Promise<void> {
  await applyItemCostChange(client, auth, {
    source: 'RECEIPT', item_id: line.item_id, stock_movement_id: line.stock_movement_id, quantity: line.base_quantity, value: lineValue ?? null,
    goods_receipt_line_id: line.id, purchase_record_id: line.purchase_record_id, pack_quantity: line.pack_quantity, rate: line.rate,
  });
}

/**
 * The branch's store locations (D-6): every STORE and every FREEZER whose parent is a STORE
 * (kitchens and kitchen freezers excluded). `branch` is a SQL expression (a parameter).
 */
export function storeLocationsSql(branch: string): string {
  return `SELECT l.id FROM stock_location l LEFT JOIN stock_location p ON p.id = l.parent_id
    WHERE l.branch_id = ${branch} AND (l.location_type = 'STORE' OR (l.location_type = 'FREEZER' AND p.location_type = 'STORE'))`;
}

/** The stock per item and location of the items of the CTE `base`: one ledger scan for the stores and, Mahir 6.9, the kitchens. */
export const STOCK_AT_CTE = `stock_at AS (
    SELECT sm.item_id, sm.location_id, sum(sm.quantity_delta) AS quantity
    FROM stock_movement sm WHERE sm.item_id IN (SELECT id FROM base) GROUP BY sm.item_id, sm.location_id
  )`;

/**
 * One purchase as a rate per base unit (4.1 D-5): of a purchase_record row `pr` with PURCHASE_RATE_JOINS, rate ÷ the pack factor stored
 * on its receipt line, else the pack's current factor; 6 decimals. Shared by the levels CTEs and the food cost report (6.5 F-6).
 */
export const PURCHASE_UNIT_RATE = 'round(pr.rate / COALESCE(l.conversion_factor, pv.conversion_factor), 6)';
export const PURCHASE_RATE_JOINS = `JOIN pack_variant pv ON pv.id = pr.pack_variant_id
    LEFT JOIN goods_receipt_line l ON l.purchase_record_id = pr.id`;
/** D-5: the newest purchase first. */
export const NEWEST_PURCHASE_FIRST = 'purchase_date DESC, created_at DESC, id DESC';

/**
 * The levels CTEs (contract 3 "Levels SQL"). Expects a preceding CTE `base` with the columns id, alert_qty,
 * reorder_qty, max_qty and default_price of the items wanted (one branch: `branch`, a SQL parameter), and adds
 * the CTEs `stock_at` (STOCK_AT_CTE) and `levels` with one row per base item:
 * item_id, store_stock (physical store locations only; goods in transit are in no location), kitchen_stock (every other
 * location: a KITCHEN or a FREEZER under one), in_transit (sent, not yet received; read once per item), branch_stock (all
 * locations plus goods in transit, SQL inventory_item_in_transit), status, suggested_qty (D-6, D-7), last_rate, min_rate, max_rate,
 * last_purchase_date, last_purchase_record_id (D-5: per base unit, all purchase records of the item; the receipt
 * line's snapshot factor, else the pack's current one), avg_cost, cost_source, unit_cost, stock_value (D-13:
 * branch stock × (avg, else default price), rounded to 2 decimals; NULL for negative stock or no price).
 * Numbers are numeric; callers cast to text.
 */
export function itemLevelsCtes(branch: string): string {
  return `store_loc AS (${storeLocationsSql(branch)}),
  ${STOCK_AT_CTE},
  stock AS (
    SELECT sa.item_id, sum(sa.quantity) AS branch_stock,
           COALESCE(sum(sa.quantity) FILTER (WHERE sa.location_id IN (SELECT id FROM store_loc)), 0) AS store_stock,
           COALESCE(sum(sa.quantity) FILTER (WHERE sa.location_id NOT IN (SELECT id FROM store_loc)), 0) AS kitchen_stock
    FROM stock_at sa GROUP BY sa.item_id
  ),
  rates AS (
    SELECT pr.id, pr.item_id, pr.purchase_date, pr.created_at,
           ${PURCHASE_UNIT_RATE} AS unit_rate
    FROM purchase_record pr ${PURCHASE_RATE_JOINS}
    WHERE pr.item_id IN (SELECT id FROM base)
  ),
  rate_range AS (SELECT item_id, min(unit_rate) AS min_rate, max(unit_rate) AS max_rate FROM rates GROUP BY item_id),
  last_buy AS (SELECT DISTINCT ON (item_id) item_id, id, unit_rate, purchase_date FROM rates
    ORDER BY item_id, ${NEWEST_PURCHASE_FIRST}),
  levels_raw AS (
    SELECT b.id AS item_id, b.alert_qty, b.reorder_qty, b.max_qty,
           round(COALESCE(s.store_stock, 0), 6) AS store_stock,
           round(COALESCE(s.kitchen_stock, 0), 6) AS kitchen_stock, round(t.in_transit, 6) AS in_transit,
           round(COALESCE(s.branch_stock, 0) + t.in_transit, 6) AS branch_stock,
           lb.unit_rate AS last_rate, rr.min_rate, rr.max_rate, lb.purchase_date AS last_purchase_date, lb.id AS last_purchase_record_id,
           ic.avg_cost, COALESCE(ic.avg_cost, b.default_price) AS unit_cost,
           CASE WHEN ic.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN b.default_price IS NOT NULL THEN 'DEFAULT' END AS cost_source
    FROM base b
    CROSS JOIN LATERAL (SELECT inventory_item_in_transit(b.id) AS in_transit OFFSET 0) t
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
export const LEVELS_COLUMNS = `lv.store_stock::text AS lv_store_stock, lv.kitchen_stock::text AS lv_kitchen_stock,
  lv.in_transit::text AS lv_in_transit, lv.branch_stock::text AS lv_branch_stock, lv.status AS lv_status,
  lv.suggested_qty::text AS lv_suggested_qty, lv.last_rate::text AS lv_last_rate, lv.min_rate::text AS lv_min_rate,
  lv.max_rate::text AS lv_max_rate, to_char(lv.last_purchase_date, 'YYYY-MM-DD') AS lv_last_purchase_date,
  lv.avg_cost::text AS lv_avg_cost, lv.unit_cost::text AS lv_unit_cost, lv.cost_source AS lv_cost_source, lv.stock_value::text AS lv_stock_value`;

export interface LevelsColumns {
  lv_store_stock: string; lv_kitchen_stock: string; lv_in_transit: string; lv_branch_stock: string; lv_status: string; lv_suggested_qty: string | null;
  lv_last_rate: string | null; lv_min_rate: string | null; lv_max_rate: string | null; lv_last_purchase_date: string | null;
  lv_avg_cost: string | null; lv_unit_cost: string | null; lv_cost_source: 'AVERAGE' | 'DEFAULT' | null; lv_stock_value: string | null;
}
