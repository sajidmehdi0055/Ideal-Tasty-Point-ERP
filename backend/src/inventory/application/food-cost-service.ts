import type { Pool } from 'pg';
import { z } from 'zod';
import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { csvFile, num, text, type Cell } from '../../platform/text/csv.js';
import {
  foodCostQuerySchema, foodCostRow, foodCostSummary, foodCostTargetsSchema, type FoodCostIngredient, type FoodCostReport, type FoodCostRow, type FoodCostTargets,
} from '../domain/food-cost.js';
import { isOwnerOrManager } from '../domain/production.js';
import { STOCK_REPORT_MAX_ROWS } from '../domain/stock-reports.js';
import { ownerManagerOnly, PgFoodCostRepository } from '../persistence/pg-food-cost-repository.js';
import { tooLarge } from './stock-report-service.js';

const CSV_COLUMNS = ['item_code', 'item_name', 'size', 'category', 'department', 'ingredient', 'unit', 'quantity', 'rate', 'rate_source', 'price',
  'recipe_cost', 'food_cost_pct', 'target_pct', 'margin', 'state', 'lines_without_rate', 'price_before_tax'] as const;
/** Only with purchase.view, as in the JSON answer. */
const CSV_LAST_COLUMNS = ['last_rate', 'last_cost', 'last_is_fallback'] as const;
const names = (row: FoodCostRow): Cell[] => [
  text(row.item_code), text(row.item_name), text(row.size_name), text(row.category_name), text(row.department_name),
];
const itemCells = (row: FoodCostRow, withLast: boolean): Cell[] => [
  ...names(row), text(null), text(null), num(null), num(null), text(null), num(row.price), num(row.recipe_cost), num(row.food_cost_pct),
  num(row.target_pct), num(row.margin), text(row.state), num(row.lines_without_rate), num(row.price_before_tax),
  ...(withLast ? [num(null), num(row.last_cost), text(null)] : []),
];
const ingredientCells = (row: FoodCostRow, line: FoodCostIngredient, withLast: boolean): Cell[] => [
  ...names(row), text(line.item_name), text(line.base_uom), num(line.quantity), num(line.rate), text(line.rate_source), num(null), num(line.line_cost),
  num(null), num(null), num(null), text(null), num(null), num(null),
  ...(withLast ? [num(line.last_rate), num(line.last_line_cost), text(line.last_is_fallback ? 'yes' : 'no')] : []),
];

/** Mahir 6.5 Food cost and margin (docs/engineering/mahir-6.5-food-cost-contract.md 4, 6): permission, then query or body, then read. */
export class FoodCostService {
  constructor(private readonly pool: Pool | undefined) {}

  private repository(): PgFoodCostRepository {
    if (!this.pool) throw new Error('The food cost report needs the database pool of the notifications module');
    return new PgFoodCostRepository(this.pool);
  }

  /** PKQ-182: item.cost.view. The report covers the whole menu of the branch, so never a kitchen login or a department screen (contract 4). */
  private viewer(context: unknown): AuthContext {
    const auth = requirePermission(context, 'item.cost.view');
    if (auth.role === 'KITCHEN' || auth.role === 'STATION') throw new AppError(403, 'FORBIDDEN', 'The food cost report is not for a kitchen login');
    return auth;
  }

  async report(context: unknown, rawQuery: unknown): Promise<FoodCostReport> {
    const auth = this.viewer(context);
    const query = foodCostQuerySchema.parse(rawQuery ?? {});
    const withIngredients = query.with_ingredients === 'true';
    if (withIngredients) requirePermission(auth, 'recipe.view');
    const data = await this.repository().read(query, STOCK_REPORT_MAX_ROWS, hasPermission(auth, 'purchase.view'), auth);
    if (data.rows.length > STOCK_REPORT_MAX_ROWS) throw tooLarge();
    const rows = data.rows.map(row => foodCostRow(row, (row.version_id !== null && data.lines.get(row.version_id)) || [], data.rates, data.last, withIngredients));
    return {
      price_type: query.price_type,
      rows: query.show === 'ALL' ? rows : rows.filter(row => row.state === query.show),
      summary: foodCostSummary(rows),
    };
  }

  async reportCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.report(context, rawQuery);
    const withLast = hasPermission(this.viewer(context), 'purchase.view');
    const lines = report.rows.flatMap(row => [itemCells(row, withLast), ...(row.ingredients ?? []).map(line => ingredientCells(row, line, withLast))]);
    return { filename: 'food-cost.csv', body: csvFile([...CSV_COLUMNS, ...(withLast ? CSV_LAST_COLUMNS : [])], lines) };
  }

  async targets(context: unknown, rawQuery: unknown): Promise<FoodCostTargets> {
    const auth = this.viewer(context);
    z.object({}).strict().parse(rawQuery ?? {});
    return { can_edit: isOwnerOrManager(auth.role), rows: await this.repository().targets(auth) };
  }

  /** PKQ-210: Owner and Manager, checked before the body is read and again on the user's row and by the database. */
  async saveTargets(context: unknown, rawBody: unknown): Promise<FoodCostTargets> {
    const auth = this.viewer(context);
    if (!isOwnerOrManager(auth.role)) throw ownerManagerOnly();
    const { changes } = foodCostTargetsSchema.parse(rawBody);
    return { can_edit: true, rows: await this.repository().saveTargets(changes, auth) };
  }
}
