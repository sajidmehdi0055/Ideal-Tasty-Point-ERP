import { hasPermission, requirePermission } from '../../auth/context.js';
import { requestHash } from '../../platform/idempotency/idempotency.js';
import { idSchema } from '../../platform/validation/schemas.js';
import {
  repeatDraftSkipSchema, repeatOrderChangeSchema, repeatOrderCreateSchema, repeatOrderListQuerySchema, repeatOrderStopSchema,
  type Draft, type OpenDraftCount, type RepeatOrderBoard, type ROrder, type ROrderDetail,
} from '../domain/repeat-order.js';
import { requiredRequestKey } from './purchase-bill-service.js';
import type { RepeatOrderRepository } from './repeat-order-repository.js';

const ROUTE = '/api/inventory/repeating-orders';
/** Part B D-7: the agreed rate only with supplier.price.view. */
const AGREED = 'supplier.price.view';

/**
 * Mahir 4.4 Part C (docs/engineering/mahir-4.4c-repeating-order-contract.md 4, 6): po.view reads (and so makes today's
 * drafts), po.manage writes. Permission first (403), then the request (400), then the repository. Confirm is the PO
 * create path (PurchaseOrderService.create with repeat_draft_id).
 */
export class RepeatOrderService {
  constructor(private readonly repository: RepeatOrderRepository) {}

  board(query: unknown, context: unknown): Promise<RepeatOrderBoard> {
    const auth = requirePermission(context, 'po.view');
    return this.repository.board(repeatOrderListQuerySchema.parse(query ?? {}).status, hasPermission(auth, AGREED), auth);
  }

  openCount(context: unknown): Promise<OpenDraftCount> {
    return this.repository.openCount(requirePermission(context, 'po.view'));
  }

  get(id: unknown, context: unknown): Promise<ROrderDetail> {
    const auth = requirePermission(context, 'po.view');
    return this.repository.get(idSchema.parse(id), auth);
  }

  create(body: unknown, context: unknown, keyHeader: unknown): Promise<ROrder> {
    const auth = requirePermission(context, 'po.manage');
    const key = requiredRequestKey(keyHeader);
    const input = repeatOrderCreateSchema.parse(body);
    return this.repository.create(input, { key, hash: requestHash(`POST ${ROUTE}`, input) }, auth);
  }

  change(id: unknown, body: unknown, context: unknown, keyHeader: unknown): Promise<ROrder> {
    const auth = requirePermission(context, 'po.manage');
    const key = requiredRequestKey(keyHeader);
    const orderId = idSchema.parse(id);
    const input = repeatOrderChangeSchema.parse(body);
    return this.repository.change(orderId, input, { key, hash: requestHash(`PUT ${ROUTE}/:id`, { id: orderId, ...input }) }, auth);
  }

  stop(id: unknown, body: unknown, context: unknown, keyHeader: unknown): Promise<ROrder> {
    const auth = requirePermission(context, 'po.manage');
    const key = requiredRequestKey(keyHeader);
    const orderId = idSchema.parse(id);
    const input = repeatOrderStopSchema.parse(body ?? {});
    return this.repository.stop(orderId, input, { key, hash: requestHash(`POST ${ROUTE}/:id/stop`, { id: orderId, ...input }) }, auth);
  }

  draft(draftId: unknown, context: unknown): Promise<Draft> {
    const auth = requirePermission(context, 'po.view');
    return this.repository.draft(idSchema.parse(draftId), hasPermission(auth, AGREED), auth);
  }

  /** A skip is decided once; its replay is the same user with the same reason (contract 4), the key is only checked. */
  skip(draftId: unknown, body: unknown, context: unknown, keyHeader: unknown): Promise<Draft> {
    const auth = requirePermission(context, 'po.manage');
    requiredRequestKey(keyHeader);
    const id = idSchema.parse(draftId);
    return this.repository.skip(id, repeatDraftSkipSchema.parse(body ?? {}), hasPermission(auth, AGREED), auth);
  }
}
