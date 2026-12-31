import { requirePermission } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { putInDueSchema } from '../domain/due-orders.js';
import type { PosOrderRow } from '../domain/order-types.js';
import { emptyBodySchema, parsePayAndSend, paymentSchema, unpaidQuerySchema } from '../domain/pay-schemas.js';
import type { Bill, Receipt } from '../domain/pay-types.js';
import type { PayAndSendResult, PayLaterResult, PosPaymentRepository } from './payment-repository.js';
import { billId, orderId } from './pay-ids.js';
import { viewAnswer, withCreditView } from './credit-view.js';
import { orderDiscountApproval, withoutApprover, type CounterApproval } from './approver-port.js';
import { withoutApproverPassword } from '../domain/order-schemas.js';

/**
 * Pay & Send, pay later, bills and the unpaid list (docs/engineering/pos-3-contract.md
 * 6.4 – 6.6): permission first (403), then the request (400), then the repository.
 * Every order, bill and receipt goes out through the caller's credit view (21, MINOR-3).
 */
export class PaymentService {
  constructor(private readonly repository: PosPaymentRepository) {}

  /** 6.4: pos.order.create + pos.payment.take (+ pos.payment.credit for a credit part, checked with the methods). */
  payAndSend(context: unknown, body: unknown, keyHeader: string | string[] | undefined, counter?: CounterApproval): Promise<PayAndSendResult> {
    const auth = requirePermission(requirePermission(context, 'pos.order.create'), 'pos.payment.take');
    const key = idempotencyKeyOf(keyHeader);
    const input = parsePayAndSend(body);
    // PKQ-41 (6.4): a change of the charge in the cart needs pos.delivery.charge.edit.
    if (input.order.delivery_charge_change) requirePermission(auth, 'pos.delivery.charge.edit');
    // Mahir 1.11 (A9, D-10): a planned rider sent with the order needs pos.delivery.handover (the cashier assigns, PKQ-39).
    if (input.order.planned_rider_id !== undefined) requirePermission(auth, 'pos.delivery.handover');
    // Mahir 1.8 (contract 6): the hash leaves an approver's password out.
    const retry = { key, hash: requestHash('PAY_AND_SEND', withoutApproverPassword(body)) };
    return withCreditView(auth, async () => {
      // POS-5 (5.2, O-17) and Mahir 1.8 (D-3): who may send an order discount with the order; order, discount and payment in one transaction.
      const approval = await orderDiscountApproval(auth, input.order.discount, counter, () => this.repository.findPayAndSendReplay(retry, auth));
      const answer = 'replay' in approval ? approval.replay
        : await this.repository.payAndSend({ ...input, order: withoutApprover(input.order) }, retry, auth, approval.approvedBy);
      return viewAnswer(auth, answer);
    });
  }

  payLater(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<PayLaterResult> {
    const auth = requirePermission(context, 'pos.payment.take');
    const key = idempotencyKeyOf(keyHeader);
    const order = orderId(id);
    const payment = paymentSchema.parse(body);
    return withCreditView(auth, async () => viewAnswer(auth, await this.repository.payLater(order, payment, { key, hash: requestHash(`PAY:${order}`, body) }, auth)));
  }

  /** UI Counter 7 (PKQ-338): whoever may take a payment puts an unpaid order into Due orders, and takes it out. */
  putInDue(context: unknown, id: unknown, body: unknown): Promise<PosOrderRow> {
    const auth = requirePermission(context, 'pos.payment.take');
    return this.repository.putInDue(orderId(id), putInDueSchema.parse(body ?? {}), auth);
  }

  takeOutOfDue(context: unknown, id: unknown, body: unknown): Promise<PosOrderRow> {
    const auth = requirePermission(context, 'pos.payment.take');
    const order = orderId(id);
    emptyBodySchema.parse(body ?? {});
    return this.repository.takeOutOfDue(order, auth);
  }

  orderBill(context: unknown, id: unknown): Promise<{ bill: Bill | null; receipt: Receipt }> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.orderBill(orderId(id), auth).then(answer => viewAnswer(auth, answer));
  }

  getBill(context: unknown, id: unknown): Promise<{ bill: Bill; receipt: Receipt }> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.getBill(billId(id), auth).then(answer => viewAnswer(auth, answer));
  }

  reprint(context: unknown, id: unknown, body: unknown): Promise<{ bill: Bill; receipt: Receipt }> {
    const auth = requirePermission(context, 'pos.bill.reprint');
    const bill = billId(id);
    emptyBodySchema.parse(body ?? {});
    return this.repository.reprint(bill, auth).then(answer => viewAnswer(auth, answer));
  }

  unpaid(context: unknown, query: unknown): Promise<Page<PosOrderRow>> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.unpaid(unpaidQuerySchema.parse(query ?? {}), auth);
  }
}
