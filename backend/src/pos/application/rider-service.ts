import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import type { PosOrder, PosOrderRow } from '../domain/order-types.js';
import {
  activeQuerySchema, areaCreateSchema, areaPatchSchema, chargeChangeSchema, deliveryCorrectionSchema, dispatcherQuerySchema, handoverSchema, handoversQuerySchema,
  plannedRiderSchema, receiptSchema, receiptsQuerySchema, riderCreateSchema, riderPatchSchema, riderReturnSchema,
} from '../domain/rider-schemas.js';
import { performanceCsv, riderHubQuerySchema, type RiderPerformanceReport, type RiderReturnedReport } from '../domain/rider-hub.js';
import type { DeliveryArea, Dispatcher, HandoverCandidate, RiderHandoverBrief, RiderOutstanding, RiderReceipt, RiderRow, RiderSlip } from '../domain/rider-types.js';
import { idSchema } from '../domain/schemas.js';
import { emptyBodySchema } from '../domain/pay-schemas.js';
import { seesCredit, viewOrder, viewReceipt, withCreditView } from './credit-view.js';
import type { CorrectionResult, DeliveredResult, HandoverResult, PosRiderRepository, ReceiptResult } from './rider-repository.js';

/** A malformed id is just an unknown record (404, like another branch's). */
function idOf(id: unknown, notFound: () => AppError): string {
  const parsed = idSchema.safeParse(id);
  if (!parsed.success) throw notFound();
  return parsed.data;
}
const riderNotFound = () => new AppError(404, 'POS_RIDER_NOT_FOUND', 'Rider not found');
const areaNotFound = () => new AppError(404, 'DELIVERY_AREA_NOT_FOUND', 'Delivery area not found');

/**
 * POS-4 delivery areas, riders, hand-over, rider receipt, the delivery charge
 * change and the reads (docs/engineering/pos-4-contract.md 4.2, 6): permission
 * first (403), then the request (400), then the repository.
 */
export class RiderService {
  constructor(private readonly repository: PosRiderRepository) {}

