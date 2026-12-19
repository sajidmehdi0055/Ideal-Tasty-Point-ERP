import type { z } from 'zod';
import {
  batchRecipeSaveSchema, MAX_RECIPE_LINES, moneySchema, quantitySchema, recipeLineOrderTypesSchema, recipeSaveSchema, wastePctSchema,
} from '../../inventory/domain/recipe.js';
import type { CsvRow, CsvTable } from './csv.js';
import { canonicalDecimal, exactKey, groupBy, itemLookup, looseIndex, looseKey, type EvaluatedRow, type RowIssue } from './evaluate.js';
import type { ImportSnapshot, RecipeImportKind } from './kinds.js';

/**
 * Mahir parity slice 5.2 recipe import (docs/engineering/mahir-5.2-recipe-tools-contract.md 3.3). One CSV row = one
 * recipe line; rows of one recipe are grouped by their target (menu size / add-on, or WIP item), adjacent or not.
 * Per recipe: ERROR when a row cannot be read or its target identified (that row alone), ALREADY_EXISTS when the
 * target has a version in force or waiting (all its rows; never overwritten, ADR-0017), ERROR on any other problem
 * (every row of the recipe, so a file is never half-read), otherwise NEW with the save command on the first row.
 * The command is the screen's save body; RecipeService.save validates it again at commit.
 */

type Values = Record<string, string>;
type Item = NonNullable<ImportSnapshot['recipeItems']>[number];
type Target = NonNullable<ImportSnapshot['recipeTargets']>[number];

/** A row's target: its id and the column the ALREADY_EXISTS message is about; or the issues that stop it. */
type TargetResult = { id: string; field: string } | { issues: RowIssue[] };

const WIP = 'WIP_SEMI_FINISHED';
const value = (values: Values, column: string) => values[column] ?? '';
const DECIMAL = /^[0-9]+(\.[0-9]+)?$/;

/** The first message of a Zod check of one cell, or null when it passes. */
function cellIssue<T>(schema: z.ZodType<T>, cell: unknown, field: string): { data?: T; issue?: RowIssue } {
  const result = schema.safeParse(cell);
  return result.success ? { data: result.data } : { issue: { field, message: result.error.issues[0]?.message ?? 'Invalid value' } };
}

/** "Unknown X" with the loose-name hint of the other kinds ("did you mean …"). */
function unknown(what: string, cell: string, hints: Map<string, string>, field: string): RowIssue {
  const hint = hints.get(looseKey(cell));
  return { field, message: `Unknown ${what} "${cell}"${hint ? ` (did you mean "${hint}"?)` : ''}` };
}

/** Menu sizes by menu item code or name + size name; add-ons by group name + add-on name (POS's read contract). */
function menuTargetLookup(targets: readonly Target[]) {
  const sizes = targets.filter(t => t.target_kind === 'SIZE' && t.menu_item_id !== null);
  const items = [...new Map(sizes.map(t => [t.menu_item_id!, { id: t.menu_item_id!, code: t.item_code, name: t.item_name }])).values()];
  const itemByCode = new Map(items.filter(i => i.code !== null).map(i => [i.code!.toLowerCase(), i]));
  const itemsByName = groupBy(items, i => exactKey(i.name));
  const itemHints = looseIndex(items, i => i.name);
  const addons = targets.filter(t => t.target_kind === 'ADDON');
  const addonGroups = groupBy(addons, t => exactKey(t.item_name));
  const groupHints = looseIndex(addons, t => t.item_name);

  return (values: Values): TargetResult => {
    const [menuItem, size, group, addon] = ['menu_item', 'size', 'addon_group', 'addon'].map(c => value(values, c)) as [string, string, string, string];
    const sizeForm = menuItem !== '' || size !== '';
    const addonForm = group !== '' || addon !== '';
    if (sizeForm && addonForm) {
      return { issues: [{ field: null, message: 'Give either menu_item + size or addon_group + addon on a row, not both' }] };
    }
    if (!sizeForm && !addonForm) {
      return { issues: [{ field: 'menu_item', message: 'A value is required: menu_item + size, or addon_group + addon' }] };
    }
    if (sizeForm) {
      const missing = [['menu_item', menuItem], ['size', size]].filter(([, v]) => v === '').map(([field]) => ({ field: field!, message: 'A value is required' }));
      if (missing.length > 0) return { issues: missing };
      const byCode = itemByCode.get(menuItem.toLowerCase());
      const named = byCode ? [byCode] : itemsByName.get(exactKey(menuItem)) ?? [];
      if (named.length > 1) {
        return { issues: [{ field: 'menu_item', message: `Several menu items are named "${menuItem}" (${named.map(i => i.code ?? 'no code').join(', ')}); use the code` }] };
      }
      const item = named[0];
      if (!item) return { issues: [unknown('menu item', menuItem, itemHints, 'menu_item')] };
      const found = sizes.filter(t => t.menu_item_id === item.id && exactKey(t.size_name) === exactKey(size));
      if (found.length !== 1) {
        return { issues: [{ field: 'size', message: found.length === 0 ? `Unknown size "${size}" of "${item.name}"` : `Several sizes of "${item.name}" are named "${size}"` }] };
      }
      return { id: found[0]!.target_id, field: 'size' };
    }
    const missing = [['addon_group', group], ['addon', addon]].filter(([, v]) => v === '').map(([field]) => ({ field: field!, message: 'A value is required' }));
    if (missing.length > 0) return { issues: missing };
    const inGroup = addonGroups.get(exactKey(group));
    if (!inGroup) return { issues: [unknown('add-on group', group, groupHints, 'addon_group')] };
    const found = inGroup.filter(t => exactKey(t.size_name) === exactKey(addon));
    if (found.length !== 1) {
      return { issues: [{ field: 'addon', message: found.length === 0 ? `Unknown add-on "${addon}" in group "${inGroup[0]!.item_name}"` : `Several add-ons named "${addon}" are in groups named "${group}"` }] };
    }
    return { id: found[0]!.target_id, field: 'addon' };
  };
}

