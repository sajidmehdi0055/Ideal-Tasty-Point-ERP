import type { z } from 'zod';
import { brandInputSchema, type BrandInput } from '../../inventory/domain/brand.js';
import { itemInputSchema, type ItemInput } from '../../inventory/domain/item.js';
import { packVariantInputSchema, type PackVariantInput } from '../../inventory/domain/pack-variant.js';
import { stockLocationInputSchema, type StockLocationInput } from '../../inventory/domain/stock-location.js';
import { openingStockInputSchema, type OpeningStockInput } from '../../inventory/domain/stock.js';
import { supplierInputSchema, type SupplierInput } from '../../inventory/domain/supplier.js';
import { uomInputSchema, type UomInput } from '../../inventory/domain/uom.js';
import type { CsvRow, CsvTable } from './csv.js';
import { evaluateRecipeRows } from './evaluate-recipes.js';
import type { MenuImportPriceChange, MenuImportSizeChange } from '../../pos/domain/menu-import.js';
import { isMenuImportKind, isRecipeImportKind, KIND_COLUMNS, type ImportKind, type ImportSnapshot, type MenuImportKind, type RecipeImportKind } from './kinds.js';

/** UPDATE / UNCHANGED: Mahir 3.7 menu imports only (they change existing records; they never create one). */
export const ROW_STATUSES = ['NEW', 'ALREADY_EXISTS', 'DUPLICATE_IN_FILE', 'POSSIBLE_DUPLICATE', 'ERROR', 'UPDATE', 'UNCHANGED'] as const;
export type RowStatus = typeof ROW_STATUSES[number];

/** `field` is the CSV column the issue is about, or null for the whole row. */
export interface RowIssue { field: string | null; message: string }

/** What a NEW (or confirmed) row inserts, in the body shape of the screen's service. */
export type ImportCommand =
  | { kind: 'units'; body: UomInput }
  | { kind: 'brands'; body: BrandInput }
  | { kind: 'suppliers'; body: SupplierInput }
  | { kind: 'locations'; body: Omit<StockLocationInput, 'parent_id'>; parent: { id: string } | { row: number } | null }
  | { kind: 'items'; body: ItemInput }
  | { kind: 'pack_variants'; body: PackVariantInput }
  | { kind: 'opening_stock'; body: OpeningStockInput }
  /** 5.2: on a recipe's first row only: the save body of the screen (RecipeService.save) and the group to set after it. */
  | { kind: RecipeImportKind; target_id: string; body: Record<string, unknown>; group_id: string | null }
  /** 3.7: on an UPDATE row: its size change and / or its price change (the row number is added at commit). */
  | { kind: MenuImportKind; size?: Omit<MenuImportSizeChange, 'row'>; price?: Omit<MenuImportPriceChange, 'row'> };

export interface EvaluatedRow {
  row: number;
  status: RowStatus;
  values: Record<string, string>;
  issues: RowIssue[];
  /** Present for rows that would be inserted (NEW, POSSIBLE_DUPLICATE). Never sent to the client. */
  command?: ImportCommand;
}

/** Same key as the database's case-insensitive unique indexes: lower(btrim(name)). */
export function exactKey(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Names that differ only by letter case, spaces or punctuation share this key
 * (ADR-0017 POSSIBLE_DUPLICATE). Compatibility normalisation (NFKC) also folds
 * different Unicode spellings of the same Urdu letters. Urdu / English
 * synonyms are not detected (INV-09).
 */
export function looseKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

/** "016.500" → "16.5", "16.000000" → "16": NUMERIC equality as text. */
export function canonicalDecimal(value: string): string {
  const [whole = '0', fraction = ''] = value.split('.');
  const trimmedWhole = whole.replace(/^0+(?=\d)/, '');
  const trimmedFraction = fraction.replace(/0+$/, '');
  return trimmedFraction === '' ? trimmedWhole : `${trimmedWhole}.${trimmedFraction}`;
}

/** Valid only for schema checks of rows whose references are resolved separately. */
const PLACEHOLDER_ID = '00000000-0000-4000-8000-000000000000';
const ITEM_CODE = /^ITM-\d+$/i;

interface Analysis {
  /** Problems that stop the row from being identified (missing or unknown reference, bad key value). */
  keyIssues: RowIssue[];
  /** Identity of the record the row describes. */
  key?: string;
  /** For name-identified kinds: the POSSIBLE_DUPLICATE key and the name to show. */
  loose?: string;
  /** Set when a record with this key already exists (its description). */
  existing?: string;
  /** Problems that matter only when the row would be inserted. */
  issues: RowIssue[];
  command?: ImportCommand;
  /** The column that holds the key, for ALREADY_EXISTS / DUPLICATE messages. */
  keyField: string;
}

interface Analyser {
  analyse(values: Record<string, string>, earlier: (key: string) => EvaluatedRow | undefined): Analysis;
  /** Database records by loose key (name-identified kinds), for POSSIBLE_DUPLICATE. */
  existingLoose?: Map<string, string>;
}

export function schemaIssues<T>(schema: z.ZodType<T>, body: Record<string, unknown>, fieldFor: Record<string, string> = {}):
  { data?: T; issues: RowIssue[] } {
  const result = schema.safeParse(body);
  if (result.success) return { data: result.data, issues: [] };
  return {
    issues: result.error.issues.map(issue => {
      const path = issue.path[0] === undefined ? null : String(issue.path[0]);
      return { field: path === null ? null : (fieldFor[path] ?? path), message: issue.message };
    }),
  };
}

const optional = (value: string | undefined) => (value === undefined || value === '' ? undefined : value);
/** Fixed choices (unit_type, type, location_type, primary_item_type) are accepted in any letter case. */
const upper = (value: string | undefined) => value?.toUpperCase();

export function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k);
    if (list) list.push(row); else map.set(k, [row]);
  }
  return map;
}

