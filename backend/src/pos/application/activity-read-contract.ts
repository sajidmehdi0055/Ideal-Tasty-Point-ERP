import type { PoolClient } from 'pg';
import { readNameRows, SEARCH_MAX_IDS, type NameRow, type SearchTerm } from '../../platform/db/name-rows.js';
import { billLabel, type BillNo } from '../domain/bill-tax.js';

/**
 * Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 11): what the Activity composer reads of POS: the names
 * of records by id, the ids a search finds, and an order by its number. Read only; every statement is limited to the
 * branch, so a record of another branch has no name. No phone, address or account number is read here.
 */
type Db = Pick<PoolClient, 'query'>;
const simple = (table: string) => `SELECT t.id, t.name FROM ${table} t WHERE t.branch_id = $1 AND t.id = ANY($2::uuid[])`;
const lineName = "l.item_name || CASE WHEN l.size_name <> '' THEN ' ' || l.size_name ELSE '' END";
const sizeName = "i.name || CASE WHEN s.name <> '' THEN ' ' || s.name ELSE '' END";

const NAMES: Readonly<Record<string, string>> = {
  order: 'SELECT o.id, o.order_number::text AS name FROM pos_order o WHERE o.branch_id = $1 AND o.id = ANY($2::uuid[])',
  bill: `SELECT b.id, b.bill_number::text AS name, b.bill_mark AS mark, o.order_number::text AS order_number FROM pos_bill b JOIN pos_order o ON o.id = b.order_id
         WHERE b.branch_id = $1 AND b.id = ANY($2::uuid[])`,
  order_line: `SELECT l.id, ${lineName} AS name, l.quantity::text AS quantity, l.line_kind AS kind FROM pos_order_line l WHERE l.branch_id = $1 AND l.id = ANY($2::uuid[])`,
  // The items of a cancellation, one text line each (a refund's row names only its cancellation).
  cancellation: `SELECT c.cancellation_id AS id, string_agg(c.quantity::text || ' × ' || ${lineName}, chr(10) ORDER BY l.line_no) AS name
                 FROM pos_cancellation_line c JOIN pos_order_line l ON l.id = c.line_id
                 WHERE c.branch_id = $1 AND c.cancellation_id = ANY($2::uuid[]) AND l.line_kind <> 'DEAL_PART' GROUP BY c.cancellation_id`,
  shift: `SELECT s.id, c.name, u.display_name AS cashier FROM pos_shift s JOIN pos_counter c ON c.id = s.pos_counter_id JOIN app_user u ON u.id = s.cashier_id
          WHERE s.branch_id = $1 AND s.id = ANY($2::uuid[])`,
  // The day's closed shifts together, as the day close shows them (contract 9).
  day: `SELECT d.id, d.business_date::text AS name, count(s.id)::text AS shifts, sum(s.expected_cash)::text AS expected, sum(s.counted_cash)::text AS counted,
               sum(s.cash_difference)::text AS difference
        FROM pos_business_day d LEFT JOIN pos_shift s ON s.business_day_id = d.id AND s.status = 'CLOSED'
        WHERE d.branch_id = $1 AND d.id = ANY($2::uuid[]) GROUP BY d.id`,
  approval: `SELECT r.id, r.request_number::text AS name, r.kind, o.order_number::text AS order_number FROM pos_approval_request r LEFT JOIN pos_order o ON o.id = r.order_id
             WHERE r.branch_id = $1 AND r.id = ANY($2::uuid[])`,
  credit_request: `SELECT r.id, r.request_number::text AS name, o.order_number::text AS order_number, c.name AS customer FROM pos_credit_request r
                   JOIN pos_order o ON o.id = r.order_id JOIN pos_customer c ON c.id = r.customer_id WHERE r.branch_id = $1 AND r.id = ANY($2::uuid[])`,
  complaint: `SELECT k.id, k.complaint_number::text AS name, o.order_number::text AS order_number, COALESCE(c.name, k.contact_name) AS customer FROM pos_complaint k
              LEFT JOIN pos_order o ON o.id = k.order_id LEFT JOIN pos_customer c ON c.id = k.customer_id WHERE k.branch_id = $1 AND k.id = ANY($2::uuid[])`,
  follow_up_call: `SELECT k.id, c.name AS customer FROM pos_follow_up_call k JOIN pos_customer c ON c.id = k.customer_id WHERE k.branch_id = $1 AND k.id = ANY($2::uuid[])`,
  spare: `SELECT p.id, ${sizeName} AS name FROM pos_spare p JOIN menu_item_size s ON s.id = p.menu_item_size_id JOIN menu_item i ON i.id = s.menu_item_id
          WHERE p.branch_id = $1 AND p.id = ANY($2::uuid[])`,
  size: `SELECT s.id, ${sizeName} AS name FROM menu_item_size s JOIN menu_item i ON i.id = s.menu_item_id WHERE s.branch_id = $1 AND s.id = ANY($2::uuid[])`,
  deal_option: `SELECT x.id, d.name || ' · ' || p.label || ': ' || ${sizeName} AS name FROM menu_deal_part_option x JOIN menu_deal_part p ON p.id = x.deal_part_id
                JOIN menu_item d ON d.id = p.deal_item_id JOIN menu_item_size s ON s.id = x.menu_item_size_id JOIN menu_item i ON i.id = s.menu_item_id
                WHERE x.branch_id = $1 AND x.id = ANY($2::uuid[])`,
  customer: simple('pos_customer'), rider: simple('pos_rider'), counter: simple('pos_counter'), menu_item: simple('menu_item'), addon: simple('menu_addon'),
  addon_group: simple('menu_addon_group'), category: simple('menu_category'), variant: simple('menu_variant'), price_group: simple('menu_price_group'),
  department: simple('pos_department'), delivery_area: simple('pos_delivery_area'), payment_method: simple('pos_payment_method'), expense_head: simple('pos_expense_head'),
};

