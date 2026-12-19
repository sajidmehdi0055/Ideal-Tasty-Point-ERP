import { csvTextValue } from '../../platform/text/csv.js';
import { MENU_EXPORT_COLUMNS } from '../../pos/domain/menu-export.js';
import type { MenuImportSize } from '../../pos/domain/menu-import.js';
import { moneyText, nameKey, paisa, sizePatchSchema, type SizePatch } from '../../pos/domain/schemas.js';
import type { CsvTable } from './csv.js';
import { canonicalDecimal, groupBy, type EvaluatedRow, type ImportCommand, type RowIssue } from './evaluate.js';
import type { ImportSnapshot, MenuImportKind } from './kinds.js';

/**
 * Mahir parity 3.7 menu import (docs/engineering/mahir-3.7-menu-export-import-contract.md I-1). Rows of the menu
 * export read back: a size by item `code` + `size` name (menu_sizes, menu_prices) or an add-on by `group` + `addon`
 * (menu_prices). A row only UPDATEs an existing record (never creates one); it is UNCHANGED when it changes nothing.
 * menu_sizes changes size_name_ur, variant, size_active and price; menu_prices changes price only. Every other column
 * may be left as exported (or empty): a different value is an ERROR, never silently ignored.
 */

/** The rights the file's changes need; a missing right turns those rows into ERROR (preview) or 403 (commit). */
export interface MenuImportRights { price: boolean; manage: boolean }
export type MenuRight = 'menu.price' | 'menu.manage';

const SIZE_FORM: ReadonlySet<string> = new Set(MENU_EXPORT_COLUMNS.items);
const ADDON_FORM: ReadonlySet<string> = new Set(MENU_EXPORT_COLUMNS.addons);
/** The columns of one size (or one add-on) of an export row; all empty = a row of an item without sizes (group without add-ons). */
const SIZE_OWN = ['size', 'size_name_ur', 'variant', 'price', 'size_sort_order', 'size_active'];
const ADDON_OWN = ['addon', 'addon_name_ur', 'price', 'addon_active'];
const UPDATABLE: Readonly<Record<MenuImportKind, ReadonlySet<string>>> = {
  menu_sizes: new Set(['size_name_ur', 'variant', 'size_active', 'price']),
  menu_prices: new Set(['price']),
};
const KEY_COLUMNS = new Set(['code', 'size', 'group', 'addon']);
const BOOLEAN_COLUMNS = new Set(['item_active', 'available', 'size_active', 'group_active', 'addon_active']);
const NUMBER_COLUMNS = new Set(['price', 'size_sort_order', 'min_select', 'max_select']);
const DECIMAL = /^[0-9]+(\.[0-9]+)?$/;

type Values = Record<string, string>;
type Current = Record<string, unknown>;

/** The record's current value as the export writes it. */
const shown = (value: unknown) => (value === null || value === undefined ? '' : String(value));

/** A cell that is given and differs from the record (letter case and spaces of names, number format ignored). */
function differs(column: string, cell: string, current: unknown): boolean {
  if (BOOLEAN_COLUMNS.has(column)) return cell.toLowerCase() !== shown(current);
  if (NUMBER_COLUMNS.has(column)) {
    return current === null || !DECIMAL.test(cell) || canonicalDecimal(cell) !== canonicalDecimal(shown(current));
  }
  if (column === 'kind') return cell.toUpperCase() !== shown(current);
  return nameKey(cell) !== nameKey(shown(current));
}

function readOnlyIssues(values: Values, current: Current, columns: readonly string[], skip: ReadonlySet<string>): RowIssue[] {
  return columns.filter(column => !skip.has(column) && !KEY_COLUMNS.has(column) && (values[column] ?? '') !== ''
    && differs(column, values[column]!, current[column]))
    .map(column => ({
      field: column,
      message: `This import does not change ${column} (now "${shown(current[column])}"); leave it as exported or change it on the menu screen`,
    }));
}

const required = (field: string, message = 'A value is required'): RowIssue => ({ field, message });

function parseFlag(cell: string, field: string): { value?: boolean; issue?: RowIssue } {
  const lower = cell.toLowerCase();
  if (lower === 'true' || lower === 'false') return { value: lower === 'true' };
  return { issue: { field, message: 'Write true or false' } };
}

/** The price cell: empty = unchanged; else a price; a change needs menu.price. */
function priceChange(cell: string, current: string, rights: MenuImportRights, needs: Set<MenuRight>, issues: RowIssue[]): string | null {
  if (cell === '') return null;
  const parsed = moneyText.safeParse(cell);
  if (!parsed.success) {
    issues.push({ field: 'price', message: `price ${parsed.error.issues[0]?.message ?? 'is not valid'}` });
    return null;
  }
  if (paisa(parsed.data) === paisa(current)) return null;
  needs.add('menu.price');
  if (!rights.price) issues.push({ field: 'price', message: 'Changing a price needs the permission "menu.price"' });
  return parsed.data;
}

