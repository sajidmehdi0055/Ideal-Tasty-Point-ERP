import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import {
  BULK_GRID_MAX_ITEMS, BULK_MAX_CELLS, CHECK_LIST_MAX, fillCodes, summarize, tidySpaces, type BulkCell, type BulkChangedRow, type BulkGrid, type BulkGridQuery, type BulkItem,
  type BulkSave, type BulkSaveResult, type BulkValue, type CheckItem, type CodeFillPreview, type CodeFillSource, type ExtraSpaces, type MenuCheck,
} from '../domain/bulk-edit.js';
import { nameKey, paisa, type ItemPatch, type SizePatch } from '../domain/schemas.js';
import type { Versioned } from '../domain/types.js';
import { writeItemUpdate, writeSizeUpdate } from './item-store.js';
import { appendMenuAudit } from './menu-audit.js';
import { menuWrite, Unchanged } from './menu-write.js';
import { writePriceChanges } from './price-store.js';

type Db = Pick<PoolClient, 'query'>;
type Value = BulkValue;

interface ItemRecord { id: string; kind: 'ITEM' | 'DEAL'; code: string | null; name: string; name_ur: string | null; category_id: string; department_id: string | null; active: boolean; prep_minutes: number | null }
interface SizeRecord { id: string; menu_item_id: string; name: string; name_ur: string | null; price: string; active: boolean }

const ID_FIELDS = new Set(['category_id', 'department_id']);

/** B-3: a cell's value equals a stored value (prices in paisa; ids case-insensitive; text and on / off exactly). */
function same(field: string, a: Value | undefined, b: Value | undefined): boolean {
  const left = a ?? null;
  const right = b ?? null;
  if (left === null || right === null) return left === right;
  if (field === 'price') return typeof left === 'string' && typeof right === 'string' && paisa(left) === paisa(right);
  if (ID_FIELDS.has(field)) return typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
  return left === right;
}

/**
 * Mahir 3.6a (docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md): the bulk edit grid (B-1), its one save
 * through the existing menu writers (B-2 – B-5) and the menu check (C-1). Branch from the session only.
 */
export class BulkStore {
  constructor(private readonly pool: Pool) {}

  async grid(query: BulkGridQuery, auth: AuthContext): Promise<BulkGrid> {
    const rows = (await readerFor(this.pool).query<BulkItem>(
      `SELECT i.id, i.kind, i.code, i.name, i.name_ur, i.category_id, c.name AS category_name, i.department_id, d.name AS department_name, i.active, i.prep_minutes,
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'name_ur', s.name_ur, 'price', s.price::text, 'active', s.active)
                   ORDER BY s.sort_order, lower(s.name), s.id), '[]'::jsonb)
          FROM menu_item_size s WHERE s.menu_item_id = i.id) AS sizes
       FROM menu_item i
       JOIN menu_category c ON c.id = i.category_id
       LEFT JOIN pos_department d ON d.id = i.department_id
       WHERE i.branch_id = $1 AND ($2::uuid IS NULL OR i.category_id = $2) AND ($3::uuid IS NULL OR i.department_id = $3)
         AND ($4::text IS NULL OR i.kind = $4)
       ORDER BY lower(i.name), i.id
       LIMIT $5`,
      [auth.branchId, query.category_id ?? null, query.department_id ?? null, query.kind ?? null, BULK_GRID_MAX_ITEMS + 1],
    )).rows;
    return { rows: rows.slice(0, BULK_GRID_MAX_ITEMS), truncated: rows.length > BULK_GRID_MAX_ITEMS };
  }

