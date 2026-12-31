import type { CustomerFollowUp, NoContactMark } from '../domain/follow-up-calls.js';
import type { Db } from './order-sql.js';
import { ts } from './sql-time.js';

/** CRM-3: what the customer reads show of the follow-up calls (docs/engineering/crm-3-follow-up-calls-contract.md 4). */

/** For the customers of one page only (contract 3, speed). */
export async function readCustomerFollowUps(db: Db, branchId: string, customerIds: readonly string[]): Promise<Map<string, CustomerFollowUp>> {
  const rows = (await db.query<CustomerFollowUp & { id: string }>({
    name: 'crm3-customer-follow-ups',
    text: `SELECT c.id, c.no_contact_via IS NOT NULL AS no_contact,
             EXISTS (SELECT 1 FROM pos_follow_up_call k WHERE k.branch_id = $1 AND k.customer_id = c.id AND k.status = 'OPEN') AS open,
             (SELECT jsonb_build_object('at', ${ts('e.created_at')}, 'answer', e.answer)
              FROM pos_follow_up_call k JOIN pos_follow_up_event e ON e.call_id = k.id AND e.action = 'ANSWERED'
              WHERE k.branch_id = $1 AND k.customer_id = c.id ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS last
           FROM pos_customer c WHERE c.branch_id = $1 AND c.id = ANY($2::uuid[])`,
    values: [branchId, customerIds],
  })).rows;
  return new Map(rows.map(({ id, ...row }) => [id, row]));
}

/** The mark of one customer and his open call. */
export async function readContact(db: Db, branchId: string, customerId: string):
Promise<{ no_contact: NoContactMark | null; open_call: { id: string; due_date: string } | null }> {
  return (await db.query<{ no_contact: NoContactMark | null; open_call: { id: string; due_date: string } | null }>({
    name: 'crm3-customer-contact',
    text: `SELECT CASE WHEN c.no_contact_via IS NULL THEN NULL ELSE jsonb_build_object('at', ${ts('c.no_contact_at')}, 'via', c.no_contact_via,
               'by_name', (SELECT u.display_name FROM app_user u WHERE u.id = c.no_contact_by)) END AS no_contact,
             (SELECT jsonb_build_object('id', k.id, 'due_date', k.due_date) FROM pos_follow_up_call k
              WHERE k.branch_id = $1 AND k.customer_id = c.id AND k.status = 'OPEN') AS open_call
           FROM pos_customer c WHERE c.branch_id = $1 AND c.id = $2`,
    values: [branchId, customerId],
  })).rows[0]!;
}

/** The rows of the customer's "Calls" tab: his open call and the history; `person`: only what this user sees (R-3). */
export async function countCustomerCalls(db: Db, branchId: string, customerId: string, person: string | null): Promise<{ count: number }> {
  return (await db.query<{ count: number }>({
    name: 'crm3-count-calls',
    text: `SELECT ((SELECT count(*) FROM pos_follow_up_call k WHERE k.branch_id = $1 AND k.customer_id = $2 AND k.status = 'OPEN'
                      AND ($3::uuid IS NULL OR k.assigned_to = $3))
                 + (SELECT count(*) FROM pos_follow_up_call k JOIN pos_follow_up_event e ON e.call_id = k.id
                    WHERE k.branch_id = $1 AND k.customer_id = $2
                      AND CASE WHEN $3::uuid IS NULL THEN e.action IN ('ANSWERED', 'CANCELLED', 'STOPPED') ELSE e.action = 'ANSWERED' AND e.created_by = $3 END))::int AS count`,
    values: [branchId, customerId, person],
  })).rows[0]!;
}
