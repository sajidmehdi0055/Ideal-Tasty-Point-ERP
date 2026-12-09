import type { FastifyRequest } from 'fastify';
import type { AuthContext } from '../../auth/context.js';
import type { Notification, NotificationList, NotificationListQuery, MarkReadInput } from '../domain/notification.js';

/** A user who holds a permission code now (identity `listUsersWithPermission`, design 2.4). */
export interface Recipient { userId: string; role: string; kitchenLocationId: string | null }

/** The one identity method the Notifications module reads (2.2 module placement). */
export interface RecipientDirectory {
  /** Active users of the branch whose effective permissions (ADR-0015) include `code`. */
  listUsersWithPermission(branchId: string, code: string): Promise<Recipient[]>;
}

/** Who opened a stream, and until when its access token is valid (3.1). */
export interface StreamPrincipal { context: AuthContext; sessionId: string | null; expiresAt: Date }

/** How the stream authenticates and re-checks its caller (the identity module provides the real one). */
export interface StreamAuthenticator {
  /** Like every route: 401 UNAUTHENTICATED, 403 PASSWORD_CHANGE_REQUIRED. */
  open(request: FastifyRequest): Promise<StreamPrincipal>;
  /** Re-reads session, user and permissions without touching the session; null when it ended (3.1). */
  recheck(principal: StreamPrincipal): Promise<AuthContext | null>;
}

/** The caller as a notification reader: their own rows, still permitted and in scope (2.4). */
export interface Viewer {
  userId: string;
  branchId: string;
  role: string;
  permissions: string[];
  kitchenLocationId: string | null;
}

export function viewerOf(context: AuthContext): Viewer {
  return {
    userId: context.userId, branchId: context.branchId, role: context.role,
    permissions: [...(context.permissions ?? [])], kitchenLocationId: context.kitchenLocationId ?? null,
  };
}

export interface NotificationChange { seq: number; notification: Notification | null }

export interface ActionRecord {
  notificationId: string;
  userId: string;
  role: string;
  action: 'APPROVE' | 'REJECT';
  channel: 'LIVE' | 'CENTRE' | 'PUSH';
  entityType: string;
  entityId: string;
  outcome: 'APPLIED' | 'ALREADY_DONE' | 'REFUSED';
  httpStatus: number;
  errorCode: string | null;
}

export interface NotificationRepository {
  list(viewer: Viewer, query: NotificationListQuery): Promise<Omit<NotificationList, 'node'>>;
  get(viewer: Viewer, id: string): Promise<Notification | null>;
  /** Sets read_at once (new change_seq, so other devices update); false when an id is not the viewer's. */
  markRead(viewer: Viewer, input: MarkReadInput): Promise<{ found: boolean; unreadCount: number }>;
  markDelivered(viewer: Viewer, ids: string[]): Promise<void>;
  summary(viewer: Viewer): Promise<{ lastSeq: number; unreadCount: number; actionCount: number }>;
  /** The viewer's rows changed after `seq`, in change order; hidden rows come with `notification: null`. */
  changesSince(viewer: Viewer, seq: number, limit: number): Promise<NotificationChange[]>;
  /** Writes one notification_action row (and acted_at when APPLIED); IGNORED when the notification is not the caller's or another record's. */
  recordAction(record: ActionRecord): Promise<'WRITTEN' | 'IGNORED'>;
}
