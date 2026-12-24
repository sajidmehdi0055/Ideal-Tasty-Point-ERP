import type { PoolClient } from 'pg';
import { NEGATIVE_PAIRS_SQL } from './pg-stock-repository.js';
import { SUPPLIER_TOTALS_SQL } from './supplier-ledger.js';

/**
 * DASH-1 (docs/engineering/dash-1-contract.md 4): counts for the dashboard's chips, each with the WHERE of the list
 * it opens. $2 (where present) = the caller's location set, NULL for no limit (kitchen scoping).
 */
type Db = Pick<PoolClient, 'query'>;

async function count(db: Db, name: string, text: string, values: unknown[]): Promise<number> {
  return (await db.query<{ n: number }>({ name: `dash1-${name}`, text, values })).rows[0]!.n;
}

/** The recipe approval queue (listChanges, PENDING, every proposer). */
export const countPendingRecipes = (db: Db, branchId: string) => count(db, 'recipes',
  `SELECT count(*)::int AS n FROM menu_recipe_version v WHERE v.branch_id = $1 AND v.needs_approval AND v.status = 'PENDING'`, [branchId]);

/** The wastage summary's pending_count. */
export const countPendingWastage = (db: Db, branchId: string, scope: string[] | null) => count(db, 'wastage',
  `SELECT count(*)::int AS n FROM wastage_entry e WHERE e.branch_id = $1 AND ($2::uuid[] IS NULL OR e.location_id = ANY($2::uuid[]))
   AND e.status = 'PENDING'`, [branchId, scope]);

/** The demand counts' waiting_approval. */
export const countWaitingDemands = (db: Db, branchId: string, scope: string[] | null) => count(db, 'demands',
  `SELECT count(DISTINCT r.id)::int AS n FROM stock_requisition r JOIN stock_location k ON k.id = r.kitchen_location_id
   JOIN stock_requisition_line_progress p ON p.stock_requisition_id = r.id
   WHERE k.branch_id = $1 AND ($2::uuid[] IS NULL OR r.kitchen_location_id = ANY($2::uuid[]))
     AND r.status IN ('OPEN', 'PARTLY_SENT') AND p.approval_state = 'WAITING' AND NOT p.closed`, [branchId, scope]);

/** Stock counts submitted, waiting to be finalised. */
export const countSubmittedCounts = (db: Db, branchId: string, scope: string[] | null) => count(db, 'counts',
  `SELECT count(*)::int AS n FROM stock_count c JOIN stock_location l ON l.id = c.location_id
   WHERE l.branch_id = $1 AND ($2::uuid[] IS NULL OR c.location_id = ANY($2::uuid[])) AND c.status = 'SUBMITTED'`, [branchId, scope]);

/** The rows of the Minus stock list (item x location). */
export const countNegativePairs = (db: Db, branchId: string, scope: string[] | null) => count(db, 'minus-stock',
  `SELECT count(*)::int AS n FROM (${NEGATIVE_PAIRS_SQL}) neg JOIN item_master im ON im.id = neg.item_id AND im.branch_id = $1`,
  [branchId, scope, null, null]);

/** Active items with a minimum whose store stock is below it (Mahir 4.1's stored state). */
export const countLowStock = (db: Db, branchId: string) => count(db, 'low-stock',
  `SELECT count(*)::int AS n FROM item_stock_alert a JOIN item_master im ON im.id = a.item_id AND im.branch_id = a.branch_id
   WHERE a.branch_id = $1 AND a.below_alert AND im.active AND im.alert_qty IS NOT NULL`, [branchId]);

export async function readWeOwe(db: Db, branchId: string): Promise<string> {
  return (await db.query<{ we_owe: string }>({
    name: 'dash1-we-owe', text: `SELECT t.we_owe::numeric(14,2)::text AS we_owe FROM (${SUPPLIER_TOTALS_SQL}) t`, values: [branchId],
  })).rows[0]!.we_owe;
}
