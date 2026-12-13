// Mirrors backend/src/notifications/domain/notification.ts (P1 notifications
// design docs/engineering/phase-p1-notifications-design.md, 8.1). A
// notification is a pointer plus a short summary: never balances or count
// figures; details are fetched when the record is opened.
import type { PermissionCode } from '../../lib/auth-types';

export type NotificationKind = 'ACTION' | 'INFO';
export type NotificationButton = 'APPROVE' | 'REJECT';

export type ResolutionOutcome =
  | 'APPROVED' | 'REJECTED' | 'MIXED' | 'NOT_NEEDED' | 'SENT' | 'CLOSED' | 'CANCELLED' | 'RECEIVED' | 'SENT_BACK' | 'FINALISED' | 'SUPERSEDED';

export interface Resolution {
  outcome: ResolutionOutcome;
  by_name: string | null;
  at: string;
  /** POS-4 (pos-4-contract 19.2 item 16): the receiving POS of a "rider late" resolve; absent for every other event type. */
  counter_name?: string | null;
}

export interface WaitingLine {
  line_id: string;
  item_code: string;
  item_name: string;
  requested_quantity: string;
  unit: string;
}

export interface Notification {
  id: string;
  seq: number;
  event_type: string;
  kind: NotificationKind;
  title: string;
  body: string;
  link: string;
  /** Empty once resolved. */
  actions: NotificationButton[];
  /**
   * POS-3 (pos-3-contract 9.2): POS_CREDIT_REQUEST for the credit approval over a customer's limit.
   * POS-4 (pos-4-contract 9.3): POS_RIDER_HANDOVER for "Rider late" (INFO, link only, no amount, no customer).
   * RCP-1 (rcp-1-prd-0-contract 10): RECIPE_CHANGE for a recipe change waiting for an Owner (entity id = the version id).
   */
  entity_type: 'REQUISITION' | 'TRANSFER' | 'COUNT' | 'STOCK_POSITION' | 'POS_CREDIT_REQUEST' | 'POS_RIDER_HANDOVER' | 'RECIPE_CHANGE';
  entity_id: string;
  payload: Record<string, unknown>;
  occurrences: number;
  escalation_step: number;
  created_at: string;
  updated_at: string;
  read_at: string | null;
  acted_at: string | null;
  resolved_at: string | null;
  resolution: Resolution | null;
}

export interface NotificationList {
  items: Notification[];
  unread_count: number;
  action_count: number;
  last_seq: number;
  node: string;
}

export type NotificationFilter = 'all' | 'unread' | 'action';

/** The code an event type's buttons need (design 6.1); the server checks it again on the call. */
export const ACTION_PERMISSION: Record<string, PermissionCode> = {
  'requisition.approval_needed': 'requisition.approve',
  // POS-3 (pos-3-contract 9.2): no lock-screen token; the buttons call the normal decision API with the P1a headers.
  'pos.credit_approval_needed': 'pos.credit.approve',
  // RCP-1 (rcp-1-prd-0-contract 10): both buttons open the review read fresh; no lock-screen decision.
  'recipe.change_approval_needed': 'recipe.approve',
};

/** RCP-1: a recipe change waiting for an Owner (payload without quantities or costs; the note only in-app). */
export const RECIPE_APPROVAL_EVENT = 'recipe.change_approval_needed';

/** POS-3: the credit approval over a customer's limit (its payload carries the amounts, O-10). */
export const CREDIT_APPROVAL_EVENT = 'pos.credit_approval_needed';

/** POS-4 (pos-4-contract 9.3): "Rider late: Imran" — INFO, link `/pos/riders?rider=<id>`, resolved "Received at POS 2 by Ali". */
export const RIDER_OVERDUE_EVENT = 'pos.rider_overdue';

/** Where the notification UI says an action came from (X-Notification-Channel, design 4.2). */
/** PUSH: a tapped phone notification opened the app (P1b, `?via=push`). */
export type NotificationChannel = 'LIVE' | 'CENTRE' | 'PUSH';

/** Waiting lines of an approval notification (payload, design 8.1). */
export function waitingLinesOf(notification: Notification): WaitingLine[] {
  const lines = notification.payload.waiting_lines;
  return Array.isArray(lines) ? (lines as WaitingLine[]) : [];
}

export const isOpenAction = (n: Notification) => n.kind === 'ACTION' && n.resolved_at === null;
