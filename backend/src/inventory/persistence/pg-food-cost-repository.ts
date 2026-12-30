import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import { mapRaisedPrefix } from '../../platform/pg-errors.js';
import {
  tenths, type FoodCostLine, type FoodCostQuery, type FoodCostRates, type FoodCostSource, type FoodCostTargetChange, type FoodCostTargets,
} from '../domain/food-cost.js';
import { likePattern } from '../domain/paging.js';
import { isOwnerOrManager } from '../domain/production.js';
import { readActor } from './actor-row.js';
import { readLineRates } from './recipe-sql.js';
import { withTransaction } from './transaction.js';

/**
 * Mahir slice 6.5 (docs/engineering/mahir-6.5-food-cost-contract.md 2, 6). Prices and departments only through POS's read contracts
 * pos_menu_price_read, pos_department_read, pos_menu_recipe_target and pos_price_before_tax (Mahir 11.3, PKQ-213); targets are insert-only rows of food_cost_target.
 */
type Db = Pick<PoolClient, 'query'>;

/** The current target of department `d`: its newest row (highest id). NULL = emptied or never set. */
const CURRENT_TARGET = `LEFT JOIN LATERAL (SELECT ft.target_pct FROM food_cost_target ft
  WHERE ft.department_id = d.id AND ft.branch_id = d.branch_id ORDER BY ft.id DESC LIMIT 1) ct ON true`;
/** Whether the dish of row `p`, `t` has no other size on the menu: asked of the menu itself, so no filter of the report changes it. */
const ONLY_SIZE = `NOT EXISTS (SELECT 1 FROM pos_menu_recipe_target ot JOIN pos_menu_price_read op ON op.menu_item_size_id = ot.target_id
  WHERE ot.menu_item_id = t.menu_item_id AND ot.target_kind = 'SIZE' AND ot.branch_id = p.branch_id AND ot.target_id <> t.target_id
    AND op.order_type = p.order_type AND op.on_menu)`;
const DEPARTMENT_ORDER = 'd.sort_order, lower(d.name), d.id';

const departmentNotFound = (ids: string[]) => new AppError(404, 'POS_DEPARTMENT_NOT_FOUND', 'Department not found', { ids });
const targetChanged = (departments: { department_id: string; current_pct: string | null }[]) =>
  new AppError(409, 'FOOD_COST_TARGET_CHANGED', 'A target was changed meanwhile; look at it again', { departments });
export const ownerManagerOnly = () => new AppError(403, 'FORBIDDEN', 'Only an Owner or a Manager changes a target food cost');

/** The trigger's refusals (migration 202612310630) as the API's errors; the raw text is never sent. */
const GUARD_ERRORS: Readonly<Record<string, () => AppError>> = {
  FOOD_COST_TARGET_OWNER_MANAGER_ONLY: ownerManagerOnly,
  FOOD_COST_TARGET_UNCHANGED: () => targetChanged([]),
  ACTOR_INVALID: () => new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again'),
};

export interface FoodCostData {
  rows: FoodCostSource[];
  lines: Map<string, FoodCostLine[]>;
  rates: FoodCostRates;
  /** Null without `withLast`: the newest purchase rates are not even read. */
  last: FoodCostRates | null;
}

async function readTargets(db: Db, branchId: string): Promise<FoodCostTargets['rows']> {
  const result = await db.query<FoodCostTargets['rows'][number]>(
    `SELECT d.id AS department_id, d.name AS department_name, ct.target_pct::text AS target_pct, COALESCE(m.items, 0)::int AS items
     FROM pos_department_read d ${CURRENT_TARGET}
     LEFT JOIN (SELECT t.department_id, count(*) AS items FROM pos_menu_price_read p
                JOIN pos_menu_recipe_target t ON t.target_id = p.menu_item_size_id AND t.target_kind = 'SIZE'
                WHERE p.branch_id = $1 AND p.order_type = 'DINE_IN' AND p.on_menu GROUP BY t.department_id) m ON m.department_id = d.id
     WHERE d.branch_id = $1 AND d.active ORDER BY ${DEPARTMENT_ORDER}`,
    [branchId],
  );
  return result.rows;
}