  /**
   * B-3: one menu write (version raised first). The items, then the sizes, FOR UPDATE in id order; unknown -> 404;
   * any stale expected value -> 409 MENU_BULK_CHANGED and nothing is saved; then the writers (sizes switched on and
   * other size edits, items, sizes switched off, prices) and one BULK_EDIT audit row.
   */
  async save(input: BulkSave, auth: AuthContext): Promise<Versioned<BulkSaveResult>> {
    const result = await menuWrite<BulkSaveResult>(this.pool, auth, async (client, menuVersion) => {
      const branch = auth.branchId;
      const sizeIds = [...new Set(input.cells.filter(cell => cell.target === 'SIZE').map(cell => cell.id))];
      const parents = (await client.query<{ menu_item_id: string }>(
        'SELECT DISTINCT menu_item_id FROM menu_item_size WHERE branch_id = $1 AND id = ANY($2::uuid[])', [branch, sizeIds])).rows.map(row => row.menu_item_id);
      const itemIds = [...new Set([...input.cells.filter(cell => cell.target === 'ITEM').map(cell => cell.id), ...parents])];
      const items = new Map((await client.query<ItemRecord>(
        `SELECT id, kind, code, name, name_ur, category_id, department_id, active, prep_minutes FROM menu_item
         WHERE branch_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`, [branch, itemIds])).rows.map(row => [row.id, row]));
      const sizes = new Map((await client.query<SizeRecord>(
        `SELECT id, menu_item_id, name, name_ur, price::text AS price, active FROM menu_item_size
         WHERE branch_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`, [branch, sizeIds])).rows.map(row => [row.id, row]));
      const missing = input.cells.filter(cell => !(cell.target === 'ITEM' ? items.has(cell.id) : sizes.has(cell.id)))
        .map(cell => ({ target: cell.target, id: cell.id }));
      if (missing.length > 0) {
        const unique = [...new Map(missing.map(entry => [`${entry.target}:${entry.id}`, entry])).values()];
        throw new AppError(404, 'MENU_BULK_TARGET_NOT_FOUND', 'An item or size of this save was not found', { targets: unique });
      }
      const current = (cell: BulkCell): Value => {
        const record = cell.target === 'ITEM' ? items.get(cell.id)! : sizes.get(cell.id)!;
        return (record as unknown as Record<string, Value>)[cell.field] ?? null;
      };
      const stale: BulkChangedRow[] = input.cells.filter(cell => !same(cell.field, cell.expected, current(cell))).map(cell => {
        const size = cell.target === 'SIZE' ? sizes.get(cell.id)! : null;
        const item = items.get(size ? size.menu_item_id : cell.id)!;
        return { target: cell.target, id: cell.id, field: cell.field, expected: cell.expected, current: current(cell),
          item_id: item.id, item_name: item.name, size_name: size?.name ?? null };
      });
      if (stale.length > 0) {
        throw new AppError(409, 'MENU_BULK_CHANGED', 'Someone else changed the menu since it was shown; nothing was saved', { rows: stale });
      }
      const changed = input.cells.filter(cell => !same(cell.field, cell.value, current(cell)));
      if (changed.length === 0) return new Unchanged({ menu_version: '', changed: 0, summary: summarize([]) });

      const itemPatches = new Map<string, ItemPatch>();
      const sizePatches = new Map<string, SizePatch>();
      const prices: { target: 'SIZE'; id: string; price: string; expected_price: string }[] = [];
      for (const cell of changed) {
        if (cell.target === 'SIZE' && cell.field === 'price') prices.push({ target: 'SIZE', id: cell.id, price: cell.value as string, expected_price: current(cell) as string });
        else if (cell.target === 'SIZE') sizePatches.set(cell.id, { ...sizePatches.get(cell.id), [cell.field]: cell.value });
        else itemPatches.set(cell.id, { ...itemPatches.get(cell.id), [cell.field]: cell.value });
      }
      const sizeWrite = (id: string, patch: SizePatch) =>
        writeSizeUpdate(client, auth, menuVersion, sizes.get(id)!.menu_item_id, id, patch, null, false);
      const switchedOff = (id: string, patch: SizePatch) => patch.active === false && sizes.get(id)!.active;
      // Sizes switched on first (an item switched on needs an active size), sizes switched off last (an active item keeps one).
      for (const [id, patch] of [...sizePatches].sort(([a], [b]) => (a < b ? -1 : 1))) if (!switchedOff(id, patch)) await sizeWrite(id, patch);
      for (const [id, patch] of [...itemPatches].sort(([a], [b]) => (a < b ? -1 : 1))) {
        await writeItemUpdate(client, auth, menuVersion, id, patch, null, false);
      }
      for (const [id, patch] of [...sizePatches].sort(([a], [b]) => (a < b ? -1 : 1))) if (switchedOff(id, patch)) await sizeWrite(id, patch);
      if (prices.length > 0) await writePriceChanges(client, auth, menuVersion, { changes: prices });

      const summary = summarize(changed);
      await appendMenuAudit(client, auth, { entityType: 'BULK_EDIT', entityId: null, action: 'UPDATE', menuVersion,
        before: { cells: changed.map(cell => ({ target: cell.target, id: cell.id, field: cell.field, value: current(cell) })) },
        after: { tool: input.tool, summary, cells: changed.map(cell => ({ target: cell.target, id: cell.id, field: cell.field, value: cell.value })) } });
      return { menu_version: menuVersion, changed: changed.length, summary };
    }, { prices: input.cells.some(cell => cell.target === 'SIZE' && cell.field === 'price') });
    return { value: { ...result.value, menu_version: result.menuVersion }, menuVersion: result.menuVersion };
  }

