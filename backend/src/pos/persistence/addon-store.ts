import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { likePattern, toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import type { AddonGroupCreate, AddonGroupPatch, AddonGroupStudio, AddonInput, AddonPatch, SetupListQuery } from '../domain/schemas.js';
import type { AddonGroupRow, AddonRow, Versioned } from '../domain/types.js';
import { writeItemAddonGroups } from './item-store.js';
import { appendMenuAudit } from './menu-audit.js';
import { menuWrite, Unchanged } from './menu-write.js';
import { appendPriceHistory } from './price-history.js';
import { validationError } from './pos-errors.js';

type Db = Pick<PoolClient, 'query'>;

export const addonGroupNotFound = () => new AppError(404, 'ADDON_GROUP_NOT_FOUND', 'Add-on group not found');
export const addonNotFound = () => new AppError(404, 'ADDON_NOT_FOUND', 'Add-on not found');
const duplicateGroupName = (existingId: string) =>
  new AppError(409, 'DUPLICATE_ADDON_GROUP_NAME', 'An add-on group with this name already exists', { existing_id: existingId });
const duplicateAddonName = (existingId: string) =>
  new AppError(409, 'DUPLICATE_ADDON_NAME', 'This group already has an add-on with this name', { existing_id: existingId });

const GROUP_COLUMNS = `g.id, g.name, g.name_ur, g.sort_order, g.active, g.min_select, g.max_select, g.created_at, g.updated_at, lower(g.name) AS sort_name,
  (SELECT count(*)::int FROM menu_item_addon_group l WHERE l.addon_group_id = g.id AND l.active) AS item_count,
  (SELECT COALESCE(jsonb_agg(l.menu_item_id ORDER BY l.menu_item_id), '[]'::jsonb)
   FROM menu_item_addon_group l WHERE l.addon_group_id = g.id AND l.active) AS item_ids,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'name_ur', a.name_ur, 'price', a.price::text,
       'sort_order', a.sort_order, 'active', a.active) ORDER BY a.active DESC, a.sort_order, lower(a.name), a.id), '[]'::jsonb)
   FROM menu_addon a WHERE a.addon_group_id = g.id) AS addons`;

interface GroupDbRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean; min_select: number; max_select: number | null;
  created_at: Date; updated_at: Date; sort_name: string; item_count: number; item_ids: string[]; addons: AddonRow[];
}

const toGroupRow = (row: GroupDbRow): AddonGroupRow => ({
  id: row.id, name: row.name, name_ur: row.name_ur, sort_order: row.sort_order, active: row.active,
  min_select: row.min_select, max_select: row.max_select, item_count: row.item_count, item_ids: row.item_ids, addons: row.addons,
  created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString(),
});

async function loadGroup(db: Db, branchId: string, id: string): Promise<AddonGroupRow | null> {
  const row = (await db.query<GroupDbRow>(`SELECT ${GROUP_COLUMNS} FROM menu_addon_group g WHERE g.id = $1 AND g.branch_id = $2`, [id, branchId])).rows[0];
  return row ? toGroupRow(row) : null;
}

async function groupWithName(db: Db, branchId: string, name: string, exceptId: string | null): Promise<string | null> {
  return (await db.query<{ id: string }>(
    'SELECT id FROM menu_addon_group WHERE branch_id = $1 AND pos_name_key(name) = pos_name_key($2) AND ($3::uuid IS NULL OR id <> $3)', [branchId, name, exceptId],
  )).rows[0]?.id ?? null;
}