/** A batch recipe's target: an active WIP / semi-finished stock item (code or name). */
function batchTargetLookup(findItem: ReturnType<typeof itemLookup<Item>>) {
  return (values: Values): TargetResult => {
    const cell = value(values, 'wip_item');
    if (cell === '') return { issues: [{ field: 'wip_item', message: 'A value is required' }] };
    const found = findItem(cell, 'wip_item');
    if (!found.record) return { issues: [found.issue!] };
    const item = found.record;
    if (item.primary_item_type !== WIP) return { issues: [{ field: 'wip_item', message: `${item.item_code} "${item.item_name}" is not a WIP / semi-finished item` }] };
    if (!item.active) return { issues: [{ field: 'wip_item', message: `Item ${item.item_code} "${item.item_name}" is inactive` }] };
    return { id: item.id, field: 'wip_item' };
  };
}

/** The unit of a line: empty or the base unit name = base unit; else the pack unit name of exactly one active pack. */
function unitLookup(packs: NonNullable<ImportSnapshot['recipePacks']>) {
  const byItem = groupBy(packs.filter(p => p.active), p => p.item_id);
  return (item: Item, cell: string): { pack?: string | null; issue?: RowIssue } => {
    if (cell === '' || exactKey(cell) === exactKey(item.base_uom)) return { pack: null };
    const matches = (byItem.get(item.id) ?? []).filter(p => exactKey(p.pack_unit) === exactKey(cell));
    if (matches.length === 1) return { pack: matches[0]!.id };
    return {
      issue: {
        field: 'unit',
        message: matches.length > 1
          ? `Several active packs of ${item.item_code} use "${cell}"; use the base unit "${item.base_uom}"`
          : `"${cell}" is not the base unit "${item.base_uom}" or an active pack unit of ${item.item_code} "${item.item_name}"`,
      },
    };
  };
}

/** order_types: empty = all; else `;`-separated codes in any case (5.1 rules). */
function orderTypesOf(cell: string): { types?: string[]; issue?: RowIssue } {
  if (cell === '') return {};
  const types = cell.split(';').map(part => part.trim().toUpperCase());
  if (types.some(type => type === '')) return { issue: { field: 'order_types', message: 'Separate order types with ";" (e.g. DINE_IN;TAKEAWAY), without empty parts' } };
  const checked = cellIssue(recipeLineOrderTypesSchema, types, 'order_types');
  return checked.issue ? { issue: checked.issue } : { types };
}