  /** C-1: the findings of the active items / deals and their active sizes, computed from two reads. */
  async check(auth: AuthContext): Promise<MenuCheck> {
    return menuCheck(readerFor(this.pool), auth.branchId);
  }

  /**
   * C-4: the codes "Code bharo" would give — the active items / deals without a code (as the check's missing_code),
   * by category order then name, numbered after every code of the branch (fillCodes, the one rule). Applied by the
   * screen through save() with tool FILL_CODES.
   */
  async codeFillPreview(auth: AuthContext): Promise<CodeFillPreview> {
    const db = readerFor(this.pool);
    const items = (await db.query<CodeFillSource>(
      `SELECT i.id, i.kind, i.name, i.category_id, c.name AS category_name
       FROM menu_item i JOIN menu_category c ON c.id = i.category_id
       WHERE i.branch_id = $1 AND i.active AND i.code IS NULL
       ORDER BY c.sort_order, lower(c.name), c.id, lower(i.name), i.id`, [auth.branchId])).rows;
    const codes = (await db.query<{ code: string }>(
      'SELECT code FROM menu_item WHERE branch_id = $1 AND code IS NOT NULL', [auth.branchId])).rows.map(row => row.code);
    const rows = fillCodes(items.slice(0, BULK_MAX_CELLS), codes);
    return { rows, total: items.length, truncated: items.length > BULK_MAX_CELLS };
  }
}

async function menuCheck(db: Db, branchId: string): Promise<MenuCheck> {
  const items = (await db.query<CheckItem & { code: string | null; name_ur: string | null }>(
    `SELECT id, kind, name, name_ur, code FROM menu_item WHERE branch_id = $1 AND active ORDER BY lower(name), id`, [branchId])).rows;
  const sizes = (await db.query<{ id: string; item_id: string; item_name: string; name: string; name_ur: string | null }>(
    `SELECT s.id, i.id AS item_id, i.name AS item_name, s.name, s.name_ur FROM menu_item_size s JOIN menu_item i ON i.id = s.menu_item_id
     WHERE s.branch_id = $1 AND s.active AND i.active ORDER BY lower(i.name), i.id, s.sort_order, s.id`, [branchId])).rows;
  const brief = (item: CheckItem): CheckItem => ({ id: item.id, kind: item.kind, name: item.name });
  const noCode = items.filter(item => item.code === null);
  const noUrdu = items.filter(item => item.name_ur === null);
  const byUrdu = new Map<string, { name_ur: string; items: CheckItem[] }>();
  for (const item of items) {
    if (item.name_ur === null) continue;
    const key = nameKey(item.name_ur);
    if (key === '') continue;
    const group = byUrdu.get(key) ?? { name_ur: item.name_ur, items: [] };
    group.items.push(brief(item));
    byUrdu.set(key, group);
  }
  const extra: ExtraSpaces[] = [];
  const look = (target: 'ITEM' | 'SIZE', id: string, itemId: string, itemName: string, field: 'name' | 'name_ur', value: string | null) => {
    if (value !== null && tidySpaces(value) !== value) extra.push({ target, id, item_id: itemId, item_name: itemName, field, value, tidy: tidySpaces(value) });
  };
  for (const item of items) {
    look('ITEM', item.id, item.id, item.name, 'name', item.name);
    look('ITEM', item.id, item.id, item.name, 'name_ur', item.name_ur);
  }
  for (const size of sizes) {
    look('SIZE', size.id, size.item_id, size.item_name, 'name', size.name);
    look('SIZE', size.id, size.item_id, size.item_name, 'name_ur', size.name_ur);
  }
  return {
    missing_code: noCode.slice(0, CHECK_LIST_MAX).map(brief), missing_code_total: noCode.length,
    missing_urdu: noUrdu.slice(0, CHECK_LIST_MAX).map(brief), missing_urdu_total: noUrdu.length,
    same_urdu_name: [...byUrdu.values()].filter(group => group.items.length > 1),
    extra_spaces: extra.slice(0, CHECK_LIST_MAX),
  };
}
