import type { Pool } from 'pg';
import { z } from 'zod';
import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { allowedLocationIds } from '../persistence/kitchen-scope.js';
import { readerFor } from '../persistence/transaction.js';

/**
 * POS-6 reads of the stock taken by sales (docs/engineering/pos-6-contract.md
 * 7.1, 7.2). Inventory's own tables only (sale_consumption*, sale_movement)
 * plus the RCP-1 target view for current names. Read-only.
 */

const MAX_RANGE_MS = 31 * 24 * 60 * 60 * 1000;
const instant = z.iso.datetime({ offset: true });
const range = { from: instant.optional(), to: instant.optional() };

/** from / to (ISO instants, to − from ≤ 31 days, from < to); missing to = now, missing from = to − `defaultDays`. */
function resolveRange(query: { from?: string | undefined; to?: string | undefined }, defaultDays: number): { from: Date; to: Date } {
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - defaultDays * 24 * 60 * 60 * 1000);
  if (!(from.getTime() < to.getTime()) || to.getTime() - from.getTime() > MAX_RANGE_MS) {
    throw new z.ZodError([{ code: 'custom', path: ['to'], message: 'from must be before to, at most 31 days apart', input: query.to }]);
  }
  return { from, to };
}

export const soldWithoutRecipeQuerySchema = z.object({
  ...range,
  kind: z.enum(['NO_RECIPE', 'NO_LOCATION']).optional(),
  include_fixed: z.enum(['true', 'false']).optional(),
}).strict();

export const salesUsageQuerySchema = z.object({ ...range, location_id: z.uuid().optional() }).strict();

export interface SoldWithoutRecipeRow {
  kind: 'NO_RECIPE' | 'NO_LOCATION';
  target_kind: 'SIZE' | 'ADDON';
  target_id: string; item_name: string; size_name: string; department_name: string | null;
  lines: number; quantity: number;
  first_at: string; last_at: string;
  has_recipe_now: boolean;
}
export interface SoldWithoutRecipe { from: string; to: string; rows: SoldWithoutRecipeRow[]; total_lines: number }

export interface SalesUsageLocation {
  location_id: string; location_name: string;
  counts: { deducted: number; from_spare: number; no_recipe: number; reversed: number };
  items: { item_id: string; item_code: string; item_name: string; base_uom: string; sold: string; reversed: string; net: string }[];
}
export interface SalesUsage { from: string; to: string; locations: SalesUsageLocation[] }

/** At most this many targets in the sold-without-recipe list (7.1: grouped, no cursor). */
const MAX_TARGETS = 800;

export class SaleReportService {
  constructor(private readonly pool: Pool | undefined) {}

  private db(): Pool {
    if (!this.pool) throw new Error('POS-6 sale reports need the database pool of the notifications module');
    return this.pool;
  }

  /**
   * 7.1 "Sold without recipe" (R-89, recipe.view): NO_RECIPE rows from the
   * parts stored without a version (the size, or an add-on of a deducted
   * line, P6-13); NO_LOCATION rows from consumptions of that kind (by size).
   * Reversed consumptions excluded; FROM_SPARE never appears (its source
   * does). include_fixed=false (default, P6-7) hides NO_RECIPE targets that
   * have a recipe in force now.
   */
  async soldWithoutRecipe(context: unknown, rawQuery: unknown): Promise<SoldWithoutRecipe> {
    const auth = requirePermission(context, 'recipe.view');
    const query = soldWithoutRecipeQuerySchema.parse(rawQuery ?? {});
    const { from, to } = resolveRange(query, 7);
    const rows = (await readerFor(this.db()).query<{
      kind: 'NO_RECIPE' | 'NO_LOCATION'; target_kind: 'SIZE' | 'ADDON'; target_id: string; item_name: string | null; size_name: string | null;
      department_name: string | null; lines: number; quantity: number; first_at: Date; last_at: Date; has_recipe_now: boolean;
    }>({
      name: 'pos6-sold-without-recipe',
      text: `WITH missing AS (
               SELECT 'NO_RECIPE'::text AS kind, p.target_kind, p.target_id, c.quantity * p.quantity AS units, c.created_at
               FROM sale_consumption_part p JOIN sale_consumption c ON c.id = p.consumption_id
               WHERE p.recipe_version_id IS NULL AND c.branch_id = $1 AND c.created_at >= $2 AND c.created_at < $3 AND c.reversed_at IS NULL
                 AND ($4::text IS NULL OR $4 = 'NO_RECIPE')
               UNION ALL
               SELECT 'NO_LOCATION', 'SIZE', c.menu_item_size_id, c.quantity, c.created_at
               FROM sale_consumption c
               WHERE c.kind = 'NO_LOCATION' AND c.branch_id = $1 AND c.created_at >= $2 AND c.created_at < $3 AND c.reversed_at IS NULL
                 AND ($4::text IS NULL OR $4 = 'NO_LOCATION')),
             grouped AS (
               SELECT kind, target_kind, target_id, count(*)::int AS lines, sum(units)::int AS quantity, min(created_at) AS first_at, max(created_at) AS last_at
               FROM missing GROUP BY kind, target_kind, target_id)
             SELECT g.*, t.item_name, t.size_name, t.department_name,
                    EXISTS (SELECT 1 FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE'
                            WHERE r.target_id = g.target_id) AS has_recipe_now
             FROM grouped g LEFT JOIN pos_menu_recipe_target t ON t.target_id = g.target_id`,
      values: [auth.branchId, from, to, query.kind ?? null],
    })).rows;
    const includeFixed = query.include_fixed === 'true';
    const shown = rows
      .filter(row => includeFixed || row.kind !== 'NO_RECIPE' || !row.has_recipe_now)
      .map((row): SoldWithoutRecipeRow => ({
        kind: row.kind, target_kind: row.target_kind, target_id: row.target_id, item_name: row.item_name ?? '', size_name: row.size_name ?? '',
        department_name: row.department_name, lines: row.lines, quantity: row.quantity, first_at: row.first_at.toISOString(),
        last_at: row.last_at.toISOString(), has_recipe_now: row.has_recipe_now,
      }))
      .sort((a, b) => b.lines - a.lines || a.item_name.localeCompare(b.item_name) || a.size_name.localeCompare(b.size_name)
        || a.kind.localeCompare(b.kind) || a.target_id.localeCompare(b.target_id))
      .slice(0, MAX_TARGETS);
    return { from: from.toISOString(), to: to.toISOString(), rows: shown, total_lines: shown.reduce((sum, row) => sum + row.lines, 0) };
  }

