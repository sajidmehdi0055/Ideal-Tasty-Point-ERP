import { z } from 'zod';
import { idSchema, itemPatchSchema, moneyText, sizePatchSchema } from './schemas.js';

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

export const BULK_ITEM_FIELDS = ['code', 'name', 'name_ur', 'category_id', 'department_id', 'active'] as const;
export const BULK_SIZE_FIELDS = ['price', 'active', 'name', 'name_ur'] as const;
export type BulkItemField = typeof BULK_ITEM_FIELDS[number];
export type BulkSizeField = typeof BULK_SIZE_FIELDS[number];
/** B-2 DEFAULT (Master): cells per save; price cells at most as PUT /prices (500). */
export const BULK_MAX_CELLS = 1000;
export const BULK_MAX_PRICE_CELLS = 500;
export const BULK_TOOLS = ['GRID', 'PRICE_CHANGE', 'TIDY_SPACES'] as const;

/** The value the screen showed: text, a price string, an id, on / off, or null (no code / Urdu name). */
const expectedValue = z.union([z.string().max(400), z.boolean(), z.null()]);

const cellSchema = z.object({
  target: z.enum(['ITEM', 'SIZE']),
  id: idSchema,
  field: z.string().max(40),
  expected: expectedValue,
  value: z.unknown(),
}).strict();

export type BulkCell =
  | { target: 'ITEM'; id: string; field: BulkItemField; expected: string | boolean | null; value: string | boolean | null }
  | { target: 'SIZE'; id: string; field: BulkSizeField; expected: string | boolean | null; value: string | boolean | null };

/**
 * B-2: one value through the record's own edit rule (item / size patch, price format). Returns the parsed value, or
 * the issues (paths relative to the cell).
 */
function parseValue(target: 'ITEM' | 'SIZE', field: string, value: unknown): { ok: true; value: string | boolean | null } | { ok: false; message: string } {
  if (target === 'ITEM') {
    if (!(BULK_ITEM_FIELDS as readonly string[]).includes(field)) return { ok: false, message: `field: one of ${BULK_ITEM_FIELDS.join(', ')}` };
    const parsed = itemPatchSchema.safeParse({ [field]: value });
    if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'invalid value' };
    return { ok: true, value: (parsed.data as Record<string, string | boolean | null>)[field] ?? null };
  }
  if (!(BULK_SIZE_FIELDS as readonly string[]).includes(field)) return { ok: false, message: `field: one of ${BULK_SIZE_FIELDS.join(', ')}` };
  if (field === 'price') {
    const parsed = moneyText.safeParse(value);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: parsed.error.issues[0]?.message ?? 'invalid price' };
  }
  const parsed = sizePatchSchema.safeParse({ [field]: value });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'invalid value' };
  return { ok: true, value: (parsed.data as Record<string, string | boolean | null>)[field] ?? null };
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
    cells.push({ ...cell, value: parsed.value } as BulkCell);
  });
  if (prices > BULK_MAX_PRICE_CELLS) ctx.addIssue({ code: 'custom', path: ['cells'], message: `at most ${BULK_MAX_PRICE_CELLS} prices in one save` });
  return { tool: body.tool, cells };
});
export type BulkSave = z.output<typeof bulkSaveSchema>;

/** B-5: what a save changed, by kind. */
export interface BulkSummary { prices: number; names: number; urdu_names: number; codes: number; categories: number; departments: number; on_off: number }

export function summarize(cells: readonly Pick<BulkCell, 'field'>[]): BulkSummary {
  const summary: BulkSummary = { prices: 0, names: 0, urdu_names: 0, codes: 0, categories: 0, departments: 0, on_off: 0 };
  const key: Record<string, keyof BulkSummary> = {
    price: 'prices', name: 'names', name_ur: 'urdu_names', code: 'codes', category_id: 'categories', department_id: 'departments', active: 'on_off',
  };
  for (const cell of cells) summary[key[cell.field]!] += 1;
  return summary;
}

export interface BulkSize { id: string; name: string; name_ur: string | null; price: string; active: boolean }
export interface BulkItem {
  id: string; kind: 'ITEM' | 'DEAL'; code: string | null; name: string; name_ur: string | null;
  category_id: string; category_name: string; department_id: string | null; department_name: string | null; active: boolean;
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
