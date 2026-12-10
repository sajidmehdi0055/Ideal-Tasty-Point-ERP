import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { likePattern, toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import type { AddonGroupCreate, AddonGroupPatch, AddonInput, AddonPatch, SetupListQuery } from '../domain/schemas.js';
import type { AddonGroupRow, AddonRow, Versioned } from '../domain/types.js';
import { appendMenuAudit } from './menu-audit.js';
import { menuWrite, Unchanged } from './menu-write.js';
import { appendPriceHistory } from './price-history.js';

type Db = Pick<PoolClient, 'query'>;

export const addonGroupNotFound = () => new AppError(404, 'ADDON_GROUP_NOT_FOUND', 'Add-on group not found');
export const addonNotFound = () => new AppError(404, 'ADDON_NOT_FOUND', 'Add-on not found');
const duplicateGroupName = (existingId: string) =>
  new AppError(409, 'DUPLICATE_ADDON_GROUP_NAME', 'An add-on group with this name already exists', { existing_id: existingId });
const duplicateAddonName = (existingId: string) =>
  new AppError(409, 'DUPLICATE_ADDON_NAME', 'This group already has an add-on with this name', { existing_id: existingId });

const GROUP_COLUMNS = `g.id, g.name, g.name_ur, g.sort_order, g.active, g.created_at, g.updated_at, lower(g.name) AS sort_name,
  (SELECT count(*)::int FROM menu_item_addon_group l WHERE l.addon_group_id = g.id AND l.active) AS item_count,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'name_ur', a.name_ur, 'price', a.price::text,
       'sort_order', a.sort_order, 'active', a.active) ORDER BY a.active DESC, a.sort_order, lower(a.name), a.id), '[]'::jsonb)
   FROM menu_addon a WHERE a.addon_group_id = g.id) AS addons`;

interface GroupDbRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean; created_at: Date; updated_at: Date;
  sort_name: string; item_count: number; addons: AddonRow[];
}

const toGroupRow = (row: GroupDbRow): AddonGroupRow => ({
  id: row.id, name: row.name, name_ur: row.name_ur, sort_order: row.sort_order, active: row.active, item_count: row.item_count,
  addons: row.addons, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString(),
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

interface GroupRecord { id: string; name: string; name_ur: string | null; sort_order: number; active: boolean }
interface AddonRecord extends GroupRecord { price: string }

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
      await client.query('INSERT INTO menu_addon_group (id, branch_id, name, name_ur, sort_order) VALUES ($1, $2, $3, $4, $5)',
        [id, auth.branchId, input.name, input.name_ur ?? null, input.sort_order ?? 0]);
      // Add-ons keep the order they were given in (sort_order defaults to their position).
      await insertAddons(client, auth, id, (input.addons ?? []).map((addon, index) => ({ ...addon, sort_order: addon.sort_order ?? index })));
      const group = (await loadGroup(client, auth.branchId, id))!;
      await appendMenuAudit(client, auth, { entityType: 'ADDON_GROUP', entityId: id, action: 'CREATE', menuVersion, before: null, after: group });
      return group;
    });
  }

  async update(id: string, patch: AddonGroupPatch, auth: AuthContext): Promise<Versioned<AddonGroupRow>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const current = (await client.query<GroupRecord>(
        'SELECT id, name, name_ur, sort_order, active FROM menu_addon_group WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, auth.branchId],
      )).rows[0];
      if (!current) throw addonGroupNotFound();
      const next: GroupRecord = {
        ...current, name: patch.name ?? current.name, name_ur: patch.name_ur === undefined ? current.name_ur : patch.name_ur,
        sort_order: patch.sort_order ?? current.sort_order, active: patch.active ?? current.active,
      };
      if (JSON.stringify(current) === JSON.stringify(next)) return new Unchanged((await loadGroup(client, auth.branchId, id))!);
      if (next.name.toLowerCase() !== current.name.toLowerCase()) {
        const existing = await groupWithName(client, auth.branchId, next.name, id);
        if (existing) throw duplicateGroupName(existing);
      }
      await client.query('UPDATE menu_addon_group SET name = $2, name_ur = $3, sort_order = $4, active = $5 WHERE id = $1',
        [id, next.name, next.name_ur, next.sort_order, next.active]);
      await appendMenuAudit(client, auth, { entityType: 'ADDON_GROUP', entityId: id, action: 'UPDATE', menuVersion, before: current, after: next });
      return (await loadGroup(client, auth.branchId, id))!;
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
    });
  }

  async updateAddon(groupId: string, addonId: string, patch: AddonPatch, auth: AuthContext): Promise<Versioned<AddonGroupRow>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const group = (await client.query('SELECT 1 FROM menu_addon_group WHERE id = $1 AND branch_id = $2', [groupId, auth.branchId])).rows[0];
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
      if (next.name.toLowerCase() !== current.name.toLowerCase()) {
        const same = (await client.query<{ id: string }>(
          'SELECT id FROM menu_addon WHERE addon_group_id = $1 AND pos_name_key(name) = pos_name_key($2) AND id <> $3', [groupId, next.name, addonId],
        )).rows[0];
        if (same) throw duplicateAddonName(same.id);
      }
      await client.query('UPDATE menu_addon SET name = $2, name_ur = $3, sort_order = $4, active = $5 WHERE id = $1',
        [addonId, next.name, next.name_ur, next.sort_order, next.active]);
      await appendMenuAudit(client, auth, { entityType: 'ADDON', entityId: addonId, action: 'UPDATE', menuVersion, before: current, after: next });
      return (await loadGroup(client, auth.branchId, groupId))!;
    });
  }
}
