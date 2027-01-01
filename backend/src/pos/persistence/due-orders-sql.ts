import type { PoolClient } from 'pg';
import type { CustomerType, DueItem } from '../domain/due-orders.js';
import type { OrderType } from '../domain/order-types.js';
import { readUnpaidDues } from './order-list-sql.js';
import { ts } from './sql-time.js';

type Db = Pick<PoolClient, 'query'>;

interface CustomerDb { id: string; name: string; phone: string; customer_type: CustomerType; credit_limit: string }

/** Who owes: the customer's record, else the name and phone the order or its Due row holds (the fallbacks). */
export async function readDueNames(db: Db, branchId: string, customerIds: readonly (string | null)[]) {
  const ids = [...new Set(customerIds.filter(id => id !== null))];
  const customers = new Map(ids.length === 0 ? [] : (await db.query<CustomerDb>({
    name: 'mahir25-due-customers',
    text: `SELECT id, name, phone, customer_type, credit_limit::text AS credit_limit FROM pos_customer WHERE branch_id = $1 AND id = ANY($2::uuid[])`,
    values: [branchId, ids],
  })).rows.map(row => [row.id, row]));
  return (id: string | null, fallbackName: string | null, fallbackPhone: string | null = null) => {
    const c = id ? customers.get(id) : undefined;
    return {
      customer_id: c ? c.id : null, customer_name: c ? c.name : fallbackName, customer_phone: c ? c.phone : fallbackPhone,
      customer_type: c ? c.customer_type : null, credit_limit: c ? c.credit_limit : null,
    };
  };
}

/**
 * Mahir parity 2.5: the due items of the caller's branch (what counts is written in domain/due-orders.ts). Unpaid
 * orders through order-list-sql.ts (the Done list's money); the credit part from the customer ledger: per customer,
 * each OPENING / CHARGE entry (a CHARGE less the REVERSALs of its own refunds) and the customer's COLLECTIONs taken
 * against the oldest entries first; what is left of each entry is due. Read only; branch from the session ($1).
 */
export async function readDueItems(db: Db, branchId: string): Promise<{ items: DueItem[]; server_time: string }> {
  const now = (await db.query<{ t: string }>({ name: 'pos4-server-time', text: `SELECT ${ts('clock_timestamp()')} AS t` })).rows[0]!.t;
  const unpaid = await readUnpaidDues(db, branchId);
  const credit = (await db.query<{ kind: 'CHARGE' | 'OPENING'; customer_id: string; order_id: string | null; order_number: string | null;
    order_type: OrderType | null; at: string; days: number; remaining: string }>({
    name: 'mahir25-credit-dues',
    text: `WITH reversed AS (
             SELECT rp.payment_id, sum(r.amount) AS amount FROM pos_customer_ledger r JOIN pos_refund_part rp ON rp.id = r.refund_part_id
             WHERE r.branch_id = $1 AND r.kind = 'REVERSAL' GROUP BY rp.payment_id
           ), entry AS (
             SELECT l.customer_id, l.entry_no, l.kind, l.payment_id, l.created_at, l.amount + COALESCE(rv.amount, 0) AS net
             FROM pos_customer_ledger l LEFT JOIN reversed rv ON l.kind = 'CHARGE' AND rv.payment_id = l.payment_id
             WHERE l.branch_id = $1 AND l.kind IN ('OPENING', 'CHARGE')
           ), collected AS (
             SELECT customer_id, -sum(amount) AS paid FROM pos_customer_ledger WHERE branch_id = $1 AND kind = 'COLLECTION' GROUP BY customer_id
           ), fifo AS (
             SELECT e.*, sum(e.net) OVER (PARTITION BY e.customer_id ORDER BY e.entry_no) AS running, COALESCE(c.paid, 0) AS paid
             FROM entry e LEFT JOIN collected c ON c.customer_id = e.customer_id
           )
           SELECT f.kind, f.customer_id, o.id AS order_id, o.order_number::text AS order_number, o.order_type, ${ts('f.created_at')} AS at,
                  floor(extract(epoch FROM clock_timestamp() - f.created_at) / 86400)::int AS days,
                  LEAST(f.net, GREATEST(f.running - f.paid, 0))::numeric(14,2)::text AS remaining
           FROM fifo f
           LEFT JOIN pos_payment p ON p.id = f.payment_id
           LEFT JOIN pos_bill b ON b.id = p.bill_id
           LEFT JOIN pos_order o ON o.id = b.order_id
           WHERE LEAST(f.net, GREATEST(f.running - f.paid, 0)) > 0
           ORDER BY f.created_at, f.customer_id, f.entry_no`,
    values: [branchId],
  })).rows;
  const who = await readDueNames(db, branchId, [...unpaid.map(row => row.customer_id), ...credit.map(row => row.customer_id)]);
  const items: DueItem[] = [
    ...unpaid.map(row => ({
      kind: 'UNPAID_ORDER' as const, order_id: row.id, order_number: Number(row.order_number), order_type: row.order_type,
      ...who(row.customer_id, row.customer_name, row.due_phone), at: row.created_at, days: row.days, amount: row.due,
      open: { token_no: row.token_no, table_name: row.table_name, payment_state: row.payment_state, pending_approval: row.pending_approval, rider_id: row.rider_id,
        business_day_id: row.business_day_id, in_due_since: row.in_due_since, due_by_name: row.in_due_since === null ? null : row.due_by_name },
    })),
    ...credit.map(row => ({
      kind: row.kind === 'OPENING' ? 'OPENING_BALANCE' as const : 'CREDIT_BILL' as const, order_id: row.order_id,
      order_number: row.order_number === null ? null : Number(row.order_number), order_type: row.order_type,
      ...who(row.customer_id, null), at: row.at, days: row.days, amount: row.remaining,
    })),
  ];
  return { items, server_time: now };
}