  areas(context: unknown, query: unknown): Promise<DeliveryArea[]> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.areas(activeQuerySchema.parse(query ?? {}).active, auth);
  }
  createArea(context: unknown, body: unknown): Promise<DeliveryArea> {
    const auth = requirePermission(context, 'pos.rider.manage');
    return this.repository.createArea(areaCreateSchema.parse(body), auth);
  }
  patchArea(context: unknown, id: unknown, body: unknown): Promise<DeliveryArea> {
    const auth = requirePermission(context, 'pos.rider.manage');
    const areaId = idOf(id, areaNotFound);
    return this.repository.patchArea(areaId, areaPatchSchema.parse(body), auth);
  }

  riders(context: unknown, query: unknown): Promise<RiderRow[]> {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.riders(activeQuerySchema.parse(query ?? {}).active, auth);
  }
  createRider(context: unknown, body: unknown): Promise<RiderRow> {
    const auth = requirePermission(context, 'pos.rider.manage');
    return this.repository.createRider(riderCreateSchema.parse(body), auth);
  }
  async patchRider(context: unknown, id: unknown, body: unknown): Promise<RiderRow | (RiderRow & { warning: { debt: string } })> {
    const auth = requirePermission(context, 'pos.rider.manage');
    const riderId = idOf(id, riderNotFound);
    const patch = riderPatchSchema.parse(body);
    const row = await this.repository.patchRider(riderId, patch, auth);
    // POS-5 (6.14, PKQ-70): switching off a rider who owes from write-offs is allowed, with a warning.
    return patch.active === false && row.debt !== '0.00' ? { ...row, warning: { debt: row.debt } } : row;
  }

  /** 6.6: Idempotency-Key required; hash over HANDOVER:<rider id> and the body as sent. */
  handOver(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<HandoverResult> {
    const auth = requirePermission(context, 'pos.delivery.handover');
    const key = idempotencyKeyOf(keyHeader);
    const riderId = idOf(id, riderNotFound);
    const input = handoverSchema.parse(body);
    // 21.6: a refusal 409 APPROVAL_PENDING carries the waiting request in the caller's view.
    return withCreditView(auth, () => this.repository.handOver(riderId, input, { key, hash: requestHash(`HANDOVER:${riderId}`, body) }, auth))
      .then(answer => ({ ...answer, customer_bills: answer.customer_bills.map(receipt => viewReceipt(auth, receipt)) }));
  }

  /** 6.7: Idempotency-Key required; hash over RIDER_RECEIPT:<rider id> and the body as sent. */
  receive(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<ReceiptResult> {
    const auth = requirePermission(context, 'pos.rider.receive');
    const key = idempotencyKeyOf(keyHeader);
    const riderId = idOf(id, riderNotFound);
    const input = receiptSchema.parse(body);
    return this.repository.receive(riderId, input, { key, hash: requestHash(`RIDER_RECEIPT:${riderId}`, body) }, auth);
  }

  /** 6.4.1 (PKQ-41): no Idempotency-Key; the body names the target value. */
  changeDeliveryCharge(context: unknown, id: unknown, body: unknown): Promise<PosOrder> {
    const auth = requirePermission(context, 'pos.delivery.charge.edit');
    const orderId = idOf(id, () => new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found'));
    const input = chargeChangeSchema.parse(body);
    return withCreditView(auth, async () => viewOrder(auth, await this.repository.changeDeliveryCharge(orderId, input, auth)));
  }

  /**
   * Mahir 1.11 (B3, D-10, PKQ-151 (b)): the planned rider of one delivery order, with the hand-over permission (the
   * cashier assigns, PKQ-39); no Idempotency-Key (a PUT of the final state with the plan the screen showed).
   */
  setPlannedRider(context: unknown, id: unknown, body: unknown): Promise<PosOrderRow> {
    const auth = requirePermission(context, 'pos.delivery.handover');
    const orderId = idOf(id, () => new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found'));
    return this.repository.setPlannedRider(orderId, plannedRiderSchema.parse(body), auth);
  }

  /**
   * Mahir 1.11 (B4, D-11, D-14, PKQ-152 (a)): the area / address correction of one order after send, with PKQ-41's
   * permission; no Idempotency-Key (the body names the target and the values the screen showed).
   */
  correctDelivery(context: unknown, id: unknown, body: unknown): Promise<CorrectionResult> {
    const auth = requirePermission(context, 'pos.delivery.charge.edit');
    const orderId = idOf(id, () => new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found'));
    const input = deliveryCorrectionSchema.parse(body);
    return withCreditView(auth, async () => {
      const answer = await this.repository.correctDelivery(orderId, input, auth);
      return { ...answer, order: viewOrder(auth, answer.order) };
    });
  }

  /** Review fix Nit-2 (22): the OPEN day's Ready / Done delivery orders not handed over, for the hand-over dialog. */
  handoverCandidates(context: unknown): Promise<HandoverCandidate[]> {
    return this.repository.handoverCandidates(requirePermission(context, 'pos.delivery.handover'));
  }

  outstandingList(context: unknown): Promise<{ riders: RiderRow[]; server_time: string }> {
    return this.repository.outstandingList(requirePermission(context, 'pos.rider.view'));
  }
  outstanding(context: unknown, id: unknown): Promise<RiderOutstanding> {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.outstanding(idOf(id, riderNotFound), auth);
  }
  handovers(context: unknown, query: unknown): Promise<Page<RiderHandoverBrief>> {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.handovers(handoversQuerySchema.parse(query ?? {}), auth);
  }
  slip(context: unknown, id: unknown): Promise<RiderSlip> {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.slip(idOf(id, () => new AppError(404, 'RIDER_SLIP_NOT_FOUND', 'Rider slip not found')), auth);
  }
  receipts(context: unknown, query: unknown): Promise<Page<RiderReceipt>> {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.receipts(receiptsQuerySchema.parse(query ?? {}), auth);
  }
  receipt(context: unknown, id: unknown): Promise<RiderReceipt> {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.receipt(idOf(id, () => new AppError(404, 'RIDER_RECEIPT_NOT_FOUND', 'Rider receipt not found')), auth);
  }

  /**
   * Mahir parity 2.8 (owner answer 4): "Delivered" on one hand-over, with the hand-over permission
   * (pos.delivery.handover, no new permission). Idempotency-Key required; hash over DELIVERED:<hand-over id> and the
   * (empty) body as sent. Changes no money.
   */
  markDelivered(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<DeliveredResult> {
    const auth = requirePermission(context, 'pos.delivery.handover');
    const key = idempotencyKeyOf(keyHeader);
    const handoverId = idOf(id, () => new AppError(404, 'RIDER_HANDOVER_NOT_FOUND', 'Hand-over not found'));
    emptyBodySchema.parse(body ?? {});
    return this.repository.markDelivered(handoverId, { key, hash: requestHash(`DELIVERED:${handoverId}`, body ?? {}) }, auth);
  }

  /** UI Counter 8, "Rider wapas": only when he came back (no money); by who may press "Delivered" (PKQ-379). */
  returnRider(context: unknown, id: unknown, body: unknown): Promise<RiderRow> {
    const auth = requirePermission(context, 'pos.delivery.handover');
    return this.repository.returnRider(idOf(id, riderNotFound), riderReturnSchema.parse(body ?? {}).handover_ids, auth);
  }

  /**
   * Mahir parity 2.8: the Dispatcher (pos.rider.view, as every rider read). The customer's name, phone and address
   * only for a caller who also holds customer.view; the area, times and money stay.
   */
  async dispatcher(context: unknown, query: unknown): Promise<Dispatcher> {
    const auth = requirePermission(context, 'pos.rider.view');
    const answer = await this.repository.dispatcher(dispatcherQuerySchema.parse(query ?? {}), auth);
    if (seesCredit(auth)) return answer;
    return {
      ...answer,
      riders: answer.riders.map(rider => ({
        ...rider, orders: rider.orders.map(order => ({ ...order, customer_name: null, customer_phone: null, delivery_address: null })),
      })),
    };
  }

  /* Mahir parity 9.3 (mahir-9.3-rider-hub-contract.md): read only, no amount and no customer contact in the answers. */
  riderPerformance(context: unknown, query: unknown): Promise<RiderPerformanceReport> {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.riderPerformance(riderHubQuerySchema.parse(query ?? {}), auth);
  }
  async riderPerformanceCsv(context: unknown, query: unknown): Promise<string> {
    return performanceCsv(await this.riderPerformance(context, query));
  }
  riderReturned(context: unknown, query: unknown): Promise<RiderReturnedReport> {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.riderReturned(riderHubQuerySchema.parse(query ?? {}), auth);
  }
}
