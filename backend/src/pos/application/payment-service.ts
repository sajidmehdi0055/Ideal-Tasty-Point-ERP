import { requirePermission } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../domain/order-schemas.js';
import type { PosOrderRow } from '../domain/order-types.js';
import { emptyBodySchema, parsePayAndSend, paymentSchema, unpaidQuerySchema } from '../domain/pay-schemas.js';
import type { Bill, Receipt } from '../domain/pay-types.js';
import type { PayAndSendResult, PayLaterResult, PosPaymentRepository } from './payment-repository.js';
import { billId, orderId } from './pay-ids.js';

/**
 * Pay & Send, pay later, bills and the unpaid list (docs/engineering/pos-3-contract.md
 * 6.4 – 6.6): permission first (403), then the request (400), then the repository.
 */
export class PaymentService {
  constructor(private readonly repository: PosPaymentRepository) {}

  /** 6.4: pos.order.create + pos.payment.take (+ pos.payment.credit for a credit part, checked with the methods). */
  payAndSend(context: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<PayAndSendResult> {
    const auth = requirePermission(requirePermission(context, 'pos.order.create'), 'pos.payment.take');
    const key = idempotencyKeyOf(keyHeader);
    const input = parsePayAndSend(body);
    return this.repository.payAndSend(input, { key, hash: requestHash('PAY_AND_SEND', body) }, auth);
  }

  payLater(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<PayLaterResult> {
    const auth = requirePermission(context, 'pos.payment.take');
    const key = idempotencyKeyOf(keyHeader);
    const order = orderId(id);
    const payment = paymentSchema.parse(body);
    return this.repository.payLater(order, payment, { key, hash: requestHash(`PAY:${order}`, body) }, auth);
  }

  orderBill(context: unknown, id: unknown): Promise<{ bill: Bill | null; receipt: Receipt }> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.orderBill(orderId(id), auth);
  }

  getBill(context: unknown, id: unknown): Promise<{ bill: Bill; receipt: Receipt }> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.getBill(billId(id), auth);
  }

  reprint(context: unknown, id: unknown, body: unknown): Promise<{ bill: Bill; receipt: Receipt }> {
    const auth = requirePermission(context, 'pos.bill.reprint');
    const bill = billId(id);
    emptyBodySchema.parse(body ?? {});
    return this.repository.reprint(bill, auth);
  }

  unpaid(context: unknown, query: unknown): Promise<Page<PosOrderRow>> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.unpaid(unpaidQuerySchema.parse(query ?? {}), auth);
  }
}
