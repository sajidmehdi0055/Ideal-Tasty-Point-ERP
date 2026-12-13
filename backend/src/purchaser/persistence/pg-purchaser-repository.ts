import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { hasPermission } from '../../auth/context.js';
import {
  activeSupplierNames, assignedOpenOrders, assignedOrderDetail, lastReceiptRates, openAssignedCounts, storeStockOfAssignedItems,
} from '../../inventory/contracts/purchaser-reads.js';
import { fromMicro, money, toMicro } from '../domain/decimal.js';
import type { AssignedOrder, AssignedOrderRow, LinePrices, LineStock, PurchaserOption, ShopOption } from '../domain/types.js';
import { boughtByPack, orderLine, purchaseRows } from './purchase-read.js';
import { inReadSnapshot } from './read-snapshot.js';

/**
 * Persistence of PUR-1 (docs/engineering/pur-1-contract.md). Every method is
 * scoped to auth.branchId; permissions and request shapes are checked by the
 * service before any call, except the optional parts that depend on a
 * permission (prices, stock), which are decided here from the context.
 */
export class PgPurchaserRepository {
  constructor(protected readonly pool: Pool) {}

  /** 8.3: contract 1 + his draft count per PO. */
  async myOrders(auth: AuthContext): Promise<AssignedOrderRow[]> {
    const rows = await assignedOpenOrders(this.pool, auth.branchId, auth.userId);
    const drafts = rows.length === 0 ? new Map<string, number>() : new Map((await this.pool.query<{ po: string; n: number }>(
      `SELECT purchase_order_id AS po, count(*)::int AS n FROM purchaser_purchase
       WHERE purchaser_id = $1 AND branch_id = $2 AND status = 'DRAFT' AND purchase_order_id = ANY($3::uuid[])
       GROUP BY purchase_order_id`,
      [auth.userId, auth.branchId, rows.map(r => r.purchase_order_id)],
    )).rows.map(r => [r.po, r.n]));
    return rows.map(row => ({
      purchase_order_id: row.purchase_order_id, po_number: row.po_number, supplier_name: row.supplier_name, order_date: row.order_date,
      status: row.status, assigned_at: row.assigned_at.toISOString(), line_count: row.line_count, open_line_count: row.open_line_count,
      my_draft_count: drafts.get(row.purchase_order_id) ?? 0, live_version: row.live_version,
    }));
  }

  /** 8.4: one REPEATABLE READ snapshot; prices / stock only with their permission (key absent otherwise). */
  async order(auth: AuthContext, poId: string): Promise<AssignedOrder | null> {
    return inReadSnapshot(this.pool, async client => {
      const detail = await assignedOrderDetail(client, auth.branchId, auth.userId, poId);
      if (!detail || !detail.assigned_at) return null;
      const readAt = (await client.query<{ now: Date }>('SELECT now() AS now')).rows[0]!.now;
      const bought = await boughtByPack(client, poId);
      const withPrices = hasPermission(auth, 'purchaser.price.view');
      const withStock = hasPermission(auth, 'purchaser.stock.view');
      const rates = withPrices ? await lastReceiptRates(client, detail.lines.map(l => l.pack_variant_id)) : [];
      const stock = withStock ? await storeStockOfAssignedItems(client, auth.branchId, auth.userId, poId) : [];
      const mine = await client.query<{ id: string }>(
        `SELECT id FROM purchaser_purchase WHERE purchase_order_id = $1 AND purchaser_id = $2 AND branch_id = $3 AND status <> 'CANCELLED'
         ORDER BY created_at DESC, id DESC`,
        [poId, auth.userId, auth.branchId],
      );
      return {
        purchase_order_id: detail.purchase_order_id, po_number: detail.po_number, supplier_id: detail.supplier_id,
        supplier_name: detail.supplier_name, order_date: detail.order_date, status: detail.status as AssignedOrder['status'],
        assigned_at: detail.assigned_at.toISOString(), revision: detail.revision, live_version: detail.live_version,
        read_at: readAt.toISOString(),
        lines: detail.lines.map(line => {
          const base = orderLine(line, bought.get(line.pack_variant_id)?.bought ?? 0n);
          const extra: { prices?: LinePrices; stock?: LineStock } = {};
          if (withPrices) {
            extra.prices = {
              po_rate: line.po_rate === null ? null : money(line.po_rate),
              last: rates.filter(r => r.pack_variant_id === line.pack_variant_id).slice(0, 2)
                .map(r => ({ rate: money(r.rate), date: r.purchase_date, supplier_name: r.supplier_name })),
            };
          }
          if (withStock) {
            const stores = stock.filter(s => s.item_id === line.item_id);
            extra.stock = {
              base_uom: line.base_uom,
              total: fromMicro(stores.reduce((sum, s) => sum + toMicro(s.quantity), 0n)),
              stores: stores.map(s => ({ location_id: s.store_id, name: s.store_name, quantity: fromMicro(toMicro(s.quantity)) })),
            };
          }
          return { ...base, ...extra };
        }),
        my_purchases: await purchaseRows(client, auth.branchId, mine.rows.map(r => r.id)),
      };
    });
  }

  /** 8.5: contract 3, names only. */
  async shops(search: string, limit: number): Promise<ShopOption[]> {
    return activeSupplierNames(this.pool, search, limit);
  }

  /** 8.14: active PURCHASER users of the branch, name order, with their open assigned PO count. */
  async purchasers(auth: AuthContext): Promise<PurchaserOption[]> {
    const users = await this.pool.query<{ id: string; display_name: string }>(
      `SELECT id, display_name FROM app_user WHERE branch_id = $1 AND role = 'PURCHASER' AND active ORDER BY display_name, id`,
      [auth.branchId],
    );
    const counts = await openAssignedCounts(this.pool, auth.branchId);
    return users.rows.map(u => ({ id: u.id, display_name: u.display_name, open_po_count: counts.get(u.id) ?? 0 }));
  }
}
