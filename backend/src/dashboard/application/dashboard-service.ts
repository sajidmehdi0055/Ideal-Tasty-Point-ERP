import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission, requireAllPermissions, requireAnyPermission, type AuthContext } from '../../auth/context.js';
import {
  readInventoryApprovals, readLowStockCount, readMinusStockCount, readSupplierOwed, readSupplierWaiting,
} from '../../inventory/application/dashboard-read-contract.js';
import { lanes, type Run } from '../../platform/db/pg-lanes.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import {
  ClosedDayCache, readDrawers, readOrdersOpen, readPosApprovals, readPosToday, readRiders, readSales, readTrendPoints,
} from '../../pos/application/dashboard-read-contract.js';

/**
 * DASH-1 (docs/engineering/dash-1-contract.md 4 to 6): the composer. No SQL here: it decides which parts the caller
 * may see (a dashboard code AND the person's own view code) and reads them through the POS and Inventory read
 * contracts from one picture of the database: a REPEATABLE READ READ ONLY transaction, and for speed (contract 7)
 * further ones on the SAME exported snapshot that run the independent reads side by side. A part the caller may not
 * see has no key.
 */
/** Connections that share the snapshot of one overview, the first one counted. */
const OVERVIEW_LANES = 4;
const noQuery = z.object({}).strict();
const trendQuery = z.object({ period: z.enum(['week', 'month']) }).strict();

export class DashboardService {
  private readonly closedDays = new ClosedDayCache();
  /**
   * Only one overview at a time takes extra connections; the others read one after another on their own. So requests
   * can never all hold one connection of the pool and wait for more.
   */
  private fanningOut = false;
  constructor(private readonly pool: Pool | undefined) {}

  private read<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.pool) throw new Error('The dashboard needs the database pool');
    return inTransaction(this.pool, 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY', work, 'Read and rollback failed', true);
  }

  async overview(query: unknown, context: unknown) {
    const auth = requireAnyPermission(context, ['dashboard.view', 'dashboard.supplier.view']);
    noQuery.parse(query ?? {});
    return this.read(async client => {
      if (this.fanningOut) return composeOn([client], auth);
      this.fanningOut = true;
      try {
        const { rows } = await client.query<{ id: string }>('SELECT pg_export_snapshot() AS id');
        return await this.onSnapshot(rows[0]!.id, [client], OVERVIEW_LANES - 1, clients => composeOn(clients, auth));
      } finally {
        this.fanningOut = false;
      }
    });
  }

  /** Opens `more` transactions on the exported snapshot, one inside the other, and ends them after `work`. */
  private onSnapshot<T>(snapshot: string, clients: PoolClient[], more: number, work: (clients: PoolClient[]) => Promise<T>): Promise<T> {
    if (more === 0) return work(clients);
    if (!/^[0-9A-Fa-f-]+$/.test(snapshot)) throw new Error('Unexpected snapshot id');
    return this.read(async client => {
      // SET TRANSACTION takes no parameter; the id is the server's own, checked above.
      await client.query(`SET TRANSACTION SNAPSHOT '${snapshot}'`);
      return this.onSnapshot(snapshot, [...clients, client], more - 1, work);
    });
  }

  /** The ledger sum, apart from the overview (contract 7): the page asks for it after its first paint. */
  async stockAlerts(query: unknown, context: unknown) {
    const auth = requireAllPermissions(context, ['dashboard.view', 'stock.negative.view']);
    noQuery.parse(query ?? {});
    return this.read(async client => ({ minus_stock: await readMinusStockCount(client, auth) }));
  }

  async trend(query: unknown, context: unknown) {
    const auth = requireAllPermissions(context, ['dashboard.view', 'pos.report.view']);
    const { period } = trendQuery.parse(query ?? {});
    return this.read(client => readTrendPoints(client, auth, period, this.closedDays));
  }
}

async function composeOn(clients: readonly PoolClient[], auth: AuthContext) {
  const pool = lanes(clients);
  try {
    return await compose(pool.run, auth);
  } finally {
    await pool.settle();
  }
}

async function compose(run: Run, auth: AuthContext) {
  const has = (code: string) => hasPermission(auth, code);
  const main = has('dashboard.view');
  const sees = (...codes: string[]) => main && codes.every(has);
  const owed = has('dashboard.supplier.view');
  const when = <T>(allowed: boolean, work: (client: PoolClient) => Promise<T>) => (allowed ? run(work) : Promise.resolve(undefined));
  const today = await run(client => readPosToday(client, auth));

  // The longest read (the sale) starts first.
  const [sales, pos, waiting, inventory, low, open, drawers, riders, weOwe] = await Promise.all([
    sees('pos.report.view') ? readSales(run, auth, today) : Promise.resolve(undefined),
    when(main, client => readPosApprovals(client, auth)),
    when(owed && has('supplier.payment.view'), client => readSupplierWaiting(client, auth)),
    when(main, client => readInventoryApprovals(client, auth)),
    // As the Reorder list menu: never for the Kitchen role.
    when(sees('stock.view', 'po.view') && auth.role !== 'KITCHEN', client => readLowStockCount(client, auth)),
    when(sees('pos.order.view'), client => readOrdersOpen(client, auth, today)),
    when(sees('pos.shift.manage'), client => readDrawers(client, auth, today)),
    when(sees('pos.rider.view'), client => readRiders(client, auth)),
    when(owed && has('supplier.balance.view'), client => readSupplierOwed(client, auth)),
  ]);
  const approvals = !pos && !waiting && !inventory ? null : [
    ...(pos ?? []),
    ...(waiting && waiting.count > 0 ? [{ type: 'SUPPLIER_PAYMENT' as const, count: waiting.count }] : []),
    ...(inventory ?? []),
  ];

  return {
    server_time: today.server_time,
    business_date: today.business_date,
    day: today.open ? { opened_at: today.open.opened_at } : null,
    ...(approvals ? { approvals } : {}),
    ...(low !== undefined ? { low_stock: low } : {}),
    ...(sales ? { sales } : {}),
    ...(open ? { orders_open: open } : {}),
    ...(drawers ? { drawers } : {}),
    ...(riders ? { riders } : {}),
    ...(weOwe !== undefined ? { supplier: { we_owe: weOwe, ...(waiting ? { waiting } : {}) } } : {}),
  };
}
