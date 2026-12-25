import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  LOW_STOCK_SHOW_STATUSES, LOW_STOCK_STATUS_ORDER, STORES_PLACE, STORES_PLACE_NAME, type LowStockCounts, type LowStockPlace, type LowStockQuery,
  type LowStockRow,
} from '../domain/low-stock.js';
import { likePattern } from '../domain/paging.js';
import { itemLevelsCtes, STOCK_AT_CTE } from './item-cost.js';
import { kitchenLevelsCtes } from './kitchen-levels.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { ITEM_FILTER, ITEM_FROM } from './pg-item-repository.js';
import { onOrderSql } from './pg-purchase-order-repository.js';
import { readerFor } from './transaction.js';

type DbRow = Omit<LowStockRow, 'place' | 'on_order'> & { place_id: string | null; place_name: string; on_order: string | null };

/**
 * Mahir 6.9 Low stock (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 2, 5): the stores' total (the levels of
 * 4.1) and every active kitchen (kitchenLevelsCtes), from one scan of the ledger. A Kitchen user sees only the own kitchen,
 * never the stores; any other place is 404.
 */
export class PgLowStockRepository {
  constructor(private readonly pool: Pool) {}

  /** The places the caller may see: the stores first, then the active kitchens by name. */
  private async places(auth: AuthContext): Promise<LowStockPlace[]> {
    const scope = await allowedLocationIds(this.pool, auth);
    const kitchens = await readerFor(this.pool).query<LowStockPlace>(
      `SELECT id::text AS id, name FROM stock_location
       WHERE branch_id = $1 AND location_type = 'KITCHEN' AND active AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[])) ORDER BY name, id`,
      [auth.branchId, scope],
    );
    return [...(scope === null ? [{ id: STORES_PLACE, name: STORES_PLACE_NAME }] : []), ...kitchens.rows];
  }

  /** At most `limit` + 1 rows (one more tells that there are too many). `onOrder`: with the "Order mein" figure of the stores. */
  async lowStock(
    query: LowStockQuery, onOrder: boolean, limit: number, auth: AuthContext,
  ): Promise<{ places: LowStockPlace[]; counts: LowStockCounts; rows: LowStockRow[] }> {
    const places = await this.places(auth);
    const wanted = query.place === undefined ? places : places.filter(place => place.id === query.place);
    if (query.place !== undefined && wanted.length === 0) throw new AppError(404, 'LOCATION_NOT_FOUND', 'Stock location not found');
    const kitchens = wanted.filter(place => place.id !== STORES_PLACE).map(place => place.id);
    const stores = wanted.length > kitchens.length;
    const parts: string[] = [];
    if (stores) {
      parts.push(`SELECT lv.item_id, NULL::uuid AS place_id, '${STORES_PLACE_NAME}'::text AS place_name, lv.store_stock AS stock, lv.alert_qty,
        lv.reorder_qty, lv.max_qty, lv.suggested_qty, lv.status, ${onOrder ? 'COALESCE(oo.quantity, 0)::numeric(18,6)' : 'NULL::numeric'} AS on_order
        FROM levels lv ${onOrder ? 'LEFT JOIN on_order oo ON oo.item_id = lv.item_id' : ''}`);
    }
    if (kitchens.length > 0) {
      // D-7: an item without a level counts for a kitchen only when it has an entry there.
      parts.push(`SELECT kl.item_id, kl.kitchen_id AS place_id, kl.kitchen_name AS place_name, COALESCE(kl.stock, 0)::numeric(18,6) AS stock, kl.alert_qty,
        kl.reorder_qty, kl.max_qty, kl.suggested_qty, kl.status, NULL::numeric AS on_order FROM kitchen_levels kl WHERE kl.stock IS NOT NULL OR kl.status <> 'NO_LEVELS'`);
    }
    if (parts.length === 0) return { places, counts: { out: 0, low: 0, reorder: 0, no_levels: 0 }, rows: [] };
    const order = `array_position($7::text[], x.status), x.place_id IS NOT NULL, x.place_name, x.item_name, x.item_code, x.item_id, x.place_id`;
    const result = await readerFor(this.pool).query<{ counts: LowStockCounts; rows: DbRow[] | null }>(
      `WITH base AS (
         SELECT im.id, im.alert_qty, im.reorder_qty, im.max_qty, im.default_price FROM item_master im WHERE ${ITEM_FILTER}
       ), ${stores ? itemLevelsCtes('$1') : STOCK_AT_CTE}, ${kitchenLevelsCtes('$1', '$5')}${stores && onOrder ? `, on_order AS (${onOrderSql('$1')})` : ''},
       place_rows AS MATERIALIZED (${parts.join('\n       UNION ALL\n       ')}),
       shown AS (
         SELECT p.item_id, im.item_code, im.item_name, um.name AS base_uom, cat.name AS category_name, p.place_id, p.place_name, p.stock, p.alert_qty,
                p.reorder_qty, p.max_qty, p.on_order, p.suggested_qty, p.status
         FROM place_rows p JOIN (${ITEM_FROM}) ON im.id = p.item_id
         WHERE p.status = ANY($6::text[])
       )
       SELECT (SELECT json_build_object('out', count(*) FILTER (WHERE status = 'OUT'), 'low', count(*) FILTER (WHERE status = 'LOW'),
                 'reorder', count(*) FILTER (WHERE status = 'REORDER'), 'no_levels', count(*) FILTER (WHERE status = 'NO_LEVELS')) FROM place_rows) AS counts,
              (SELECT json_agg(json_build_object('item_id', x.item_id, 'item_code', x.item_code, 'item_name', x.item_name, 'base_uom', x.base_uom,
                 'category_name', x.category_name, 'place_id', x.place_id, 'place_name', x.place_name, 'stock', x.stock::text, 'alert_qty', x.alert_qty::text,
                 'reorder_qty', x.reorder_qty::text, 'max_qty', x.max_qty::text, 'on_order', x.on_order::text, 'suggested_qty', x.suggested_qty::text,
                 'status', x.status) ORDER BY ${order})
               FROM (SELECT * FROM shown x ORDER BY ${order} LIMIT $8) x) AS rows`,
      [auth.branchId, query.search === undefined ? null : likePattern(query.search), true, query.category_id ?? null, kitchens,
        LOW_STOCK_SHOW_STATUSES[query.show ?? 'NEEDED'], LOW_STOCK_STATUS_ORDER, limit + 1],
    );
    const { counts, rows } = result.rows[0]!;
    return {
      places, counts,
      rows: (rows ?? []).map(({ place_id, place_name, on_order, suggested_qty, status, stock, alert_qty, reorder_qty, max_qty, ...item }) => ({
        ...item, place: { id: place_id ?? STORES_PLACE, name: place_name }, stock, alert_qty, reorder_qty, max_qty,
        ...(onOrder ? { on_order } : {}), suggested_qty, status,
      })),
    };
  }
}
