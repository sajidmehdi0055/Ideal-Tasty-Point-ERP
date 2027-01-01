import type { Pool, PoolClient } from 'pg';
import { money, paisa } from '../../platform/text/money.js';
import { listExpenseHeads, listMethods } from '../persistence/bill-settings-store.js';
import { readDueNames } from '../persistence/due-orders-sql.js';
import { readUnpaidDues } from '../persistence/order-list-sql.js';
import { m, runReportStatement } from '../persistence/report-store.js';

/**
 * Mahir 10.3 (docs/engineering/mahir-10.3-counter-entries-contract.md 7, 8): what Accounts reads of POS besides the
 * database functions pos_accounts_*. Read only. It says what POS has, never which account it goes to.
 */

/** Who may see the names and phones of the Due orders: the permissions of their own list. */
export { DUE_ORDERS_VIEW } from './due-order-service.js';

export interface AccountsHead { id: string; name: string; active: boolean }
export interface AccountsMethod { id: string; name: string; kind: string; active: boolean }

/** Every expense head and payment method of the branch, switched-off ones too, in the order of their setup pages. */
export async function readLinkSources(pool: Pool, branchId: string): Promise<{ heads: AccountsHead[]; methods: AccountsMethod[] }> {
  const heads = await listExpenseHeads(pool, branchId, true);
  const methods = await listMethods(pool, branchId, undefined);
  return {
    heads: heads.map(({ id, name, active }) => ({ id, name, active })),
    methods: methods.map(({ id, name, kind, active }) => ({ id, name, kind, active })),
  };
}

export interface DayReportMoney {
  /** R1_sales.sales_total of the whole day. */
  sales_total: string;
  /** Method kind (for refunds: how it was paid back) and amount; a refund is negative. One kind may come several times. */
  methods: { kind: string; amount: string }[];
}

/**
 * The money of one business day as its day report counts it: the report's own statements (REPORT_SQL R1, R2). The caller
 * passes a day of its own branch, on a REPEATABLE READ READ ONLY client, so that several days are one picture.
 */
export async function readDayReportMoney(client: PoolClient, dayId: string): Promise<DayReportMoney> {
  const sales = await runReportStatement(client, 'R1_sales', dayId);
  const total = sales.find(row => row.pos_counter_id === null && row.taken_by === null && row.order_type === null);
  const methods = await runReportStatement(client, 'R2_methods', dayId);
  const collections = await runReportStatement(client, 'R2_collections', dayId);
  const refunds = await runReportStatement(client, 'R2_refunds', dayId);
  return {
    sales_total: m(total?.sales_total),
    methods: [
      ...[...methods, ...collections].map(row => ({ kind: String(row.method_kind), amount: m(row.amount) })),
      ...refunds.map(row => ({ kind: String(row.payout_kind), amount: m(`-${String(row.amount)}`) })),
    ],
  };
}

/** Names of customers and riders of the branch, by id. */
export async function readPartyNames(client: PoolClient, branchId: string, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = (await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM pos_customer WHERE branch_id = $1 AND id = ANY ($2::uuid[]) UNION ALL SELECT id, name FROM pos_rider WHERE branch_id = $1 AND id = ANY ($2::uuid[])`,
    [branchId, ids])).rows;
  return new Map(rows.map(row => [row.id, row.name]));
}

export interface AccountsDueOrder {
  order_id: string; order_number: number;
  /** The order's business day, 'YYYY-MM-DD'. */
  business_date: string;
  customer_name: string | null; customer_phone: string | null;
  /** Who put it in Due orders. */
  due_by_name: string | null;
  due: string;
}
export interface AccountsDueOrders { count: number; total: string; rows: AccountsDueOrder[] }

/**
 * The orders waiting in Due orders now whose business day is not after `endDate`, with the names and amounts of the Due
 * orders screen; by business day and order number, all of them. On the caller's client, so of its snapshot.
 */
export async function readDueOrdersUpTo(client: PoolClient, branchId: string, endDate: string): Promise<AccountsDueOrders> {
  const unpaid = await readUnpaidDues(client, branchId, endDate);
  const who = await readDueNames(client, branchId, unpaid.map(row => row.customer_id));
  const rows = unpaid.map((row): AccountsDueOrder => {
    const { customer_name, customer_phone } = who(row.customer_id, row.customer_name, row.due_phone);
    return { order_id: row.id, order_number: Number(row.order_number), business_date: row.business_date, customer_name, customer_phone, due_by_name: row.due_by_name, due: row.due };
  }).sort((a, b) => a.business_date.localeCompare(b.business_date) || a.order_number - b.order_number);
  return { count: rows.length, total: money(rows.reduce((sum, row) => sum + paisa(row.due), 0n)), rows };
}