async function insertAddons(client: PoolClient, auth: AuthContext, groupId: string, addons: (AddonInput & { sort_order: number })[]): Promise<string[]> {
  if (addons.length === 0) return [];
  const ids = addons.map(() => randomUUID());
  await client.query(
    `INSERT INTO menu_addon (id, branch_id, addon_group_id, name, name_ur, price, sort_order)
     SELECT a.id, $1::text, $2::uuid, a.name, a.name_ur, a.price, a.sort_order
     FROM unnest($3::uuid[], $4::text[], $5::text[], $6::numeric[], $7::int[]) AS a(id, name, name_ur, price, sort_order)`,
    [auth.branchId, groupId, ids, addons.map(a => a.name), addons.map(a => a.name_ur ?? null), addons.map(a => a.price), addons.map(a => a.sort_order)],
  );
  await appendPriceHistory(client, auth, addons.map((addon, i) => ({ target: 'ADDON', id: ids[i]!, oldPrice: null, newPrice: addon.price })));
  return ids;
}

/**
 * Mahir 3.3 (D-1): a group's min_select is at most its active add-on count, else the Counter could never satisfy it:
 * 409 ADDON_GROUP_MIN_TOO_HIGH (on a rule change, and on switching off an add-on that would leave too few).
 */
const minTooHigh = (groupId: string, minSelect: number, activeAddons: number) => new AppError(409, 'ADDON_GROUP_MIN_TOO_HIGH',
  'The group would have fewer active add-ons than its "at least" rule; lower the rule or keep / add add-ons',
  { addon_group_id: groupId, min_select: minSelect, active_addon_count: activeAddons });

