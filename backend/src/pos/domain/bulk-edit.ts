import { z } from 'zod';
import { idSchema, itemPatchSchema, moneyText, prepMinutes, sizePatchSchema } from './schemas.js';

/**
 * Mahir parity slice 3.6a (docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md): the bulk edit grid's
 * request shapes and the menu check's pure rules. The store reads and writes through the existing menu writers.
 */

/** B-1: the grid's filters (all optional, strict). */
export const bulkGridQuerySchema = z.object({
  category_id: idSchema.optional(),
  department_id: idSchema.optional(),
  kind: z.enum(['ITEM', 'DEAL']).optional(),
}).strict();
export type BulkGridQuery = z.infer<typeof bulkGridQuerySchema>;
/** B-1 DEFAULT (Master): at most this many items in one grid read (`truncated` when more). */
export const BULK_GRID_MAX_ITEMS = 1000;

export const BULK_ITEM_FIELDS = ['code', 'name', 'name_ur', 'category_id', 'department_id', 'active', 'prep_minutes'] as const;
export const BULK_SIZE_FIELDS = ['price', 'active', 'name', 'name_ur'] as const;
export type BulkItemField = typeof BULK_ITEM_FIELDS[number];
export type BulkSizeField = typeof BULK_SIZE_FIELDS[number];
/** B-2 DEFAULT (Master): cells per save; price cells at most as PUT /prices (500). */
export const BULK_MAX_CELLS = 1000;
export const BULK_MAX_PRICE_CELLS = 500;
export const BULK_TOOLS = ['GRID', 'PRICE_CHANGE', 'TIDY_SPACES', 'FILL_CODES'] as const;

/** The value the screen showed: text, a price string, an id, on / off, minutes (prep_minutes only), or null (no code / Urdu name / time). */
const expectedValue = z.union([z.string().max(400), z.boolean(), z.number(), z.null()]);
/** A cell's value as the API and the database have it. */
export type BulkValue = string | boolean | number | null;

const cellSchema = z.object({
  target: z.enum(['ITEM', 'SIZE']),
  id: idSchema,
  field: z.string().max(40),
  expected: expectedValue,
  value: z.unknown(),
}).strict();

export type BulkCell =
  | { target: 'ITEM'; id: string; field: BulkItemField; expected: BulkValue; value: BulkValue }
  | { target: 'SIZE'; id: string; field: BulkSizeField; expected: BulkValue; value: BulkValue };

/**
 * B-2: one value through the record's own edit rule (item / size patch, price format). Returns the parsed value, or
 * the issues (paths relative to the cell).
 */
function parseValue(target: 'ITEM' | 'SIZE', field: string, value: unknown): { ok: true; value: BulkValue } | { ok: false; message: string } {
  if (target === 'ITEM') {
    if (!(BULK_ITEM_FIELDS as readonly string[]).includes(field)) return { ok: false, message: `field: one of ${BULK_ITEM_FIELDS.join(', ')}` };
    const parsed = itemPatchSchema.safeParse({ [field]: value });
    if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'invalid value' };
    return { ok: true, value: (parsed.data as Record<string, BulkValue>)[field] ?? null };
  }
  if (!(BULK_SIZE_FIELDS as readonly string[]).includes(field)) return { ok: false, message: `field: one of ${BULK_SIZE_FIELDS.join(', ')}` };
  if (field === 'price') {
    const parsed = moneyText.safeParse(value);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: parsed.error.issues[0]?.message ?? 'invalid price' };
  }
  const parsed = sizePatchSchema.safeParse({ [field]: value });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'invalid value' };
  return { ok: true, value: (parsed.data as Record<string, BulkValue>)[field] ?? null };
}

