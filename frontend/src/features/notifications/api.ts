import { apiClient } from '../../lib/api-client';
import type { Notification, NotificationFilter, NotificationList } from './types';

const PATH = '/api/notifications';

export interface ListOptions {
  filter?: NotificationFilter;
  beforeId?: string;
  limit?: number;
  days?: number;
}

/** `GET /api/notifications` — the caller's own notifications, newest first, with the counts (design 8.2). */
export function listNotifications(options: ListOptions = {}): Promise<NotificationList> {
  const query = new URLSearchParams();
  if (options.filter && options.filter !== 'all') query.set('filter', options.filter);
  if (options.beforeId) query.set('before_id', options.beforeId);
  if (options.limit) query.set('limit', String(options.limit));
  if (options.days) query.set('days', String(options.days));
  const suffix = query.toString();
  return apiClient.get<NotificationList>(suffix ? `${PATH}?${suffix}` : PATH);
}

/** `GET /api/notifications/:id` — 404 `NOTIFICATION_NOT_FOUND` when not the caller's (or no longer permitted). */
export function getNotification(id: string): Promise<Notification> {
  return apiClient.get<Notification>(`${PATH}/${encodeURIComponent(id)}`);
}

/** `POST /api/notifications/read` — sets read_at once; other devices update through the stream. */
export function markNotificationsRead(input: { ids: string[] } | { all: true }): Promise<{ unread_count: number }> {
  return apiClient.post<{ unread_count: number }>(`${PATH}/read`, input);
}

/** `POST /api/notifications/delivered` — sent only by a visible page (design 3.2, push suppression in P1b). */
export function markNotificationsDelivered(ids: string[]): Promise<void> {
  return apiClient.post<void>(`${PATH}/delivered`, { ids });
}
