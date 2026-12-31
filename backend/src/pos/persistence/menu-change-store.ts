import type { Pool, PoolClient } from 'pg';
import type { ZodType } from 'zod';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { likePattern, toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import {
  AUDIT_TYPES_OF, describeAudit, differsNow, overlapping, overlappingBulk, undoPatch, type AuditFacts, type ChangeSource, type FieldChange, type MenuChangeRow,
  type MenuChangesQuery, type NotUndoableReason, type UndoResult, type UndoState,
} from '../domain/menu-changes.js';
import {
  addonGroupLinksSchema, addonGroupPatchSchema, addonPatchSchema, categoryPatchSchema, itemPatchSchema, paisa, priceChangesSchema, setupPatchSchema,
  sizePatchSchema,
} from '../domain/schemas.js';
import type { SellTiming } from '../domain/timing.js';
import type { Versioned } from '../domain/types.js';
import { requireAllPermissions, undoPermissions } from '../application/pos-permissions.js';
import { writeAddonGroupUpdate, writeAddonUpdate } from './addon-store.js';
import { writeItemAddonGroups, writeItemUpdate, writeSizeUpdate } from './item-store.js';
import { timingJson, toTiming } from './menu-timing.js';
import { menuWrite, Unchanged } from './menu-write.js';
import { writePriceChanges } from './price-store.js';
import { mapLinkRace, writeCategoryUpdate, writeSetupUpdate } from './setup-store.js';

type Db = Pick<PoolClient, 'query'>;
type Json = Record<string, unknown>;

const changeNotFound = () => new AppError(404, 'MENU_CHANGE_NOT_FOUND', 'Menu change not found');
const notUndoable = (reason: NotUndoableReason) =>
  new AppError(409, 'MENU_CHANGE_NOT_UNDOABLE', 'This change cannot be undone', { reason });
const changedSince = (fields: string[]) =>
  new AppError(409, 'MENU_CHANGED_SINCE', 'This record was changed again after this change; undo the newer change first', { fields });

/**
 * D-1: the branch's menu changes — menu_audit rows that raised the menu version (not the PRICES rows) and price
 * history rows that changed a price — each with the record's current name. $1 branch; the filters are numbered
 * by `filters` below. The audit table is read through its (branch_id, occurred_at) index, prices through
 * (branch_id, changed_at, id) (migration 202612310160).
 */
const CHANGES_SQL = `
  SELECT c.*, c.at::text AS at_text, u.display_name AS actor_name,
    COALESCE(si.name, ag.name, od.name, gpg.name) AS parent_name,
    COALESCE(i.name, s.name, cat.name, g.name, ad.name, v.name, d.name, op.label || ': ' || osi.name || ' ' || os.name, pg.name,
      gpi.name || ' ' || gps.name, gpa.name) AS name
  FROM (
    SELECT 'AUDIT'::text AS source, a.id, a.occurred_at AS at, a.actor_id, a.actor_role, a.entity_type, a.action, a.entity_id,
      NULL::text AS price_target, a.before_data, a.after_data, NULL::text AS old_price, NULL::text AS new_price, a.undo_of,
      (SELECT x.id FROM menu_audit x WHERE x.undo_of = a.id) AS undone_by, a.menu_version::text AS menu_version
    FROM menu_audit a
    WHERE a.branch_id = $1 AND a.menu_version IS NOT NULL AND a.entity_type <> 'PRICES'
      AND ($2::timestamptz IS NULL OR a.occurred_at >= $2::timestamptz) AND ($3::timestamptz IS NULL OR a.occurred_at < $3::timestamptz)
      AND ($4::text IS NULL OR a.actor_id = $4) AND ($5::text[] IS NULL OR a.entity_type = ANY($5::text[]))
      AND ($6::timestamptz IS NULL OR (a.occurred_at, a.id) < ($6::timestamptz, $7::uuid))
      AND ($10::uuid[] IS NULL OR a.id = ANY($10::uuid[]))
    UNION ALL
    SELECT 'PRICE', h.id, h.changed_at, h.actor_id, h.actor_role, 'PRICE', 'UPDATE',
      COALESCE(h.menu_item_size_id, h.menu_addon_id, h.menu_deal_part_option_id, h.menu_price_group_price_id),
      CASE WHEN h.menu_item_size_id IS NOT NULL THEN 'SIZE' WHEN h.menu_addon_id IS NOT NULL THEN 'ADDON'
           WHEN h.menu_deal_part_option_id IS NOT NULL THEN 'DEAL_OPTION' ELSE 'GROUP_PRICE' END,
      NULL, NULL, h.old_price::text, h.new_price::text, h.undo_of,
      (SELECT x.id FROM menu_price_history x WHERE x.undo_of = h.id), NULL
    FROM menu_price_history h
    WHERE $8::boolean AND h.branch_id = $1 AND (h.old_price IS NOT NULL OR h.menu_price_group_price_id IS NOT NULL)
      AND ($2::timestamptz IS NULL OR h.changed_at >= $2::timestamptz) AND ($3::timestamptz IS NULL OR h.changed_at < $3::timestamptz)
      AND ($4::text IS NULL OR h.actor_id = $4) AND ($5::text[] IS NULL OR 'PRICE' = ANY($5::text[]))
      AND ($6::timestamptz IS NULL OR (h.changed_at, h.id) < ($6::timestamptz, $7::uuid))
      AND ($11::uuid[] IS NULL OR h.id = ANY($11::uuid[]))
  ) c
  LEFT JOIN app_user u ON u.id::text = c.actor_id
  LEFT JOIN menu_item i ON c.entity_type = 'ITEM' AND i.id = c.entity_id
  LEFT JOIN menu_item_size s ON (c.entity_type = 'SIZE' OR c.price_target = 'SIZE') AND s.id = c.entity_id
  LEFT JOIN menu_item si ON si.id = s.menu_item_id
  LEFT JOIN menu_category cat ON c.entity_type = 'CATEGORY' AND cat.id = c.entity_id
  LEFT JOIN menu_addon_group g ON c.entity_type = 'ADDON_GROUP' AND g.id = c.entity_id
  LEFT JOIN menu_addon ad ON (c.entity_type = 'ADDON' OR c.price_target = 'ADDON') AND ad.id = c.entity_id
  LEFT JOIN menu_addon_group ag ON ag.id = ad.addon_group_id
  LEFT JOIN menu_variant v ON c.entity_type = 'VARIANT' AND v.id = c.entity_id
  LEFT JOIN pos_department d ON c.entity_type = 'DEPARTMENT' AND d.id = c.entity_id
  LEFT JOIN menu_deal_part_option o ON c.price_target = 'DEAL_OPTION' AND o.id = c.entity_id
  LEFT JOIN menu_deal_part op ON op.id = o.deal_part_id
  LEFT JOIN menu_item od ON od.id = op.deal_item_id
  LEFT JOIN menu_item_size os ON os.id = o.menu_item_size_id
  LEFT JOIN menu_item osi ON osi.id = os.menu_item_id
  LEFT JOIN menu_price_group pg ON c.entity_type = 'PRICE_GROUP' AND pg.id = c.entity_id
  LEFT JOIN menu_price_group_price gp ON c.price_target = 'GROUP_PRICE' AND gp.id = c.entity_id
  LEFT JOIN menu_price_group gpg ON gpg.id = gp.price_group_id
  LEFT JOIN menu_item_size gps ON gps.id = gp.menu_item_size_id
  LEFT JOIN menu_item gpi ON gpi.id = gps.menu_item_id
  LEFT JOIN menu_addon gpa ON gpa.id = gp.menu_addon_id -- Mahir 3.6c: a group's price of an add-on
  WHERE ($9::text IS NULL OR i.name ILIKE $9 OR i.name_ur ILIKE $9 OR i.code ILIKE $9 OR s.name ILIKE $9 OR si.name ILIKE $9
    OR cat.name ILIKE $9 OR g.name ILIKE $9 OR ad.name ILIKE $9 OR ag.name ILIKE $9 OR v.name ILIKE $9 OR d.name ILIKE $9
    OR od.name ILIKE $9 OR op.label ILIKE $9 OR osi.name ILIKE $9 OR pg.name ILIKE $9 OR gpg.name ILIKE $9 OR gpi.name ILIKE $9 OR gpa.name ILIKE $9)
  ORDER BY c.at DESC, c.id DESC
  LIMIT $12`;

interface ChangeDbRow {
  source: ChangeSource; id: string; at: Date; at_text: string; actor_id: string; actor_role: string; actor_name: string | null;
  entity_type: string; action: 'CREATE' | 'UPDATE' | 'IMPORT'; entity_id: string | null; price_target: MenuChangeRow['price_target'];
  before_data: unknown; after_data: unknown; old_price: string | null; new_price: string | null; undo_of: string | null;
  undone_by: string | null; menu_version: string | null; parent_name: string | null; name: string | null;
}

/** A row with what it changed and whether it is undoable in principle (D-6). */
interface Described {
  row: ChangeDbRow;
  changes: { field: string; old: unknown; new: unknown }[];
  count: number | null;
  /** UNDO_FIELDS key (or PRICE) the undo goes through; null = not undoable. */
  group: string | null;
  reason: NotUndoableReason | null;
}

function describe(row: ChangeDbRow): Described {
  if (row.source === 'PRICE') {
    // Mahir 3.6b (contract 5): a group price is listed, not undone.
    const group = row.price_target === 'GROUP_PRICE' ? null : 'PRICE';
    return { row, changes: [{ field: 'price', old: row.old_price, new: row.new_price }], count: null, group, reason: group ? null : 'PRICE_GROUP' };
  }
  return { row, ...describeAudit({ entity_type: row.entity_type, action: row.action, before: row.before_data, after: row.after_data }) };
}

const auditFacts = (row: { entity_type: string; action: string; before_data: unknown; after_data: unknown }): AuditFacts =>
  ({ entity_type: row.entity_type, action: row.action, before: row.before_data, after: row.after_data });

/** The current values (UNDO_FIELDS) of the records of one entity type, by id; ITEM rows also carry their active links. */
const CURRENT_SQL: Record<string, string> = {
  ITEM: `SELECT i.id, i.code, i.name, i.name_ur, i.category_id, i.department_id, i.sort_order, i.active, ${timingJson('i')} AS timing, i.prep_minutes,
      ARRAY(SELECT l.addon_group_id::text FROM menu_item_addon_group l WHERE l.menu_item_id = i.id AND l.active ORDER BY l.sort_order, l.id)
        AS addon_group_ids
    FROM menu_item i WHERE i.branch_id = $1 AND i.id = ANY($2::uuid[])`,
  SIZE: `SELECT id, menu_item_id, name, name_ur, sort_order, active, variant_id FROM menu_item_size WHERE branch_id = $1 AND id = ANY($2::uuid[])`,
  CATEGORY: `SELECT c.id, c.name, c.name_ur, c.sort_order, c.active, c.color, ${timingJson('c')} AS timing
    FROM menu_category c WHERE c.branch_id = $1 AND c.id = ANY($2::uuid[])`,
  ADDON_GROUP: `SELECT id, name, name_ur, sort_order, active, min_select, max_select FROM menu_addon_group WHERE branch_id = $1 AND id = ANY($2::uuid[])`,
  ADDON: `SELECT id, addon_group_id, name, name_ur, sort_order, active FROM menu_addon WHERE branch_id = $1 AND id = ANY($2::uuid[])`,
  VARIANT: `SELECT id, name, name_ur, letter, sort_order, active FROM menu_variant WHERE branch_id = $1 AND id = ANY($2::uuid[])`,
  DEPARTMENT: `SELECT id, name, sort_order, active, stock_location_id FROM pos_department WHERE branch_id = $1 AND id = ANY($2::uuid[])`,
};
const PRICE_TABLE = {
  SIZE: { sql: 'SELECT id, price::text AS price FROM menu_item_size', column: 'menu_item_size_id' },
  ADDON: { sql: 'SELECT id, price::text AS price FROM menu_addon', column: 'menu_addon_id' },
  DEAL_OPTION: { sql: 'SELECT id, extra_price::text AS price FROM menu_deal_part_option', column: 'menu_deal_part_option_id' },
} as const;

async function currentValues(db: Db, branchId: string, entityType: string, ids: string[]): Promise<Map<string, Json>> {
  const sql = CURRENT_SQL[entityType];
  if (!sql || ids.length === 0) return new Map();
  const rows = (await db.query<Json & { id: string; timing?: SellTiming | null }>(sql, [branchId, ids])).rows;
  return new Map(rows.map(row => [row.id, 'timing' in row ? { ...row, timing: toTiming(row.timing) } : row]));
}

/**
 * D-7 / D-8 / D-9 for described rows: AVAILABLE, or why not. Reads the later audit rows of the same records, the
 * newest price row of each price target and the records' current values (a few statements for the whole page).
 */
async function undoStates(db: Db, auth: AuthContext, items: Described[]): Promise<Map<string, { state: UndoState; fields: string[] }>> {
  const result = new Map<string, { state: UndoState; fields: string[] }>();
  const open: Described[] = [];
  for (const item of items) {
    if (item.group === null) result.set(item.row.id, { state: 'NOT_UNDOABLE', fields: [] });
    else if (item.row.undone_by !== null) result.set(item.row.id, { state: 'UNDONE', fields: [] });
    else open.push(item);
  }
  const branch = auth.branchId;
  const audits = open.filter(item => item.row.source === 'AUDIT');
  if (audits.length > 0) {
    const minVersion = audits.reduce((min, item) => (BigInt(item.row.menu_version!) < min ? BigInt(item.row.menu_version!) : min),
      BigInt(audits[0]!.row.menu_version!));
    const later = (await db.query<{ entity_type: string; entity_id: string; action: string; menu_version: string; before_data: unknown; after_data: unknown }>(
      `SELECT entity_type, entity_id, action, menu_version::text AS menu_version, before_data, after_data FROM menu_audit
       WHERE branch_id = $1 AND entity_id = ANY($2::uuid[]) AND menu_version > $3::bigint`,
      [branch, [...new Set(audits.map(item => item.row.entity_id!))], minVersion.toString()])).rows;
    // Mahir 3.6a: a later bulk edit save of the same record (no per-record row; its cells name the record).
    const laterBulk = (await db.query<{ menu_version: string; after_data: unknown }>(
      `SELECT menu_version::text AS menu_version, after_data FROM menu_audit
       WHERE branch_id = $1 AND entity_type = 'BULK_EDIT' AND menu_version > $2::bigint`, [branch, minVersion.toString()])).rows;
    const current = new Map<string, Map<string, Json>>();
    for (const type of new Set(audits.map(item => item.row.entity_type))) {
      current.set(type, await currentValues(db, branch, type, [...new Set(audits.filter(item => item.row.entity_type === type).map(item => item.row.entity_id!))]));
    }
    for (const item of audits) {
      const fields = item.changes.map(change => change.field);
      const newer = later.filter(row => row.entity_type === item.row.entity_type && row.entity_id === item.row.entity_id
        && BigInt(row.menu_version) > BigInt(item.row.menu_version!)).map(auditFacts);
      const now = current.get(item.row.entity_type)?.get(item.row.entity_id!);
      const bulk = overlappingBulk(item.row.entity_type, item.row.entity_id!, fields,
        laterBulk.filter(row => BigInt(row.menu_version) > BigInt(item.row.menu_version!)).map(row => row.after_data));
      const stale = now ? [...new Set([...overlapping(fields, newer), ...bulk, ...differsNow(item.changes, now)])] : fields;
      result.set(item.row.id, { state: stale.length > 0 ? 'CHANGED_SINCE' : 'AVAILABLE', fields: stale });
    }
  }
  const prices = open.filter(item => item.row.source === 'PRICE');
  for (const target of ['SIZE', 'ADDON', 'DEAL_OPTION'] as const) {
    const mine = prices.filter(item => item.row.price_target === target);
    if (mine.length === 0) continue;
    const ids = [...new Set(mine.map(item => item.row.entity_id!))];
    const { sql, column } = PRICE_TABLE[target];
    const newest = new Map((await db.query<{ target_id: string; id: string }>(
      `SELECT DISTINCT ON (${column}) ${column} AS target_id, id FROM menu_price_history
       WHERE branch_id = $1 AND ${column} = ANY($2::uuid[]) ORDER BY ${column}, changed_at DESC, id DESC`, [branch, ids])).rows
      .map(row => [row.target_id, row.id]));
    const price = new Map((await db.query<{ id: string; price: string }>(`${sql} WHERE branch_id = $1 AND id = ANY($2::uuid[])`, [branch, ids])).rows
      .map(row => [row.id, row.price]));
    for (const item of mine) {
      const now = price.get(item.row.entity_id!);
      const stale = newest.get(item.row.entity_id!) !== item.row.id || now === undefined || paisa(now) !== paisa(item.row.new_price!);
      result.set(item.row.id, { state: stale ? 'CHANGED_SINCE' : 'AVAILABLE', fields: stale ? ['price'] : [] });
    }
  }
  for (const item of items) {
    const state = result.get(item.row.id)!;
    if (state.state === 'AVAILABLE' && !rightsOf(item).every(code => hasPermission(auth, code))) result.set(item.row.id, { state: 'FORBIDDEN', fields: [] });
  }
  return result;
}

/** D-9: the rights the undo of a described row needs (the source's, then the record's edit route's for the fields written back). */
const rightsOf = (item: Described) => undoPermissions(item.row.source, item.group, item.changes.map(change => change.field));

/** The current names of the records the changes point to (D-4 labels), branch-scoped. */
async function labels(db: Db, branchId: string, items: Described[]): Promise<Map<string, string>> {
  const ids = { category_id: new Set<string>(), department_id: new Set<string>(), variant_id: new Set<string>(), addon_group_ids: new Set<string>() };
  for (const item of items) {
    for (const change of item.changes) {
      if (!(change.field in ids)) continue;
      for (const value of [change.old, change.new].flat()) if (typeof value === 'string') ids[change.field as keyof typeof ids].add(value);
    }
  }
  const names = new Map<string, string>();
  const tables: [keyof typeof ids, string][] = [['category_id', 'menu_category'], ['department_id', 'pos_department'], ['variant_id', 'menu_variant'],
    ['addon_group_ids', 'menu_addon_group']];
  for (const [field, table] of tables) {
    if (ids[field].size === 0) continue;
    const rows = (await db.query<{ id: string; name: string }>(`SELECT id, name FROM ${table} WHERE branch_id = $1 AND id = ANY($2::uuid[])`,
      [branchId, [...ids[field]]])).rows;
    for (const row of rows) names.set(row.id, row.name);
  }
  return names;
}

function labelOf(names: Map<string, string>, field: string, value: unknown): string | null {
  if (!['category_id', 'department_id', 'variant_id', 'addon_group_ids'].includes(field)) return null;
  if (Array.isArray(value)) return value.map(id => names.get(String(id)) ?? String(id)).join(', ');
  return typeof value === 'string' ? names.get(value) ?? null : null;
}

async function toRows(db: Db, auth: AuthContext, rows: ChangeDbRow[]): Promise<MenuChangeRow[]> {
  const items = rows.map(describe);
  const [states, names] = [await undoStates(db, auth, items), await labels(db, auth.branchId, items)];
  return items.map(item => ({
    source: item.row.source, id: item.row.id, changed_at: item.row.at.toISOString(), changed_by: item.row.actor_id,
    changed_by_name: item.row.actor_name, changed_by_role: item.row.actor_role, entity_type: item.row.entity_type, action: item.row.action,
    entity_id: item.row.entity_id, price_target: item.row.price_target, parent_name: item.row.parent_name, name: item.row.name,
    changes: item.changes.map((change): FieldChange => ({ ...change, old_label: labelOf(names, change.field, change.old),
      new_label: labelOf(names, change.field, change.new) })),
    count: item.count, undo_of: item.row.undo_of, undone_by: item.row.undone_by, undo_state: states.get(item.row.id)!.state,
  }));
}

interface ReadOptions { query?: MenuChangesQuery; auditIds?: string[]; priceIds?: string[]; prices: boolean; limit: number }

async function readChanges(db: Db, auth: AuthContext, options: ReadOptions): Promise<ChangeDbRow[]> {
  const query = options.query;
  const types = query?.type === undefined ? null : query.type === 'PRICE' ? ['PRICE'] : AUDIT_TYPES_OF[query.type];
  const cursor = query?.cursor ?? null;
  return (await db.query<ChangeDbRow>(CHANGES_SQL, [
    auth.branchId, query?.from ?? null, query?.to ?? null, query?.actor_id ?? null, types, cursor?.[0] ?? null, cursor?.[1] ?? null,
    options.prices, query?.search ? likePattern(query.search) : null, options.auditIds ?? null, options.priceIds ?? null, options.limit,
  ])).rows;
}

async function readOneChange(db: Db, auth: AuthContext, source: ChangeSource, id: string): Promise<ChangeDbRow | undefined> {
  const rows = await readChanges(db, auth, {
    auditIds: source === 'AUDIT' ? [id] : [], priceIds: source === 'PRICE' ? [id] : [], prices: source === 'PRICE', limit: 1,
  });
  return rows[0];
}

/** The old values pass today's input rules of the record's edit route, else OLD_VALUE_INVALID (D-6). */
function parsePatch<T>(schema: ZodType<T>, patch: Json): T {
  const parsed = schema.safeParse(patch);
  if (!parsed.success) throw notUndoable('OLD_VALUE_INVALID');
  return parsed.data;
}

/**
 * Mahir 3.5: the "Menu changes" list (D-1 – D-4) and Undo (D-5 – D-11). An undo goes through the record's own write
 * path (item, size, link, category, add-on group, add-on, setup, price writers) with `undoOf`, inside one menu write.
 */
export class MenuChangeStore {
  constructor(private readonly pool: Pool) {}

  async list(query: MenuChangesQuery, auth: AuthContext, prices: boolean): Promise<Page<MenuChangeRow>> {
    const db = readerFor(this.pool);
    const rows = await readChanges(db, auth, { query, prices, limit: query.limit + 1 });
    const page = toPage(rows, query.limit, row => [row.at_text, row.id], row => row);
    return { rows: await toRows(db, auth, page.rows), next_cursor: page.next_cursor };
  }

  async undo(source: ChangeSource, id: string, auth: AuthContext): Promise<Versioned<UndoResult>> {
    try {
      const result = await menuWrite<UndoResult>(this.pool, auth, async (client, menuVersion) => {
        const row = await readOneChange(client, auth, source, id);
        if (!row) throw changeNotFound();
        const item = describe(row);
        requireAllPermissions(auth, rightsOf(item));
        if (row.undone_by !== null) {
          const [undo, undone] = await toRows(client, auth, [(await readOneChange(client, auth, source, row.undone_by))!, row]);
          return new Unchanged({ menu_version: '', already_undone: true, undo: undo!, undone: undone! });
        }
        if (item.group === null) throw notUndoable(item.reason ?? 'NO_CHANGE');
        const state = (await undoStates(client, auth, [item])).get(row.id)!;
        if (state.state === 'CHANGED_SINCE') throw changedSince(state.fields);
        const written = await this.writeBack(client, auth, menuVersion, item);
        if (written instanceof Unchanged) throw changedSince(item.changes.map(change => change.field));
        const table = source === 'PRICE' ? 'menu_price_history' : 'menu_audit';
        const undoId = (await client.query<{ id: string }>(`SELECT id FROM ${table} WHERE undo_of = $1`, [row.id])).rows[0]!.id;
        const [undo, undone] = await toRows(client, auth, [(await readOneChange(client, auth, source, undoId))!, (await readOneChange(client, auth, source, row.id))!]);
        return { menu_version: menuVersion, already_undone: false, undo: undo!, undone: undone! };
      }, { prices: source === 'PRICE' });
      return { value: { ...result.value, menu_version: result.menuVersion }, menuVersion: result.menuVersion };
    } catch (error) {
      throw mapLinkRace(error);
    }
  }

  /** D-6: the old values back through the record's own writer, with `undoOf` = the undone row. */
  private async writeBack(client: PoolClient, auth: AuthContext, menuVersion: string, item: Described): Promise<unknown> {
    const { row } = item;
    const entityId = row.entity_id!;
    const patch = undoPatch(item.changes);
    switch (item.group) {
      case 'PRICE':
        return writePriceChanges(client, auth, menuVersion, parsePatch(priceChangesSchema, {
          changes: [{ target: row.price_target!, id: entityId, price: row.old_price!, expected_price: row.new_price! }],
        }), row.id);
      case 'ITEM':
        return writeItemUpdate(client, auth, menuVersion, entityId, parsePatch(itemPatchSchema, patch), row.id);
      case 'ITEM_LINKS': {
        const { addon_group_ids: groupIds } = parsePatch(addonGroupLinksSchema, patch);
        const changed = await writeItemAddonGroups(client, auth, menuVersion, entityId, () => groupIds, row.id);
        return changed ? true : new Unchanged(null);
      }
      case 'SIZE': {
        const itemId = (await currentValues(client, auth.branchId, 'SIZE', [entityId])).get(entityId)!.menu_item_id as string;
        return writeSizeUpdate(client, auth, menuVersion, itemId, entityId, parsePatch(sizePatchSchema, patch), row.id);
      }
      case 'CATEGORY':
        return writeCategoryUpdate(client, auth, menuVersion, entityId, parsePatch(categoryPatchSchema, patch), row.id);
      case 'ADDON_GROUP':
        return writeAddonGroupUpdate(client, auth, menuVersion, entityId, parsePatch(addonGroupPatchSchema, patch), row.id);
      case 'ADDON': {
        const groupId = (await currentValues(client, auth.branchId, 'ADDON', [entityId])).get(entityId)!.addon_group_id as string;
        return writeAddonUpdate(client, auth, menuVersion, groupId, entityId, parsePatch(addonPatchSchema, patch), row.id);
      }
      case 'VARIANT':
      case 'DEPARTMENT':
        return writeSetupUpdate(client, auth, menuVersion, item.group, entityId, parsePatch(setupPatchSchema(item.group), patch), row.id);
      default:
        throw notUndoable('NO_CHANGE');
    }
  }
}
