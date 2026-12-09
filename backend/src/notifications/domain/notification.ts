import { z } from 'zod';
import type { NotificationAction, NotificationKind, Resolution } from './templates.js';

/** The notification object of the API and the stream (P1 notifications design 8.1). */
export interface Notification {
  id: string;
  seq: number;
  event_type: string;
  kind: NotificationKind;
  title: string;
  body: string;
  link: string;
  /** Empty once resolved. */
  actions: NotificationAction[];
  entity_type: string;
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

export const MAX_IDS = 100;

const id = z.uuid().transform(value => value.toLowerCase());

export const notificationIdSchema = id;

export const notificationListQuerySchema = z.object({
  filter: z.enum(['all', 'unread', 'action']).default('all'),
  before_id: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  days: z.coerce.number().int().min(1).max(3650).default(30),
}).strict();
export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>;

export const markReadSchema = z.union([
  z.object({ ids: z.array(id).min(1).max(MAX_IDS) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);
export type MarkReadInput = z.infer<typeof markReadSchema>;

export const deliveredSchema = z.object({ ids: z.array(id).min(1).max(MAX_IDS) }).strict();

/** SSE event id (3.1): `v1:<node>:<change_seq>`. */
export function formatEventId(node: string, seq: number): string {
  return `v1:${node}:${seq}`;
}

/** Parses a `Last-Event-ID`; null when it is not a v1 id (the server then answers `reset`). */
export function parseEventId(value: string | undefined): { node: string; seq: number } | null {
  if (!value) return null;
  const match = /^v1:([A-Za-z0-9_-]{1,40}):(\d{1,15})$/.exec(value.trim());
  if (!match) return null;
  return { node: match[1]!, seq: Number(match[2]) };
}

/** S2 decision answers that mean "nobody needs to act on this any more" (4.2). */
export const ALREADY_DONE_CODES: ReadonlySet<string> = new Set([
  'ALREADY_DECIDED', 'LINE_ALREADY_CLOSED', 'APPROVAL_NOT_NEEDED', 'REQUISITION_STATUS_CONFLICT',
]);

export const NOTIFICATION_CHANNELS = ['LIVE', 'CENTRE', 'PUSH'] as const;
