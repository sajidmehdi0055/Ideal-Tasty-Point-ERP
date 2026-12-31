import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import type { GoodsReceiptLine } from '../domain/goods-receipt.js';
import { karachiMonthStart } from '../domain/calendar-date.js';
import { likePattern, toPage, withoutCursorText, type Page } from '../domain/paging.js';
import { SUPPLIER_TOTALS_SQL } from './supplier-ledger.js';
import { billParts, insertParts, type StoredPart } from './payment-parts.js';
import type { PaymentPartInput } from '../domain/payment-parts.js';
import {
  formatGrNumber, invalidBill, type BillFile, type BillInput, type BillLineShares, type PurchaseBillListQuery,
  type PurchaseBillRow, type PurchaseBillSummary, type PurchaseBillView,
} from '../domain/purchase-bill.js';

/**
 * Mahir parity slice 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md 2 D-2..D-5, 3, 6 B-1, B-3): the bill
 * of a goods receipt, computed and written inside the receipt transaction. All amounts are NUMERIC in PostgreSQL;
 * the allocation rule lives only in computeBill's SQL.
 */
type Db = Pick<PoolClient, 'query'>;

export interface ComputedBillLine {
  line_amount: string;
  discount_share: string;
  tax_share: string;
  charges_share: string;
  landed_amount: string;
}

export interface ComputedBill {
  items_amount: string;
  discount_type: 'AMOUNT' | 'PERCENT';
  discount_value: string;
  discount_amount: string;
  tax_amount: string;
  other_charges: string;
  bill_total: string;
  amount_paid: string;
  /** In receipt line order (line_no 1, 2, …). */
  lines: ComputedBillLine[];
}

interface AllocationRow {
  line_no: number;
  line_amount: string;
  discount_share: string;
  tax_share: string;
  charges_share: string;
  landed_amount: string;
  amount_zero: boolean;
  share_negative: boolean;
  landed_positive: boolean;
  items_amount: string;
  items_fit: boolean;
  discount_amount: string;
  discount_below_items: boolean;
  bill_total: string;
  total_positive: boolean;
  total_fits: boolean;
  paid_within_total: boolean;
}

/**
 * B-1 / D-2 / D-3: line amount = round(pack_quantity × rate, 6); items = Σ line amounts; discount = the rupees, or
 * round(items × % ÷ 100, 2); discount, tax and other charges are each spread over the lines by line amount
 * (share = round(component × line amount ÷ items, 2)), the remainder (component − Σ shares) to the line with the
 * largest amount (tie: the lowest line no); landed = line amount − discount share + charges share (D-4: the tax share
 * is not cost); total = round(items − discount + tax + charges, 2). Refuses with 400 INVALID_BILL before any write.
 */