async function activeAddonCount(db: Db, groupId: string): Promise<number> {
  return (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM menu_addon WHERE addon_group_id = $1 AND active', [groupId])).rows[0]!.n;
}

/** max_select is never below min_select (400 VALIDATION_ERROR on max_select; the database check is the backstop). */
function checkRange(minSelect: number, maxSelect: number | null): void {
  if (maxSelect !== null && maxSelect < minSelect) throw validationError(['max_select'], 'max_select cannot be below min_select');
}

async function lockGroup(client: PoolClient, branchId: string, id: string): Promise<GroupRecord> {
  const row = (await client.query<GroupRecord>(`SELECT ${GROUP_RECORD} FROM menu_addon_group WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
    [id, branchId])).rows[0];
  if (!row) throw addonGroupNotFound();
  return row;
}

/** A changed rule: max not below min (400), min not above the active add-on count (409). */
async function checkRule(db: Db, id: string, current: GroupRecord, next: GroupRecord): Promise<void> {
  if (next.min_select === current.min_select && next.max_select === current.max_select) return;
  checkRange(next.min_select, next.max_select);
  if (next.min_select > 0) {
    const count = await activeAddonCount(db, id);
    if (next.min_select > count) throw minTooHigh(id, next.min_select, count);
  }
}

interface NamedRecord { id: string; name: string; name_ur: string | null; sort_order: number; active: boolean }
interface GroupRecord extends NamedRecord { min_select: number; max_select: number | null }
interface AddonRecord extends NamedRecord { price: string }
/** The most add-on groups one item offers (addonGroupLinksSchema: addon_group_ids at most 20). */
const ITEM_GROUP_LIMIT = 20;
const GROUP_RECORD = 'id, name, name_ur, sort_order, active, min_select, max_select';

/** The one writer of an add-on group edit (PATCH /menu/addon-groups/:id; Mahir 3.5 undo with `undoOf`). Unchanged when equal. */
export async function writeAddonGroupUpdate(client: PoolClient, auth: AuthContext, menuVersion: string, id: string, patch: AddonGroupPatch,
  undoOf: string | null = null): Promise<AddonGroupRow | Unchanged<AddonGroupRow>> {
  const current = await lockGroup(client, auth.branchId, id);
  const next: GroupRecord = {
    ...current, name: patch.name ?? current.name, name_ur: patch.name_ur === undefined ? current.name_ur : patch.name_ur,
    sort_order: patch.sort_order ?? current.sort_order, active: patch.active ?? current.active,
    min_select: patch.min_select ?? current.min_select, max_select: patch.max_select === undefined ? current.max_select : patch.max_select,
  };
  if (JSON.stringify(current) === JSON.stringify(next)) return new Unchanged((await loadGroup(client, auth.branchId, id))!);
  if (next.name !== current.name) {
    const existing = await groupWithName(client, auth.branchId, next.name, id);
    if (existing) throw duplicateGroupName(existing);
  }
  await checkRule(client, id, current, next);
  await client.query(
    'UPDATE menu_addon_group SET name = $2, name_ur = $3, sort_order = $4, active = $5, min_select = $6, max_select = $7 WHERE id = $1',
    [id, next.name, next.name_ur, next.sort_order, next.active, next.min_select, next.max_select]);
  await appendMenuAudit(client, auth, { entityType: 'ADDON_GROUP', entityId: id, action: 'UPDATE', menuVersion, before: current, after: next, undoOf });
  return (await loadGroup(client, auth.branchId, id))!;
}

/** The one writer of an add-on edit (PATCH …/addons/:addonId; Mahir 3.5 undo with `undoOf`). Unchanged when equal. */
export async function writeAddonUpdate(client: PoolClient, auth: AuthContext, menuVersion: string, groupId: string, addonId: string,
  patch: AddonPatch, undoOf: string | null = null): Promise<AddonGroupRow | Unchanged<AddonGroupRow>> {
  // FOR SHARE: the group's rule stays as read while an add-on is switched off (menu writes are also ordered by the version raise).
  const group = (await client.query<{ min_select: number }>(
    'SELECT min_select FROM menu_addon_group WHERE id = $1 AND branch_id = $2 FOR SHARE', [groupId, auth.branchId],
  )).rows[0];
  if (!group) throw addonGroupNotFound();
  const current = (await client.query<AddonRecord>(
    `SELECT id, name, name_ur, price::text AS price, sort_order, active FROM menu_addon
     WHERE id = $1 AND addon_group_id = $2 AND branch_id = $3 FOR UPDATE`, [addonId, groupId, auth.branchId],
  )).rows[0];
  if (!current) throw addonNotFound();
  const next: AddonRecord = {
    ...current, name: patch.name ?? current.name, name_ur: patch.name_ur === undefined ? current.name_ur : patch.name_ur,
    sort_order: patch.sort_order ?? current.sort_order, active: patch.active ?? current.active,
  };
  if (JSON.stringify(current) === JSON.stringify(next)) return new Unchanged((await loadGroup(client, auth.branchId, groupId))!);
  if (next.name !== current.name) {
    const same = (await client.query<{ id: string }>(
      'SELECT id FROM menu_addon WHERE addon_group_id = $1 AND pos_name_key(name) = pos_name_key($2) AND id <> $3', [groupId, next.name, addonId],
    )).rows[0];
    if (same) throw duplicateAddonName(same.id);
  }
  if (current.active && !next.active) {
    // Mahir 3.3 (D-1): refused when it would leave the group fewer active add-ons than its "at least" rule.
    const left = (await activeAddonCount(client, groupId)) - 1;
    if (left < group.min_select) throw minTooHigh(groupId, group.min_select, left);
  }
  await client.query('UPDATE menu_addon SET name = $2, name_ur = $3, sort_order = $4, active = $5 WHERE id = $1',
    [addonId, next.name, next.name_ur, next.sort_order, next.active]);
  await appendMenuAudit(client, auth, { entityType: 'ADDON', entityId: addonId, action: 'UPDATE', menuVersion, before: current, after: next, undoOf });
  return (await loadGroup(client, auth.branchId, groupId))!;
}

/** Add-on groups and add-ons (contract 5.6). Answers are the group row with all its add-ons. */
export class AddonStore {
  constructor(private readonly pool: Pool) {}

  async list(query: SetupListQuery, auth: AuthContext): Promise<Page<AddonGroupRow>> {
    const cursor = query.cursor ?? null;
    const rows = (await readerFor(this.pool).query<GroupDbRow>(
      `SELECT ${GROUP_COLUMNS} FROM menu_addon_group g
       WHERE g.branch_id = $1 AND ($2::boolean IS NULL OR g.active = $2)
         AND ($3::text IS NULL OR g.name ILIKE $3 OR g.name_ur ILIKE $3
              OR EXISTS (SELECT 1 FROM menu_addon a WHERE a.addon_group_id = g.id AND (a.name ILIKE $3 OR a.name_ur ILIKE $3)))
         AND ($4::int IS NULL OR (g.sort_order, lower(g.name), g.id) > ($4::int, $5::text, $6::uuid))
       ORDER BY g.sort_order, lower(g.name), g.id
       LIMIT $7`,
      [auth.branchId, query.active ?? null, query.search ? likePattern(query.search) : null,
        cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, query.limit + 1],
    )).rows;
    return toPage(rows, query.limit, row => [row.sort_order, row.sort_name, row.id], toGroupRow);
  }

  async create(input: AddonGroupCreate, auth: AuthContext): Promise<Versioned<AddonGroupRow>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const existing = await groupWithName(client, auth.branchId, input.name, null);
      if (existing) throw duplicateGroupName(existing);
      const id = randomUUID();
      const minSelect = input.min_select ?? 0;
      const addonCount = (input.addons ?? []).length;
      if (minSelect > addonCount) throw minTooHigh(id, minSelect, addonCount);
      await client.query(
        'INSERT INTO menu_addon_group (id, branch_id, name, name_ur, sort_order, min_select, max_select) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id, auth.branchId, input.name, input.name_ur ?? null, input.sort_order ?? 0, minSelect, input.max_select ?? null]);
      // Add-ons keep the order they were given in (sort_order defaults to their position).
      await insertAddons(client, auth, id, (input.addons ?? []).map((addon, index) => ({ ...addon, sort_order: addon.sort_order ?? index })));
      const group = (await loadGroup(client, auth.branchId, id))!;
      await appendMenuAudit(client, auth, { entityType: 'ADDON_GROUP', entityId: id, action: 'CREATE', menuVersion, before: null, after: group });
      return group;
    }, { prices: true });
  }

  async update(id: string, patch: AddonGroupPatch, auth: AuthContext): Promise<Versioned<AddonGroupRow>> {
    return menuWrite(this.pool, auth, (client, menuVersion) => writeAddonGroupUpdate(client, auth, menuVersion, id, patch));
  }

  /**
   * Mahir 3.3 (D-2): the add-on studio's one Save, in one menu write (one version raise): the group's rule, and the
   * ITEMs that offer it become exactly `item_ids` (by difference: links switched on / off or inserted, never deleted).
   * Every link change goes through the item form's own link writer (writeItemAddonGroups: one ITEM audit row per
   * changed item); the rule change writes one ADDON_GROUP audit row. Ids not of the branch -> 404 MENU_ITEM_NOT_FOUND
   * (`ids`); a deal -> 400 VALIDATION_ERROR (deals offer no add-on groups); a newly linked item switched off -> 409
   * MENU_ITEM_INACTIVE (`ids`); a switched-off group cannot be newly linked (409 ADDON_GROUP_INACTIVE).
   */
  async saveStudio(id: string, input: AddonGroupStudio, auth: AuthContext): Promise<Versioned<AddonGroupRow>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const branch = auth.branchId;
      const current = await lockGroup(client, branch, id);
      const next: GroupRecord = { ...current, min_select: input.min_select, max_select: input.max_select };
      await checkRule(client, id, current, next);

      const items = (await client.query<{ id: string; kind: string; active: boolean }>(
        'SELECT id, kind, active FROM menu_item WHERE branch_id = $1 AND id = ANY($2::uuid[])', [branch, input.item_ids],
      )).rows;
      const found = new Map(items.map(item => [item.id, item]));
      const missing = input.item_ids.filter(itemId => !found.has(itemId));
      if (missing.length > 0) throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found', { ids: missing });
      const dealAt = input.item_ids.findIndex(itemId => found.get(itemId)!.kind !== 'ITEM');
      if (dealAt >= 0) throw validationError(['item_ids', dealAt], 'A deal offers no add-on groups (the items in its parts do)');
      const linked = new Set((await client.query<{ menu_item_id: string }>(
        'SELECT menu_item_id FROM menu_item_addon_group WHERE addon_group_id = $1 AND active', [id],
      )).rows.map(row => row.menu_item_id));
      const wanted = new Set(input.item_ids);
      const added = input.item_ids.filter(itemId => !linked.has(itemId));
      const inactive = added.filter(itemId => !found.get(itemId)!.active);
      if (inactive.length > 0) {
        throw new AppError(409, 'MENU_ITEM_INACTIVE', 'A switched-off item cannot be given an add-on group; switch it on first', { ids: inactive });
      }
      if (added.length > 0 && !current.active) {
        throw new AppError(409, 'ADDON_GROUP_INACTIVE', 'This add-on group is switched off; switch it on first', { ids: [id] });
      }
      const removed = [...linked].filter(itemId => !wanted.has(itemId));

      let changed = false;
      // In id order (one lock order); a new link goes last on its item, a removed one keeps the others' order.
      for (const itemId of [...added, ...removed].sort()) {
        const adding = wanted.has(itemId);
        const write = await writeItemAddonGroups(client, auth, menuVersion, itemId, groups => {
          const others = groups.filter(groupId => groupId !== id);
          if (!adding) return others;
          // The item form's limit (addon_group_ids at most 20) holds here too.
          if (others.length >= ITEM_GROUP_LIMIT) {
            throw validationError(['item_ids', input.item_ids.indexOf(itemId)], `An item offers at most ${ITEM_GROUP_LIMIT} add-on groups`);
          }
          return [...others, id];
        });
        if (write) changed = true;
      }
      if (next.min_select !== current.min_select || next.max_select !== current.max_select) {
        await client.query('UPDATE menu_addon_group SET min_select = $2, max_select = $3 WHERE id = $1', [id, next.min_select, next.max_select]);
        await appendMenuAudit(client, auth, { entityType: 'ADDON_GROUP', entityId: id, action: 'UPDATE', menuVersion,
          before: current, after: next });
        changed = true;
      }
      const group = (await loadGroup(client, branch, id))!;
      return changed ? group : new Unchanged(group);
    });
  }

  async addAddon(groupId: string, input: AddonInput, auth: AuthContext): Promise<Versioned<AddonGroupRow>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const group = (await client.query<{ active: boolean }>(
        'SELECT active FROM menu_addon_group WHERE id = $1 AND branch_id = $2 FOR UPDATE', [groupId, auth.branchId],
      )).rows[0];
      if (!group) throw addonGroupNotFound();
      if (!group.active) throw new AppError(409, 'ADDON_GROUP_INACTIVE', 'This add-on group is switched off; switch it on first', { ids: [groupId] });
      const same = (await client.query<{ id: string }>(
        'SELECT id FROM menu_addon WHERE addon_group_id = $1 AND pos_name_key(name) = pos_name_key($2)', [groupId, input.name],
      )).rows[0];
      if (same) throw duplicateAddonName(same.id);
      const sortOrder = input.sort_order ?? (await client.query<{ n: number }>(
        'SELECT LEAST(COALESCE(max(sort_order) + 1, 0), 9999)::int AS n FROM menu_addon WHERE addon_group_id = $1', [groupId],
      )).rows[0]!.n;
      const [addonId] = await insertAddons(client, auth, groupId, [{ ...input, sort_order: sortOrder }]);
      const loaded = (await loadGroup(client, auth.branchId, groupId))!;
      await appendMenuAudit(client, auth, { entityType: 'ADDON', entityId: addonId!, action: 'CREATE', menuVersion, before: null,
        after: { ...loaded.addons.find(addon => addon.id === addonId), addon_group_id: groupId } });
      return loaded;
    }, { prices: true });
  }

  async updateAddon(groupId: string, addonId: string, patch: AddonPatch, auth: AuthContext): Promise<Versioned<AddonGroupRow>> {
    return menuWrite(this.pool, auth, (client, menuVersion) => writeAddonUpdate(client, auth, menuVersion, groupId, addonId, patch));
  }
}