/** B-2: the bulk save body. */
export const bulkSaveSchema = z.object({
  tool: z.enum(BULK_TOOLS).default('GRID'),
  cells: z.array(cellSchema).min(1).max(BULK_MAX_CELLS),
}).strict().transform((body, ctx) => {
  const seen = new Set<string>();
  const cells: BulkCell[] = [];
  let prices = 0;
  body.cells.forEach((cell, index) => {
    const key = `${cell.target}:${cell.id}:${cell.field}`;
    if (seen.has(key)) ctx.addIssue({ code: 'custom', path: ['cells', index], message: 'cells: each target, id and field once' });
    seen.add(key);
    const parsed = parseValue(cell.target, cell.field, cell.value);
    if (!parsed.ok) {
      ctx.addIssue({ code: 'custom', path: ['cells', index, (BULK_ITEM_FIELDS as readonly string[]).concat(BULK_SIZE_FIELDS).includes(cell.field) ? 'value' : 'field'], message: parsed.message });
      return;
    }
    if (cell.target === 'SIZE' && cell.field === 'price') {
      prices += 1;
      if (typeof cell.expected !== 'string' || !moneyText.safeParse(cell.expected).success) {
        ctx.addIssue({ code: 'custom', path: ['cells', index, 'expected'], message: 'expected: the price the screen showed' });
      }
    }
    if (cell.field === 'prep_minutes' ? !prepMinutes.safeParse(cell.expected).success : typeof cell.expected === 'number') {
      ctx.addIssue({ code: 'custom', path: ['cells', index, 'expected'], message: 'expected: the value the screen showed (minutes only for prep_minutes)' });
    }
    cells.push({ ...cell, value: parsed.value } as BulkCell);
  });
  if (prices > BULK_MAX_PRICE_CELLS) ctx.addIssue({ code: 'custom', path: ['cells'], message: `at most ${BULK_MAX_PRICE_CELLS} prices in one save` });
  // C-4: "Code bharo" only gives a code to an item / deal that has none.
  if (body.tool === 'FILL_CODES') {
    body.cells.forEach((cell, index) => {
      if (cell.target !== 'ITEM' || cell.field !== 'code' || cell.expected !== null || cell.value === null) {
        ctx.addIssue({ code: 'custom', path: ['cells', index], message: 'FILL_CODES: only an item code that is empty now (expected null) gets a code' });
      }
    });
  }
  return { tool: body.tool, cells };
});
export type BulkSave = z.output<typeof bulkSaveSchema>;

/** B-5: what a save changed, by kind. */
export interface BulkSummary { prices: number; names: number; urdu_names: number; codes: number; categories: number; departments: number; on_off: number; prep_times: number }

export function summarize(cells: readonly Pick<BulkCell, 'field'>[]): BulkSummary {
  const summary: BulkSummary = { prices: 0, names: 0, urdu_names: 0, codes: 0, categories: 0, departments: 0, on_off: 0, prep_times: 0 };
  const key: Record<string, keyof BulkSummary> = {
    price: 'prices', name: 'names', name_ur: 'urdu_names', code: 'codes', category_id: 'categories', department_id: 'departments', active: 'on_off', prep_minutes: 'prep_times',
  };
  for (const cell of cells) summary[key[cell.field]!] += 1;
  return summary;
}

export interface BulkSize { id: string; name: string; name_ur: string | null; price: string; active: boolean }
export interface BulkItem {
  id: string; kind: 'ITEM' | 'DEAL'; code: string | null; name: string; name_ur: string | null;
  category_id: string; category_name: string; department_id: string | null; department_name: string | null; active: boolean;
  /** The item's own preparation time; null = the general limit, and always on a deal. */
  prep_minutes: number | null;
  sizes: BulkSize[];
}
export interface BulkGrid { rows: BulkItem[]; truncated: boolean }
export interface BulkSaveResult { menu_version: string; changed: number; summary: BulkSummary }
/** B-3: one stale cell of a refused save. */
export interface BulkChangedRow {
  target: 'ITEM' | 'SIZE'; id: string; field: string; expected: unknown; current: unknown;
  item_id: string; item_name: string; size_name: string | null;
}

/* ---------- menu check (C-1) ---------- */

/**
 * C-1 / C-3: a name with its spaces tidied — every space separator as one plain space, runs collapsed, trimmed (the
 * shape nameText already gives a new name; older or imported names may lack it).
 */
export const tidySpaces = (value: string) => value.replace(/\p{Zs}/gu, ' ').replace(/ {2,}/g, ' ').trim();

