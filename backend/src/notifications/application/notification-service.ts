import { requireAuthenticated } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  deliveredSchema, markReadSchema, notificationIdSchema, notificationListQuerySchema, type NotificationList, type Notification,
} from '../domain/notification.js';
import type { NotificationRepository } from './ports.js';
import { viewerOf } from './ports.js';

const notFound = () => new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found');

/**
 * Every logged-in user reads only their own notifications that they may
 * still see (P1 notifications design 2.4, 8.2); no permission code of its own.
 */
export class NotificationService {
  constructor(private readonly repository: NotificationRepository, private readonly node: string) {}

  async list(query: unknown, context: unknown): Promise<NotificationList> {
    const viewer = viewerOf(requireAuthenticated(context));
    const result = await this.repository.list(viewer, notificationListQuerySchema.parse(query ?? {}));
    return { ...result, node: this.node };
  }

  async get(id: unknown, context: unknown): Promise<Notification> {
    const viewer = viewerOf(requireAuthenticated(context));
    const notification = await this.repository.get(viewer, notificationIdSchema.parse(id));
    if (!notification) throw notFound();
    return notification;
  }

  async markRead(body: unknown, context: unknown): Promise<{ unread_count: number }> {
    const viewer = viewerOf(requireAuthenticated(context));
    const result = await this.repository.markRead(viewer, markReadSchema.parse(body));
    if (!result.found) throw notFound();
    return { unread_count: result.unreadCount };
  }

  async markDelivered(body: unknown, context: unknown): Promise<void> {
    const viewer = viewerOf(requireAuthenticated(context));
    await this.repository.markDelivered(viewer, deliveredSchema.parse(body).ids);
  }
}