export async function namesOf(client: Db, branchId: string, idsByEntity: Readonly<Record<string, readonly string[]>>): Promise<Record<string, Map<string, NameRow>>> {
  const names = await readNameRows(client, 'mahir111-pos', NAMES, branchId, idsByEntity);
  // Mahir 11.3: + the bill's number as printed.
  for (const [id, { mark = null, ...row }] of names.bill ?? []) names.bill!.set(id, { ...row, label: billLabel(mark, row.name!) });
  return names;
}

const FOUND = (sql: string) => `SELECT f.id, to_char(f.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS at FROM (${sql}) f(id, at, kind) WHERE NOT f.kind = ANY($3::text[]) ORDER BY f.at DESC, f.id LIMIT ${SEARCH_MAX_IDS}`;

/**
 * An order or bill number, exactly (the bill, requests and complaints of an order are found with it, as their own rows
 * do not all name it); else a part of the name of a menu item, add-on, customer or rider. A phone is never compared.
 * `hidden`: the kinds of record the person may not see; they take none of the places (contract 7).
 */
export async function idsFor(client: Db, branchId: string, term: SearchTerm, hidden: readonly string[]): Promise<{ id: string; at: string }[]> {
  if ('number' in term) {
    // Mahir 11.3: with a prefix it is a bill number with its mark ("ITP-41"): only that bill.
    if (term.number.prefix !== null) {
      return (await client.query<{ id: string; at: string }>({
        name: 'mahir113-pos-marked', text: FOUND(`SELECT id, paid_at, 'bill' FROM pos_bill WHERE branch_id = $1 AND bill_number = $2::bigint AND bill_mark = $4`),
        values: [branchId, term.number.digits, hidden, term.number.prefix],
      })).rows;
    }
    return (await client.query<{ id: string; at: string }>({
      name: 'mahir111-pos-number',
      text: FOUND(`WITH o AS (SELECT id, created_at FROM pos_order WHERE branch_id = $1 AND order_number = $2::bigint)
        SELECT id, created_at AS at, 'order' FROM o
        UNION SELECT b.id, b.paid_at, 'bill' FROM pos_bill b WHERE b.branch_id = $1 AND (b.bill_number = $2::bigint OR b.order_id = (SELECT id FROM o))
        UNION SELECT r.id, r.created_at, 'approval' FROM pos_approval_request r WHERE r.branch_id = $1 AND r.order_id = (SELECT id FROM o)
        UNION SELECT r.id, r.created_at, 'credit_request' FROM pos_credit_request r WHERE r.branch_id = $1 AND r.order_id = (SELECT id FROM o)
        UNION SELECT k.id, k.created_at, 'complaint' FROM pos_complaint k WHERE k.branch_id = $1 AND (k.complaint_number = $2::bigint OR k.order_id = (SELECT id FROM o))`),
      values: [branchId, term.number.digits, hidden],
    })).rows;
  }
  return (await client.query<{ id: string; at: string }>({
    name: 'mahir111-pos-names',
    text: FOUND(`WITH i AS (SELECT id, created_at FROM menu_item WHERE branch_id = $1 AND name ILIKE $2),
        c AS (SELECT id, created_at FROM pos_customer WHERE branch_id = $1 AND name ILIKE $2)
      SELECT id, created_at AS at, 'menu_item' FROM i UNION ALL SELECT s.id, s.created_at, 'menu_item' FROM menu_item_size s JOIN i ON i.id = s.menu_item_id
      UNION ALL SELECT a.id, a.created_at, 'menu_item' FROM menu_addon a WHERE a.branch_id = $1 AND a.name ILIKE $2
      UNION ALL SELECT id, created_at, 'customer' FROM c UNION ALL SELECT k.id, k.created_at, 'complaint' FROM pos_complaint k JOIN c ON c.id = k.customer_id
      UNION ALL SELECT k.id, k.created_at, 'follow_up_call' FROM pos_follow_up_call k JOIN c ON c.id = k.customer_id WHERE k.branch_id = $1
      UNION ALL SELECT r.id, r.created_at, 'rider' FROM pos_rider r WHERE r.branch_id = $1 AND r.name ILIKE $2`),
    values: [branchId, term.pattern, hidden],
  })).rows;
}

/** Order trail (contract 8): the order of a number, and the order whose bill has that number (two series). With a mark only that bill (Mahir 11.3). */
export async function orderByNumber(client: Db, branchId: string, { mark, number }: BillNo): Promise<{ order: string | null; bill: { order_id: string; order_number: string } | null }> {
  const row = (await client.query<{ order_id: string | null; bill_order_id: string | null; bill_order_number: string | null }>({
    name: 'mahir111-order-by-number',
    text: `SELECT (SELECT id FROM pos_order WHERE branch_id = $1 AND order_number = $2::bigint AND $3::text IS NULL) AS order_id, b.order_id AS bill_order_id, o.order_number::text AS bill_order_number
           FROM (SELECT 1) one LEFT JOIN pos_bill b ON b.branch_id = $1 AND b.bill_number = $2::bigint AND ($3::text IS NULL OR b.bill_mark = $3)
           LEFT JOIN pos_order o ON o.id = b.order_id`,
    values: [branchId, number, mark],
  })).rows[0]!;
  return { order: row.order_id, bill: row.bill_order_id === null ? null : { order_id: row.bill_order_id, order_number: row.bill_order_number! } };
}