  /**
   * 7.2 department-location report (rule 10, stock.view, kitchen scope):
   * grouped by the location STORED on each consumption, never a current
   * link. Counts by kind of the consumptions made in the range (reversed
   * counted apart); per item Σ SALE and Σ SALE_REVERSAL of those
   * consumptions (base unit, 6 decimals).
   */
  async salesUsage(context: unknown, rawQuery: unknown): Promise<SalesUsage> {
    const auth = requirePermission(context, 'stock.view');
    const query = salesUsageQuerySchema.parse(rawQuery ?? {});
    const { from, to } = resolveRange(query, 1);
    const db = readerFor(this.db());
    const scope = await allowedLocationIds(db as Pool, auth);
    if (query.location_id !== undefined) {
      const found = (await db.query<{ id: string }>({
        name: 'pos6-usage-location', text: 'SELECT id FROM stock_location WHERE id = $1 AND branch_id = $2', values: [query.location_id, auth.branchId],
      })).rows[0];
      if (!found || (scope !== null && !scope.includes(found.id))) throw new AppError(404, 'LOCATION_NOT_FOUND', 'Location not found');
    }
    const params = [auth.branchId, from, to, query.location_id ?? null, scope];
    const counts = (await db.query<{ location_id: string; location_name: string; deducted: number; from_spare: number; no_recipe: number; reversed: number }>({
      name: 'pos6-usage-counts',
      text: `SELECT c.location_id, l.name AS location_name,
                    count(*) FILTER (WHERE c.kind = 'DEDUCTED')::int AS deducted, count(*) FILTER (WHERE c.kind = 'FROM_SPARE')::int AS from_spare,
                    count(*) FILTER (WHERE c.kind = 'NO_RECIPE')::int AS no_recipe, count(*) FILTER (WHERE c.reversed_at IS NOT NULL)::int AS reversed
             FROM sale_consumption c JOIN stock_location l ON l.id = c.location_id
             WHERE c.branch_id = $1 AND c.location_id IS NOT NULL AND c.created_at >= $2 AND c.created_at < $3
               AND ($4::uuid IS NULL OR c.location_id = $4) AND ($5::uuid[] IS NULL OR c.location_id = ANY($5::uuid[]))
             GROUP BY c.location_id, l.name
             ORDER BY lower(l.name), c.location_id`,
      values: params,
    })).rows;
    const items = (await db.query<{ location_id: string; item_id: string; item_code: string; item_name: string; base_uom: string;
      sold: string; reversed: string; net: string }>({
      name: 'pos6-usage-items',
      text: `SELECT sm.location_id, sm.item_id, im.item_code, im.item_name, u.name AS base_uom,
                    COALESCE(sum(sm.quantity_base) FILTER (WHERE sm.direction = 'SALE'), 0)::numeric(18,6)::text AS sold,
                    COALESCE(sum(sm.quantity_base) FILTER (WHERE sm.direction = 'SALE_REVERSAL'), 0)::numeric(18,6)::text AS reversed,
                    (COALESCE(sum(sm.quantity_base) FILTER (WHERE sm.direction = 'SALE'), 0)
                     - COALESCE(sum(sm.quantity_base) FILTER (WHERE sm.direction = 'SALE_REVERSAL'), 0))::numeric(18,6)::text AS net
             FROM sale_consumption c
             JOIN sale_movement sm ON sm.consumption_id = c.id
             JOIN item_master im ON im.id = sm.item_id JOIN uom_master u ON u.id = im.base_uom_id
             WHERE c.branch_id = $1 AND c.location_id IS NOT NULL AND c.created_at >= $2 AND c.created_at < $3
               AND ($4::uuid IS NULL OR c.location_id = $4) AND ($5::uuid[] IS NULL OR c.location_id = ANY($5::uuid[]))
             GROUP BY sm.location_id, sm.item_id, im.item_code, im.item_name, u.name
             ORDER BY lower(im.item_name), sm.item_id`,
      values: params,
    })).rows;
    return {
      from: from.toISOString(), to: to.toISOString(),
      locations: counts.map(row => ({
        location_id: row.location_id, location_name: row.location_name,
        counts: { deducted: row.deducted, from_spare: row.from_spare, no_recipe: row.no_recipe, reversed: row.reversed },
        items: items.filter(item => item.location_id === row.location_id).map(item => ({
          item_id: item.item_id, item_code: item.item_code, item_name: item.item_name, base_uom: item.base_uom, sold: item.sold, reversed: item.reversed, net: item.net,
        })),
      })),
    };
  }
}