interface Pending { row: number; size: MenuImportSize; activeAfter: boolean; switchesOff: boolean }

export function evaluateMenuRows(kind: MenuImportKind, table: CsvTable, snapshot: ImportSnapshot, rights: MenuImportRights):
  { rows: EvaluatedRow[]; needs: Set<MenuRight> } {
  const sizes = snapshot.menuSizes ?? [];
  const addons = snapshot.menuAddons ?? [];
  const variants = snapshot.menuVariants ?? [];
  const sizesByCode = groupBy(sizes.filter(s => s.code !== null), s => s.code!.toLowerCase());
  const groupsByName = groupBy(addons, a => nameKey(a.group));
  const variantsByName = groupBy(variants, v => nameKey(v.name));
  const sizesByItem = groupBy(sizes, s => s.item_id);
  const needs = new Set<MenuRight>();
  const firstRow = new Map<string, number>();
  const pending: Pending[] = [];
  const columns = table.columns;

  const rows = table.rows.map((csvRow): EvaluatedRow => {
    const base = { row: csvRow.row, values: csvRow.values };
    if (csvRow.shapeError) return { ...base, status: 'ERROR', issues: [{ field: null, message: csvRow.shapeError }] };
    const values: Values = Object.fromEntries(Object.entries(csvRow.values).map(([k, v]) => [k, csvTextValue(v)]));
    const cell = (column: string) => values[column] ?? '';
    const sizeForm = cell('code') !== '' || cell('size') !== '';
    const addonForm = cell('group') !== '' || cell('addon') !== '';
    if (kind === 'menu_prices' && sizeForm && addonForm) {
      return { ...base, status: 'ERROR', issues: [{ field: null, message: 'Give either code + size or group + addon on a row, not both' }] };
    }
    const asAddon = kind === 'menu_prices' && !sizeForm && (addonForm || columns.includes('group'));
    const own = asAddon ? ADDON_OWN : SIZE_OWN;
    if (own.every(column => cell(column) === '')) {
      return { ...base, status: 'UNCHANGED', issues: [{ field: null, message: asAddon ? 'No add-on on this row: nothing to change' : 'No size on this row: nothing to change' }] };
    }
    const form = asAddon ? ADDON_FORM : SIZE_FORM;
    const foreign = columns.filter(column => !form.has(column) && cell(column) !== '')
      .map(column => ({ field: column, message: `Not used on ${asAddon ? 'an add-on' : 'a size'} row; leave it empty` }));
    if (foreign.length > 0) return { ...base, status: 'ERROR', issues: foreign };

    if (asAddon) return addonRow(base, values);
    return sizeRow(base, values);
  });

  function addonRow(base: Pick<EvaluatedRow, 'row' | 'values'>, values: Values): EvaluatedRow {
    const missing = ['group', 'addon'].filter(column => (values[column] ?? '') === '').map(column => required(column));
    if (missing.length > 0) return { ...base, status: 'ERROR', issues: missing };
    const inGroups = groupsByName.get(nameKey(values.group!)) ?? [];
    if (inGroups.length === 0) return { ...base, status: 'ERROR', issues: [{ field: 'group', message: `Unknown add-on group "${values.group}"` }] };
    const found = inGroups.filter(a => nameKey(a.addon) === nameKey(values.addon!));
    if (found.length !== 1) {
      return { ...base, status: 'ERROR', issues: [{ field: 'addon', message: found.length === 0
        ? `Unknown add-on "${values.addon}" in group "${inGroups[0]!.group}"` : `Several add-ons named "${values.addon}" are in groups named "${values.group}"` }] };
    }
    const addon = found[0]!;
    const earlier = firstRow.get(`A:${addon.addon_id}`);
    if (earlier !== undefined) return { ...base, status: 'ERROR', issues: [{ field: 'addon', message: `Same add-on as row ${earlier}; each add-on once per file` }] };
    firstRow.set(`A:${addon.addon_id}`, base.row);
    const issues = readOnlyIssues(values, addon as unknown as Current, columns, UPDATABLE[kind]);
    const price = priceChange(values.price ?? '', addon.price, rights, needs, issues);
    if (issues.length > 0) return { ...base, status: 'ERROR', issues };
    if (price === null) return { ...base, status: 'UNCHANGED', issues: [] };
    const command: ImportCommand = { kind, price: { target: 'ADDON', id: addon.addon_id, price, expected_price: addon.price } };
    return { ...base, status: 'UPDATE', issues: [], command };
  }

  function sizeRow(base: Pick<EvaluatedRow, 'row' | 'values'>, values: Values): EvaluatedRow {
    const code = values.code ?? '';
    const sizeName = values.size ?? '';
    if (code === '') {
      return { ...base, status: 'ERROR', issues: [required('code',
        'A value is required: the item\'s code. An item without a code cannot be updated; give the item a code on the menu screen and export again')] };
    }
    if (sizeName === '') return { ...base, status: 'ERROR', issues: [required('size')] };
    const ofCode = sizesByCode.get(code.toLowerCase()) ?? [];
    const items = new Set(ofCode.map(s => s.item_id));
    if (items.size === 0) return { ...base, status: 'ERROR', issues: [{ field: 'code', message: `Unknown item code "${code}"` }] };
    if (items.size > 1) return { ...base, status: 'ERROR', issues: [{ field: 'code', message: `Several items have the code "${code}"` }] };
    const found = ofCode.filter(s => nameKey(s.size) === nameKey(sizeName));
    if (found.length !== 1) {
      return { ...base, status: 'ERROR', issues: [{ field: 'size', message: found.length === 0
        ? `Unknown size "${sizeName}" of "${ofCode[0]!.name}"` : `Several sizes of "${ofCode[0]!.name}" are named "${sizeName}"` }] };
    }
    const size = found[0]!;
    const earlier = firstRow.get(`S:${size.size_id}`);
    if (earlier !== undefined) return { ...base, status: 'ERROR', issues: [{ field: 'size', message: `Same size as row ${earlier}; each size once per file` }] };
    firstRow.set(`S:${size.size_id}`, base.row);

    const updatable = UPDATABLE[kind];
    const issues = readOnlyIssues(values, size as unknown as Current, columns, updatable);
    const patch: SizePatch = {};
    if (updatable.has('size_name_ur') && columns.includes('size_name_ur')) {
      const parsed = sizePatchSchema.safeParse({ name_ur: values.size_name_ur ?? '' });
      if (!parsed.success) issues.push({ field: 'size_name_ur', message: parsed.error.issues[0]?.message ?? 'Invalid value' });
      else if ((parsed.data.name_ur ?? null) !== size.size_name_ur) patch.name_ur = parsed.data.name_ur ?? null;
    }
    if (updatable.has('variant') && columns.includes('variant')) {
      const name = values.variant ?? '';
      const matches = name === '' ? [] : variantsByName.get(nameKey(name)) ?? [];
      if (name !== '' && matches.length !== 1) {
        issues.push({ field: 'variant', message: matches.length === 0 ? `Unknown variant "${name}"` : `Several variants are named "${name}"` });
      } else {
        const next = matches[0]?.id ?? null;
        if (next !== size.variant_id) {
          if (next !== null && size.kind === 'DEAL') issues.push({ field: 'variant', message: 'A deal\'s size is not linked to a variant' });
          else if (next !== null && !matches[0]!.active) issues.push({ field: 'variant', message: `Variant "${matches[0]!.name}" is switched off` });
          else patch.variant_id = next;
        }
      }
    }
    if (updatable.has('size_active') && (values.size_active ?? '') !== '') {
      const flag = parseFlag(values.size_active!, 'size_active');
      if (flag.issue) issues.push(flag.issue);
      else if (flag.value !== size.size_active) {
        if (!flag.value && size.kind === 'DEAL') issues.push({ field: 'size_active', message: 'A deal\'s size cannot be switched off' });
        else patch.active = flag.value!;
      }
    }
    if (Object.keys(patch).length > 0) {
      needs.add('menu.manage');
      if (!rights.manage) issues.push({ field: null, message: 'Changing a size needs the permission "menu.manage"' });
    }
    const price = priceChange(values.price ?? '', size.price, rights, needs, issues);
    if (issues.length > 0) return { ...base, status: 'ERROR', issues };
    if (Object.keys(patch).length === 0 && price === null) return { ...base, status: 'UNCHANGED', issues: [] };
    const command: ImportCommand = {
      kind,
      ...(Object.keys(patch).length > 0 ? { size: { item_id: size.item_id, size_id: size.size_id, patch } } : {}),
      ...(price === null ? {} : { price: { target: 'SIZE' as const, id: size.size_id, price, expected_price: size.price } }),
    };
    if (patch.active !== undefined) pending.push({ row: base.row, size, activeAfter: patch.active, switchesOff: !patch.active });
    return { ...base, status: 'UPDATE', issues: [], command };
  }

  // An active item keeps at least one active size after the whole file (writeSizeUpdate's rule, checked across rows).
  const finalActive = new Map(pending.map(p => [p.size.size_id, p.activeAfter]));
  const blocked = new Set<number>();
  for (const p of pending) {
    if (!p.switchesOff || !p.size.item_active) continue;
    const itemSizes = sizesByItem.get(p.size.item_id) ?? [];
    if (!itemSizes.some(s => finalActive.get(s.size_id) ?? s.size_active)) blocked.add(p.row);
  }
  const result = rows.map(row => (blocked.has(row.row)
    ? { row: row.row, values: row.values, status: 'ERROR' as const, issues: [{ field: 'size_active', message: 'An active item needs at least one active size' }] }
    : row));
  return { rows: result, needs };
}
