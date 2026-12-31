import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import type { BulkGridQuery } from '../domain/bulk-edit.js';
import {
  sameGroupPrice, takenOrderTypes, targetKey, targetOf, type PriceGroup, type PriceGroupCreate, type PriceGroupGrid, type PriceGroupGridAddonGroup,
  type PriceGroupPatch, type PriceGroupPrices, type PriceGroupPricesResult,
} from '../domain/price-groups.js';
import type { OrderType } from '../domain/order-types.js';
import type { Versioned } from '../domain/types.js';
import { BulkStore } from './bulk-store.js';
import { appendMenuAudit } from './menu-audit.js';
import { menuWrite, Unchanged } from './menu-write.js';
import { appendPriceHistory } from './price-history.js';
import { sameName } from './setup-store.js';

type Db = Pick<PoolClient, 'query'>;

export const priceGroupNotFound = () => new AppError(404, 'PRICE_GROUP_NOT_FOUND', 'Price group not found');
const duplicateName = (existingId: string) =>
  new AppError(409, 'DUPLICATE_PRICE_GROUP_NAME', 'A price group with this name already exists', { existing_id: existingId });

const GROUP_SELECT = `SELECT g.id, g.name, g.name_ur, g.order_types, g.active, g.sort_order,
    (SELECT count(*)::int FROM menu_price_group_price p WHERE p.price_group_id = g.id AND p.price IS NOT NULL) AS price_count,
    g.created_at, g.updated_at
  FROM menu_price_group g`;
interface GroupDbRow extends Omit<PriceGroup, 'created_at' | 'updated_at'> { created_at: Date; updated_at: Date }
const toGroup = (row: GroupDbRow): PriceGroup => ({ ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() });

async function readGroups(db: Db, branchId: string): Promise<PriceGroup[]> {
  return (await db.query<GroupDbRow>(`${GROUP_SELECT} WHERE g.branch_id = $1 ORDER BY g.sort_order, lower(g.name), g.id`, [branchId])).rows.map(toGroup);
}
async function readGroup(db: Db, branchId: string, id: string): Promise<PriceGroup | null> {
  const row = (await db.query<GroupDbRow>(`${GROUP_SELECT} WHERE g.branch_id = $1 AND g.id = $2`, [branchId, id])).rows[0];
  return row ? toGroup(row) : null;
}

/** The audited fields of a group (contract 2, PRICE_GROUP before / after). */
const audited = (group: PriceGroup) =>
  ({ name: group.name, name_ur: group.name_ur, order_types: group.order_types, sort_order: group.sort_order, active: group.active });

/** G-3: an active group's types must not be in another active group of the branch (409 PRICE_GROUP_TYPE_TAKEN). */
async function checkTypesFree(db: Db, branchId: string, id: string | null, types: OrderType[], active: boolean): Promise<void> {
  if (!active || types.length === 0) return;
  const others = (await readGroups(db, branchId)).filter(group => group.id !== id);
  const taken = takenOrderTypes(types, others);
  if (taken) {
    throw new AppError(409, 'PRICE_GROUP_TYPE_TAKEN', `${taken.order_types.join(', ')} already has the active price group "${taken.group.name}"`, taken);
  }
}

/** P-4 (3.6c): every add-on group of the branch with all its add-ons, each with its non-empty group prices by group id. */
const GRID_ADDON_GROUPS_SQL = `SELECT g.id, g.name, g.name_ur, g.active,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'name_ur', a.name_ur, 'price', a.price::text, 'active', a.active,
        'group_prices', COALESCE((SELECT jsonb_object_agg(gp.price_group_id, gp.price::text) FROM menu_price_group_price gp
                                  WHERE gp.menu_addon_id = a.id AND gp.price IS NOT NULL), '{}'::jsonb))
        ORDER BY a.active DESC, a.sort_order, lower(a.name), a.id), '[]'::jsonb)
     FROM menu_addon a WHERE a.addon_group_id = g.id) AS addons
  FROM menu_addon_group g WHERE g.branch_id = $1 ORDER BY g.active DESC, g.sort_order, lower(g.name), g.id`;

/**
 * Mahir 3.6b (docs/engineering/mahir-3.6b-price-groups-contract.md 3): price groups (P-1 – P-3), the grid of sizes
 * with their group prices (P-4, the 3.6a bulk grid read; 3.6c: and the add-ons) and the save of group prices (P-5).
 * Every write is one menu write (menu version first, MENU live change last). Branch from the session only.
 */
export class PriceGroupStore {
  private readonly bulk: BulkStore;

  constructor(private readonly pool: Pool) {
    this.bulk = new BulkStore(pool);
  }

  list(auth: AuthContext): Promise<PriceGroup[]> {
    return readGroups(readerFor(this.pool), auth.branchId);
  }