export function looseIndex<T>(rows: readonly T[], name: (row: T) => string): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of rows) {
    const k = looseKey(name(row));
    if (k !== '' && !map.has(k)) map.set(k, name(row));
  }
  return map;
}

/** Finds a named record by its exact (case-insensitive) name, with a "did you mean" hint. */
function namedLookup<T extends { name: string }>(rows: readonly T[], what: string) {
  const byName = groupBy(rows, row => exactKey(row.name));
  const byLoose = looseIndex(rows, row => row.name);
  return (value: string, field: string): { record?: T; issue?: RowIssue } => {
    const record = byName.get(exactKey(value))?.[0];
    if (record) return { record };
    const hint = byLoose.get(looseKey(value));
    return { issue: { field, message: `Unknown ${what} "${value}"${hint ? ` (did you mean "${hint}"?)` : ''}` } };
  };
}

/** Finds a stock item by its code (ITM-…) or its exact name; several items of the name -> use the code. */
export function itemLookup<T extends { item_code: string; item_name: string }>(items: readonly T[]) {
  const byCode = new Map(items.map(item => [item.item_code.toUpperCase(), item]));
  const byName = groupBy(items, item => exactKey(item.item_name));
  const byLoose = looseIndex(items, item => item.item_name);
  return (value: string, field: string): { record?: T; issue?: RowIssue } => {
    if (ITEM_CODE.test(value)) {
      const record = byCode.get(value.toUpperCase());
      return record ? { record } : { issue: { field, message: `Unknown item code "${value}"` } };
    }
    const matches = byName.get(exactKey(value)) ?? [];
    if (matches.length === 1) return { record: matches[0]! };
    if (matches.length > 1) {
      return { issue: { field, message: `Several items are named "${value}" (${matches.map(m => m.item_code).join(', ')}); use the item code` } };
    }
    const hint = byLoose.get(looseKey(value));
    return { issue: { field, message: `Unknown item "${value}"${hint ? ` (did you mean "${hint}"?)` : ''}` } };
  };
}

/** Units, brands, suppliers: identified by name, validated by the screen's create schema. */
function namedMasterAnalyser<T>(
  existing: readonly { name: string }[], schema: z.ZodType<T>, toBody: (values: Record<string, string>) => Record<string, unknown>,
  command: (data: T) => ImportCommand,
): Analyser {
  const byName = groupBy(existing, row => exactKey(row.name));
  return {
    existingLoose: looseIndex(existing, row => row.name),
    analyse(values) {
      const name = values.name ?? '';
      const found = byName.get(exactKey(name))?.[0];
      const { data, issues } = schemaIssues(schema, toBody(values));
      return {
        keyIssues: [], key: exactKey(name), loose: looseKey(name), keyField: 'name', issues,
        ...(found ? { existing: `"${found.name}"` } : {}),
        ...(data === undefined ? {} : { command: command(data) }),
      };
    },
  };
}