export async function computeBill(client: Db, lines: readonly { pack_quantity: string; rate: string }[], bill: BillInput): Promise<ComputedBill> {
  const result = await client.query<AllocationRow>(
    `WITH l AS (
       SELECT t.n::int AS line_no, round(t.p::numeric * t.r::numeric, 6) AS amount
       FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS t(p, r, n)
     ), h AS (
       SELECT s.items,
              CASE WHEN $3::text = 'PERCENT' THEN round(s.items * $4::numeric / 100, 2) ELSE $4::numeric END AS discount,
              $5::numeric AS tax, $6::numeric AS charges, $7::numeric AS paid
       FROM (SELECT sum(amount) AS items FROM l) s
     ), big AS (
       SELECT line_no FROM l ORDER BY amount DESC, line_no LIMIT 1
     ), raw AS (
       SELECT l.line_no, l.amount,
              CASE WHEN h.items > 0 THEN round(h.discount * l.amount / h.items, 2) ELSE 0 END AS d,
              CASE WHEN h.items > 0 THEN round(h.tax * l.amount / h.items, 2) ELSE 0 END AS t,
              CASE WHEN h.items > 0 THEN round(h.charges * l.amount / h.items, 2) ELSE 0 END AS c
       FROM l CROSS JOIN h
     ), rest AS (
       SELECT h.discount - sum(raw.d) AS d, h.tax - sum(raw.t) AS t, h.charges - sum(raw.c) AS c
       FROM raw CROSS JOIN h GROUP BY h.discount, h.tax, h.charges
     ), shares AS (
       SELECT raw.line_no, raw.amount,
              raw.d + CASE WHEN raw.line_no = big.line_no THEN rest.d ELSE 0 END AS d,
              raw.t + CASE WHEN raw.line_no = big.line_no THEN rest.t ELSE 0 END AS t,
              raw.c + CASE WHEN raw.line_no = big.line_no THEN rest.c ELSE 0 END AS c
       FROM raw CROSS JOIN rest CROSS JOIN big
     ), total AS (
       SELECT round(h.items - h.discount + h.tax + h.charges, 2) AS bill_total FROM h
     )
     SELECT s.line_no, s.amount::text AS line_amount, s.d::text AS discount_share, s.t::text AS tax_share,
            s.c::text AS charges_share, (s.amount - s.d + s.c)::text AS landed_amount,
            s.amount = 0 AS amount_zero, (s.d < 0 OR s.t < 0 OR s.c < 0) AS share_negative,
            s.amount - s.d + s.c > 0 AS landed_positive,
            h.items::text AS items_amount, h.items < 1000000000000 AS items_fit, h.discount::text AS discount_amount,
            h.discount < h.items AS discount_below_items, total.bill_total::text AS bill_total, total.bill_total > 0 AS total_positive,
            total.bill_total < 10000000000000000 AS total_fits, h.paid <= total.bill_total AS paid_within_total
     FROM shares s CROSS JOIN h CROSS JOIN total
     ORDER BY s.line_no`,
    [lines.map(l => l.pack_quantity), lines.map(l => l.rate), bill.discount_type, bill.discount_value, bill.tax_amount,
      bill.other_charges, bill.amount_paid],
  );
  const rows = result.rows;
  const head = rows[0];
  if (!head || rows.length !== lines.length) throw new Error('Purchase bill allocation did not return every line');
  const zero = rows.find(r => r.amount_zero);
  if (zero) throw invalidBill('LINE_NOT_POSITIVE', { line_no: zero.line_no });
  if (!head.items_fit || !head.total_fits) throw invalidBill('AMOUNT_TOO_LARGE');
  if (!head.discount_below_items) throw invalidBill('DISCOUNT_NOT_BELOW_ITEMS');
  if (rows.some(r => r.share_negative)) throw invalidBill('ALLOCATION_NOT_POSSIBLE');
  const notPositive = rows.find(r => !r.landed_positive);
  if (notPositive) throw invalidBill('LINE_NOT_POSITIVE', { line_no: notPositive.line_no });
  if (!head.total_positive) throw invalidBill('TOTAL_NOT_POSITIVE');
  if (!head.paid_within_total) throw invalidBill('PAID_OVER_TOTAL');
  return {
    items_amount: head.items_amount, discount_type: bill.discount_type, discount_value: bill.discount_value,
    discount_amount: head.discount_amount, tax_amount: bill.tax_amount, other_charges: bill.other_charges, bill_total: head.bill_total,
    amount_paid: bill.amount_paid,
    lines: rows.map(r => ({
      line_amount: r.line_amount, discount_share: r.discount_share, tax_share: r.tax_share, charges_share: r.charges_share,
      landed_amount: r.landed_amount,
    })),
  };
}

/**
 * The next number of an Inventory document kind in the branch (4.2 GR, 4.3 DM / RT, 4.4 SP): the counter row is locked by the
 * upsert until commit, so parallel documents get no gap and no duplicate.
 */
export async function nextDocNumber(client: Db, branchId: string, kind: 'PURCHASE_BILL' | 'PURCHASE_DEMAND' | 'PURCHASE_RETURN' | 'SUPPLIER_PAYMENT'): Promise<string> {
  const counter = await client.query<{ last_number: string }>(
    `INSERT INTO inventory_doc_counter AS c (branch_id, doc_kind, last_number) VALUES ($1, $2, 1)
     ON CONFLICT (branch_id, doc_kind) DO UPDATE SET last_number = c.last_number + 1
     RETURNING last_number::text AS last_number`,
    [branchId, kind],
  );
  return counter.rows[0]!.last_number;
}

/**
 * Mahir 4.3 (B-5, D-12, PKQ-142): Σ return value per bill, the one definition of "returned" (the bills list, its
 * summary, the receipt's bill block; 4.4 reuses it): a join adding `ret.returned_value` (NULL: nothing returned) to
 * the bill row aliased `bill`.
 */
