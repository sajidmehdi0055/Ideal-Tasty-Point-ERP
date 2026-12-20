import type { PoolClient } from 'pg';
import { karachiMonthStart } from '../domain/calendar-date.js';
import { likePattern, toPage, withoutCursorText, type Page } from '../domain/paging.js';
import { formatGrNumber } from '../domain/purchase-bill.js';
import {
  formatReturnNumber, invalidReturn, returnNumberOf, type PurchaseReturnListQuery, type PurchaseReturnRow, type PurchaseReturnSummary,
} from '../domain/purchase-return.js';
import { grNumberOf } from './purchase-bill.js';

/**
 * Mahir parity slice 4.3 (docs/engineering/mahir-4.3-purchase-demand-return-contract.md D-10, D-11, 5.3): the value
 * and cost of a return, read from the receipt line's purchase_bill_line (never recomputed from the bill header), and
 * the returns list. All amounts are NUMERIC in PostgreSQL; this file holds the one copy of the rule.
 */
type Db = Pick<PoolClient, 'query'>;

export interface ComputedReturnLine {
  goods_receipt_line_id: string;
  item_id: string;
  pack_quantity: string;
  base_quantity: string;
  goods_amount: string;
  discount_amount: string;
  tax_amount: string;
  return_value: string;
  cost_value: string;
}

export interface ComputedReturn {
  lines: ComputedReturnLine[];
  goods_amount: string;
  discount_amount: string;
  tax_amount: string;
  return_value: string;
}

interface ValueRow extends ComputedReturnLine {
  n: number;
  positive: boolean;
  over: boolean;
  returnable: string;
  money_ok: boolean;
  sum_goods: string;
  sum_discount: string;
  sum_tax: string;
  sum_value: string;
}

/**
 * D-10 / D-11 for the lines of one return of a receipt, called under the per-receipt-line locks (so "returned so far"
 * is exact). Per line: base = round(packs × the receipt line's factor, 6); r = base ÷ the line's base quantity;
 * goods = round(line amount × r, 2), discount = round(discount share × r, 2), tax = round(tax share × r, 2),
 * value = goods − discount + tax (charges share never included); cost = round(landed amount × r, 6). At most the
 * line's packs and base quantity are returned in all. The return that brings the line to fully returned (all its
 * packs, or all its base quantity) takes, for each component, the line figure less the earlier returns (goods: the
 * line amount in rupees and paisa), so the returns of a line add up to its bill figures exactly; an earlier part
 * never takes more than what is left. Refuses with 400 INVALID_RETURN before any write.
 */
