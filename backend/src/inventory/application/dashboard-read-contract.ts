import type { PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import {
  countLowStock, countNegativePairs, countPendingRecipes, countPendingWastage, countSubmittedCounts, countWaitingDemands, readWeOwe,
} from '../persistence/dashboard-store.js';
import { allowedLocationIds } from '../persistence/kitchen-scope.js';
import { paymentSummary } from '../persistence/supplier-ledger.js';

/**
 * DASH-1 (docs/engineering/dash-1-contract.md 3, 4): what the dashboard reads of Inventory. Every function takes the
 * caller's client and AuthContext; the branch always comes from it. Read only.
 */
export type InventoryChip = 'RECIPE' | 'WASTAGE' | 'DEMAND' | 'COUNT';

/** The chips the caller may decide, those with a count above 0; null when none may be decided. */
export async function readInventoryApprovals(client: PoolClient, auth: AuthContext) {
  const types: { type: InventoryChip; code: string; read: (scope: string[] | null) => Promise<number> }[] = [
    { type: 'RECIPE', code: 'recipe.approve', read: () => countPendingRecipes(client, auth.branchId) },
    { type: 'WASTAGE', code: 'wastage.approve', read: scope => countPendingWastage(client, auth.branchId, scope) },
    { type: 'DEMAND', code: 'requisition.approve', read: scope => countWaitingDemands(client, auth.branchId, scope) },
    { type: 'COUNT', code: 'count.finalise', read: scope => countSubmittedCounts(client, auth.branchId, scope) },
  ];
  const allowed = types.filter(x => hasPermission(auth, x.code));
  if (allowed.length === 0) return null;
  const scope = await allowedLocationIds(client, auth);
  const chips: { type: InventoryChip; count: number }[] = [];
  for (const x of allowed) chips.push({ type: x.type, count: await x.read(scope) });
  return chips.filter(x => x.count > 0);
}

export async function readMinusStockCount(client: PoolClient, auth: AuthContext): Promise<number> {
  return countNegativePairs(client, auth.branchId, await allowedLocationIds(client, auth));
}
export const readLowStockCount = (client: PoolClient, auth: AuthContext): Promise<number> => countLowStock(client, auth.branchId);

export const readSupplierOwed = (client: PoolClient, auth: AuthContext): Promise<string> => readWeOwe(client, auth.branchId);
/** Payments and reversals waiting for approval (the Supplier payments page's figure). */
export const readSupplierWaiting = async (client: PoolClient, auth: AuthContext) => (await paymentSummary(client, auth.branchId)).waiting;
