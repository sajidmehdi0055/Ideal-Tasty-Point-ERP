import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { likePattern, toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import { paisa, type PriceChanges, type PriceHistoryQuery, type PriceListQuery } from '../domain/schemas.js';
import type { PriceChangeResult, PriceHistoryRow, PriceRow, PriceTarget } from '../domain/types.js';
import { addonNotFound } from './addon-store.js';
import { itemNotFound } from './item-store.js';
import { appendMenuAudit } from './menu-audit.js';
import { menuWrite, Unchanged } from './menu-write.js';
import { appendPriceHistory } from './price-history.js';
import { validationError } from './pos-errors.js';

type Db = Pick<PoolClient, 'query'>;

/** The price grid row of a size (5.6); the newest history row gives who and when. */
const SIZE_ROWS = `SELECT 'SIZE' AS target, s.id, i.id AS parent_id, i.name AS parent_name, i.name_ur AS parent_name_ur, i.kind AS item_kind,
    c.name AS category_name, s.name, s.name_ur, s.price::text AS price, s.active, i.active AS parent_active,
    COALESCE(h.changed_at, s.updated_at) AS last_changed_at, u.display_name AS last_changed_by_name,
    lower(i.name) AS k_parent, s.sort_order AS k_order, lower(s.name) AS k_name
  FROM menu_item_size s
  JOIN menu_item i ON i.id = s.menu_item_id
  JOIN menu_category c ON c.id = i.category_id
  LEFT JOIN LATERAL (SELECT ph.changed_at, ph.actor_id FROM menu_price_history ph
                     WHERE ph.menu_item_size_id = s.id ORDER BY ph.changed_at DESC, ph.id DESC LIMIT 1) h ON true
  LEFT JOIN app_user u ON u.id::text = h.actor_id`;
const ADDON_ROWS = `SELECT 'ADDON' AS target, a.id, g.id AS parent_id, g.name AS parent_name, g.name_ur AS parent_name_ur, NULL AS item_kind,
    NULL AS category_name, a.name, a.name_ur, a.price::text AS price, a.active, g.active AS parent_active,
    COALESCE(h.changed_at, a.updated_at) AS last_changed_at, u.display_name AS last_changed_by_name,
    g.sort_order AS k_group_order, lower(g.name) AS k_parent, a.sort_order AS k_order, lower(a.name) AS k_name
  FROM menu_addon a
  JOIN menu_addon_group g ON g.id = a.addon_group_id
  LEFT JOIN LATERAL (SELECT ph.changed_at, ph.actor_id FROM menu_price_history ph
                     WHERE ph.menu_addon_id = a.id ORDER BY ph.changed_at DESC, ph.id DESC LIMIT 1) h ON true
  LEFT JOIN app_user u ON u.id::text = h.actor_id`;

/**
 * Mahir 3.2 (D-3): the extra amount of an option of a deal's CHOICE part (a FIXED part's option has none). Its name is
 * "<part label>: <item> <size>"; active = option, part and deal all on.
 */
const DEAL_OPTION_ROWS = `SELECT 'DEAL_OPTION' AS target, o.id, d.id AS parent_id, d.name AS parent_name, d.name_ur AS parent_name_ur, d.kind AS item_kind,
    c.name AS category_name, p.label || ': ' || oi.name || ' ' || os.name AS name, NULL AS name_ur, o.extra_price::text AS price,
    o.active AND p.active AS active, d.active AS parent_active,
    COALESCE(h.changed_at, o.updated_at) AS last_changed_at, u.display_name AS last_changed_by_name,
    lower(d.name) AS k_parent, p.sort_order AS k_part_order, o.sort_order AS k_order
  FROM menu_deal_part_option o
  JOIN menu_deal_part p ON p.id = o.deal_part_id AND p.kind = 'CHOICE'
  JOIN menu_item d ON d.id = p.deal_item_id
  JOIN menu_category c ON c.id = d.category_id
  JOIN menu_item_size os ON os.id = o.menu_item_size_id
  JOIN menu_item oi ON oi.id = os.menu_item_id
  LEFT JOIN LATERAL (SELECT ph.changed_at, ph.actor_id FROM menu_price_history ph
                     WHERE ph.menu_deal_part_option_id = o.id ORDER BY ph.changed_at DESC, ph.id DESC LIMIT 1) h ON true
  LEFT JOIN app_user u ON u.id::text = h.actor_id`;

interface PriceDbRow extends Omit<PriceRow, 'last_changed_at'> {
  last_changed_at: Date; k_parent: string; k_order: number; k_name: string; k_group_order?: number; k_part_order?: number;
}

const toPriceRow = (row: PriceDbRow): PriceRow => ({
  target: row.target, id: row.id, parent_id: row.parent_id, parent_name: row.parent_name, parent_name_ur: row.parent_name_ur,
  item_kind: row.item_kind, category_name: row.category_name, name: row.name, name_ur: row.name_ur, price: row.price,
  active: row.active, parent_active: row.parent_active,
  last_changed_at: row.last_changed_at.toISOString(), last_changed_by_name: row.last_changed_by_name,
});

async function priceRowsByIds(db: Db, branchId: string, sizeIds: string[], addonIds: string[], optionIds: string[] = []): Promise<PriceRow[]> {
  const rows: PriceDbRow[] = [];
  if (sizeIds.length > 0) {
    rows.push(...(await db.query<PriceDbRow>(`${SIZE_ROWS} WHERE s.branch_id = $1 AND s.id = ANY($2::uuid[])
      ORDER BY lower(i.name), i.id, s.sort_order, lower(s.name), s.id`, [branchId, sizeIds])).rows);
  }
  if (addonIds.length > 0) {
    rows.push(...(await db.query<PriceDbRow>(`${ADDON_ROWS} WHERE a.branch_id = $1 AND a.id = ANY($2::uuid[])
      ORDER BY g.sort_order, lower(g.name), g.id, a.sort_order, lower(a.name), a.id`, [branchId, addonIds])).rows);
  }
  if (optionIds.length > 0) {
    rows.push(...(await db.query<PriceDbRow>(`${DEAL_OPTION_ROWS} WHERE o.branch_id = $1 AND o.id = ANY($2::uuid[])
      ORDER BY lower(d.name), d.id, p.sort_order, o.sort_order, o.id`, [branchId, optionIds])).rows);
  }
  return rows.map(toPriceRow);
}

interface HistoryDbRow extends Omit<PriceHistoryRow, 'changed_at'> { changed_at: Date; changed_at_text: string }

/**
 * The one price writer (PUT /prices and, Mahir 3.5 D-5, a price undo with `undoOf` on its history row): inside a
 * menu write, the targets FOR UPDATE in id order. An unknown target -> 404 PRICE_TARGET_NOT_FOUND; any
 * expected_price that is not the current price -> 409 PRICE_CHANGED and nothing is saved. One history row per
 * changed target, one PRICES audit row for the request. Unchanged when no price differs. Mahir 3.7: with `importBatchId`
 * (a menu import) the history rows are source IMPORT and both they and the audit row carry the batch id.
 */
export async function writePriceChanges(client: PoolClient, auth: AuthContext, menuVersion: string, input: PriceChanges,
  undoOf: string | null = null, importBatchId: string | null = null): Promise<PriceChangeResult | Unchanged<PriceChangeResult>> {
  const changes = [...input.changes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const sizeIds = changes.filter(c => c.target === 'SIZE').map(c => c.id);
  const addonIds = changes.filter(c => c.target === 'ADDON').map(c => c.id);
  const optionIds = changes.filter(c => c.target === 'DEAL_OPTION').map(c => c.id);
  // Locks in id order, after the version row (which already orders every menu writer of the branch).
  const locked = [
    ...(await client.query<{ id: string; price: string }>(
      'SELECT id, price::text AS price FROM menu_item_size WHERE branch_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE',
      [auth.branchId, sizeIds])).rows.map(row => ({ ...row, target: 'SIZE' as const })),
    ...(await client.query<{ id: string; price: string }>(
      'SELECT id, price::text AS price FROM menu_addon WHERE branch_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE',
      [auth.branchId, addonIds])).rows.map(row => ({ ...row, target: 'ADDON' as const })),
    // Mahir 3.2 (D-3): a deal option's extra amount.
    ...(await client.query<{ id: string; price: string; kind: 'FIXED' | 'CHOICE' }>(
      `SELECT o.id, o.extra_price::text AS price, p.kind FROM menu_deal_part_option o JOIN menu_deal_part p ON p.id = o.deal_part_id
       WHERE o.branch_id = $1 AND o.id = ANY($2::uuid[]) ORDER BY o.id FOR UPDATE OF o`,
      [auth.branchId, optionIds])).rows.map(row => ({ ...row, target: 'DEAL_OPTION' as const })),
  ];
  const current = new Map(locked.map(row => [`${row.target}:${row.id}`, row.price]));
  const missing = changes.filter(c => !current.has(`${c.target}:${c.id}`)).map(c => ({ target: c.target, id: c.id }));
  if (missing.length > 0) throw new AppError(404, 'PRICE_TARGET_NOT_FOUND', 'A size, add-on or deal option to price was not found', { targets: missing });
  const fixed = new Set(locked.filter(row => 'kind' in row && row.kind === 'FIXED').map(row => row.id));
  const onFixed = input.changes.findIndex(c => c.target === 'DEAL_OPTION' && fixed.has(c.id));
  if (onFixed >= 0) throw validationError(['changes', onFixed, 'id'], 'Only an option of a choice deal part has an extra amount');
  const stale = changes.filter(c => paisa(current.get(`${c.target}:${c.id}`)!) !== paisa(c.expected_price))
    .map(c => ({ target: c.target, id: c.id, current_price: current.get(`${c.target}:${c.id}`)! }));
  if (stale.length > 0) {
    throw new AppError(409, 'PRICE_CHANGED', 'Someone else changed a price since it was shown; nothing was saved', { targets: stale });
  }
  const changed = changes.filter(c => paisa(current.get(`${c.target}:${c.id}`)!) !== paisa(c.price))
    .map(c => ({ target: c.target, id: c.id, old_price: current.get(`${c.target}:${c.id}`)!, new_price: c.price }));
  const unchanged = input.changes.filter(c => !changed.some(x => x.target === c.target && x.id === c.id)).map(c => ({ target: c.target, id: c.id }));
  if (changed.length === 0) return new Unchanged({ menu_version: '', changed: [], unchanged, rows: [] });
  const set = (target: PriceTarget) => changed.filter(c => c.target === target);
  if (set('SIZE').length > 0) {
    await client.query(`UPDATE menu_item_size s SET price = c.price FROM unnest($1::uuid[], $2::numeric[]) AS c(id, price) WHERE s.id = c.id`,
      [set('SIZE').map(c => c.id), set('SIZE').map(c => c.new_price)]);
  }
  if (set('ADDON').length > 0) {
    await client.query(`UPDATE menu_addon a SET price = c.price FROM unnest($1::uuid[], $2::numeric[]) AS c(id, price) WHERE a.id = c.id`,
      [set('ADDON').map(c => c.id), set('ADDON').map(c => c.new_price)]);
  }
  if (set('DEAL_OPTION').length > 0) {
    await client.query(`UPDATE menu_deal_part_option o SET extra_price = c.price FROM unnest($1::uuid[], $2::numeric[]) AS c(id, price) WHERE o.id = c.id`,
      [set('DEAL_OPTION').map(c => c.id), set('DEAL_OPTION').map(c => c.new_price)]);
  }
  await appendPriceHistory(client, auth, changed.map(c => ({ target: c.target, id: c.id, oldPrice: c.old_price, newPrice: c.new_price, undoOf })),
    importBatchId ? 'IMPORT' : 'SCREEN', importBatchId);
  await appendMenuAudit(client, auth, { entityType: 'PRICES', entityId: null, action: 'PRICE_CHANGE', menuVersion, importBatchId,
    before: changed.map(c => ({ target: c.target, id: c.id, price: c.old_price })),
    after: changed.map(c => ({ target: c.target, id: c.id, price: c.new_price })) });
  const rows = await priceRowsByIds(client, auth.branchId, set('SIZE').map(c => c.id), set('ADDON').map(c => c.id), set('DEAL_OPTION').map(c => c.id));
  return { menu_version: menuVersion, changed, unchanged, rows };
}

/** Prices (contract 5.6): the grid, one save for many prices with expected_price, and the history. */
export class PriceStore {
  constructor(private readonly pool: Pool) {}

  async list(query: PriceListQuery, auth: AuthContext): Promise<Page<PriceRow>> {
    const db = readerFor(this.pool);
    const search = query.search ? likePattern(query.search) : null;
    if (query.target === 'SIZE') {
      const cursor = query.cursor?.[0] === 'SIZE' ? query.cursor : null;
      const rows = (await db.query<PriceDbRow>(
        `${SIZE_ROWS}
         WHERE s.branch_id = $1 AND ($2::text IS NULL OR i.kind = $2) AND ($3::uuid IS NULL OR i.category_id = $3)
           AND ($4::boolean IS NULL OR (s.active AND i.active) = $4)
           AND ($5::text IS NULL OR i.name ILIKE $5 OR i.name_ur ILIKE $5 OR i.code ILIKE $5 OR s.name ILIKE $5 OR s.name_ur ILIKE $5)
           AND ($6::text IS NULL OR (lower(i.name), i.id, s.sort_order, lower(s.name), s.id) > ($6::text, $7::uuid, $8::int, $9::text, $10::uuid))
         ORDER BY lower(i.name), i.id, s.sort_order, lower(s.name), s.id
         LIMIT $11`,
        [auth.branchId, query.item_kind ?? null, query.category_id ?? null, query.active ?? null, search,
          cursor?.[1] ?? null, cursor?.[2] ?? null, cursor?.[3] ?? null, cursor?.[4] ?? null, cursor?.[5] ?? null, query.limit + 1],
      )).rows;
      return toPage(rows, query.limit, row => ['SIZE', row.k_parent, row.parent_id, row.k_order, row.k_name, row.id], toPriceRow);
    }
    if (query.target === 'DEAL_OPTION') {
      const cursor = query.cursor?.[0] === 'DEAL_OPTION' ? query.cursor : null;
      const rows = (await db.query<PriceDbRow>(
        `${DEAL_OPTION_ROWS}
         WHERE o.branch_id = $1 AND ($2::boolean IS NULL OR (o.active AND p.active AND d.active) = $2)
           AND ($3::text IS NULL OR d.name ILIKE $3 OR d.name_ur ILIKE $3 OR d.code ILIKE $3 OR p.label ILIKE $3 OR oi.name ILIKE $3 OR os.name ILIKE $3)
           AND ($4::text IS NULL OR (lower(d.name), d.id, p.sort_order, o.sort_order, o.id) > ($4::text, $5::uuid, $6::int, $7::int, $8::uuid))
         ORDER BY lower(d.name), d.id, p.sort_order, o.sort_order, o.id
         LIMIT $9`,
        [auth.branchId, query.active ?? null, search, cursor?.[1] ?? null, cursor?.[2] ?? null, cursor?.[3] ?? null, cursor?.[4] ?? null,
          cursor?.[5] ?? null, query.limit + 1],
      )).rows;
      return toPage(rows, query.limit, row => ['DEAL_OPTION', row.k_parent, row.parent_id, row.k_part_order!, row.k_order, row.id], toPriceRow);
    }
    const cursor = query.cursor?.[0] === 'ADDON' ? query.cursor : null;
    const rows = (await db.query<PriceDbRow>(
      `${ADDON_ROWS}
       WHERE a.branch_id = $1 AND ($2::boolean IS NULL OR (a.active AND g.active) = $2)
         AND ($3::text IS NULL OR g.name ILIKE $3 OR g.name_ur ILIKE $3 OR a.name ILIKE $3 OR a.name_ur ILIKE $3)
         AND ($4::int IS NULL OR (g.sort_order, lower(g.name), g.id, a.sort_order, lower(a.name), a.id)
                                 > ($4::int, $5::text, $6::uuid, $7::int, $8::text, $9::uuid))
       ORDER BY g.sort_order, lower(g.name), g.id, a.sort_order, lower(a.name), a.id
       LIMIT $10`,
      [auth.branchId, query.active ?? null, search, cursor?.[1] ?? null, cursor?.[2] ?? null, cursor?.[3] ?? null,
        cursor?.[4] ?? null, cursor?.[5] ?? null, cursor?.[6] ?? null, query.limit + 1],
    )).rows;
    return toPage(rows, query.limit, row => ['ADDON', row.k_group_order!, row.k_parent, row.parent_id, row.k_order, row.k_name, row.id], toPriceRow);
  }

  /**
   * PUT /prices: version first, then the targets FOR UPDATE in id order. An
   * unknown target -> 404 PRICE_TARGET_NOT_FOUND; any expected_price that is
   * not the current price -> 409 PRICE_CHANGED and nothing is saved. One
   * history row per changed target, one PRICES audit row for the request.
   */
  async change(input: PriceChanges, auth: AuthContext): Promise<PriceChangeResult> {
    const result = await menuWrite<PriceChangeResult>(this.pool, auth, (client, menuVersion) => writePriceChanges(client, auth, menuVersion, input), { prices: true });
    return { ...result.value, menu_version: result.menuVersion };
  }

  async history(query: PriceHistoryQuery, auth: AuthContext): Promise<Page<PriceHistoryRow>> {
    const db = readerFor(this.pool);
    const branch = auth.branchId;
    if (query.size_id && !(await db.query('SELECT 1 FROM menu_item_size WHERE id = $1 AND branch_id = $2', [query.size_id, branch])).rowCount) {
      throw new AppError(404, 'MENU_SIZE_NOT_FOUND', 'Size not found');
    }
    if (query.addon_id && !(await db.query('SELECT 1 FROM menu_addon WHERE id = $1 AND branch_id = $2', [query.addon_id, branch])).rowCount) {
      throw addonNotFound();
    }
    if (query.item_id && !(await db.query('SELECT 1 FROM menu_item WHERE id = $1 AND branch_id = $2', [query.item_id, branch])).rowCount) {
      throw itemNotFound();
    }
    const cursor = query.cursor ?? null;
    const rows = (await db.query<HistoryDbRow>(
      `SELECT h.id, CASE WHEN h.menu_item_size_id IS NOT NULL THEN 'SIZE' WHEN h.menu_addon_id IS NOT NULL THEN 'ADDON' ELSE 'DEAL_OPTION' END AS target,
              COALESCE(h.menu_item_size_id, h.menu_addon_id, h.menu_deal_part_option_id) AS target_id,
              COALESCE(i.name, g.name, od.name) AS parent_name,
              COALESCE(s.name, a.name, op.label || ': ' || osi.name || ' ' || os.name) AS name,
              h.old_price::text AS old_price, h.new_price::text AS new_price, h.source,
              h.actor_id AS changed_by, u.display_name AS changed_by_name, h.changed_at, h.changed_at::text AS changed_at_text
       FROM menu_price_history h
       LEFT JOIN menu_item_size s ON s.id = h.menu_item_size_id
       LEFT JOIN menu_item i ON i.id = s.menu_item_id
       LEFT JOIN menu_addon a ON a.id = h.menu_addon_id
       LEFT JOIN menu_addon_group g ON g.id = a.addon_group_id
       LEFT JOIN menu_deal_part_option o ON o.id = h.menu_deal_part_option_id
       LEFT JOIN menu_deal_part op ON op.id = o.deal_part_id
       LEFT JOIN menu_item od ON od.id = op.deal_item_id
       LEFT JOIN menu_item_size os ON os.id = o.menu_item_size_id
       LEFT JOIN menu_item osi ON osi.id = os.menu_item_id
       LEFT JOIN app_user u ON u.id::text = h.actor_id
       WHERE h.branch_id = $1 AND h.menu_price_group_price_id IS NULL -- Mahir 3.6b: group prices are listed on Menu changes
         AND ($2::uuid IS NULL OR h.menu_item_size_id = $2)
         AND ($3::uuid IS NULL OR h.menu_addon_id = $3)
         AND ($4::uuid IS NULL OR h.menu_item_size_id IN (SELECT id FROM menu_item_size WHERE menu_item_id = $4)
              OR h.menu_deal_part_option_id IN (SELECT o.id FROM menu_deal_part_option o JOIN menu_deal_part p ON p.id = o.deal_part_id
                                                WHERE p.deal_item_id = $4))
         AND ($5::timestamptz IS NULL OR (h.changed_at, h.id) < ($5::timestamptz, $6::uuid))
       ORDER BY h.changed_at DESC, h.id DESC
       LIMIT $7`,
      [branch, query.size_id ?? null, query.addon_id ?? null, query.item_id ?? null, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
    )).rows;
    return toPage(rows, query.limit, row => [row.changed_at_text, row.id], row => ({
      id: row.id, target: row.target, target_id: row.target_id, parent_name: row.parent_name, name: row.name,
      old_price: row.old_price, new_price: row.new_price, source: row.source,
      changed_by: row.changed_by, changed_by_name: row.changed_by_name, changed_at: row.changed_at.toISOString(),
    }));
  }
}