export async function computeReturn(client: Db, lines: readonly { goods_receipt_line_id: string; pack_quantity: string }[]): Promise<ComputedReturn> {
  const rows = (await client.query<ValueRow>(
    `WITH t AS (
       SELECT u.line_id, u.packs::numeric AS packs, u.n::int AS n FROM unnest($1::uuid[], $2::text[]) WITH ORDINALITY AS u(line_id, packs, n)
     ), x AS (
       SELECT t.n, t.line_id, gl.item_id, t.packs, gl.pack_quantity AS line_packs, gl.base_quantity AS line_base,
              round(t.packs * gl.conversion_factor, 6) AS base,
              bl.line_amount, round(bl.line_amount, 2) AS line_goods, bl.discount_share, bl.tax_share, bl.landed_amount,
              COALESCE(r.base, 0) AS done_base, COALESCE(r.packs, 0) AS done_packs, COALESCE(r.goods, 0) AS done_goods,
              COALESCE(r.discount, 0) AS done_discount, COALESCE(r.tax, 0) AS done_tax, COALESCE(r.cost, 0) AS done_cost
       FROM t JOIN goods_receipt_line gl ON gl.id = t.line_id
       JOIN purchase_bill_line bl ON bl.goods_receipt_line_id = gl.id
       LEFT JOIN LATERAL (SELECT sum(base_quantity) AS base, sum(pack_quantity) AS packs, sum(goods_amount) AS goods,
                                 sum(discount_amount) AS discount, sum(tax_amount) AS tax, sum(cost_value) AS cost
                          FROM purchase_return_line WHERE goods_receipt_line_id = gl.id) r ON true
     ), y AS (
       SELECT x.*, (x.done_packs + x.packs = x.line_packs OR x.done_base + x.base = x.line_base) AS last, x.base / x.line_base AS ratio FROM x
     ), z AS (
       SELECT y.*,
              CASE WHEN last THEN line_goods - done_goods ELSE least(round(line_amount * ratio, 2), line_goods - done_goods) END AS goods,
              CASE WHEN last THEN discount_share - done_discount ELSE least(round(discount_share * ratio, 2), discount_share - done_discount) END AS discount,
              CASE WHEN last THEN tax_share - done_tax ELSE least(round(tax_share * ratio, 2), tax_share - done_tax) END AS tax,
              CASE WHEN last THEN landed_amount - done_cost ELSE least(round(landed_amount * ratio, 6), landed_amount - done_cost) END AS cost
       FROM y
     )
     SELECT n, line_id AS goods_receipt_line_id, item_id, packs::text AS pack_quantity, base::text AS base_quantity,
            goods::text AS goods_amount, discount::text AS discount_amount, tax::text AS tax_amount,
            (goods - discount + tax)::text AS return_value, cost::text AS cost_value,
            base > 0 AS positive, (done_base + base > line_base OR done_packs + packs > line_packs) AS over, greatest(line_packs - done_packs, 0)::text AS returnable,
            (cost > 0 AND goods >= 0 AND discount >= 0 AND tax >= 0 AND goods - discount + tax >= 0) AS money_ok,
            sum(goods) OVER ()::text AS sum_goods, sum(discount) OVER ()::text AS sum_discount, sum(tax) OVER ()::text AS sum_tax,
            sum(goods - discount + tax) OVER ()::text AS sum_value
     FROM z ORDER BY n`,
    [lines.map(l => l.goods_receipt_line_id), lines.map(l => l.pack_quantity)],
  )).rows;
  if (rows.length !== lines.length) throw new Error('Purchase return value did not return every line (a receipt line without a bill line)');
  for (const row of rows) {
    const where = { line_index: row.n - 1, goods_receipt_line_id: row.goods_receipt_line_id };
    if (!row.positive) throw invalidReturn('QUANTITY_TOO_SMALL', where);
    if (row.over) throw invalidReturn('QUANTITY_OVER_RETURNABLE', { ...where, returnable: row.returnable });
    if (!row.money_ok) throw invalidReturn('QUANTITY_TOO_SMALL', where);
  }
  const head = rows[0]!;
  return {
    lines: rows.map(row => ({
      goods_receipt_line_id: row.goods_receipt_line_id, item_id: row.item_id, pack_quantity: row.pack_quantity, base_quantity: row.base_quantity,
      goods_amount: row.goods_amount, discount_amount: row.discount_amount, tax_amount: row.tax_amount, return_value: row.return_value,
      cost_value: row.cost_value,
    })),
    goods_amount: head.sum_goods, discount_amount: head.sum_discount, tax_amount: head.sum_tax, return_value: head.sum_value,
  };
}

/** The WHERE conditions of the returns list after `r.branch_id = $1` (aliases r return, b bill); `dates` false leaves the dates out. */
function listFilters(query: Omit<PurchaseReturnListQuery, 'summary'>, dates: boolean, params: unknown[]): string {
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const conditions: string[] = [];
  if (query.supplier_id) conditions.push(`r.supplier_id = ${add(query.supplier_id)}::uuid`);
  if (dates && query.date_from) conditions.push(`r.return_date >= ${add(query.date_from)}::date`);
  if (dates && query.date_to) conditions.push(`r.return_date <= ${add(query.date_to)}::date`);
  if (query.search) {
    const pattern = add(likePattern(query.search));
    const rt = returnNumberOf(query.search);
    const gr = grNumberOf(query.search);
    conditions.push(`(EXISTS (SELECT 1 FROM purchase_return_line l JOIN item_master im ON im.id = l.item_id WHERE l.purchase_return_id = r.id
        AND (im.item_name ILIKE ${pattern} OR im.item_code ILIKE ${pattern}))${rt === null ? '' : ` OR r.return_number = ${add(rt)}::bigint`}${
      gr === null ? '' : ` OR b.bill_number = ${add(gr)}::bigint`})`);
  }
  return conditions.map(c => ` AND ${c}`).join('');
}