export function returnedBySql(bill: string): string {
  return `LEFT JOIN LATERAL (SELECT sum(r.return_value) AS returned_value FROM purchase_return r WHERE r.purchase_bill_id = ${bill}.id) ret ON true`;
}

/** Mahir 4.4 (contract 5): the state of the cheques given at receiving (several: 10.4a, the view's rule), from the one payment-state view; NULL for any other bill. */
const billChequeStateSql = (bill: string) => `(SELECT CASE s.state WHEN 'CHEQUE_TO_CLEAR' THEN 'TO_CLEAR' WHEN 'COUNTED' THEN 'CLEARED' ELSE s.state END
  FROM supplier_payment_state s WHERE s.source = 'RECEIVING' AND s.id = ${bill}.id)`;

/**
 * B-3: the next GR number of the branch (the counter row is locked by the upsert until commit: no gap, no
 * duplicate under parallel receipts), then the bill, one bill line per receipt line and the parts of the money given
 * (Mahir 10.4a; answered as stored, for the receipt's audit row).
 */
export async function writeBill(
  client: Db, auth: AuthContext, receiptId: string, supplierId: string, receiptDate: string, lines: readonly GoodsReceiptLine[], bill: ComputedBill,
  payments: readonly PaymentPartInput[],
): Promise<{ id: string; bill_number: string; payments: StoredPart[] }> {
  const billNumber = await nextDocNumber(client, auth.branchId, 'PURCHASE_BILL');
  const id = randomUUID();
  await client.query(
    `INSERT INTO purchase_bill (id, branch_id, goods_receipt_id, supplier_id, receipt_date, bill_number, items_amount, discount_type,
       discount_value, discount_amount, tax_amount, other_charges, bill_total, amount_paid, created_by)
     VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [id, auth.branchId, receiptId, supplierId, receiptDate, billNumber, bill.items_amount, bill.discount_type, bill.discount_value,
      bill.discount_amount, bill.tax_amount, bill.other_charges, bill.bill_total, bill.amount_paid, auth.userId],
  );
  await client.query(
    `INSERT INTO purchase_bill_line (goods_receipt_line_id, purchase_bill_id, branch_id, line_amount, discount_share, tax_share,
       charges_share, landed_amount)
     SELECT t.line_id, $1, $2, t.amount, t.d, t.t, t.c, t.landed
     FROM unnest($3::uuid[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $8::numeric[]) AS t(line_id, amount, d, t, c, landed)`,
    [id, auth.branchId, lines.map(l => l.id), bill.lines.map(l => l.line_amount), bill.lines.map(l => l.discount_share),
      bill.lines.map(l => l.tax_share), bill.lines.map(l => l.charges_share), bill.lines.map(l => l.landed_amount)],
  );
  return { id, bill_number: billNumber, payments: await insertParts(client, auth.branchId, { purchase_bill_id: id }, payments, invalidBill) };
}

type BillRow = Omit<PurchaseBillView, 'files' | 'gr_number' | 'payments'> & { bill_number: string; branch_id: string };

const BILL_COLUMNS = `b.id, b.branch_id, b.bill_number::text AS bill_number, b.items_amount::text AS items_amount, b.discount_type,
  b.discount_value::text AS discount_value, b.discount_amount::text AS discount_amount, b.tax_amount::text AS tax_amount,
  b.other_charges::text AS other_charges, b.bill_total::text AS bill_total, b.amount_paid::text AS amount_paid,
  b.payment_status, b.balance::text AS balance, COALESCE(ret.returned_value, 0)::numeric(18,2)::text AS returned_value,
  (b.balance - COALESCE(ret.returned_value, 0))::numeric(18,2)::text AS net_balance, ${billChequeStateSql('b')} AS cheque_state`;

/** The files of a bill, oldest first. */
export async function loadBillFiles(db: Db, billId: string): Promise<BillFile[]> {
  const result = await db.query<Omit<BillFile, 'created_at'> & { created_at: Date }>(
    `SELECT f.id, f.media_type, f.size_bytes, f.created_at, u.display_name AS uploaded_by_name
     FROM purchase_bill_file f LEFT JOIN app_user u ON u.id::text = f.uploaded_by
     WHERE f.purchase_bill_id = $1 ORDER BY f.created_at, f.id`,
    [billId],
  );
  return result.rows.map(row => ({ ...row, created_at: row.created_at.toISOString() }));
}

/** The receipt's bill with its files and the per-line shares (by receipt line id); null for a receipt before 4.2. */
export async function loadReceiptBill(db: Db, receiptId: string): Promise<{ bill: PurchaseBillView; shares: Map<string, BillLineShares> } | null> {
  const result = await db.query<BillRow>(`SELECT ${BILL_COLUMNS} FROM purchase_bill b ${returnedBySql('b')} WHERE b.goods_receipt_id = $1`, [receiptId]);
  const row = result.rows[0];
  if (!row) return null;
  const lines = await db.query<BillLineShares & { goods_receipt_line_id: string }>(
    `SELECT goods_receipt_line_id, discount_share::text AS discount_share, tax_share::text AS tax_share,
            charges_share::text AS charges_share, landed_amount::text AS landed_amount
     FROM purchase_bill_line WHERE purchase_bill_id = $1`,
    [row.id],
  );
  const { bill_number: billNumber, branch_id: branchId, ...rest } = row;
  return {
    bill: { ...rest, payments: await billParts(db, row.id, branchId), gr_number: formatGrNumber(billNumber), files: await loadBillFiles(db, row.id) },
    shares: new Map(lines.rows.map(({ goods_receipt_line_id: lineId, ...shares }) => [lineId, shares])),
  };
}

/** "GR-000012", "gr12", "000012" or "12" → 12 (a GR number search); null for any other text. */
export function grNumberOf(search: string): string | null {
  const match = /^(?:GR-?)?0*([0-9]{1,18})$/i.exec(search.trim());
  return match ? match[1]! : null;
}

/**
 * The WHERE conditions of the bills list (5.3) after `b.branch_id = $1`, with their parameters from $2; `dates`
 * false leaves the date filters out (the summary applies them itself). Aliases: b bill, gr receipt, sm supplier.
 */
function listFilters(query: Omit<PurchaseBillListQuery, 'summary'>, dates: boolean): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const conditions: string[] = [];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length + 1}`;
  };
  if (query.status === 'OPEN') conditions.push(`b.payment_status <> 'PAID'`);
  else if (query.status) conditions.push(`b.payment_status = ${add(query.status)}`);
  if (query.supplier_id) conditions.push(`b.supplier_id = ${add(query.supplier_id)}::uuid`);
  if (dates && query.date_from) conditions.push(`b.receipt_date >= ${add(query.date_from)}::date`);
  if (dates && query.date_to) conditions.push(`b.receipt_date <= ${add(query.date_to)}::date`);
  if (query.search) {
    const pattern = add(likePattern(query.search));
    const gr = grNumberOf(query.search);
    conditions.push(`(sm.name ILIKE ${pattern} OR gr.supplier_bill_no ILIKE ${pattern}${gr === null ? '' : ` OR b.bill_number = ${add(gr)}::bigint`})`);
  }
  if (query.has_files !== undefined) {
    conditions.push(`${query.has_files ? '' : 'NOT '}EXISTS (SELECT 1 FROM purchase_bill_file f WHERE f.purchase_bill_id = b.id)`);
  }
  return { sql: conditions.map(c => ` AND ${c}`).join(''), params };
}

const LIST_FROM = `FROM purchase_bill b
  JOIN goods_receipt gr ON gr.id = b.goods_receipt_id
  JOIN stock_location sl ON sl.id = gr.location_id
  JOIN supplier_master sm ON sm.id = b.supplier_id
  LEFT JOIN purchase_order po ON po.id = gr.purchase_order_id
  ${returnedBySql('b')}`;

type ListRow = Omit<PurchaseBillRow, 'gr_number'> & { bill_number: string; created_at_text: string };

/** 5.3: one page of the branch's bills, newest receipt_date, created_at, id first. */
export async function listPurchaseBills(db: Db, query: Omit<PurchaseBillListQuery, 'summary'>, branchId: string): Promise<Page<PurchaseBillRow>> {
  const filters = listFilters(query, true);
  const params: unknown[] = [branchId, ...filters.params];
  const at = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const cursor = query.cursor
    ? ` AND (b.receipt_date, b.created_at, b.id) < (${at(query.cursor[0])}::date, ${at(query.cursor[1])}::timestamptz, ${at(query.cursor[2])}::uuid)`
    : '';
  const limit = query.limit;
  const result = await db.query<ListRow>(
    `SELECT b.id AS bill_id, b.goods_receipt_id AS receipt_id, b.bill_number::text AS bill_number,
            to_char(b.receipt_date, 'YYYY-MM-DD') AS receipt_date, b.created_at::text AS created_at_text, b.supplier_id,
            sm.name AS supplier_name, gr.supplier_bill_no, sl.name AS location_name, po.po_number,
            (SELECT count(*) FROM goods_receipt_line l WHERE l.goods_receipt_id = b.goods_receipt_id)::int AS line_count,
            b.items_amount::text AS items_amount, b.discount_amount::text AS discount_amount, b.tax_amount::text AS tax_amount,
            b.other_charges::text AS other_charges, b.bill_total::text AS bill_total, b.amount_paid::text AS amount_paid,
            b.balance::text AS balance, b.payment_status,
            COALESCE(ret.returned_value, 0)::numeric(18,2)::text AS returned_value,
            (b.balance - COALESCE(ret.returned_value, 0))::numeric(18,2)::text AS net_balance, ${billChequeStateSql('b')} AS cheque_state,
            (SELECT count(*) FROM purchase_bill_file f WHERE f.purchase_bill_id = b.id)::int AS file_count
     ${LIST_FROM}
     WHERE b.branch_id = $1${filters.sql}${cursor}
     ORDER BY b.receipt_date DESC, b.created_at DESC, b.id DESC
     ${limit === undefined ? '' : `LIMIT ${at(limit + 1)}`}`,
    params,
  );
  const map = (listRow: ListRow): PurchaseBillRow => {
    const { bill_number: billNumber, ...row } = withoutCursorText(listRow);
    return { ...row, gr_number: formatGrNumber(billNumber) };
  };
  if (limit === undefined) return { rows: result.rows.map(map), next_cursor: null };
  return toPage(result.rows, limit, row => [row.receipt_date, row.created_at_text, row.bill_id], map);
}

/** 5.3 `X-Purchase-Bill-Summary`; `withWeOwe`: Mahir 4.4, only for supplier.balance.view (not even computed otherwise); `now`: test seam. */
export async function purchaseBillSummary(
  db: Db, query: Omit<PurchaseBillListQuery, 'summary'>, branchId: string, withWeOwe: boolean, now: Date = new Date(),
): Promise<PurchaseBillSummary> {
  const all = listFilters(query, false);
  const params: unknown[] = [branchId, ...all.params];
  const at = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const from = query.date_from ? at(query.date_from) : null;
  const to = query.date_to ? at(query.date_to) : null;
  const inDates = `${from ? `b.receipt_date >= ${from}::date` : 'true'} AND ${to ? `b.receipt_date <= ${to}::date` : 'true'}`;
  const month = at(karachiMonthStart(now));
  const result = await db.query<{ month_total: string; we_owe?: string; without_files: number }>(
    `SELECT COALESCE(sum(b.bill_total) FILTER (WHERE ${inDates} AND b.receipt_date >= ${month}::date
                                                 AND b.receipt_date < ${month}::date + interval '1 month'), 0)::numeric(18,2)::text AS month_total,
            ${withWeOwe ? `(SELECT t.we_owe::text FROM (${SUPPLIER_TOTALS_SQL}) t) AS we_owe,` : ''}
            count(*) FILTER (WHERE ${inDates} AND NOT EXISTS (SELECT 1 FROM purchase_bill_file f WHERE f.purchase_bill_id = b.id))::int AS without_files
     ${LIST_FROM}
     WHERE b.branch_id = $1${all.sql}`,
    params,
  );
  return result.rows[0]!;
}

/** A bill of the branch (for a file upload or read); null when missing or in another branch. */
export async function billOfBranch(db: Db, billId: string, branchId: string): Promise<{ id: string; bill_number: string } | null> {
  const result = await db.query<{ id: string; bill_number: string }>(
    'SELECT id, bill_number::text AS bill_number FROM purchase_bill WHERE id = $1 AND branch_id = $2', [billId, branchId]);
  return result.rows[0] ?? null;
}