function createAnalyser(kind: Exclude<ImportKind, RecipeImportKind | MenuImportKind>, snapshot: ImportSnapshot): Analyser {
  switch (kind) {
    case 'units':
      return namedMasterAnalyser(snapshot.units ?? [], uomInputSchema,
        v => ({ name: v.name, unit_type: upper(v.unit_type) }), body => ({ kind: 'units', body }));
    case 'brands':
      return namedMasterAnalyser(snapshot.brands ?? [], brandInputSchema,
        v => ({ name: v.name }), body => ({ kind: 'brands', body }));
    case 'suppliers':
      return namedMasterAnalyser(snapshot.suppliers ?? [], supplierInputSchema,
        v => ({ name: v.name, contact: optional(v.contact), type: upper(v.type) }), body => ({ kind: 'suppliers', body }));
    case 'locations': return locationAnalyser(snapshot);
    case 'items': return itemAnalyser(snapshot);
    case 'pack_variants': return packVariantAnalyser(snapshot);
    case 'opening_stock': return openingStockAnalyser(snapshot);
  }
}

function locationAnalyser(snapshot: ImportSnapshot): Analyser {
  const locations = snapshot.locations ?? [];
  const byName = groupBy(locations, row => exactKey(row.name));
  return {
    existingLoose: looseIndex(locations, row => row.name),
    analyse(values, earlier) {
      const name = values.name ?? '';
      const parentName = optional(values.parent);
      const found = byName.get(exactKey(name))?.[0];
      const checked = schemaIssues(stockLocationInputSchema,
        { name, location_type: upper(values.location_type), parent_id: parentName === undefined ? undefined : PLACEHOLDER_ID },
        { parent_id: 'parent' });
      const issues = [...checked.issues];
      let parent: { id: string } | { row: number } | null = null;
      if (parentName !== undefined) {
        const inDatabase = byName.get(exactKey(parentName))?.[0];
        const inFile = inDatabase ? undefined : earlier(exactKey(parentName));
        if (inDatabase) {
          if (inDatabase.location_type === 'FREEZER') issues.push({ field: 'parent', message: `"${inDatabase.name}" is a freezer; a freezer's parent must be a store or kitchen` });
          else if (!inDatabase.active) issues.push({ field: 'parent', message: `Location "${inDatabase.name}" is inactive` });
          else parent = { id: inDatabase.id };
        } else if (inFile) {
          const type = inFile.values.location_type?.toUpperCase();
          if (inFile.status === 'ERROR') issues.push({ field: 'parent', message: `The parent "${parentName}" (row ${inFile.row}) has errors` });
          else if (type !== 'STORE' && type !== 'KITCHEN') issues.push({ field: 'parent', message: `"${parentName}" (row ${inFile.row}) is not a store or kitchen` });
          else parent = { row: inFile.row };
        } else {
          issues.push({ field: 'parent', message: `Unknown location "${parentName}"; it must already exist or be on an earlier row of this file` });
        }
      }
      const data = checked.data;
      return {
        keyIssues: [], key: exactKey(name), loose: looseKey(name), keyField: 'name', issues,
        ...(found ? { existing: `"${found.name}"` } : {}),
        ...(data === undefined ? {} : { command: { kind: 'locations' as const, body: { name: data.name, location_type: data.location_type }, parent } }),
      };
    },
  };
}

function itemAnalyser(snapshot: ImportSnapshot): Analyser {
  const items = snapshot.items ?? [];
  const byName = groupBy(items, item => exactKey(item.item_name));
  const units = groupBy(snapshot.units ?? [], unit => exactKey(unit.name));
  return {
    existingLoose: looseIndex(items, item => item.item_name),
    analyse(values) {
      const name = values.item_name ?? '';
      const found = byName.get(exactKey(name));
      const checked = schemaIssues(itemInputSchema, {
        item_name: name, primary_item_type: upper(values.primary_item_type), base_uom: values.base_uom, brand: values.brand,
      });
      const issues = [...checked.issues];
      const unitName = values.base_uom ?? '';
      const unit = units.get(exactKey(unitName))?.[0];
      if (unitName !== '' && !unit) issues.push({ field: 'base_uom', message: `Unknown unit "${unitName}"` });
      else if (unit && !unit.active) issues.push({ field: 'base_uom', message: `Unit "${unit.name}" is inactive` });
      return {
        keyIssues: [], key: exactKey(name), loose: looseKey(name), keyField: 'item_name', issues,
        ...(found ? { existing: found.map(item => `${item.item_code} "${item.item_name}"`).join(', ') } : {}),
        ...(checked.data === undefined ? {} : { command: { kind: 'items' as const, body: checked.data } }),
      };
    },
  };
}