type ListRow = Omit<PurchaseReturnRow, 'return_number' | 'gr_number'> & { return_number: string; bill_number: string; created_at_text: string };

/** 5.3: one page of the branch's returns, newest return_date, created_at, id first. */
export async function listPurchaseReturns(db: Db, query: Omit<PurchaseReturnListQuery, 'summary'>, branchId: string): Promise<Page<PurchaseReturnRow>> {
  const params: unknown[] = [branchId];
  const filters = listFilters(query, true, params);
  const at = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const cursor = query.cursor
    ? ` AND (r.return_date, r.created_at, r.id) < (${at(query.cursor[0])}::date, ${at(query.cursor[1])}::timestamptz, ${at(query.cursor[2])}::uuid)`
    : '';
  const limit = query.limit;
  const result = await db.query<ListRow>(
    `SELECT r.id, r.return_number::text AS return_number, to_char(r.return_date, 'YYYY-MM-DD') AS return_date, r.created_at::text AS created_at_text,
            r.supplier_id, sm.name AS supplier_name, r.goods_receipt_id AS receipt_id, b.bill_number::text AS bill_number,
            (SELECT string_agg(im.item_name, ', ' ORDER BY l.line_no) FROM purchase_return_line l JOIN item_master im ON im.id = l.item_id
             WHERE l.purchase_return_id = r.id) AS items_text,
            r.return_value::text AS return_value,
            (SELECT string_agg(l.reason, '; ' ORDER BY l.line_no) FROM purchase_return_line l WHERE l.purchase_return_id = r.id) AS reasons_text,
            u.display_name AS created_by_name, r.created_role
     FROM purchase_return r JOIN supplier_master sm ON sm.id = r.supplier_id JOIN purchase_bill b ON b.id = r.purchase_bill_id
     LEFT JOIN app_user u ON u.id = r.created_by
     WHERE r.branch_id = $1${filters}${cursor}
     ORDER BY r.return_date DESC, r.created_at DESC, r.id DESC
     ${limit === undefined ? '' : `LIMIT ${at(limit + 1)}`}`,
    params,
  );
  const map = (listRow: ListRow): PurchaseReturnRow => {
    const { return_number: returnNumber, bill_number: billNumber, ...row } = withoutCursorText(listRow);
    return { ...row, return_number: formatReturnNumber(returnNumber), gr_number: formatGrNumber(billNumber) };
  };
  if (limit === undefined) return { rows: result.rows.map(map), next_cursor: null };
  return toPage(result.rows, limit, row => [row.return_date, row.created_at_text, row.id], map);
}

/** 5.3 `X-Purchase-Return-Summary`: Σ return value in the current Asia/Karachi month (inside the filters); `now`: test seam. */
export async function purchaseReturnSummary(db: Db, query: Omit<PurchaseReturnListQuery, 'summary'>, branchId: string,
  now: Date = new Date()): Promise<PurchaseReturnSummary> {
  const params: unknown[] = [branchId];
  const filters = listFilters(query, true, params);
  params.push(karachiMonthStart(now));
  const month = `$${params.length}`;
  const result = await db.query<PurchaseReturnSummary>(
    `SELECT COALESCE(sum(r.return_value) FILTER (WHERE r.return_date >= ${month}::date AND r.return_date < ${month}::date + interval '1 month'), 0)
              ::numeric(18,2)::text AS month_total
     FROM purchase_return r JOIN purchase_bill b ON b.id = r.purchase_bill_id
     WHERE r.branch_id = $1${filters}`,
    params,
  );
  return result.rows[0]!;
}