/** Header columns given on the recipe's first row; later rows empty or equal. Compared as decimals / names / text. */
const HEADER_COLUMNS: Readonly<Record<RecipeImportKind, readonly string[]>> = {
  menu_recipes: ['group'],
  batch_recipes: ['output_quantity', 'extra_cost', 'instructions', 'group'],
};
const sameHeader = (column: string, a: string, b: string) =>
  (column === 'group' ? exactKey(a) === exactKey(b)
    : column === 'instructions' ? a === b
      : DECIMAL.test(a) && DECIMAL.test(b) ? canonicalDecimal(a) === canonicalDecimal(b) : a === b);

interface Recipe { targetId: string; field: string; rows: CsvRow[] }

export function evaluateRecipeRows(kind: RecipeImportKind, table: CsvTable, snapshot: ImportSnapshot): EvaluatedRow[] {
  const items = snapshot.recipeItems ?? [];
  const findItem = itemLookup(items);
  const findTarget = kind === 'menu_recipes' ? menuTargetLookup(snapshot.recipeTargets ?? []) : batchTargetLookup(findItem);
  const findUnit = unitLookup(snapshot.recipePacks ?? []);
  const heads = new Map((snapshot.recipeHeads ?? []).map(head => [head.target_id, head]));
  const groups = groupBy(snapshot.recipeGroups ?? [], g => exactKey(g.name));
  const groupHints = looseIndex(snapshot.recipeGroups ?? [], g => g.name);

  const results = new Map<number, EvaluatedRow>();
  const recipes = new Map<string, Recipe>();
  for (const csvRow of table.rows) {
    const base = { row: csvRow.row, values: csvRow.values };
    if (csvRow.shapeError) {
      results.set(csvRow.row, { ...base, status: 'ERROR', issues: [{ field: null, message: csvRow.shapeError }] });
      continue;
    }
    const target = findTarget(csvRow.values);
    if ('issues' in target) {
      results.set(csvRow.row, { ...base, status: 'ERROR', issues: target.issues });
      continue;
    }
    const recipe = recipes.get(target.id) ?? { targetId: target.id, field: target.field, rows: [] };
    recipe.rows.push(csvRow);
    recipes.set(target.id, recipe);
  }

  for (const recipe of recipes.values()) {
    const head = heads.get(recipe.targetId);
    if (head) {
      const message = head.active_no !== null
        ? `Recipe already exists (v${head.active_no}); change it on the recipe screen`
        : `Recipe already exists (v${head.pending_no}, waiting for approval); change it on the recipe screen`;
      for (const csvRow of recipe.rows) {
        results.set(csvRow.row, { row: csvRow.row, values: csvRow.values, status: 'ALREADY_EXISTS', issues: [{ field: recipe.field, message }] });
      }
      continue;
    }
    for (const row of evaluateRecipe(kind, recipe, { findItem, findUnit, groups, groupHints })) results.set(row.row, row);
  }
  return table.rows.map(csvRow => results.get(csvRow.row)!);
}

interface Lookups {
  findItem: ReturnType<typeof itemLookup<Item>>;
  findUnit: ReturnType<typeof unitLookup>;
  groups: Map<string, NonNullable<ImportSnapshot['recipeGroups']>>;
  groupHints: Map<string, string>;
}

