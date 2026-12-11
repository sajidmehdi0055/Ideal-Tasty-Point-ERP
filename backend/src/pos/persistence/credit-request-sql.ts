import type { PoolClient } from 'pg';
import type { CreditRequest } from '../domain/pay-types.js';
import { ts } from './sql-time.js';

type Db = Pick<PoolClient, 'query'>;

/**
 * The CreditRequest shape (pos-3-contract.md 6.2) in one statement. The
 * recorded balance is signed (PKQ-38): outstanding_before = max(b, 0),
 * advance_before = max(-b, 0), over_by = b + credit - limit (review MINOR-3).
 * The plan's parts are shown without ids or customer (the customer is the
 * request's own).
 */
export const CREDIT_REQUEST_SELECT = `SELECT r.id, r.request_number::int AS request_number, r.order_id, o.order_number::int AS order_number,
  o.token_no, tb.name AS table_name, jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone) AS customer,
  r.shift_id, sc.name AS counter_name, ru.display_name AS requested_by_name,
  r.bill_total::text AS bill_total, r.credit_amount::text AS credit_amount,
  GREATEST(r.outstanding_before, 0)::numeric(14,2)::text AS outstanding_before,
  GREATEST(-r.outstanding_before, 0)::numeric(14,2)::text AS advance_before,
  r.credit_limit::text AS credit_limit, (r.outstanding_before + r.credit_amount - r.credit_limit)::numeric(14,2)::text AS over_by,
  (SELECT jsonb_agg(jsonb_build_object('method_name', e ->> 'method_name', 'method_kind', e ->> 'method_kind', 'amount', e ->> 'amount',
            'tendered', e -> 'tendered', 'reference', e -> 'reference') ORDER BY (e ->> 'part_no')::int)
     FROM jsonb_array_elements(r.parts) e) AS parts,
  r.note, r.status, du.display_name AS decided_by_name, ${ts('r.decided_at')} AS decided_at, r.decision_note, r.cancel_reason, r.bill_id,
  ${ts('r.created_at')} AS created_at
FROM pos_credit_request r
JOIN pos_order o ON o.id = r.order_id
LEFT JOIN pos_table tb ON tb.id = o.pos_table_id
JOIN pos_customer c ON c.id = r.customer_id
JOIN pos_shift s ON s.id = r.shift_id
JOIN pos_counter sc ON sc.id = s.pos_counter_id
JOIN app_user ru ON ru.id = r.requested_by
LEFT JOIN app_user du ON du.id = r.decided_by`;

/** One request of the branch, or null. */
export async function readCreditRequest(db: Db, branchId: string, id: string): Promise<CreditRequest | null> {
  return (await db.query<CreditRequest>({
    name: 'pos3-credit-request', text: `${CREDIT_REQUEST_SELECT} WHERE r.id = $1 AND r.branch_id = $2`, values: [id, branchId],
  })).rows[0] ?? null;
}

/** The order's PENDING request, else its newest one, else null (PosOrder.credit_request). */
export async function readOrderCreditRequest(db: Db, orderId: string): Promise<CreditRequest | null> {
  return (await db.query<CreditRequest>({
    name: 'pos3-order-credit-request',
    text: `${CREDIT_REQUEST_SELECT} WHERE r.order_id = $1 ORDER BY (r.status = 'PENDING') DESC, r.created_at DESC, r.id DESC LIMIT 1`,
    values: [orderId],
  })).rows[0] ?? null;
}
