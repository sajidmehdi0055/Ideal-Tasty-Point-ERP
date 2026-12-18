import type { AuthContext } from '../../auth/context.js';
import {
  dueAging, dueEmptyQuerySchema, dueGroups, dueGroupsQuerySchema, dueSummary, type DueAging, type DueGroups, type DueSummary,
} from '../domain/due-orders.js';
import type { PosPaymentRepository } from './payment-repository.js';
import { requireAllPermissions } from './pos-permissions.js';

/**
 * Mahir parity 2.5, Due orders (read only). Permission: `customer.view` (the customer ledger's view permission: it
 * shows customers' outstanding and limits) together with `pos.order.view` (it lists orders), as the customer history
 * read does. No new permission; receiving money stays with the existing Receive bill / credit collection routes.
 * Permission first (403), then the query (400), then the repository.
 */
export const DUE_ORDERS_VIEW: readonly [string, ...string[]] = ['customer.view', 'pos.order.view'];

export class DueOrderService {
  constructor(private readonly repository: Pick<PosPaymentRepository, 'dueItems'>) {}

  private allowed(context: unknown): AuthContext { return requireAllPermissions(context, DUE_ORDERS_VIEW); }

  async summary(context: unknown, query: unknown): Promise<DueSummary> {
    const auth = this.allowed(context);
    dueEmptyQuerySchema.parse(query ?? {});
    const { items, server_time } = await this.repository.dueItems(auth);
    return dueSummary(items, server_time);
  }

  async groups(context: unknown, query: unknown): Promise<DueGroups> {
    const auth = this.allowed(context);
    const { group } = dueGroupsQuerySchema.parse(query ?? {});
    const { items, server_time } = await this.repository.dueItems(auth);
    return dueGroups(items, group, server_time);
  }

  async aging(context: unknown, query: unknown): Promise<DueAging> {
    const auth = this.allowed(context);
    dueEmptyQuerySchema.parse(query ?? {});
    const { items, server_time } = await this.repository.dueItems(auth);
    return dueAging(items, server_time);
  }
}