function packVariantAnalyser(snapshot: ImportSnapshot): Analyser {
  const findItem = itemLookup(snapshot.items ?? []);
  const findBrand = namedLookup(snapshot.brands ?? [], 'brand');
  const findUnit = namedLookup(snapshot.units ?? [], 'unit');
  const existing = new Set((snapshot.packVariants ?? []).map(pv =>
    `${pv.item_id}|${pv.brand_id}|${pv.pack_uom_id}|${canonicalDecimal(pv.conversion_factor)}`));
  return {
    analyse(values) {
      const item = findItem(values.item ?? '', 'item');
      const brand = findBrand(values.brand ?? '', 'brand');
      const unit = findUnit(values.pack_unit ?? '', 'pack_unit');
      const factor = values.conversion_factor ?? '';
      const format = schemaIssues(packVariantInputSchema,
        { item_id: PLACEHOLDER_ID, brand_id: PLACEHOLDER_ID, pack_uom_id: PLACEHOLDER_ID, conversion_factor: factor });
      const keyIssues = [item.issue, brand.issue, unit.issue, ...format.issues].filter((issue): issue is RowIssue => issue !== undefined);
      if (!item.record || !brand.record || !unit.record || keyIssues.length > 0) return { keyIssues, issues: [], keyField: 'item' };
      const key = `${item.record.id}|${brand.record.id}|${unit.record.id}|${canonicalDecimal(factor)}`;
      const issues: RowIssue[] = [];
      if (!item.record.active) issues.push({ field: 'item', message: `Item ${item.record.item_code} "${item.record.item_name}" is inactive` });
      if (!brand.record.active) issues.push({ field: 'brand', message: `Brand "${brand.record.name}" is inactive` });
      if (!unit.record.active) issues.push({ field: 'pack_unit', message: `Unit "${unit.record.name}" is inactive` });
      const description = `${item.record.item_code} "${item.record.item_name}" / "${brand.record.name}" / ${canonicalDecimal(factor)} per "${unit.record.name}"`;
      return {
        keyIssues: [], key, keyField: 'item', issues,
        ...(existing.has(key) ? { existing: description } : {}),
        command: { kind: 'pack_variants', body: { item_id: item.record.id, brand_id: brand.record.id, pack_uom_id: unit.record.id, conversion_factor: factor } },
      };
    },
  };
}

function openingStockAnalyser(snapshot: ImportSnapshot): Analyser {
  const findItem = itemLookup(snapshot.items ?? []);
  const findLocation = namedLookup(snapshot.locations ?? [], 'location');
  const pairs = new Map((snapshot.stockPairs ?? []).map(pair => [`${pair.item_id}|${pair.location_id}`, pair.has_opening]));
  return {
    analyse(values) {
      const item = findItem(values.item ?? '', 'item');
      const location = findLocation(values.location ?? '', 'location');
      const keyIssues = [item.issue, location.issue].filter((issue): issue is RowIssue => issue !== undefined);
      if (!item.record || !location.record) return { keyIssues, issues: [], keyField: 'item' };
      const key = `${item.record.id}|${location.record.id}`;
      const checked = schemaIssues(openingStockInputSchema,
        { item_id: item.record.id, location_id: location.record.id, quantity: values.quantity });
      const issues = [...checked.issues];
      if (!item.record.active) issues.push({ field: 'item', message: `Item ${item.record.item_code} "${item.record.item_name}" is inactive` });
      if (!location.record.active) issues.push({ field: 'location', message: `Location "${location.record.name}" is inactive` });
      const history = pairs.get(key);
      if (history === false) {
        issues.push({ field: null, message: 'This item already has stock entries at this location; opening stock must be the first entry (use a stock adjustment)' });
      }
      return {
        keyIssues: [], key, keyField: 'item', issues,
        ...(history === true ? { existing: `opening stock of ${item.record.item_code} "${item.record.item_name}" at "${location.record.name}"` } : {}),
        ...(checked.data === undefined ? {} : { command: { kind: 'opening_stock' as const, body: checked.data } }),
      };
    },
  };
}

/**
 * Gives every row its status (ADR-0017 D-01), in this order: ERROR when the row
 * cannot be read or identified; ALREADY_EXISTS when the record is in the
 * database (skipped, never overwritten); DUPLICATE_IN_FILE when an earlier row
 * has the same identity (skipped); ERROR for any other problem;
 * POSSIBLE_DUPLICATE when the name differs from an existing record or an earlier
 * new row only by case, spaces or punctuation; otherwise NEW. Recipe kinds (5.2): evaluate-recipes.ts.
 */
