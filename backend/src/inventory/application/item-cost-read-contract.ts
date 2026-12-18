import type { PoolClient } from 'pg';

/**
 * Inventory's item cost read contract for Phase 5 (docs/engineering/mahir-4.1-prices-levels-contract.md 5.7):
 * per base unit, the weighted average cost (D-1) and the default price; unit_cost = average, else default
 * price. Unknown ids and items of another branch are absent. No lock. Phase 5 writing a batch cost is
 * Phase 5's own design (it widens item_cost_history.source).
 */
export interface ItemUnitCost {
  item_id: string;
  avg_cost: string | null;
  default_price: string | null;
  unit_cost: string | null;
  source: 'AVERAGE' | 'DEFAULT' | null;
}

export async function readItemUnitCosts(db: Pick<PoolClient, 'query'>, itemIds: string[], branchId: string): Promise<Map<string, ItemUnitCost>> {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0) return new Map();
  const result = await db.query<ItemUnitCost>(
    `SELECT im.id::text AS item_id, ic.avg_cost::text AS avg_cost, im.default_price::text AS default_price,
            COALESCE(ic.avg_cost, im.default_price)::text AS unit_cost,
            CASE WHEN ic.avg_cost IS NOT NULL THEN 'AVERAGE' WHEN im.default_price IS NOT NULL THEN 'DEFAULT' END AS source
     FROM item_master im LEFT JOIN item_cost ic ON ic.item_id = im.id
     WHERE im.id = ANY($1::uuid[]) AND im.branch_id = $2`,
    [unique, branchId],
  );
  return new Map(result.rows.map(row => [row.item_id, row]));
}
