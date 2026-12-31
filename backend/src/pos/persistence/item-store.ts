import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { likePattern, toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import { partOptions } from '../domain/deal-rules.js';
import { paisa, type CreateMenuItem, type DealPartInput, type ItemListQuery, type ItemPatch, type SizeInput, type SizePatch } from '../domain/schemas.js';
import type { SellTiming } from '../domain/timing.js';
import type { DealPart, Kind, MenuItem, MenuItemRow, MenuSize, NotSellableReason, Versioned } from '../domain/types.js';
import { appendMenuAudit } from './menu-audit.js';
import {
  checkAddonGroups, checkCategory, checkDepartment, checkOptionSizes, checkVariants, duplicateItemCode, duplicateItemName, duplicateSizeName,
  itemWithCode, itemWithName,
} from './menu-references.js';
import { timingJson, timingValues, toTiming } from './menu-timing.js';
import { menuWrite, Unchanged } from './menu-write.js';
import { appendPriceHistory, type PriceHistoryEntry } from './price-history.js';
import { validationError } from './pos-errors.js';

type Db = Pick<PoolClient, 'query'>;

export const itemNotFound = () => new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item or deal not found');
const sizeNotFound = () => new AppError(404, 'MENU_SIZE_NOT_FOUND', 'Size not found');
const departmentRequired = () => new AppError(400, 'DEPARTMENT_REQUIRED', 'An item needs a department (the kitchen screen that makes it)');
const dealSizeFixed = () => new AppError(409, 'DEAL_SIZE_FIXED', 'A deal has exactly one price: its size cannot be added to or switched off');
const lastActiveSize = () => new AppError(409, 'LAST_ACTIVE_SIZE', 'An active item needs at least one active size; switch the item off instead');

/** The list row and header of an item or deal (contract 5.2), with what sellability needs (5.3.1). */
const ITEM_ROW_COLUMNS = `i.id, i.code, i.name, i.name_ur, i.kind, i.category_id, c.name AS category_name, c.active AS category_active,
  i.department_id, d.name AS department_name, d.active AS department_active,
  i.sort_order, i.active, i.available, i.created_at, i.updated_at, lower(i.name) AS sort_name,
  sz.size_count, sz.price_from, sz.price_to, lk.addon_group_count, COALESCE(dp.ok, false) AS deal_parts_ok`;
const ITEM_ROW_FROM = `FROM menu_item i
  JOIN menu_category c ON c.id = i.category_id
  LEFT JOIN pos_department d ON d.id = i.department_id
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE s.active)::int AS size_count,
           COALESCE(min(s.price) FILTER (WHERE s.active), min(s.price))::text AS price_from,
           COALESCE(max(s.price) FILTER (WHERE s.active), max(s.price))::text AS price_to
    FROM menu_item_size s WHERE s.menu_item_id = i.id) sz
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS addon_group_count FROM menu_item_addon_group l WHERE l.menu_item_id = i.id AND l.active) lk
  LEFT JOIN LATERAL (
    SELECT bool_and(EXISTS (
             SELECT 1 FROM menu_deal_part_option o
             JOIN menu_item_size os ON os.id = o.menu_item_size_id AND os.active
             JOIN menu_item oi ON oi.id = os.menu_item_id AND oi.active AND oi.available
             JOIN pos_department od ON od.id = oi.department_id AND od.active
             WHERE o.deal_part_id = p.id AND o.active)) AS ok
    FROM menu_deal_part p WHERE p.deal_item_id = i.id AND p.active) dp ON i.kind = 'DEAL'`;

/** The detail of one item (MenuItem): every size, the active links, the active parts with their active options. */
const ITEM_DETAIL_COLUMNS = `,
  ${timingJson('i')} AS timing, i.prep_minutes,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'name_ur', s.name_ur, 'price', s.price::text,
       'sort_order', s.sort_order, 'active', s.active, 'variant_id', s.variant_id,
       'used_in_deals', (SELECT count(*)::int FROM menu_deal_part_option o
                         JOIN menu_deal_part p ON p.id = o.deal_part_id AND p.active
                         JOIN menu_item di ON di.id = p.deal_item_id AND di.active
                         WHERE o.menu_item_size_id = s.id AND o.active))
     ORDER BY s.active DESC, s.sort_order, lower(s.name), s.id), '[]'::jsonb)
   FROM menu_item_size s WHERE s.menu_item_id = i.id) AS sizes,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('addon_group_id', g.id, 'name', g.name, 'name_ur', g.name_ur,
       'sort_order', l.sort_order, 'group_active', g.active) ORDER BY l.sort_order, g.sort_order, lower(g.name), g.id), '[]'::jsonb)
   FROM menu_item_addon_group l JOIN menu_addon_group g ON g.id = l.addon_group_id
   WHERE l.menu_item_id = i.id AND l.active) AS addon_groups,
  CASE WHEN i.kind = 'DEAL' THEN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.id, 'label', p.label, 'label_ur', p.label_ur, 'quantity', p.quantity,
         'kind', p.kind, 'sort_order', p.sort_order,
         'options', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', o.id, 'size_id', os.id, 'item_id', oi.id, 'item_name', oi.name,
                          'size_name', os.name, 'price', os.price::text, 'extra_price', o.extra_price::text, 'sort_order', o.sort_order,
                          'offered', os.active AND oi.active AND oi.available AND COALESCE(od.active, false))
                        ORDER BY o.sort_order, o.id), '[]'::jsonb)
                     FROM menu_deal_part_option o
                     JOIN menu_item_size os ON os.id = o.menu_item_size_id
                     JOIN menu_item oi ON oi.id = os.menu_item_id
                     LEFT JOIN pos_department od ON od.id = oi.department_id
                     WHERE o.deal_part_id = p.id AND o.active))
       ORDER BY p.sort_order, p.id), '[]'::jsonb)
    FROM menu_deal_part p WHERE p.deal_item_id = i.id AND p.active) END AS deal_parts`;

interface ItemDbRow {
  id: string; code: string | null; name: string; name_ur: string | null; kind: Kind;
  category_id: string; category_name: string; category_active: boolean;
  department_id: string | null; department_name: string | null; department_active: boolean | null;
  sort_order: number; active: boolean; available: boolean; created_at: Date; updated_at: Date; sort_name: string;
  size_count: number; price_from: string; price_to: string; addon_group_count: number; deal_parts_ok: boolean;
  /** Detail only (Mahir 3.4; the preparation time). */
  timing?: SellTiming | null; prep_minutes?: number | null;
  sizes?: MenuSize[]; addon_groups?: MenuItem['addon_groups']; deal_parts?: DealPart[] | null;
}

/** 5.3.1: the first reason (in the order of NotSellableReason) the selling menu leaves this item or deal out. */
function notSellableReason(row: ItemDbRow): NotSellableReason | null {
  if (!row.active) return 'INACTIVE';
  if (!row.available) return 'NOT_AVAILABLE';
  if (!row.category_active) return 'CATEGORY_INACTIVE';
  if (row.kind === 'ITEM' && !row.department_active) return 'DEPARTMENT_INACTIVE';
  if (row.kind === 'DEAL' && !row.deal_parts_ok) return 'DEAL_PART_UNAVAILABLE';
  return null;
}

function toItemRow(row: ItemDbRow): MenuItemRow {
  const reason = notSellableReason(row);
  return {
    id: row.id, code: row.code, name: row.name, name_ur: row.name_ur, kind: row.kind,
    category_id: row.category_id, category_name: row.category_name,
    department_id: row.department_id, department_name: row.department_name,
    sort_order: row.sort_order, active: row.active, available: row.available,
    size_count: row.size_count, price_from: row.price_from, price_to: row.price_to, addon_group_count: row.addon_group_count,
    sellable: reason === null, not_sellable_reason: reason, updated_at: row.updated_at.toISOString(),
  };
}

function toItem(row: ItemDbRow): MenuItem {
  const reason = notSellableReason(row);
  return {
    id: row.id, code: row.code, name: row.name, name_ur: row.name_ur, kind: row.kind,
    category_id: row.category_id, category_name: row.category_name, category_active: row.category_active,
    department_id: row.department_id, department_name: row.department_name,
    department_active: row.kind === 'ITEM' ? row.department_active : null,
    sort_order: row.sort_order, active: row.active, available: row.available, timing: toTiming(row.timing), prep_minutes: row.prep_minutes ?? null,
    sellable: reason === null, not_sellable_reason: reason,
    sizes: row.sizes ?? [], addon_groups: row.kind === 'ITEM' ? row.addon_groups ?? [] : [],
    deal_parts: row.kind === 'DEAL' ? row.deal_parts ?? [] : null,
    created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString(),
  };
}

/** One item or deal of the branch in its detail shape, or null. Reads through `db` (a write's own client sees its writes). */
export async function loadItem(db: Db, branchId: string, id: string): Promise<MenuItem | null> {
  const row = (await db.query<ItemDbRow>(
    `SELECT ${ITEM_ROW_COLUMNS}${ITEM_DETAIL_COLUMNS} ${ITEM_ROW_FROM} WHERE i.id = $1 AND i.branch_id = $2`, [id, branchId],
  )).rows[0];
  return row ? toItem(row) : null;
}

/** One item or deal of the branch as a list row (POS-2 availability answer, pos-2-contract.md 6.9), or null. */
export async function loadItemRow(db: Db, branchId: string, id: string): Promise<MenuItemRow | null> {
  const row = (await db.query<ItemDbRow>(`SELECT ${ITEM_ROW_COLUMNS} ${ITEM_ROW_FROM} WHERE i.id = $1 AND i.branch_id = $2`, [id, branchId])).rows[0];
  return row ? toItemRow(row) : null;
}

interface ItemHeader {
  id: string; kind: Kind; code: string | null; name: string; name_ur: string | null; category_id: string;
  department_id: string | null; sort_order: number; active: boolean;
  /** Mahir 3.4 (D-1): the item's own timing. */
  timing: SellTiming | null;
  /** The item's own preparation time (minutes); null = the general limit. */
  prep_minutes: number | null;
}

async function lockItem(client: PoolClient, branchId: string, id: string): Promise<ItemHeader> {
  const row = (await client.query<ItemHeader>(
    `SELECT i.id, i.kind, i.code, i.name, i.name_ur, i.category_id, i.department_id, i.sort_order, i.active, ${timingJson('i')} AS timing, i.prep_minutes
     FROM menu_item i WHERE i.id = $1 AND i.branch_id = $2 FOR UPDATE`, [id, branchId],
  )).rows[0];
  if (!row) throw itemNotFound();
  return { ...row, timing: toTiming(row.timing) };
}

const headerSnapshot = (item: ItemHeader) => ({
  code: item.code, name: item.name, name_ur: item.name_ur, category_id: item.category_id, department_id: item.department_id,
  sort_order: item.sort_order, active: item.active, timing: item.timing, prep_minutes: item.prep_minutes,
});

async function insertSizes(client: PoolClient, auth: AuthContext, itemId: string, sizes: (SizeInput & { sort_order: number })[]): Promise<void> {
  const ids = sizes.map(() => randomUUID());
  await checkVariants(client, auth.branchId, sizes.flatMap(s => (s.variant_id ? [s.variant_id] : [])));
  await client.query(
    `INSERT INTO menu_item_size (id, branch_id, menu_item_id, name, name_ur, price, sort_order, variant_id)
     SELECT s.id, $1::text, $2::uuid, s.name, s.name_ur, s.price, s.sort_order, s.variant_id
     FROM unnest($3::uuid[], $4::text[], $5::text[], $6::numeric[], $7::int[], $8::uuid[]) AS s(id, name, name_ur, price, sort_order, variant_id)`,
    [auth.branchId, itemId, ids, sizes.map(s => s.name), sizes.map(s => s.name_ur ?? null), sizes.map(s => s.price), sizes.map(s => s.sort_order),
      sizes.map(s => s.variant_id ?? null)],
  );
  await appendPriceHistory(client, auth, sizes.map((size, i) => ({ target: 'SIZE', id: ids[i]!, oldPrice: null, newPrice: size.price })));
}

async function insertLinks(client: PoolClient, branchId: string, itemId: string, links: { groupId: string; sortOrder: number }[]): Promise<void> {
  if (links.length === 0) return;
  await client.query(
    `INSERT INTO menu_item_addon_group (id, branch_id, menu_item_id, addon_group_id, sort_order)
     SELECT l.id, $1::text, $2::uuid, l.group_id, l.sort_order FROM unnest($3::uuid[], $4::uuid[], $5::int[]) AS l(id, group_id, sort_order)`,
    [branchId, itemId, links.map(() => randomUUID()), links.map(l => l.groupId), links.map(l => l.sortOrder)],
  );
}

/**
 * The one link writer of an item's add-on groups (item form PUT …/addon-groups and, Mahir 3.3 D-2, the add-on
 * studio's Save): inside a menu write, locks the item (404 / a deal 400), asks `wanted` for the new list from the
 * current active list (in order), and makes the links exactly that list by difference (switched on / off, reordered,
 * inserted; nothing deleted; a group newly offered must be active) with one ITEM audit row. False when nothing changed.
 */
export async function writeItemAddonGroups(client: PoolClient, auth: AuthContext, menuVersion: string, itemId: string,
  wanted: (current: string[]) => string[], undoOf: string | null = null): Promise<boolean> {
  const branch = auth.branchId;
  const item = await lockItem(client, branch, itemId);
  if (item.kind === 'DEAL') throw validationError(['addon_group_ids'], 'A deal offers no add-on groups (the items in its parts do)');
  const links = (await client.query<{ id: string; addon_group_id: string; active: boolean; sort_order: number }>(
    'SELECT id, addon_group_id, active, sort_order FROM menu_item_addon_group WHERE menu_item_id = $1 FOR UPDATE', [itemId],
  )).rows;
  const beforeIds = links.filter(link => link.active).sort((a, b) => a.sort_order - b.sort_order).map(link => link.addon_group_id);
  const groupIds = wanted(beforeIds);
  const byGroup = new Map(links.map(link => [link.addon_group_id, link]));
  const keep = new Set(groupIds);
  const switchedOn = new Set(groupIds.filter(groupId => !byGroup.get(groupId)?.active));
  await checkAddonGroups(client, branch, groupIds, switchedOn);
  const updates: { id: string; active: boolean; sortOrder: number }[] = [];
  const inserts: { groupId: string; sortOrder: number }[] = [];
  groupIds.forEach((groupId, index) => {
    const link = byGroup.get(groupId);
    if (!link) inserts.push({ groupId, sortOrder: index });
    else if (!link.active || link.sort_order !== index) updates.push({ id: link.id, active: true, sortOrder: index });
  });
  for (const link of links) if (link.active && !keep.has(link.addon_group_id)) updates.push({ id: link.id, active: false, sortOrder: link.sort_order });
  if (updates.length === 0 && inserts.length === 0) return false;
  if (updates.length > 0) {
    await client.query(
      `UPDATE menu_item_addon_group l SET active = u.active, sort_order = u.sort_order
       FROM unnest($1::uuid[], $2::boolean[], $3::int[]) AS u(id, active, sort_order) WHERE l.id = u.id`,
      [updates.map(u => u.id), updates.map(u => u.active), updates.map(u => u.sortOrder)],
    );
  }
  await insertLinks(client, branch, itemId, inserts);
  await appendMenuAudit(client, auth, { entityType: 'ITEM', entityId: itemId, action: 'UPDATE', menuVersion,
    before: { addon_group_ids: beforeIds }, after: { addon_group_ids: groupIds }, undoOf });
  return true;
}

/** A new part and its options; the price history entries of its options' extras above 0 (Mahir 3.2, D-3). */
async function insertPart(client: PoolClient, branchId: string, dealId: string, part: DealPartInput, sortOrder: number): Promise<PriceHistoryEntry[]> {
  const partId = randomUUID();
  await client.query(
    `INSERT INTO menu_deal_part (id, branch_id, deal_item_id, label, label_ur, quantity, kind, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [partId, branchId, dealId, part.label, part.label_ur ?? null, part.quantity, part.kind, sortOrder],
  );
  return insertOptions(client, branchId, partId,
    partOptions(part).map((option, index) => ({ sizeId: option.size_id, sortOrder: index, extraPrice: option.extra_price ?? '0.00' })));
}

/** New options; returns the price history entries (first price) of those with an extra above 0, to append after them. */
async function insertOptions(client: PoolClient, branchId: string, partId: string,
  options: { sizeId: string; sortOrder: number; extraPrice: string }[]): Promise<PriceHistoryEntry[]> {
  if (options.length === 0) return [];
  const ids = options.map(() => randomUUID());
  await client.query(
    `INSERT INTO menu_deal_part_option (id, branch_id, deal_part_id, menu_item_size_id, sort_order, extra_price)
     SELECT o.id, $1::text, $2::uuid, o.size_id, o.sort_order, o.extra_price
     FROM unnest($3::uuid[], $4::uuid[], $5::int[], $6::numeric[]) AS o(id, size_id, sort_order, extra_price)`,
    [branchId, partId, ids, options.map(o => o.sizeId), options.map(o => o.sortOrder), options.map(o => o.extraPrice)],
  );
  return options.flatMap((option, index) => (paisa(option.extraPrice) === 0n ? []
    : [{ target: 'DEAL_OPTION' as const, id: ids[index]!, oldPrice: null, newPrice: option.extraPrice }]));
}

/** Mahir 3.2 (D-3): changing a deal option's extra amount is a price change: menu.price (403 FORBIDDEN without it). */
function requirePriceRight(auth: AuthContext, prices: PriceHistoryEntry[]): void {
  if (prices.length > 0 && !hasPermission(auth, 'menu.price')) {
    throw new AppError(403, 'FORBIDDEN', 'This action needs the permission "menu.price"');
  }
}

/**
 * The one writer of an item's or deal's header (PATCH /menu/items/:id and, Mahir 3.5 D-5, an undo with `undoOf`):
 * inside a menu write, locks the item and writes the changed fields with one ITEM audit row. Unchanged when equal.
 * `audit` false (Mahir 3.6a B-4): a bulk save, whose one BULK_EDIT row records the change instead.
 */
export async function writeItemUpdate(client: PoolClient, auth: AuthContext, menuVersion: string, id: string, patch: ItemPatch,
  undoOf: string | null = null, audit = true): Promise<MenuItem | Unchanged<MenuItem>> {
  const branch = auth.branchId;
  const current = await lockItem(client, branch, id);
  if (patch.department_id !== undefined) {
    if (current.kind === 'DEAL') throw validationError(['department_id'], 'A deal has no department (its parts\' items have theirs)');
    if (patch.department_id === null) throw departmentRequired();
  }
  if (patch.prep_minutes !== undefined && current.kind === 'DEAL') {
    throw validationError(['prep_minutes'], 'A deal has no preparation time (its parts\' items have theirs)');
  }
  const next: ItemHeader = {
    ...current,
    code: patch.code === undefined ? current.code : patch.code,
    name: patch.name ?? current.name,
    name_ur: patch.name_ur === undefined ? current.name_ur : patch.name_ur,
    category_id: patch.category_id ?? current.category_id,
    department_id: patch.department_id ?? current.department_id,
    sort_order: patch.sort_order ?? current.sort_order,
    active: patch.active ?? current.active,
    timing: patch.timing === undefined ? current.timing : patch.timing,
    prep_minutes: patch.prep_minutes === undefined ? current.prep_minutes : patch.prep_minutes,
  };
  const before = headerSnapshot(current);
  const after = headerSnapshot(next);
  if (JSON.stringify(before) === JSON.stringify(after)) return new Unchanged((await loadItem(client, branch, id))!);
  if (next.category_id !== current.category_id) await checkCategory(client, branch, next.category_id);
  if (next.department_id !== current.department_id && next.department_id !== null) await checkDepartment(client, branch, next.department_id);
  if (next.name !== current.name) {
    const sameName = await itemWithName(client, branch, next.name, id);
    if (sameName) throw duplicateItemName(sameName);
  }
  if (next.code !== null && next.code.toLowerCase() !== current.code?.toLowerCase()) {
    const sameCode = await itemWithCode(client, branch, next.code, id);
    if (sameCode) throw duplicateItemCode(sameCode);
  }
  if (next.active && !current.active) {
    // Switching an item on needs an active size (an item switched off may have had them all switched off).
    const sizes = await client.query('SELECT 1 FROM menu_item_size WHERE menu_item_id = $1 AND active LIMIT 1', [id]);
    if (!sizes.rowCount) throw lastActiveSize();
  }
  await client.query(
    `UPDATE menu_item SET code = $2, name = $3, name_ur = $4, category_id = $5, department_id = $6, sort_order = $7, active = $8,
       sell_days = $9, sell_from = $10, sell_to = $11, prep_minutes = $12 WHERE id = $1`,
    [id, next.code, next.name, next.name_ur, next.category_id, next.department_id, next.sort_order, next.active, ...timingValues(next.timing), next.prep_minutes],
  );
  if (audit) await appendMenuAudit(client, auth, { entityType: 'ITEM', entityId: id, action: 'UPDATE', menuVersion, before, after, undoOf });
  return (await loadItem(client, branch, id))!;
}

/**
 * The one writer of a size's name, Urdu name, order, on / off and variant link (size edit; Mahir 3.5 undo with `undoOf`;
 * `audit` false: a Mahir 3.6a bulk save, recorded by its BULK_EDIT row; Mahir 3.7 menu import with `importBatchId` on its audit row).
 */
export async function writeSizeUpdate(client: PoolClient, auth: AuthContext, menuVersion: string, itemId: string, sizeId: string,
  patch: SizePatch, undoOf: string | null = null, audit = true, importBatchId: string | null = null): Promise<MenuItem | Unchanged<MenuItem>> {
  const branch = auth.branchId;
  const item = await lockItem(client, branch, itemId);
  const current = (await client.query<SizeRecord>(
    `SELECT id, name, name_ur, price::text AS price, sort_order, active, variant_id FROM menu_item_size
     WHERE id = $1 AND menu_item_id = $2 AND branch_id = $3 FOR UPDATE`, [sizeId, itemId, branch],
  )).rows[0];
  if (!current) throw sizeNotFound();
  const next: SizeRecord = {
    ...current,
    name: patch.name ?? current.name,
    name_ur: patch.name_ur === undefined ? current.name_ur : patch.name_ur,
    sort_order: patch.sort_order ?? current.sort_order,
    active: patch.active ?? current.active,
    variant_id: patch.variant_id === undefined ? current.variant_id : patch.variant_id,
  };
  if (JSON.stringify(sizeSnapshot(current)) === JSON.stringify(sizeSnapshot(next))) return new Unchanged((await loadItem(client, branch, itemId))!);
  if (current.active && !next.active) {
    if (item.kind === 'DEAL') throw dealSizeFixed();
    if (item.active) {
      const others = await client.query('SELECT 1 FROM menu_item_size WHERE menu_item_id = $1 AND active AND id <> $2 LIMIT 1', [itemId, sizeId]);
      if (!others.rowCount) throw lastActiveSize();
    }
  }
  if (next.name !== current.name) {
    const same = (await client.query<{ id: string }>(
      'SELECT id FROM menu_item_size WHERE menu_item_id = $1 AND pos_name_key(name) = pos_name_key($2) AND id <> $3', [itemId, next.name, sizeId],
    )).rows[0];
    if (same) throw duplicateSizeName(same.id);
  }
  // Mahir 3.1 (D-3): a new or changed link needs an active variant of the branch (unlinking needs nothing);
  // a deal's one size is never linked (review MINOR 1: link-by-name and items using skip deals too).
  if (next.variant_id !== null && next.variant_id !== current.variant_id) {
    if (item.kind === 'DEAL') throw validationError(['variant_id'], 'A deal\'s size is not linked to a variant');
    await checkVariants(client, branch, [next.variant_id]);
  }
  await client.query('UPDATE menu_item_size SET name = $2, name_ur = $3, sort_order = $4, active = $5, variant_id = $6 WHERE id = $1',
    [sizeId, next.name, next.name_ur, next.sort_order, next.active, next.variant_id]);
  if (audit) {
    await appendMenuAudit(client, auth, { entityType: 'SIZE', entityId: sizeId, action: 'UPDATE', menuVersion,
      before: sizeSnapshot(current), after: sizeSnapshot(next), undoOf, importBatchId });
  }
  return (await loadItem(client, branch, itemId))!;
}

/** Items and deals (contract 5.5): list, detail, create, edit, sizes, add-on links, deal parts. */
export class ItemStore {
  constructor(private readonly pool: Pool) {}

  async list(query: ItemListQuery, auth: AuthContext): Promise<Page<MenuItemRow>> {
    const cursor = query.cursor ?? null;
    const result = await readerFor(this.pool).query<ItemDbRow>(
      `SELECT ${ITEM_ROW_COLUMNS} ${ITEM_ROW_FROM}
       WHERE i.branch_id = $1 AND ($2::text IS NULL OR i.kind = $2) AND ($3::uuid IS NULL OR i.category_id = $3)
         AND ($4::uuid IS NULL OR i.department_id = $4) AND ($5::boolean IS NULL OR i.active = $5)
         AND ($6::text IS NULL OR i.name ILIKE $6 OR i.name_ur ILIKE $6 OR i.code ILIKE $6)
         AND ($7::text IS NULL OR (lower(i.name), i.id) > ($7::text, $8::uuid))
         AND ($10::boolean IS NULL OR i.available = $10)
       ORDER BY lower(i.name), i.id
       LIMIT $9`,
      [auth.branchId, query.kind ?? null, query.category_id ?? null, query.department_id ?? null, query.active ?? null,
        query.search ? likePattern(query.search) : null, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1, query.available ?? null],
    );
    return toPage(result.rows, query.limit, row => [row.sort_name, row.id], toItemRow);
  }

  async get(id: string, auth: AuthContext): Promise<MenuItem> {
    const item = await loadItem(readerFor(this.pool), auth.branchId, id);
    if (!item) throw itemNotFound();
    return item;
  }

  /** Create an ITEM (sizes or one price -> "Regular", add-on groups) or a DEAL (one price, parts). Body checks are done by the service. */
  async create(input: CreateMenuItem, auth: AuthContext): Promise<Versioned<MenuItem>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const branch = auth.branchId;
      await checkCategory(client, branch, input.category_id);
      if (input.kind === 'ITEM') await checkDepartment(client, branch, input.department_id!);
      const sameName = await itemWithName(client, branch, input.name, null);
      if (sameName) throw duplicateItemName(sameName);
      if (input.code) {
        const sameCode = await itemWithCode(client, branch, input.code, null);
        if (sameCode) throw duplicateItemCode(sameCode);
      }
      const groupIds = input.kind === 'ITEM' ? input.addon_group_ids ?? [] : [];
      await checkAddonGroups(client, branch, groupIds, new Set(groupIds));
      const optionIds = input.kind === 'DEAL' ? [...new Set(input.parts.flatMap(part => partOptions(part).map(option => option.size_id)))] : [];
      await checkOptionSizes(client, branch, optionIds, new Set(optionIds));

      const id = randomUUID();
      await client.query(
        `INSERT INTO menu_item (id, branch_id, code, category_id, name, name_ur, kind, department_id, sort_order, sell_days, sell_from, sell_to, prep_minutes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [id, branch, input.code ?? null, input.category_id, input.name, input.name_ur ?? null, input.kind,
          input.kind === 'ITEM' ? input.department_id : null, input.sort_order ?? 0, ...timingValues(input.timing ?? null),
          input.kind === 'ITEM' ? input.prep_minutes ?? null : null],
      );
      // Sizes keep the order they were given in (sort_order defaults to their position).
      const sizes = input.kind === 'ITEM' && input.sizes
        ? input.sizes.map((size, index) => ({ ...size, sort_order: size.sort_order ?? index }))
        : [{ name: 'Regular', name_ur: null, price: input.price!, sort_order: 0 }];
      await insertSizes(client, auth, id, sizes);
      await insertLinks(client, branch, id, groupIds.map((groupId, index) => ({ groupId, sortOrder: index })));
      if (input.kind === 'DEAL') {
        // Creating needs menu.price already (service); the extras' first prices go to the history (Mahir 3.2, D-3).
        const prices: PriceHistoryEntry[] = [];
        for (const [index, part] of input.parts.entries()) prices.push(...await insertPart(client, branch, id, part, index));
        await appendPriceHistory(client, auth, prices);
      }
      const item = (await loadItem(client, branch, id))!;
      await appendMenuAudit(client, auth, { entityType: 'ITEM', entityId: id, action: 'CREATE', menuVersion, before: null, after: item });
      return item;
    }, { prices: true });
  }

  async update(id: string, patch: ItemPatch, auth: AuthContext): Promise<Versioned<MenuItem>> {
    return menuWrite(this.pool, auth, (client, menuVersion) => writeItemUpdate(client, auth, menuVersion, id, patch));
  }

  async addSize(itemId: string, input: SizeInput, auth: AuthContext): Promise<Versioned<MenuItem>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const branch = auth.branchId;
      const item = await lockItem(client, branch, itemId);
      if (item.kind === 'DEAL') throw dealSizeFixed();
      const same = (await client.query<{ id: string }>(
        'SELECT id FROM menu_item_size WHERE menu_item_id = $1 AND pos_name_key(name) = pos_name_key($2)', [itemId, input.name],
      )).rows[0];
      if (same) throw duplicateSizeName(same.id);
      if (input.variant_id) await checkVariants(client, branch, [input.variant_id]);
      const sizeId = randomUUID();
      // Without sort_order a new size goes last.
      await client.query(
        `INSERT INTO menu_item_size (id, branch_id, menu_item_id, name, name_ur, price, sort_order, variant_id)
         VALUES ($1, $2, $3, $4, $5, $6,
                 COALESCE($7::int, (SELECT LEAST(COALESCE(max(sort_order) + 1, 0), 9999) FROM menu_item_size WHERE menu_item_id = $3)), $8)`,
        [sizeId, branch, itemId, input.name, input.name_ur ?? null, input.price, input.sort_order ?? null, input.variant_id ?? null],
      );
      await appendPriceHistory(client, auth, [{ target: 'SIZE', id: sizeId, oldPrice: null, newPrice: input.price }]);
      const loaded = (await loadItem(client, branch, itemId))!;
      const size = loaded.sizes.find(s => s.id === sizeId)!;
      await appendMenuAudit(client, auth, { entityType: 'SIZE', entityId: sizeId, action: 'CREATE', menuVersion, before: null,
        after: { ...sizeSnapshot(size), menu_item_id: itemId } });
      return loaded;
    }, { prices: true });
  }

  async updateSize(itemId: string, sizeId: string, patch: SizePatch, auth: AuthContext): Promise<Versioned<MenuItem>> {
    return menuWrite(this.pool, auth, (client, menuVersion) => writeSizeUpdate(client, auth, menuVersion, itemId, sizeId, patch));
  }

  /** PUT …/addon-groups: the item's links become exactly this list, in order (by difference; nothing is deleted). */
  async setAddonGroups(itemId: string, groupIds: string[], auth: AuthContext): Promise<Versioned<MenuItem>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const changed = await writeItemAddonGroups(client, auth, menuVersion, itemId, () => groupIds);
      const item = (await loadItem(client, auth.branchId, itemId))!;
      return changed ? item : new Unchanged(item);
    });
  }

  /**
   * PUT …/deal-parts (contract 5.5): the deal's composition becomes this
   * list, by difference. A part named by id keeps its id (its kind is
   * fixed); an active part not in the list is switched off; options of a
   * kept part are matched by size (kept, switched on again, or switched off).
   */
  async setDealParts(dealId: string, parts: DealPartInput[], auth: AuthContext): Promise<Versioned<MenuItem>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const branch = auth.branchId;
      const deal = await lockItem(client, branch, dealId);
      if (deal.kind !== 'DEAL') throw validationError(['parts'], 'Only a deal has parts');
      const before = (await loadItem(client, branch, dealId))!;
      const existingParts = (await client.query<{ id: string; label: string; label_ur: string | null; quantity: number; kind: string; sort_order: number }>(
        'SELECT id, label, label_ur, quantity, kind, sort_order FROM menu_deal_part WHERE deal_item_id = $1 AND active FOR UPDATE', [dealId],
      )).rows;
      const partById = new Map(existingParts.map(part => [part.id, part]));
      parts.forEach((part, index) => {
        if (part.id === undefined) return;
        const existing = partById.get(part.id);
        if (!existing) throw validationError(['parts', index, 'id'], 'Not an active part of this deal; send a new part without id');
        if (existing.kind !== part.kind) throw validationError(['parts', index, 'kind'], 'The kind of a part cannot change; send it without id to make a new part');
      });
      const keptIds = parts.flatMap(part => (part.id === undefined ? [] : [part.id]));
      const options = keptIds.length === 0 ? [] : (await client.query<{ id: string; deal_part_id: string; menu_item_size_id: string; active: boolean;
        sort_order: number; extra_price: string }>(
        `SELECT id, deal_part_id, menu_item_size_id, active, sort_order, extra_price::text AS extra_price FROM menu_deal_part_option
         WHERE deal_part_id = ANY($1::uuid[]) FOR UPDATE`, [keptIds],
      )).rows;
      const optionOf = new Map(options.map(option => [`${option.deal_part_id}:${option.menu_item_size_id}`, option]));
      // Options that are new or switched on again need an active size of an active item.
      const switchedOn = new Set<string>();
      for (const part of parts) {
        for (const { size_id: sizeId } of partOptions(part)) {
          const option = part.id === undefined ? undefined : optionOf.get(`${part.id}:${sizeId}`);
          if (!option?.active) switchedOn.add(sizeId);
        }
      }
      await checkOptionSizes(client, branch, [...new Set(parts.flatMap(part => partOptions(part).map(option => option.size_id)))], switchedOn);

      let changed = false;
      // Mahir 3.2 (D-3): every extra amount set (new option above 0) or changed; needs menu.price, written to the history.
      const prices: PriceHistoryEntry[] = [];
      for (const [index, part] of parts.entries()) {
        if (part.id === undefined) {
          const created = await insertPart(client, branch, dealId, part, index);
          requirePriceRight(auth, created);
          prices.push(...created);
          changed = true;
          continue;
        }
        const existing = partById.get(part.id)!;
        const labelUr = part.label_ur ?? null;
        if (existing.label !== part.label || existing.label_ur !== labelUr || existing.quantity !== part.quantity || existing.sort_order !== index) {
          await client.query('UPDATE menu_deal_part SET label = $2, label_ur = $3, quantity = $4, sort_order = $5 WHERE id = $1',
            [part.id, part.label, labelUr, part.quantity, index]);
          changed = true;
        }
        const asked = partOptions(part);
        const wanted = new Set(asked.map(option => option.size_id));
        const updates: { id: string; active: boolean; sortOrder: number; extraPrice: string }[] = [];
        const inserts: { sizeId: string; sortOrder: number; extraPrice: string }[] = [];
        asked.forEach(({ size_id: sizeId, extra_price: extraPrice }, optionIndex) => {
          const option = optionOf.get(`${part.id}:${sizeId}`);
          // Without an extra (option_size_ids) a kept option keeps its extra and a new one gets 0.
          if (!option) {
            inserts.push({ sizeId, sortOrder: optionIndex, extraPrice: extraPrice ?? '0.00' });
            return;
          }
          const extra = extraPrice === null || paisa(extraPrice) === paisa(option.extra_price) ? option.extra_price : extraPrice;
          // Switching a priced option back on changes what is charged: menu.price too (review 3.2 QA note 5).
          if (!option.active && paisa(extra) > 0n && !hasPermission(auth, 'menu.price')) {
            throw new AppError(403, 'FORBIDDEN', 'This action needs the permission "menu.price"');
          }
          if (extra !== option.extra_price) prices.push({ target: 'DEAL_OPTION', id: option.id, oldPrice: option.extra_price, newPrice: extra });
          if (!option.active || option.sort_order !== optionIndex || extra !== option.extra_price) {
            updates.push({ id: option.id, active: true, sortOrder: optionIndex, extraPrice: extra });
          }
        });
        for (const option of options) {
          if (option.deal_part_id === part.id && option.active && !wanted.has(option.menu_item_size_id)) {
            updates.push({ id: option.id, active: false, sortOrder: option.sort_order, extraPrice: option.extra_price });
          }
        }
        requirePriceRight(auth, prices);
        if (updates.length > 0) {
          await client.query(
            `UPDATE menu_deal_part_option o SET active = u.active, sort_order = u.sort_order, extra_price = u.extra_price
             FROM unnest($1::uuid[], $2::boolean[], $3::int[], $4::numeric[]) AS u(id, active, sort_order, extra_price) WHERE o.id = u.id`,
            [updates.map(u => u.id), updates.map(u => u.active), updates.map(u => u.sortOrder), updates.map(u => u.extraPrice)],
          );
        }
        const created = await insertOptions(client, branch, part.id, inserts);
        requirePriceRight(auth, created);
        prices.push(...created);
        if (updates.length > 0 || inserts.length > 0) changed = true;
      }
      const dropped = existingParts.filter(part => !keptIds.includes(part.id)).map(part => part.id);
      if (dropped.length > 0) {
        await client.query('UPDATE menu_deal_part SET active = false WHERE id = ANY($1::uuid[])', [dropped]);
        changed = true;
      }
      if (!changed) return new Unchanged(before);
      await appendPriceHistory(client, auth, prices);
      const after = (await loadItem(client, branch, dealId))!;
      await appendMenuAudit(client, auth, { entityType: 'ITEM', entityId: dealId, action: 'UPDATE', menuVersion,
        before: { deal_parts: before.deal_parts }, after: { deal_parts: after.deal_parts } });
      return after;
    }, { prices: true });
  }
}

interface SizeRecord { id: string; name: string; name_ur: string | null; price: string; sort_order: number; active: boolean; variant_id: string | null }

const sizeSnapshot = (size: SizeRecord | MenuSize) => ({
  id: size.id, name: size.name, name_ur: size.name_ur, price: size.price, sort_order: size.sort_order, active: size.active,
  variant_id: size.variant_id,
});
