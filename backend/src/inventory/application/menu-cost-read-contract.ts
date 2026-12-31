import type { PoolClient } from 'pg';
import { money } from '../../platform/text/money.js';
import { recipeCost, type FoodCostLine, type FoodCostRates } from '../domain/food-cost.js';
import type { RecipeOrderType } from '../domain/recipe.js';
import { readLineRates } from '../persistence/recipe-sql.js';

/**
 * Inventory's menu cost read contract (Mahir 8.7, docs/engineering/mahir-8.7-menu-engineering-contract.md 3), for POS's
 * report "Menu engineering": what one unit of a menu size or an add-on costs by its recipe in force at today's average
 * rates, by the formula of the Food cost report (domain/food-cost.ts recipeCost; mahir-6.5-food-cost-contract.md F-3 to
 * F-8). Read only, on the caller's client, no lock. It checks no permission: the caller does, before it reads.
 */
export type MenuUnitCost = { state: 'KNOWN'; cost: string } | { state: 'NO_RECIPE' } | { state: 'NO_RATE'; lines_without_rate: number };

/** Per target (a size or an add-on) and order type. An unknown target or one of another branch is NO_RECIPE. */
export async function readMenuUnitCosts(
  db: Pick<PoolClient, 'query'>, branchId: string, targetIds: readonly string[], orderTypes: readonly RecipeOrderType[],
): Promise<Map<string, Map<RecipeOrderType, MenuUnitCost>>> {
  const targets = [...new Set(targetIds)];
  // One row per line; a recipe that uses no stock is one row without a line.
  const found = targets.length === 0 ? [] : (await db.query<{ target_id: string; item_id: string | null; quantity: string; order_types: RecipeOrderType[] | null }>(
    `SELECT r.target_id, l.item_id, l.quantity_stock_base::text AS quantity, l.order_types
     FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE' LEFT JOIN menu_recipe_line l ON l.version_id = v.id
     WHERE r.branch_id = $1 AND r.target_id = ANY($2::uuid[])`,
    [branchId, targets],
  )).rows;
  type Line = Pick<FoodCostLine, 'item_id' | 'quantity'> & { order_types: RecipeOrderType[] | null };
  const recipes = new Map<string, Line[]>();
  for (const { target_id, item_id, ...line } of found) {
    const lines = recipes.get(target_id) ?? [];
    if (item_id !== null) lines.push({ item_id, ...line });
    recipes.set(target_id, lines);
  }
  const rates = await readLineRates(db, branchId, found.flatMap(line => (line.item_id === null ? [] : [line.item_id])), 'AVERAGE') as FoodCostRates;
  const unitCost = (lines: Line[] | undefined, type: RecipeOrderType): MenuUnitCost => {
    if (!lines) return { state: 'NO_RECIPE' };
    const { costs, total } = recipeCost(lines.filter(line => line.order_types === null || line.order_types.includes(type)), rates);
    return total === null ? { state: 'NO_RATE', lines_without_rate: costs.filter(cost => cost === null).length } : { state: 'KNOWN', cost: money(total) };
  };
  return new Map(targets.map(id => [id, new Map(orderTypes.map(type => [type, unitCost(recipes.get(id), type)]))]));
}