export interface CheckItem { id: string; kind: 'ITEM' | 'DEAL'; name: string }
export interface ExtraSpaces {
  target: 'ITEM' | 'SIZE'; id: string; item_id: string; item_name: string; field: 'name' | 'name_ur'; value: string; tidy: string;
}
export interface MenuCheck {
  missing_code: CheckItem[]; missing_code_total: number;
  missing_urdu: CheckItem[]; missing_urdu_total: number;
  same_urdu_name: { name_ur: string; items: CheckItem[] }[];
  extra_spaces: ExtraSpaces[];
}
/** C-1 DEFAULT (Master): at most this many items per list (the totals count all). */
export const CHECK_LIST_MAX = 500;

/* ---------- fill missing codes (C-4, owner PKQ-134 "Category + number") ---------- */

/** C-4 DEFAULT (Master): the prefix of a category whose English name has no Latin letter (e.g. an Urdu-only name). */
export const CODE_PREFIX_FALLBACK = 'MN';
/** C-4 DEFAULT (Master): the letter after a one-letter name (e.g. "Q" -> "QX"). */
const CODE_PREFIX_PAD = 'X';
const VOWELS = new Set(['A', 'E', 'I', 'O', 'U']);
/** C-4: numbers longer than this are not continued (a code is at most 20 characters); such a code is still never reused. */
const CODE_NUMBER_MAX_DIGITS = 6;

/**
 * C-4 (PKQ-134, owner examples Pizza = PZ, Drinks = DR): two capital letters from the category's English name — the
 * first Latin letter, then the next consonant after it (Y counts as a consonant); with no consonant after it, the
 * second letter; a name with one letter takes "X" as the second; a name with no Latin letter takes "MN". Accents are
 * dropped first (é -> E), every other character (spaces, digits, signs, non-Latin script) is skipped.
 */
export function categoryPrefix(name: string): string {
  const letters = name.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z]/g, '');
  const first = letters[0];
  if (first === undefined) return CODE_PREFIX_FALLBACK;
  if (letters.length === 1) return first + CODE_PREFIX_PAD;
  const consonant = [...letters.slice(1)].find(letter => !VOWELS.has(letter));
  return first + (consonant ?? letters[1]!);
}

/** C-4: `<prefix>-<number>`, the number at least 2 digits (01 … 99, then 100 …). */
export const fillCode = (prefix: string, serial: number) => `${prefix}-${String(serial).padStart(2, '0')}`;

export interface CodeFillSource { id: string; kind: 'ITEM' | 'DEAL'; name: string; category_id: string; category_name: string }
export interface CodeFill extends CodeFillSource { code: string }

/**
 * C-4: a code for each item / deal (in the given order) from its category's prefix. Per prefix the number continues
 * after the highest existing `<prefix>-<number>` code of the branch (any category, any case, switched-off items too);
 * two categories with the same prefix share that one series, so every number stays unique. A code already used (case
 * not counted) is never given again. `existingCodes` = every code of the branch.
 */
export function fillCodes(items: readonly CodeFillSource[], existingCodes: readonly string[]): CodeFill[] {
  const taken = new Set(existingCodes.map(code => code.toLowerCase()));
  const highest = new Map<string, number>();
  const pattern = new RegExp(`^([A-Za-z]{2})-(\\d{1,${CODE_NUMBER_MAX_DIGITS}})$`);
  for (const code of existingCodes) {
    const match = pattern.exec(code);
    if (!match) continue;
    const prefix = match[1]!.toUpperCase();
    highest.set(prefix, Math.max(highest.get(prefix) ?? 0, Number(match[2])));
  }
  const next = new Map<string, number>();
  return items.map(item => {
    const prefix = categoryPrefix(item.category_name);
    let serial = next.get(prefix) ?? (highest.get(prefix) ?? 0) + 1;
    while (taken.has(fillCode(prefix, serial).toLowerCase())) serial += 1;
    const code = fillCode(prefix, serial);
    taken.add(code.toLowerCase());
    next.set(prefix, serial + 1);
    return { ...item, code };
  });
}

/** C-4: the preview — the active items / deals without a code (at most BULK_MAX_CELLS, one save) and their new codes. */
export interface CodeFillPreview { rows: CodeFill[]; total: number; truncated: boolean }