/** One recipe with no version in force or waiting: its lines and header checked, then NEW (command on the first row) or ERROR. */
function evaluateRecipe(kind: RecipeImportKind, recipe: Recipe, lookups: Lookups): EvaluatedRow[] {
  const batch = kind === 'batch_recipes';
  const first = recipe.rows[0]!;
  const issuesOf = new Map<number, RowIssue[]>(recipe.rows.map(r => [r.row, []]));
  const add = (row: number, issue: RowIssue) => issuesOf.get(row)!.push(issue);
  const lines: Record<string, unknown>[] = [];
  const seen = new Map<string, number>();

  for (const [index, csvRow] of recipe.rows.entries()) {
    const values = csvRow.values;
    if (index >= MAX_RECIPE_LINES) add(csvRow.row, { field: null, message: `A recipe has at most ${MAX_RECIPE_LINES} lines` });
    for (const column of HEADER_COLUMNS[kind]) {
      if (index > 0 && value(values, column) !== '' && !sameHeader(column, value(values, column), value(first.values, column))) {
        add(csvRow.row, { field: column, message: `Differs from the recipe's first row (row ${first.row}); leave it empty or write the same value` });
      }
    }
    const stockCell = value(values, 'stock_item');
    const quantity = value(values, 'quantity');
    if (stockCell === '') add(csvRow.row, { field: 'stock_item', message: 'A value is required' });
    if (quantity === '') add(csvRow.row, { field: 'quantity', message: 'A value is required' });
    else {
      const checked = cellIssue(quantitySchema(), quantity, 'quantity');
      if (checked.issue) add(csvRow.row, checked.issue);
    }
    let line: Record<string, unknown> | null = null;
    if (stockCell !== '') {
      const found = lookups.findItem(stockCell, 'stock_item');
      const item = found.record;
      if (!item) add(csvRow.row, found.issue!);
      else if (!item.active) add(csvRow.row, { field: 'stock_item', message: `Item ${item.item_code} "${item.item_name}" is inactive` });
      else if (batch && item.id === recipe.targetId) add(csvRow.row, { field: 'stock_item', message: 'This is the item being made; a batch recipe cannot contain it' });
      else {
        const earlier = seen.get(item.id);
        if (earlier !== undefined) add(csvRow.row, { field: 'stock_item', message: `Same stock item as row ${earlier}` });
        else seen.set(item.id, csvRow.row);
        const unit = lookups.findUnit(item, value(values, 'unit'));
        if (unit.issue) add(csvRow.row, unit.issue);
        line = { item_id: item.id, pack_variant_id: unit.pack ?? null, quantity };
      }
    }
    if (batch) {
      const waste = value(values, 'waste_pct');
      const checked = waste === '' ? {} : cellIssue(wastePctSchema, waste, 'waste_pct');
      if (checked.issue) add(csvRow.row, checked.issue);
      if (line) line.waste_pct = waste === '' ? '0' : waste;
    } else {
      const types = orderTypesOf(value(values, 'order_types'));
      if (types.issue) add(csvRow.row, types.issue);
      if (line && types.types) line.order_types = types.types;
    }
    if (line) lines.push(line);
  }

  // The header (first row): group, and for a batch recipe output, extra cost and instructions.
  const header: Record<string, unknown> = {};
  if (batch) {
    const output = value(first.values, 'output_quantity');
    if (output === '') add(first.row, { field: 'output_quantity', message: 'A value is required on the recipe\'s first row' });
    else {
      const checked = cellIssue(quantitySchema('output_quantity'), output, 'output_quantity');
      if (checked.issue) add(first.row, checked.issue);
      header.output_quantity = output;
    }
    const extra = value(first.values, 'extra_cost');
    if (extra !== '') {
      const checked = cellIssue(moneySchema('extra_cost'), extra, 'extra_cost');
      if (checked.issue) add(first.row, checked.issue);
      header.extra_cost = extra;
    }
    const instructions = value(first.values, 'instructions');
    if (instructions !== '') header.instructions = instructions;
  }
  let groupId: string | null = null;
  const groupCell = value(first.values, 'group');
  if (groupCell !== '') {
    const group = lookups.groups.get(exactKey(groupCell))?.[0];
    if (!group) add(first.row, unknown('recipe group', groupCell, lookups.groupHints, 'group'));
    else if (!group.active) add(first.row, { field: 'group', message: `Recipe group "${group.name}" is switched off` });
    else groupId = group.id;
  }

  const body = { base_version_id: null, lines, ...header };
  if ([...issuesOf.values()].every(list => list.length === 0)) {
    // The screen's own schema, as RecipeService.save will apply it (anything the column checks above did not cover).
    const checked = (batch ? batchRecipeSaveSchema : recipeSaveSchema).safeParse(body);
    if (!checked.success) for (const issue of checked.error.issues) add(first.row, { field: null, message: issue.message });
  }

  const firstError = recipe.rows.find(r => issuesOf.get(r.row)!.length > 0);
  return recipe.rows.map((csvRow, index): EvaluatedRow => {
    const base = { row: csvRow.row, values: csvRow.values };
    const own = issuesOf.get(csvRow.row)!;
    if (firstError) {
      return { ...base, status: 'ERROR', issues: own.length > 0 ? own : [{ field: null, message: `Recipe has errors in row ${firstError.row}` }] };
    }
    return index === 0
      ? { ...base, status: 'NEW', issues: [], command: { kind, target_id: recipe.targetId, body, group_id: groupId } }
      : { ...base, status: 'NEW', issues: [] };
  });
}