export function evaluateRows(kind: ImportKind, table: CsvTable, snapshot: ImportSnapshot): EvaluatedRow[] {
  // 5.2: recipe kinds are evaluated per recipe (rows grouped by target), not per row.
  if (isRecipeImportKind(kind)) return evaluateRecipeRows(kind, table, snapshot);
  // 3.7: menu kinds depend on the user's rights: evaluate-menu.ts (called by the import service).
  if (isMenuImportKind(kind)) throw new Error('Menu import kinds are evaluated by evaluateMenuRows');
  const analyser = createAnalyser(kind, snapshot);
  const required = KIND_COLUMNS[kind].filter(column => column.required).map(column => column.name);
  const results: EvaluatedRow[] = [];
  const firstByKey = new Map<string, EvaluatedRow>();
  const newByLoose = new Map<string, EvaluatedRow>();

  for (const csvRow of table.rows) {
    const result = evaluateRow(csvRow, required, analyser, firstByKey, newByLoose);
    results.push(result.row);
    if (result.key !== undefined && result.row.status !== 'ALREADY_EXISTS' && !firstByKey.has(result.key)) firstByKey.set(result.key, result.row);
    if (result.loose && (result.row.status === 'NEW' || result.row.status === 'POSSIBLE_DUPLICATE') && !newByLoose.has(result.loose)) {
      newByLoose.set(result.loose, result.row);
    }
  }
  return results;
}

function evaluateRow(
  csvRow: CsvRow, required: string[], analyser: Analyser,
  firstByKey: Map<string, EvaluatedRow>, newByLoose: Map<string, EvaluatedRow>,
): { row: EvaluatedRow; key?: string; loose?: string } {
  const base = { row: csvRow.row, values: csvRow.values };
  if (csvRow.shapeError) return { row: { ...base, status: 'ERROR', issues: [{ field: null, message: csvRow.shapeError }] } };
  const missing = required.filter(column => (csvRow.values[column] ?? '') === '');
  if (missing.length > 0) {
    return { row: { ...base, status: 'ERROR', issues: missing.map(field => ({ field, message: 'A value is required' })) } };
  }
  const analysis = analyser.analyse(csvRow.values, key => firstByKey.get(key));
  if (analysis.keyIssues.length > 0 || analysis.key === undefined) {
    return { row: { ...base, status: 'ERROR', issues: [...analysis.keyIssues, ...analysis.issues] } };
  }
  const ids = { key: analysis.key, ...(analysis.loose ? { loose: analysis.loose } : {}) };
  if (analysis.existing !== undefined) {
    return { ...ids, row: { ...base, status: 'ALREADY_EXISTS', issues: [{ field: analysis.keyField, message: `Already exists: ${analysis.existing}` }] } };
  }
  const first = firstByKey.get(analysis.key);
  if (first) {
    return { ...ids, row: { ...base, status: 'DUPLICATE_IN_FILE', issues: [{ field: analysis.keyField, message: `Same as row ${first.row}` }] } };
  }
  if (analysis.issues.length > 0 || analysis.command === undefined) {
    return { ...ids, row: { ...base, status: 'ERROR', issues: analysis.issues } };
  }
  const inDatabase = analysis.loose ? analyser.existingLoose?.get(analysis.loose) : undefined;
  const inFile = analysis.loose && !inDatabase ? newByLoose.get(analysis.loose) : undefined;
  if (inDatabase !== undefined || inFile !== undefined) {
    const message = inDatabase !== undefined
      ? `Looks like the existing "${inDatabase}"; confirm to import it as a new record`
      : `Looks like row ${inFile!.row}; confirm to import it as a new record`;
    return { ...ids, row: { ...base, status: 'POSSIBLE_DUPLICATE', issues: [{ field: analysis.keyField, message }], command: analysis.command } };
  }
  return { ...ids, row: { ...base, status: 'NEW', issues: [], command: analysis.command } };
}

export function summarise(rows: readonly EvaluatedRow[]) {
  const count = (status: RowStatus) => rows.filter(row => row.status === status).length;
  return {
    total: rows.length,
    new: count('NEW'),
    already_exists: count('ALREADY_EXISTS'),
    duplicate_in_file: count('DUPLICATE_IN_FILE'),
    possible_duplicate: count('POSSIBLE_DUPLICATE'),
    error: count('ERROR'),
    update: count('UPDATE'),
    unchanged: count('UNCHANGED'),
  };
}
