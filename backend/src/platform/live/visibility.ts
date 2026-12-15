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
  /** PUR-1 (pur-1-contract.md 10.2): the user a PURCHASER_PO / PURCHASER_PURCHASE change is scoped to; null for every other type. */
  user_id: string | null;
}

/** Entity types a client may ask for in X-Live-Topics. */
export const LIVE_TOPICS = [
  'TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'MENU', 'POS_ORDER', 'KDS_TICKET', 'POS_RIDER', 'PURCHASER_PO', 'PURCHASER_PURCHASE',
  'PURCHASER_ACCOUNT', 'PURCHASER_MATCH',
  'KDS_SPARE',
] as const;
export const TOPIC_PERMISSION: Record<string, string> = {
  TRANSFER: 'transfer.view', REQUISITION: 'requisition.view', COUNT: 'count.view', STOCK_POSITION: 'stock.view',
  // POS-1 (pos-1-contract.md 6.1): one branch-wide signal, no location (a Kitchen user never receives it).
  MENU: 'menu.view',
  // POS-2 (pos-2-contract.md 9.1): the board row (branch) and the ticket card (one department).
  POS_ORDER: 'pos.order.view', KDS_TICKET: 'kds.ticket.view',
  // POS-4 (pos-4-contract.md 11.2): one row per rider (what he owes now), branch-wide, no location.
  POS_RIDER: 'pos.rider.view',
  // PUR-1 (pur-1-contract.md 10.2): user-scoped; PURCHASER_PURCHASE is also accepted with purchaser.purchase.view_all (topicAllowed).
  PURCHASER_PO: 'purchaser.po.view', PURCHASER_PURCHASE: 'purchaser.po.view',
  // PUR-2 (pur-2-contract.md 10.2): the account is user-scoped (also accepted with purchaser.account.view_all, topicAllowed);
  // the matching row is branch-wide.
  PURCHASER_ACCOUNT: 'purchaser.account.own', PURCHASER_MATCH: 'purchaser.match.view',
  // POS-5 (pos-5-contract.md 10.4): one row per spare, scoped to its department like KDS_TICKET.
  KDS_SPARE: 'kds.ticket.view',
};
/** PUR-1 (10.2), PUR-2 (10.2): the user-scoped purchaser types (never for a STATION or KITCHEN login). */
const PURCHASER_TYPES: readonly string[] = ['PURCHASER_PO', 'PURCHASER_PURCHASE', 'PURCHASER_ACCOUNT'];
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
  // PUR-1 (10.2): user-scoped rows; STATION and KITCHEN never receive them (fail closed, before anything else).
  if (PURCHASER_TYPES.includes(change.type)) {
    if (context.role === 'STATION' || context.role === 'KITCHEN') return false;
    if (change.branch_id !== context.branchId) return false;
    if (change.type === 'PURCHASER_ACCOUNT') {
      const mine = change.user_id !== null && change.user_id === context.userId && !!context.permissions?.has('purchaser.account.own');
      return mine || !!context.permissions?.has('purchaser.account.view_all');
    }
    const own = change.user_id !== null && change.user_id === context.userId && !!context.permissions?.has('purchaser.po.view');
    if (change.type === 'PURCHASER_PO') return own;
    return own || !!context.permissions?.has('purchaser.purchase.view_all');
  }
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
  if (topic === 'PURCHASER_PURCHASE' && context.permissions?.has('purchaser.purchase.view_all')) return true;
  if (topic === 'PURCHASER_ACCOUNT' && context.permissions?.has('purchaser.account.view_all')) return true;
  return !!context.permissions?.has(TOPIC_PERMISSION[topic]!);
}