  create(input: PriceGroupCreate, auth: AuthContext): Promise<Versioned<PriceGroup>> {
    return menuWrite<PriceGroup>(this.pool, auth, async (client, menuVersion) => {
      const existing = await sameName(client, 'menu_price_group', auth.branchId, input.name, null);
      if (existing) throw duplicateName(existing);
      const active = input.active ?? true;
      await checkTypesFree(client, auth.branchId, null, input.order_types, active);
      const id = randomUUID();
      await client.query(`INSERT INTO menu_price_group (id, branch_id, name, name_ur, order_types, sort_order, active)
        VALUES ($1, $2, $3, $4, $5::text[], $6, $7)`, [id, auth.branchId, input.name, input.name_ur ?? null, input.order_types, input.sort_order ?? 0, active]);
      const group = (await readGroup(client, auth.branchId, id))!;
      await appendMenuAudit(client, auth, { entityType: 'PRICE_GROUP', entityId: id, action: 'CREATE', menuVersion, before: null, after: audited(group) });
      return group;
    });
  }

  update(id: string, patch: PriceGroupPatch, auth: AuthContext): Promise<Versioned<PriceGroup>> {
    return menuWrite<PriceGroup>(this.pool, auth, async (client, menuVersion) => {
      const locked = (await client.query('SELECT id FROM menu_price_group WHERE branch_id = $1 AND id = $2 FOR UPDATE', [auth.branchId, id])).rows[0];
      if (!locked) throw priceGroupNotFound();
      const before = (await readGroup(client, auth.branchId, id))!;
      const after = { ...audited(before), ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) } as ReturnType<typeof audited>;
      if (JSON.stringify(after) === JSON.stringify(audited(before))) return new Unchanged(before);
      if (after.name !== before.name) {
        const existing = await sameName(client, 'menu_price_group', auth.branchId, after.name, id);
        if (existing) throw duplicateName(existing);
      }
      await checkTypesFree(client, auth.branchId, id, after.order_types, after.active);
      await client.query(`UPDATE menu_price_group SET name = $3, name_ur = $4, order_types = $5::text[], sort_order = $6, active = $7
        WHERE branch_id = $1 AND id = $2`, [auth.branchId, id, after.name, after.name_ur, after.order_types, after.sort_order, after.active]);
      const group = (await readGroup(client, auth.branchId, id))!;
      await appendMenuAudit(client, auth, { entityType: 'PRICE_GROUP', entityId: id, action: 'UPDATE', menuVersion, before: audited(before), after: audited(group) });
      return group;
    });
  }

  /** P-4: the 3.6a grid rows (same filters and cap), each size with its non-empty group prices by group id; 3.6c: the add-ons. */
  async grid(query: BulkGridQuery, auth: AuthContext): Promise<PriceGroupGrid> {
    const db = readerFor(this.pool);
    const [groups, grid] = [await readGroups(db, auth.branchId), await this.bulk.grid(query, auth)];
    const sizeIds = grid.rows.flatMap(row => row.sizes.map(size => size.id));
    const prices = new Map<string, Record<string, string>>();
    if (sizeIds.length > 0) {
      const rows = (await db.query<{ size_id: string; group_id: string; price: string }>(
        `SELECT menu_item_size_id AS size_id, price_group_id AS group_id, price::text AS price FROM menu_price_group_price
         WHERE branch_id = $1 AND menu_item_size_id = ANY($2::uuid[]) AND price IS NOT NULL`, [auth.branchId, sizeIds])).rows;
      for (const row of rows) prices.set(row.size_id, { ...(prices.get(row.size_id) ?? {}), [row.group_id]: row.price });
    }
    return {
      groups,
      rows: grid.rows.map(row => ({ ...row, sizes: row.sizes.map(size => ({ ...size, group_prices: prices.get(size.id) ?? {} })) })),
      truncated: grid.truncated,
      addon_groups: (await db.query<PriceGroupGridAddonGroup>(GRID_ADDON_GROUPS_SQL, [auth.branchId])).rows,
    };
  }

  /**
   * P-5: one menu write. Groups, sizes, add-ons (3.6c) and the existing group price rows FOR SHARE / UPDATE in id
   * order; an unknown group, size or add-on -> 404 PRICE_GROUP_TARGET_NOT_FOUND; any expected_price that is not the
   * stored one -> 409 PRICE_CHANGED, nothing saved. One history row per changed price, one PRICES audit row.
   * Unchanged when none differs. An entry names a size or an add-on; the answers name the same.
   */
  savePrices(input: PriceGroupPrices, auth: AuthContext): Promise<Versioned<PriceGroupPricesResult>> {
    return menuWrite<PriceGroupPricesResult>(this.pool, auth, async (client, menuVersion) => {
      const branch = auth.branchId;
      const groupIds = [...new Set(input.changes.map(change => change.group_id))].sort();
      const sizeIds = [...new Set(input.changes.flatMap(change => (change.size_id === undefined ? [] : [change.size_id])))].sort();
      const addonIds = [...new Set(input.changes.flatMap(change => (change.addon_id === undefined ? [] : [change.addon_id])))].sort();
      const lockIds = async (table: string, ids: string[]) => (ids.length === 0 ? new Set<string>() : new Set((await client.query<{ id: string }>(
        `SELECT id FROM ${table} WHERE branch_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR SHARE`, [branch, ids])).rows.map(row => row.id)));
      const groups = await lockIds('menu_price_group', groupIds);
      const sizes = await lockIds('menu_item_size', sizeIds);
      const addons = await lockIds('menu_addon', addonIds);
      const missing = input.changes.filter(change => !groups.has(change.group_id)
        || (change.size_id !== undefined ? !sizes.has(change.size_id) : !addons.has(change.addon_id!))).map(targetOf);
      if (missing.length > 0) {
        throw new AppError(404, 'PRICE_GROUP_TARGET_NOT_FOUND', 'A price group, size or add-on of this save was not found', { targets: missing });
      }
      const storedRows = (await client.query<{ id: string; group_id: string; size_id: string | null; addon_id: string | null; price: string | null }>(
        `SELECT id, price_group_id AS group_id, menu_item_size_id AS size_id, menu_addon_id AS addon_id, price::text AS price FROM menu_price_group_price
         WHERE branch_id = $1 AND price_group_id = ANY($2::uuid[]) AND (menu_item_size_id = ANY($3::uuid[]) OR menu_addon_id = ANY($4::uuid[]))
         ORDER BY id FOR UPDATE`,
        [branch, groupIds, sizeIds, addonIds])).rows;
      const stored = new Map(storedRows.map(row => [targetKey({ group_id: row.group_id, size_id: row.size_id ?? undefined, addon_id: row.addon_id ?? undefined }), row]));
      const current = (change: PriceGroupPrices['changes'][number]) => stored.get(targetKey(change))?.price ?? null;
      const stale = input.changes.filter(change => !sameGroupPrice(current(change), change.expected_price))
        .map(change => ({ ...targetOf(change), current_price: current(change) }));
      if (stale.length > 0) throw new AppError(409, 'PRICE_CHANGED', 'Someone else changed a group price since it was shown; nothing was saved', { targets: stale });
      const changed = input.changes.filter(change => !sameGroupPrice(current(change), change.price));
      const unchanged = input.changes.filter(change => sameGroupPrice(current(change), change.price)).map(targetOf);
      if (changed.length === 0) return new Unchanged({ menu_version: '', changed: [], unchanged });

      const rows = changed.map(change => {
        const existing = stored.get(targetKey(change));
        return { target: targetOf(change), price: change.price, id: existing?.id ?? randomUUID(), isNew: !existing, old_price: existing?.price ?? null };
      });
      const inserts = rows.filter(row => row.isNew);
      const updates = rows.filter(row => !row.isNew);
      if (inserts.length > 0) {
        await client.query(`INSERT INTO menu_price_group_price (id, branch_id, price_group_id, menu_item_size_id, menu_addon_id, price)
          SELECT c.id, $1, c.group_id, c.size_id, c.addon_id, c.price
          FROM unnest($2::uuid[], $3::uuid[], $4::uuid[], $5::uuid[], $6::numeric[]) AS c(id, group_id, size_id, addon_id, price)`,
        [branch, inserts.map(row => row.id), inserts.map(row => row.target.group_id), inserts.map(row => row.target.size_id ?? null),
          inserts.map(row => row.target.addon_id ?? null), inserts.map(row => row.price)]);
      }
      if (updates.length > 0) {
        await client.query(`UPDATE menu_price_group_price p SET price = c.price FROM unnest($1::uuid[], $2::numeric[]) AS c(id, price) WHERE p.id = c.id`,
          [updates.map(row => row.id), updates.map(row => row.price)]);
      }
      await appendPriceHistory(client, auth, rows.map(row => ({ target: 'GROUP_PRICE', id: row.id, oldPrice: row.old_price, newPrice: row.price })));
      await appendMenuAudit(client, auth, { entityType: 'PRICES', entityId: null, action: 'PRICE_CHANGE', menuVersion,
        before: rows.map(row => ({ target: 'GROUP_PRICE', id: row.id, ...row.target, price: row.old_price })),
        after: rows.map(row => ({ target: 'GROUP_PRICE', id: row.id, ...row.target, price: row.price })) });
      return {
        menu_version: menuVersion,
        changed: rows.map(row => ({ ...row.target, old_price: row.old_price, new_price: row.price })),
        unchanged,
      };
    }, { prices: true });
  }
}
