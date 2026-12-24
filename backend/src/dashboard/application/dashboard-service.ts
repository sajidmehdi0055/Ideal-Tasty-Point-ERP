import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission, requireAllPermissions, requireAnyPermission, type AuthContext } from '../../auth/context.js';
import {
  readInventoryApprovals, readLowStockCount, readMinusStockCount, readSupplierOwed, readSupplierWaiting,
} from '../../inventory/application/dashboard-read-contract.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import {
  ClosedDayCache, readDrawers, readOrdersOpen, readPosApprovals, readPosToday, readRiders, readSales, readTrendPoints,
} from '../../pos/application/dashboard-read-contract.js';

/**
 * DASH-1 (docs/engineering/dash-1-contract.md 4 to 6): the composer. No SQL here: it decides which parts the caller
 * may see (a dashboard code AND the person's own view code) and reads them through the POS and Inventory read
 * contracts in one REPEATABLE READ READ ONLY transaction. A part the caller may not see has no key.
 */
const noQuery = z.object({}).strict();
const trendQuery = z.object({ period: z.enum(['week', 'month']) }).strict();

export class DashboardService {
  private readonly closedDays = new ClosedDayCache();
  constructor(private readonly pool: Pool | undefined) {}

  private read<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.pool) throw new Error('The dashboard needs the database pool');
    return inTransaction(this.pool, 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY', work, 'Read and rollback failed', true);
  }

  async overview(query: unknown, context: unknown) {
    const auth = requireAnyPermission(context, ['dashboard.view', 'dashboard.supplier.view']);
    noQuery.parse(query ?? {});
    return this.read(client => compose(client, auth));
  }

  async trend(query: unknown, context: unknown) {
    const auth = requireAllPermissions(context, ['dashboard.view', 'pos.report.view']);
    const { period } = trendQuery.parse(query ?? {});
    return this.read(client => readTrendPoints(client, auth, period, this.closedDays));
  }
}

async function compose(client: PoolClient, auth: AuthContext) {
  const has = (code: string) => hasPermission(auth, code);
  const main = has('dashboard.view');
  const sees = (...codes: string[]) => main && codes.every(has);
  const owed = has('dashboard.supplier.view');
  const today = await readPosToday(client, auth);

  const pos = main ? await readPosApprovals(client, auth) : null;
  const waiting = owed && has('supplier.payment.view') ? await readSupplierWaiting(client, auth) : null;
  const inventory = main ? await readInventoryApprovals(client, auth) : null;
  const approvals = pos === null && waiting === null && inventory === null ? null : [
    ...(pos ?? []),
    ...(waiting && waiting.count > 0 ? [{ type: 'SUPPLIER_PAYMENT' as const, count: waiting.count }] : []),
    ...(inventory ?? []),
  ];

  return {
    server_time: today.server_time,
    business_date: today.business_date,
    day: today.open ? { opened_at: today.open.opened_at } : null,
    ...(approvals ? { approvals } : {}),
    ...(sees('stock.negative.view') ? { minus_stock: await readMinusStockCount(client, auth) } : {}),
    // As the Reorder list menu: never for the Kitchen role.
    ...(sees('stock.view', 'po.view') && auth.role !== 'KITCHEN' ? { low_stock: await readLowStockCount(client, auth) } : {}),
    ...(sees('pos.report.view') ? { sales: await readSales(client, auth, today) } : {}),
    ...(sees('pos.order.view') ? { orders_open: await readOrdersOpen(client, auth, today) } : {}),
    ...(sees('pos.shift.manage') ? { drawers: await readDrawers(client, auth, today) } : {}),
    ...(sees('pos.rider.view') ? { riders: await readRiders(client, auth) } : {}),
    ...(owed && has('supplier.balance.view')
      ? { supplier: { we_owe: await readSupplierOwed(client, auth), ...(waiting ? { waiting } : {}) } } : {}),
  };
}
