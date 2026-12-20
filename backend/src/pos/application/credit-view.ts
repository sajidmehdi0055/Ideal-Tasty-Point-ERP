import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { APPROVE_CODE, type ApprovalRequest, type ApprovalRequestRef } from '../domain/approval-types.js';
import type { PosOrder } from '../domain/order-types.js';
import { requesterOf } from '../persistence/pos5-sql.js';
import type { Bill, CreditRequest, CreditRequestRef, Receipt } from '../domain/pay-types.js';
import type { RiderHandoverBrief, RiderHandoverRef } from '../domain/rider-types.js';

/**
 * What a caller without `customer.view` sees of credit (docs/engineering/pos-3-contract.md
 * 6.2 note and 21, security review MINOR-3, Master's decision): a customer's
 * outstanding, advance, limit and identity stay behind `customer.view`.
 * - `PosOrder.credit_request` becomes `{ id, request_number, status }`;
 * - `Bill.payments[].customer` and `Receipt.credit` are left out, and
 *   `Receipt.payments[].customer_name` is null (the receipt shape is kept);
 * - the same in the bodies of `409 ORDER_ALREADY_PAID` (`bill`) and
 *   `409 CREDIT_APPROVAL_PENDING` (`credit_request`).
 * A caller holding `customer.view` gets every answer unchanged.
 */
export const seesCredit = (auth: AuthContext) => hasPermission(auth, 'customer.view');

export function creditRequestRef(request: CreditRequest | CreditRequestRef): CreditRequestRef {
  return { id: request.id, request_number: request.request_number, status: request.status };
}

/**
 * POS-4 review fix MINOR-1 (pos-4-contract.md 22): a caller without
 * `pos.rider.view` sees of an order's hand-over only `{ rider_id, status }`
 * (no rider name, no amounts, no slip or receipt).
 */
export const seesRiders = (auth: AuthContext) => hasPermission(auth, 'pos.rider.view');

export function riderHandoverRef(handover: RiderHandoverBrief | RiderHandoverRef): RiderHandoverRef {
  return { rider_id: handover.rider_id, status: handover.status };
}

/**
 * POS-5 (pos-5-contract.md 6.2, 21.6 — Security MINOR-3, Master decision "reduce"): an approval request is shown in
 * full only to its requester and to holders of the kind's approve code; anyone else (another cashier with the request
 * code included) gets `{ id, request_number, kind, status, requested_by_name, created_at }` — in
 * `PosOrder.approval_request` and in the details of `409 APPROVAL_PENDING`.
 */
export const seesApproval = (auth: AuthContext, request: Pick<ApprovalRequest, 'kind'>) =>
  hasPermission(auth, APPROVE_CODE[request.kind]) || requesterOf(request) === auth.userId;

export function viewApprovalRequest<T extends ApprovalRequest | ApprovalRequestRef>(auth: AuthContext, request: T): T | ApprovalRequestRef {
  if (seesApproval(auth, request)) return request;
  return {
    id: request.id, request_number: request.request_number, kind: request.kind, status: request.status,
    requested_by_name: request.requested_by_name, created_at: request.created_at,
  };
}

export function viewOrder<T extends Pick<PosOrder, 'credit_request'> & Partial<Pick<PosOrder, 'rider_handover' | 'approval_request'>>>(auth: AuthContext, order: T): T {
  let view = order;
  if (!seesCredit(auth) && view.credit_request !== null) view = { ...view, credit_request: creditRequestRef(view.credit_request) };
  if (!seesRiders(auth) && view.rider_handover) view = { ...view, rider_handover: riderHandoverRef(view.rider_handover) };
  const request = view.approval_request;
  if (request && !seesApproval(auth, request)) view = { ...view, approval_request: viewApprovalRequest(auth, request) };
  return view;
}

export function viewBill<T extends Bill | null>(auth: AuthContext, bill: T): T {
  if (seesCredit(auth) || bill === null) return bill;
  return { ...bill, payments: bill.payments.map(({ customer: _customer, ...part }) => { void _customer; return part; }) };
}

export function viewReceipt<T extends Receipt | null>(auth: AuthContext, receipt: T): T {
  if (seesCredit(auth) || receipt === null) return receipt;
  const { credit: _credit, ...rest } = receipt;
  void _credit;
  // The credit part's customer name goes with the bill's payments[].customer (null keeps the receipt shape).
  return { ...rest, payments: rest.payments.map(payment => ({ ...payment, customer_name: null })) } as T;
}

/** Applies the view to the `order`, `bill` and `receipt` of an answer (the fields it has). */
export function viewAnswer<T extends { order?: unknown; bill?: Bill | null; receipt?: Receipt | null }>(auth: AuthContext, answer: T): T {
  const order = answer.order;
  const request = isOrder(order) ? (order as Partial<Pick<PosOrder, 'approval_request'>>).approval_request : null;
  if (seesCredit(auth) && seesRiders(auth) && (!request || seesApproval(auth, request))) return answer;
  return {
    ...answer,
    ...(isOrder(order) ? { order: viewOrder(auth, order) } : {}),
    ...(answer.bill !== undefined ? { bill: viewBill(auth, answer.bill) } : {}),
    ...(answer.receipt !== undefined ? { receipt: viewReceipt(auth, answer.receipt) } : {}),
  };
}

const isOrder = (value: unknown): value is Pick<PosOrder, 'credit_request'> =>
  typeof value === 'object' && value !== null && 'credit_request' in value;

/**
 * Runs `work` and applies the caller's view to its refusals: the credit fields (ORDER_ALREADY_PAID,
 * CREDIT_APPROVAL_PENDING, CREDIT_NOT_ALLOWED) and the waiting request of APPROVAL_PENDING (21.6).
 */
export async function withCreditView<T>(auth: AuthContext, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof AppError) || !error.details) throw error;
    // The refusal's details belong to this request only: they are narrowed in place and the same error goes on.
    const details = error.details;
    if (error.code === 'APPROVAL_PENDING' && details.approval_request) {
      details.approval_request = viewApprovalRequest(auth, details.approval_request as ApprovalRequest);
    }
    if (seesCredit(auth)) throw error;
    if (error.code === 'ORDER_ALREADY_PAID' && details.bill) details.bill = viewBill(auth, details.bill as Bill);
    if (error.code === 'CREDIT_APPROVAL_PENDING' && details.credit_request) {
      details.credit_request = creditRequestRef(details.credit_request as CreditRequest);
    }
    // Slice 1.3 security MINOR: CREDIT_NOT_ALLOWED carries the customer's credit row; without the credit view it goes.
    if (error.code === 'CREDIT_NOT_ALLOWED' && details.customer) delete details.customer;
    throw error;
  }
}