export class PgFoodCostRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * Everything of the report as of one moment (one read-only snapshot), so prices, recipes, rates and targets belong together.
   * At most `max` + 1 rows are read; above `max` nothing more is read and the caller refuses.
   */
  read(query: FoodCostQuery, max: number, withLast: boolean, auth: AuthContext): Promise<FoodCostData> {
    return inTransaction(this.pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', async db => {
      if (query.department_id !== undefined) {
        const found = await db.query('SELECT 1 FROM pos_department_read WHERE id = $1 AND branch_id = $2', [query.department_id, auth.branchId]);
        if (found.rowCount === 0) throw departmentNotFound([query.department_id]);
      }
      const rows = (await db.query<FoodCostSource>(
        `SELECT p.menu_item_size_id, t.item_code, t.item_name, t.size_name, ${ONLY_SIZE} AS only_size, t.category_name, t.department_id, t.department_name,
                p.price::text AS price, pos_price_before_tax(p.branch_id, p.price)::numeric(14,2)::text AS price_before_tax, ct.target_pct::text AS target_pct, v.id AS version_id
         FROM pos_menu_price_read p
         JOIN pos_menu_recipe_target t ON t.target_id = p.menu_item_size_id AND t.target_kind = 'SIZE' AND t.branch_id = p.branch_id
         JOIN pos_department_read d ON d.id = t.department_id AND d.branch_id = p.branch_id ${CURRENT_TARGET}
         LEFT JOIN menu_recipe r ON r.target_id = t.target_id
         LEFT JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE'
         WHERE p.branch_id = $1 AND p.order_type = $2 AND p.on_menu
           AND ($3::uuid IS NULL OR t.department_id = $3) AND ($4::uuid IS NULL OR p.category_id = $4)
           AND ($5::text IS NULL OR t.item_name ILIKE $5 OR t.item_code ILIKE $5)
         ORDER BY ${DEPARTMENT_ORDER}, lower(t.item_name), t.menu_item_id, t.size_sort, t.target_id LIMIT $6`,
        [auth.branchId, query.price_type, query.department_id ?? null, query.category_id ?? null,
          query.search ? likePattern(query.search) : null, max + 1],
      )).rows;
      if (rows.length > max) return { rows, lines: new Map(), rates: new Map(), last: null };

      const found = (await db.query<FoodCostLine & { version_id: string }>(
        `SELECT l.version_id, l.item_id, im.item_name, bu.name AS base_uom, im.primary_item_type = 'WIP_SEMI_FINISHED' AS is_batch,
                l.quantity_stock_base::text AS quantity
         FROM menu_recipe_line l JOIN item_master im ON im.id = l.item_id JOIN uom_master bu ON bu.id = l.base_uom_id
         WHERE l.version_id = ANY($1::uuid[]) AND (l.order_types IS NULL OR $2 = ANY(l.order_types))
         ORDER BY l.version_id, l.line_no`,
        [rows.flatMap(row => (row.version_id === null ? [] : [row.version_id])), query.price_type],
      )).rows;
      const lines = new Map<string, FoodCostLine[]>();
      for (const { version_id, ...line } of found) {
        const list = lines.get(version_id);
        if (list) list.push(line);
        else lines.set(version_id, [line]);
      }
      const items = found.map(line => line.item_id);
      return {
        rows, lines,
        rates: await readLineRates(db, auth.branchId, items, 'AVERAGE') as FoodCostRates,
        last: withLast ? await readLineRates(db, auth.branchId, items, 'NEWEST') as FoodCostRates : null,
      };
    }, undefined, true);
  }

  targets(auth: AuthContext): Promise<FoodCostTargets['rows']> {
    return readTargets(this.pool, auth.branchId);
  }

  /**
   * All or nothing: the acting user's row, the departments, their locks in id order (the trigger's own locks), then the current
   * targets. A value already as asked is left out; one that is not the expected one refuses the whole save.
   */
  async saveTargets(changes: readonly FoodCostTargetChange[], auth: AuthContext): Promise<FoodCostTargets['rows']> {
    try {
      return await withTransaction(this.pool, async client => {
        const actor = await readActor(client, auth, { lock: true });
        if (!isOwnerOrManager(actor.role)) throw ownerManagerOnly();
        const wanted = [...changes].sort((a, b) => (a.department_id < b.department_id ? -1 : 1));
        const ids = wanted.map(change => change.department_id);
        const departments = new Map((await client.query<{ id: string; active: boolean }>(
          'SELECT id, active FROM pos_department_read WHERE branch_id = $1 AND id = ANY($2::uuid[])', [auth.branchId, ids])).rows.map(row => [row.id, row.active]));
        const unknown = ids.filter(id => !departments.has(id));
        if (unknown.length > 0) throw departmentNotFound(unknown);
        const off = ids.filter(id => !departments.get(id));
        if (off.length > 0) throw new AppError(409, 'DEPARTMENT_INACTIVE', 'This department is switched off; its target cannot be changed', { ids: off });
        for (const id of ids) await client.query("SELECT pg_advisory_xact_lock(hashtextextended('food_cost_target:' || $1::text, 0))", [id]);
        const current = new Map((await client.query<{ id: string; target_pct: string | null }>(
          `SELECT d.id, ct.target_pct::text AS target_pct FROM pos_department_read d ${CURRENT_TARGET} WHERE d.id = ANY($1::uuid[])`, [ids]))
          .rows.map(row => [row.id, row.target_pct]));
        const same = (a: string | null, b: string | null) => (a === null || b === null ? a === b : tenths(a) === tenths(b));
        const open = wanted.filter(change => !same(change.target_pct, current.get(change.department_id)!));
        const stale = open.filter(change => !same(change.expected_pct, current.get(change.department_id)!));
        if (stale.length > 0) {
          throw targetChanged(stale.map(change => ({ department_id: change.department_id, current_pct: current.get(change.department_id)! })));
        }
        for (const change of open) {
          await client.query('INSERT INTO food_cost_target (branch_id, department_id, target_pct, actor_id) VALUES ($1, $2, $3, $4)',
            [auth.branchId, change.department_id, change.target_pct, actor.id]);
        }
        return readTargets(client, auth.branchId);
      });
    } catch (error) {
      throw mapRaisedPrefix(error, GUARD_ERRORS);
    }
  }
}
