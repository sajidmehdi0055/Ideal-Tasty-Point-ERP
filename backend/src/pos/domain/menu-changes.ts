import { z } from 'zod';
import { cursorParam, limitParam, PAGE_DEFAULT_LIMIT, searchParam, timestampText } from '../../inventory/domain/paging.js';
import { canonicalJson } from '../../platform/idempotency/idempotency.js';
import { checkRange, instant } from './order-schemas.js';
import { idSchema } from './schemas.js';

/**
 * Mahir parity slice 3.5 (docs/engineering/mahir-3.5-menu-changes-undo-contract.md): the "Menu changes" list of
 * menu_audit + menu_price_history and the rules of Undo, as pure functions (the store reads and writes).
 */

/** D-3: the `type` filter. BULK = the one-row bulk writes and imports. */
export const MENU_CHANGE_TYPES = ['CATEGORY', 'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'VARIANT', 'DEPARTMENT', 'PRICE', 'BULK', 'PRICE_GROUP'] as const;
export type MenuChangeType = typeof MENU_CHANGE_TYPES[number];
/** The menu_audit entity types each audit `type` stands for (PRICE reads menu_price_history). */
export const AUDIT_TYPES_OF: Record<Exclude<MenuChangeType, 'PRICE'>, string[]> = {
  CATEGORY: ['CATEGORY'], ITEM: ['ITEM'], SIZE: ['SIZE'], ADDON_GROUP: ['ADDON_GROUP'], ADDON: ['ADDON'], VARIANT: ['VARIANT'],
  DEPARTMENT: ['DEPARTMENT'], BULK: ['SIZE_LINK', 'CATEGORY_ORDER', 'IMPORT', 'BULK_EDIT'],
  // Mahir 3.6b (contract 5): a price group's create / update.
  PRICE_GROUP: ['PRICE_GROUP'],
};

/** D-3: every filter optional and ANDed; from / to as the order lists (both or neither, at most 31 days). */
export const menuChangesQuerySchema = z.object({
  from: instant.optional(),
  to: instant.optional(),
  actor_id: z.string().trim().min(1).max(100).refine(value => !value.includes('\u0000'), 'NUL characters are invalid').optional(),
  type: z.enum(MENU_CHANGE_TYPES).optional(),
  search: searchParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().superRefine(checkRange);
export type MenuChangesQuery = z.infer<typeof menuChangesQuerySchema>;

/** D-5: the undo route's params (`audit` | `price`) and its empty body. */
export const undoParamsSchema = z.object({ source: z.enum(['audit', 'price']), id: idSchema }).strict();
export const undoBodySchema = z.object({}).strict();

export type ChangeSource = 'AUDIT' | 'PRICE';
export type UndoState = 'AVAILABLE' | 'NOT_UNDOABLE' | 'UNDONE' | 'CHANGED_SINCE' | 'FORBIDDEN';
/** D-6: why a row is not undoable (409 MENU_CHANGE_NOT_UNDOABLE details.reason). */
export type NotUndoableReason = 'CREATE' | 'IMPORT' | 'BULK' | 'DEAL_PARTS' | 'AVAILABILITY' | 'NO_CHANGE' | 'OLD_VALUE_INVALID'
  /** Mahir 3.6b (contract 5, S-7): a price group change or a group price is listed, not undone in this slice. */
  | 'PRICE_GROUP';

export interface FieldChange { field: string; old: unknown; new: unknown; old_label: string | null; new_label: string | null }

/** D-4: one row of the list. */
export interface MenuChangeRow {
  source: ChangeSource;
  id: string;
  changed_at: string;
  changed_by: string;
  changed_by_name: string | null;
  changed_by_role: string;
  entity_type: string;
  action: 'CREATE' | 'UPDATE' | 'IMPORT';
  entity_id: string | null;
  /** GROUP_PRICE (Mahir 3.6b): a price group's price of a size (its old / new price may be null: empty). */
  price_target: 'SIZE' | 'ADDON' | 'DEAL_OPTION' | 'GROUP_PRICE' | null;
  parent_name: string | null;
  name: string | null;
  changes: FieldChange[];
  count: number | null;
  undo_of: string | null;
  undone_by: string | null;
  undo_state: UndoState;
}

/** D-11: the undo answer (menu_version is the version the undo raised, or the current one when already undone). */
export interface UndoResult { menu_version: string; already_undone: boolean; undo: MenuChangeRow; undone: MenuChangeRow }

/** D-6: the fields an undo writes back, per audit entity (the editable fields of that record's edit route). */
export const UNDO_FIELDS: Record<string, readonly string[]> = {
  ITEM: ['code', 'name', 'name_ur', 'category_id', 'department_id', 'sort_order', 'active', 'timing', 'prep_minutes'],
  ITEM_LINKS: ['addon_group_ids'],
  SIZE: ['name', 'name_ur', 'sort_order', 'active', 'variant_id'],
  CATEGORY: ['name', 'name_ur', 'sort_order', 'active', 'color', 'timing'],
  ADDON_GROUP: ['name', 'name_ur', 'sort_order', 'active', 'min_select', 'max_select'],
  ADDON: ['name', 'name_ur', 'sort_order', 'active'],
  VARIANT: ['name', 'name_ur', 'letter', 'sort_order', 'active'],
  DEPARTMENT: ['name', 'sort_order', 'active', 'stock_location_id'],
};

/** Mahir 3.6b: the audited fields of a price group (listed, not undone). */
const PRICE_GROUP_FIELDS = ['name', 'name_ur', 'order_types', 'sort_order', 'active'] as const;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
export const sameValue = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);

/** An audit row as the store reads it. */
export interface AuditFacts { entity_type: string; action: string; before: unknown; after: unknown }

/**
 * What an audit row changed, and whether it can be undone (D-4, D-6). `group` is the key of UNDO_FIELDS the row is
 * undone through (ITEM rows are header or add-on links), null when not undoable.
 */
export function describeAudit(row: AuditFacts): {
  changes: { field: string; old: unknown; new: unknown }[]; count: number | null; group: string | null; reason: NotUndoableReason | null;
} {
  if (row.action === 'IMPORT') return { changes: [], count: null, group: null, reason: 'IMPORT' };
  if (row.entity_type === 'SIZE_LINK' || row.entity_type === 'CATEGORY_ORDER') {
    return { changes: [], count: Array.isArray(row.after) ? row.after.length : null, group: null, reason: 'BULK' };
  }
  // Mahir 3.6a (B-4): a bulk edit save, one row; its prices are listed (and undone) as their own price rows.
  if (row.entity_type === 'BULK_EDIT') return { changes: [], count: bulkCells(row.after).length, group: null, reason: 'BULK' };
  if (row.action === 'CREATE') return { changes: [], count: null, group: null, reason: 'CREATE' };
  const before = isObject(row.before) ? row.before : {};
  const after = isObject(row.after) ? row.after : {};
  if (row.entity_type === 'PRICE_GROUP') {
    const changes = PRICE_GROUP_FIELDS.filter(field => !sameValue(before[field], after[field]))
      .map(field => ({ field, old: before[field] ?? null, new: after[field] ?? null }));
    return { changes, count: null, group: null, reason: 'PRICE_GROUP' };
  }
  if (row.entity_type === 'ITEM' && 'available' in after) {
    return { changes: [{ field: 'available', old: before.available ?? null, new: after.available ?? null }], count: null, group: null, reason: 'AVAILABILITY' };
  }
  if (row.entity_type === 'ITEM' && 'deal_parts' in after) {
    const parts = (value: unknown) => (Array.isArray(value) ? value.length : 0);
    return { changes: [{ field: 'deal_parts', old: parts(before.deal_parts), new: parts(after.deal_parts) }], count: null, group: null, reason: 'DEAL_PARTS' };
  }
  const group = row.entity_type === 'ITEM' && 'addon_group_ids' in after ? 'ITEM_LINKS' : row.entity_type;
  const fields = UNDO_FIELDS[group];
  if (!fields) return { changes: [], count: null, group: null, reason: 'NO_CHANGE' };
  const changes = fields.filter(field => !sameValue(before[field], after[field]))
    .map(field => ({ field, old: before[field] ?? null, new: after[field] ?? null }));
  return { changes, count: null, group: changes.length > 0 ? group : null, reason: changes.length > 0 ? null : 'NO_CHANGE' };
}

/**
 * D-7 (a): the fields of `fields` that a later row of the same record also changed (an empty list = none).
 * Later rows that are not undoable (availability, deal parts) touch their own fields only.
 */
export function overlapping(fields: readonly string[], later: AuditFacts[]): string[] {
  const touched = new Set(later.flatMap(row => describeAudit(row).changes.map(change => change.field)));
  return fields.filter(field => touched.has(field));
}

/** D-7 (b): the fields whose current value is no longer the row's new value. */
export function differsNow(changes: { field: string; new: unknown }[], current: Json): string[] {
  return changes.filter(change => !sameValue(current[change.field], change.new)).map(change => change.field);
}

/** D-6: the patch an undo sends to the record's own write path: every changed field back to its old value. */
export function undoPatch(changes: { field: string; old: unknown }[]): Json {
  return Object.fromEntries(changes.map(change => [change.field, change.old]));
}

/** Mahir 3.6a (B-4): the cells of a BULK_EDIT row's after data (target, id, field, value). */
export interface BulkAuditCell { target: string; id: string; field: string; value: unknown }
export function bulkCells(after: unknown): BulkAuditCell[] {
  const cells = isObject(after) ? after.cells : null;
  return Array.isArray(cells) ? cells.filter((cell): cell is BulkAuditCell => isObject(cell) && typeof cell.id === 'string') : [];
}

/**
 * D-7 (a) with Mahir 3.6a: the fields of `fields` of record `entityType` / `entityId` that a later BULK_EDIT row also
 * changed (a bulk save writes no per-record row).
 */
export function overlappingBulk(entityType: string, entityId: string, fields: readonly string[], laterBulkAfters: unknown[]): string[] {
  const touched = new Set(laterBulkAfters.flatMap(after => bulkCells(after))
    .filter(cell => cell.target === entityType && cell.id === entityId).map(cell => cell.field));
  return fields.filter(field => touched.has(field));
}
