import type { AuthContext } from '../../auth/context.js';

/** One row of data_change as the stream sees it (design 3.2, 6.1). */
export interface LiveChange {
  branch_id: string;
  type: string;
  id: string | null;
  location_ids: string[];
  view_permission: string;
  version: string;
  seq: number;
  op: 'UPSERT' | 'BULK';
  fields: Record<string, unknown>;
}

/** Entity types a client may ask for in X-Live-Topics. */
export const LIVE_TOPICS = ['TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'MENU'] as const;
export const TOPIC_PERMISSION: Record<string, string> = {
  TRANSFER: 'transfer.view', REQUISITION: 'requisition.view', COUNT: 'count.view', STOCK_POSITION: 'stock.view',
  // POS-1 (pos-1-contract.md 6.1): one branch-wide signal, no location (a Kitchen user never receives it).
  MENU: 'menu.view',
};

/**
 * The one rule of who may receive a change (design 5): same branch, the view
 * permission of the list API, and for a Kitchen user at least one of the
 * change's locations in their kitchen set (fails closed: no link, no set, or
 * a change without locations never matches). The same predicates as the list
 * APIs; `kitchenSet` = allowedLocationIds (null for other roles).
 */
export function canSeeChange(context: AuthContext, kitchenSet: readonly string[] | null, change: LiveChange): boolean {
  if (change.branch_id !== context.branchId) return false;
  if (!context.permissions?.has(change.view_permission)) return false;
  if (context.role === 'KITCHEN') {
    if (!kitchenSet || kitchenSet.length === 0 || change.location_ids.length === 0) return false;
    return change.location_ids.some(id => kitchenSet.includes(id));
  }
  return true;
}

/** X-Live-Topics → the types the caller may hold (unknown values dropped, design 6.2). */
export function acceptedTopics(header: string | undefined, context: AuthContext): string[] {
  if (!header) return [];
  const asked = new Set(header.split(',').map(t => t.trim().toUpperCase()).filter(Boolean));
  return LIVE_TOPICS.filter(t => asked.has(t) && context.permissions?.has(TOPIC_PERMISSION[t]!));
}
