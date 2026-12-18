import type { PoolClient } from 'pg';
import { AppError } from '../../errors.js';

type Db = Pick<PoolClient, 'query'>;

/**
 * Checks of the records a menu write refers to (contract 3.11, 5.8): unknown
 * or another branch's id -> 404 with `ids`; a new reference to a switched-off
 * record -> 409 with `ids`. Run inside the menu write, after the version
 * raise, so no other menu write of the branch can change them meanwhile.
 */
export async function checkCategory(db: Db, branchId: string, id: string): Promise<void> {
  const row = (await db.query<{ active: boolean }>('SELECT active FROM menu_category WHERE id = $1 AND branch_id = $2', [id, branchId])).rows[0];
  if (!row) throw new AppError(404, 'MENU_CATEGORY_NOT_FOUND', 'Menu category not found', { ids: [id] });
  if (!row.active) throw new AppError(409, 'MENU_CATEGORY_INACTIVE', 'This menu category is switched off; switch it on or choose another', { ids: [id] });
}

export async function checkDepartment(db: Db, branchId: string, id: string): Promise<void> {
  const row = (await db.query<{ active: boolean }>('SELECT active FROM pos_department WHERE id = $1 AND branch_id = $2', [id, branchId])).rows[0];
  if (!row) throw new AppError(404, 'POS_DEPARTMENT_NOT_FOUND', 'Department not found', { ids: [id] });
  if (!row.active) throw new AppError(409, 'DEPARTMENT_INACTIVE', 'This department is switched off; switch it on or choose another', { ids: [id] });
}

/**
 * Mahir 3.1 (D-3): the variants sizes are newly linked to: each a variant of the branch (404 MENU_VARIANT_NOT_FOUND
 * with `ids`) and active (409 MENU_VARIANT_INACTIVE with `ids`). The trigger menu_item_size_active_refs is the backstop.
 */
export async function checkVariants(db: Db, branchId: string, ids: readonly string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return;
  const rows = (await db.query<{ id: string; active: boolean }>(
    'SELECT id, active FROM menu_variant WHERE branch_id = $1 AND id = ANY($2::uuid[])', [branchId, unique],
  )).rows;
  const found = new Map(rows.map(row => [row.id, row.active]));
  const missing = unique.filter(id => !found.has(id));
  if (missing.length > 0) throw new AppError(404, 'MENU_VARIANT_NOT_FOUND', 'Variant not found', { ids: missing });
  const inactive = unique.filter(id => !found.get(id));
  if (inactive.length > 0) throw new AppError(409, 'MENU_VARIANT_INACTIVE', 'This variant is switched off; switch it on or choose another', { ids: inactive });
}

/** `ids` must exist in the branch; those in `mustBeActive` must be active. */
export async function checkAddonGroups(db: Db, branchId: string, ids: readonly string[], mustBeActive: ReadonlySet<string>): Promise<void> {
  if (ids.length === 0) return;
  const rows = (await db.query<{ id: string; active: boolean }>(
    'SELECT id, active FROM menu_addon_group WHERE branch_id = $1 AND id = ANY($2::uuid[])', [branchId, ids],
  )).rows;
  const found = new Map(rows.map(row => [row.id, row.active]));
  const missing = ids.filter(id => !found.has(id));
  if (missing.length > 0) throw new AppError(404, 'ADDON_GROUP_NOT_FOUND', 'Add-on group not found', { ids: missing });
  const inactive = ids.filter(id => mustBeActive.has(id) && !found.get(id));
  if (inactive.length > 0) {
    throw new AppError(409, 'ADDON_GROUP_INACTIVE', 'An add-on group is switched off; switch it on first', { ids: inactive });
  }
}

/**
 * Deal options (R-13, R-17): each a size of an ITEM (never a deal's size),
 * in the branch; those in `mustBeActive` (new or switched on again) need an
 * active size of an active item.
 */
export async function checkOptionSizes(db: Db, branchId: string, ids: readonly string[], mustBeActive: ReadonlySet<string>): Promise<void> {
  if (ids.length === 0) return;
  const rows = (await db.query<{ id: string; item_kind: string; usable: boolean }>(
    `SELECT s.id, s.item_kind, s.active AND i.active AS usable
     FROM menu_item_size s JOIN menu_item i ON i.id = s.menu_item_id
     WHERE s.branch_id = $1 AND s.id = ANY($2::uuid[])`, [branchId, ids],
  )).rows;
  const found = new Map(rows.map(row => [row.id, row]));
  const missing = ids.filter(id => !found.has(id));
  if (missing.length > 0) throw new AppError(404, 'MENU_SIZE_NOT_FOUND', 'Size not found', { ids: missing });
  const deals = ids.filter(id => found.get(id)?.item_kind !== 'ITEM');
  if (deals.length > 0) {
    throw new AppError(400, 'DEAL_OPTION_NOT_ITEM', 'A deal option must be a size of an item, not of a deal', { size_ids: deals });
  }
  const inactive = ids.filter(id => mustBeActive.has(id) && !found.get(id)?.usable);
  if (inactive.length > 0) {
    throw new AppError(409, 'MENU_SIZE_INACTIVE', 'A chosen size or its item is switched off', { ids: inactive });
  }
}

/** Another item or deal of the branch with this name / code (ignoring letter case), for DUPLICATE_*. */
export async function itemWithName(db: Db, branchId: string, name: string, exceptId: string | null): Promise<string | null> {
  const row = (await db.query<{ id: string }>(
    'SELECT id FROM menu_item WHERE branch_id = $1 AND pos_name_key(name) = pos_name_key($2) AND ($3::uuid IS NULL OR id <> $3)', [branchId, name, exceptId],
  )).rows[0];
  return row?.id ?? null;
}

export async function itemWithCode(db: Db, branchId: string, code: string, exceptId: string | null): Promise<string | null> {
  const row = (await db.query<{ id: string }>(
    'SELECT id FROM menu_item WHERE branch_id = $1 AND lower(code) = lower($2) AND ($3::uuid IS NULL OR id <> $3)', [branchId, code, exceptId],
  )).rows[0];
  return row?.id ?? null;
}

export const duplicateItemName = (existingId: string) =>
  new AppError(409, 'DUPLICATE_MENU_ITEM_NAME', 'A menu item or deal with this name already exists', { existing_id: existingId });
export const duplicateItemCode = (existingId: string) =>
  new AppError(409, 'DUPLICATE_MENU_ITEM_CODE', 'A menu item or deal with this code already exists', { existing_id: existingId });
export const duplicateSizeName = (existingId: string) =>
  new AppError(409, 'DUPLICATE_SIZE_NAME', 'This item already has a size with this name', { existing_id: existingId });
