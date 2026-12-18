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
  /** POS-2 (pos-2-contract.md 9.2): the department of a KDS_TICKET change; null for every other type. */
  department_id: string | null;
}

/** Entity types a client may ask for in X-Live-Topics. */
export const LIVE_TOPICS = [
  'TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'MENU', 'POS_ORDER', 'KDS_TICKET', 'POS_RIDER', 'KDS_SPARE', 'POS_DRAFT', 'WASTAGE',
] as const;
export const TOPIC_PERMISSION: Record<string, string> = {
  TRANSFER: 'transfer.view', REQUISITION: 'requisition.view', COUNT: 'count.view', STOCK_POSITION: 'stock.view',
  // POS-1 (pos-1-contract.md 6.1): one branch-wide signal, no location (a Kitchen user never receives it).
  MENU: 'menu.view',
  // POS-2 (pos-2-contract.md 9.1): the board row (branch) and the ticket card (one department).
  POS_ORDER: 'pos.order.view', KDS_TICKET: 'kds.ticket.view',
  // POS-4 (pos-4-contract.md 11.2): one row per rider (what he owes now), branch-wide, no location.
  POS_RIDER: 'pos.rider.view',
  // POS-5 (pos-5-contract.md 10.4): one row per spare, scoped to its department like KDS_TICKET.
  KDS_SPARE: 'kds.ticket.view',
  // Mahir 1.6 (mahir-1.6-hold-drafts-contract.md 5.5): one row per counter (its open held orders count), branch-wide,
  // no location, no customer data; never a STATION's (not in STATION_TOPICS).
  POS_DRAFT: 'pos.order.create',
  // Mahir 5.5 (mahir-5.5-wastage-contract.md 4): one row per wastage entry (status only), scoped to its location like COUNT.
  WASTAGE: 'wastage.view',
};
/** The only type a department screen (STATION) may hold (9.2, security review MINOR 7). */
const STATION_TOPICS: readonly string[] = ['KDS_TICKET', 'KDS_SPARE'];
/** Department-scoped types: a STATION receives only its own department's rows (fails closed). */
const DEPARTMENT_TYPES: readonly string[] = ['KDS_TICKET', 'KDS_SPARE'];

/**
 * The one rule of who may receive a change (design 5): same branch, the view
 * permission of the list API, and for a Kitchen user at least one of the
 * change's locations in their kitchen set (fails closed: no link, no set, or
 * a change without locations never matches). The same predicates as the list
 * APIs; `kitchenSet` = allowedLocationIds (null for other roles).
 */
export function canSeeChange(context: AuthContext, kitchenSet: readonly string[] | null, change: LiveChange): boolean {
  // POS-2 (9.2): a department screen sees only its own department's tickets; fails closed.
  if (context.role === 'STATION') {
    return DEPARTMENT_TYPES.includes(change.type) && !!context.posDepartmentId && change.department_id === context.posDepartmentId
      && change.branch_id === context.branchId && !!context.permissions?.has(change.view_permission);
  }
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
  return LIVE_TOPICS.filter(t => asked.has(t) && topicAllowed(context, t)
    && (context.role !== 'STATION' || STATION_TOPICS.includes(t)));
}

function topicAllowed(context: AuthContext, topic: string): boolean {
  return !!context.permissions?.has(TOPIC_PERMISSION[topic]!);
}
