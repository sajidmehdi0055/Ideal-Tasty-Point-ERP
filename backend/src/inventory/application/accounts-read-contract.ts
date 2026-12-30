import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { endOfKarachiDay } from '../domain/stock-reports.js';
import { PgStockReportRepository } from '../persistence/pg-stock-report-repository.js';

/**
 * Mahir 10.4b (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 3, 5): what Accounts reads of Inventory besides
 * the database functions inventory_accounts_*. Read only; it says which paper an event is, never which account it goes to.
 */

export interface SourcePaper { kind: 'RECEIPT' | 'PURCHASE_RETURN' | 'SUPPLIER_PAYMENT' | 'SUPPLIER' | 'WASTAGE'; id: string }

/** The page that shows each event's paper, by `kind:id` of the event: a bill is shown on its receipt, money on its payment or receipt. */
export async function readSourcePapers(db: Pick<PoolClient, 'query'>, branchId: string, events: readonly { kind: string; id: string }[]): Promise<Map<string, SourcePaper>> {
  const ids = (kind: string) => events.filter(x => x.kind === kind).map(x => x.id);
  const papers = new Map<string, SourcePaper>();
  for (const kind of ['PURCHASE_RETURN', 'WASTAGE'] as const) for (const id of ids(kind)) papers.set(`${kind}:${id}`, { kind, id });
  const [bills, parts, openings] = [ids('PURCHASE_BILL'), ids('SUPPLIER_PART'), ids('SUPPLIER_OPENING')];
  if (bills.length + parts.length + openings.length === 0) return papers;
  // A payment or bill saved before slice 10.4a has no part: its own id stands for its only one.
  const rows = (await db.query<{ key: string; kind: SourcePaper['kind']; id: string }>(
    `SELECT 'PURCHASE_BILL:' || b.id AS key, 'RECEIPT' AS kind, b.goods_receipt_id AS id FROM purchase_bill b WHERE b.branch_id = $1 AND b.id = ANY ($2::uuid[])
     UNION ALL
     SELECT 'SUPPLIER_PART:' || t.id, CASE WHEN t.payment_id IS NULL THEN 'RECEIPT' ELSE 'SUPPLIER_PAYMENT' END, COALESCE(t.payment_id, b.goods_receipt_id)
     FROM supplier_payment_part t LEFT JOIN purchase_bill b ON b.id = t.purchase_bill_id WHERE t.branch_id = $1 AND t.id = ANY ($3::uuid[])
     UNION ALL
     SELECT 'SUPPLIER_PART:' || p.id, 'SUPPLIER_PAYMENT', p.id FROM supplier_payment p WHERE p.branch_id = $1 AND p.id = ANY ($3::uuid[])
     UNION ALL
     SELECT 'SUPPLIER_PART:' || b.id, 'RECEIPT', b.goods_receipt_id FROM purchase_bill b WHERE b.branch_id = $1 AND b.id = ANY ($3::uuid[])
     UNION ALL
     SELECT 'SUPPLIER_OPENING:' || o.id, 'SUPPLIER', o.supplier_id FROM supplier_opening_balance o WHERE o.branch_id = $1 AND o.id = ANY ($4::uuid[])`,
    [branchId, bills, parts, openings])).rows;
  for (const { key, kind, id } of rows) papers.set(key, { kind, id });
  return papers;
}

export interface UnratedWastageRow { number: string; date: string; items: string; partly: boolean }
/** Approved wastage of the days with items that had no rate: their value is in no wastage figure. */
export async function readUnratedWastage(db: Pick<PoolClient, 'query'>, branchId: string, from: string, to: string): Promise<UnratedWastageRow[]> {
  return (await db.query<UnratedWastageRow>(
    `SELECT w.wastage_number AS number, to_char(d.day, 'YYYY-MM-DD') AS date, string_agg(im.item_name, ', ' ORDER BY l.line_no) FILTER (WHERE l.cost IS NULL) AS items,
            bool_or(l.cost IS NOT NULL) AS partly
     FROM wastage_entry w CROSS JOIN LATERAL (SELECT (w.decided_at AT TIME ZONE 'Asia/Karachi')::date AS day) d
     JOIN wastage_line l ON l.wastage_id = w.id JOIN item_master im ON im.id = l.item_id
     WHERE w.branch_id = $1 AND w.status = 'APPROVED' AND d.day BETWEEN $2::date AND $3::date
     GROUP BY w.id, d.day HAVING bool_or(l.cost IS NULL) ORDER BY d.day, w.wastage_number`, [branchId, from, to])).rows;
}

/** Names of suppliers, by id (suppliers belong to every branch). */
export async function readSupplierNames(db: Pick<PoolClient, 'query'>, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  return new Map((await db.query<{ id: string; name: string }>('SELECT id, name FROM supplier_master WHERE id = ANY ($1::uuid[])', [ids])).rows.map(row => [row.id, row.name]));
}

/** The total of the Stock value report (6.1) of the whole branch at the end of `day`. */
export async function readStockValueAt(pool: Pool, auth: AuthContext, day: string): Promise<string> {
  return (await new PgStockReportRepository(pool).stockValue({}, endOfKarachiDay(day), 0, auth)).summary.total_value;
}
